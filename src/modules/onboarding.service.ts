import type { Store } from '../store/store.ts';
import type { Project } from '../store/types.ts';
import { AppError, badRequest } from '../core/errors.ts';
import { encryptSecret, decryptSecret, isEncryptedSecret } from '../core/crypto-box.ts';
import type { ContactsService } from './contacts.service.ts';
import { classifyMetaError, type FetchLike } from './meta-client.ts';
import { assertMetaIdsAvailable, validateMetaId } from './meta-ids.ts';
import { planAllowsBooking } from './business-settings.service.ts';

/**
 * Embedded signup / WABA onboarding backend (Stage 3).
 *
 * Browser flow (frontend, Meta JS SDK): FB.login with the embedded-signup
 * config id returns a short-lived `code` plus sessionInfo (waba_id,
 * phone_number_id). This service then, server-side only:
 *   1. exchange code -> business access token (app id + app secret, env only)
 *   2. fetch WABA details + phone numbers, pick/verify the number
 *   3. register the number for Cloud API (PIN) if not already registered
 *   4. subscribe our app to the WABA webhook (subscribed_apps)
 *   5. store token ENCRYPTED per project; status endpoint for the UI
 * Tests inject a fake fetch — no real Meta calls. App secret never leaves env,
 * token never returned by any API.
 */

export interface OnboardingOptions {
  appId: string | null;
  appSecret: string;
  configId: string | null;
  graphVersion?: string;
  baseUrl?: string;
  tokenEncryptionKey: string | null;
  publicBaseUrl?: string | null;
  fetchFn?: FetchLike;
}

export interface EmbeddedSignupInput {
  code: string;
  wabaId?: string;
  phoneNumberId?: string;
  /** 6-digit two-step PIN for number registration (client chooses; never stored). */
  pin?: string;
}

export class OnboardingService {
  store: Store;
  contacts: ContactsService;
  opts: OnboardingOptions;
  private fetchFn: FetchLike;

  constructor(store: Store, contacts: ContactsService, opts: OnboardingOptions) {
    this.store = store; this.contacts = contacts; this.opts = opts;
    this.fetchFn = opts.fetchFn || ((url, init) => fetch(url, { ...(init as RequestInit), signal: AbortSignal.timeout(10_000) }) as unknown as ReturnType<FetchLike>);
  }

  private base() { return (this.opts.baseUrl || 'https://graph.facebook.com').replace(/\/$/, ''); }
  private version() { return this.opts.graphVersion || 'v25.0'; }

  private requireConfig() {
    if (!this.opts.appId) throw new AppError(503, 'onboarding_not_configured', 'META_APP_ID env is required for embedded signup');
    if (!this.opts.tokenEncryptionKey) throw new AppError(503, 'onboarding_not_configured', 'TOKEN_ENCRYPTION_KEY env is required to store the onboarded token');
  }

  /** Config the browser needs to launch FB embedded signup (no secrets). */
  signupConfig() {
    return {
      appId: this.opts.appId,
      configId: this.opts.configId,
      graphVersion: this.version(),
      configured: Boolean(this.opts.appId && this.opts.configId),
      webhookUrl: this.opts.publicBaseUrl ? `${this.opts.publicBaseUrl.replace(/\/$/, '')}/webhook` : null,
    };
  }

  status(tenantId: string, projectId: string) {
    const p = this.contacts.getProject(tenantId, projectId);
    return {
      projectId: p.id,
      onboardingStatus: p.onboardingStatus || 'not_started',
      wabaId: p.wabaId, phoneNumberId: p.phoneNumberId,
      displayName: p.displayName, displayPhone: p.displayPhone,
      quality: p.quality, messagingLimit: p.messagingLimit, kycStatus: p.kycStatus,
      catalogId: p.catalogId || null,
      metaConnected: Boolean(p.metaTokenEncrypted),
      onboardedAt: p.onboardedAt || null,
      nextStep: this.nextStep(p),
      completeness: this.completeness(tenantId, projectId),
    };
  }

  /**
   * Wave2 onboarding completeness: Meta connection is only one step.
   * A project is usable when settings, an approved template, contacts
   * and wallet are also ready. Read-only; creates nothing.
   */
  completeness(tenantId: string, projectId: string) {
    const p = this.contacts.getProject(tenantId, projectId);
    const settings = [...this.store.projectSettings.values()]
      .find((x) => x.projectId === p.id && x.tenantId === tenantId);
    const templates = [...this.store.templates.values()]
      .filter((t) => t.tenantId === tenantId && t.projectId === p.id);
    const approved = templates.filter((t) => t.status === 'approved').length;
    const contacts = [...this.store.contacts.values()]
      .filter((c) => c.tenantId === tenantId && c.projectId === p.id).length;
    const balancePaise = this.store.walletBalances.get(p.id) ?? 0;
    const users = [...this.store.users.values()].filter((u) => u.tenantId === tenantId).length;
    const pendingInvites = [...this.store.userInvites.values()]
      .filter((i) => i.tenantId === tenantId && i.status === 'pending').length;
    const outbound = [...this.store.messages.values()]
      .some((m) => m.tenantId === tenantId && m.projectId === p.id && m.direction === 'out');
    const metaDone = Boolean(p.metaTokenEncrypted && p.phoneNumberId && p.wabaId);
    const steps = [
      { key: 'project_created', label: 'Project created', done: true, required: true,
        detail: p.name, nextAction: null as string | null },
      { key: 'business_settings', label: 'Business settings (services + location)',
        done: Boolean(settings && settings.services.length > 0 && settings.location.trim()),
        required: true,
        detail: settings ? `${settings.services.length} service(s), location ${settings.location.trim() ? 'set' : 'missing'}` : 'not configured',
        nextAction: 'Settings: add services with prices and your location/timings.' },
      { key: 'meta_connected', label: 'WhatsApp number connected (Meta)',
        done: metaDone, required: true,
        detail: metaDone ? `${p.displayPhone || p.phoneNumberId} (${p.onboardingStatus || 'connected'})`
          : `status: ${p.onboardingStatus || 'not_started'}`,
        nextAction: 'Settings: Connect WhatsApp (embedded signup).' },
      { key: 'template_approved', label: 'At least one Meta-approved template',
        done: approved > 0, required: true,
        detail: `${approved} approved / ${templates.length} total`,
        nextAction: 'Templates: submit the pack to Meta and wait for approval.' },
      { key: 'contacts_added', label: 'Contacts imported (opted-in)',
        done: contacts > 0, required: true, detail: `${contacts} contact(s)`,
        nextAction: 'Contacts: import opted-in customers (dry-run preview available).' },
      { key: 'wallet_funded', label: 'Wallet funded for Meta charges',
        done: balancePaise > 0, required: true, detail: `balance ${balancePaise} paise`,
        nextAction: 'Billing: top up the wallet (Meta charges are separate).' },
      // Wave4 BUG-QA2: Growth/Premium includes booking — if the toggle is
      // still off (legacy upgrade before auto-enable, or deliberately off)
      // surface it instead of a paid feature silently looking broken.
      // Optional: never blocks readyToSend / percentComplete.
      ...(planAllowsBooking(p.package) ? [{
        key: 'booking_enabled', label: 'Booking switched on (Growth package)',
        done: Boolean(settings?.bookingEnabled), required: false,
        detail: settings?.bookingEnabled
          ? `booking on, reminders ${settings.remindersEnabled ? 'on' : 'off'}, review ${settings.reviewEnabled ? 'on' : 'off'}`
          : 'booking is OFF in Settings — customers cannot book yet',
        nextAction: 'Settings: turn on Booking (and Reminders / Review request) — included in your package.',
      }] : []),
      { key: 'team_invited', label: 'Team invited', done: users > 1 || pendingInvites > 0,
        required: false, detail: `${users} user(s), ${pendingInvites} pending invite(s)`,
        nextAction: 'Settings: invite staff who will answer the inbox.' },
      { key: 'test_message_sent', label: 'Test message sent', done: outbound,
        required: false, detail: outbound ? 'outbound message recorded' : 'none yet',
        nextAction: 'Send a test template to your own number.' },
    ];
    const required = steps.filter((x) => x.required);
    const requiredDone = required.filter((x) => x.done).length;
    const firstMissing = required.find((x) => !x.done);
    return {
      projectId: p.id,
      steps,
      requiredDone,
      requiredTotal: required.length,
      percentComplete: Math.round((requiredDone / required.length) * 100),
      readyToSend: metaDone && approved > 0 && balancePaise > 0,
      nextStep: firstMissing ? firstMissing.nextAction : 'Ready: all required onboarding steps are complete.',
    };
  }

  private nextStep(p: Project): string {
    switch (p.onboardingStatus || 'not_started') {
      case 'complete': return 'Connected. Send a test template message.';
      case 'failed': return 'Onboarding failed — retry embedded signup.';
      case 'not_started': return 'Launch embedded signup (Connect WhatsApp button).';
      default: return 'Finish onboarding steps (register number / subscribe webhook).';
    }
  }

  private async graph(path: string, method: string, token: string, payload?: unknown): Promise<Record<string, unknown>> {
    let res: { status: number; json: () => Promise<unknown> };
    try {
      res = await this.fetchFn(`${this.base()}/${this.version()}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (e) {
      throw new AppError(502, 'meta_network', e instanceof Error ? e.message : 'Network error calling Meta');
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status < 200 || res.status >= 300) {
      const err = classifyMetaError(res.status, json);
      throw new AppError(err.retryable ? 502 : 422, `meta_${err.kind}`, err.message);
    }
    return json || {};
  }

  /** Step 1: exchange the embedded-signup code for a business access token. */
  async exchangeCode(code: string): Promise<string> {
    this.requireConfig();
    if (typeof code !== 'string' || !code.trim() || code.length > 2048) {
      throw badRequest('Embedded signup code is required');
    }
    // WA-A14: app secret in the POST body, never the URL query (URLs
    // land in proxy/access logs).
    const url = `${this.base()}/${this.version()}/oauth/access_token`;
    let res: { status: number; json: () => Promise<unknown> };
    try {
      res = await this.fetchFn(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: this.opts.appId, client_secret: this.opts.appSecret, code: code.trim(),
        }),
      });
    } catch (e) {
      throw new AppError(502, 'meta_network', e instanceof Error ? e.message : 'Network error calling Meta');
    }
    const json = (await res.json().catch(() => null)) as { access_token?: string } | null;
    if (res.status < 200 || res.status >= 300 || !json?.access_token) {
      const err = classifyMetaError(res.status, json);
      throw new AppError(422, `meta_${err.kind}`, `Code exchange failed: ${err.message}`);
    }
    return json.access_token;
  }

  private tokenFor(project: Project): string {
    if (!project.metaTokenEncrypted || !isEncryptedSecret(project.metaTokenEncrypted)) {
      throw badRequest('Project has no onboarded Meta token yet — run embedded signup first');
    }
    if (!this.opts.tokenEncryptionKey) throw new AppError(503, 'onboarding_not_configured', 'TOKEN_ENCRYPTION_KEY is not set');
    return decryptSecret(project.metaTokenEncrypted, this.opts.tokenEncryptionKey);
  }

  /**
   * Full onboarding: code exchange -> WABA/number fetch -> register ->
   * webhook subscribe -> encrypted token stored, status complete.
   * Partial progress is saved on the project so a retry resumes sensibly.
   */
  async completeEmbeddedSignup(tenantId: string, projectId: string, input: EmbeddedSignupInput, actor: string) {
    this.requireConfig();
    const project = this.contacts.getProject(tenantId, projectId);
    // Wave2 validate-before-mutate: format + cross-tenant uniqueness of
    // supplied ids are checked BEFORE the code exchange and before any
    // project field is written, so a rejected claim leaves no residue
    // (and cannot poison Postgres persists with a duplicate unique id).
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.code !== 'string') throw badRequest('code must be a string');
    if (input.pin !== undefined && input.pin !== null && typeof input.pin !== 'string') {
      throw badRequest('pin must be a string');
    }
    const suppliedWabaId = validateMetaId(input.wabaId, 'wabaId');
    const suppliedPhoneNumberId = validateMetaId(input.phoneNumberId, 'phoneNumberId');
    assertMetaIdsAvailable(this.store, project.id, {
      wabaId: suppliedWabaId, phoneNumberId: suppliedPhoneNumberId,
    });
    // WA-A14: PIN format validated BEFORE code exchange / any mutation,
    // so a bad PIN never burns the one-time signup code or half-connects.
    if (input.pin !== undefined && input.pin !== null
      && (typeof input.pin !== 'string' || !/^\d{6}$/.test(input.pin))) {
      throw badRequest('PIN must be exactly 6 digits (client chooses it; it is never stored)');
    }
    const wabaId = suppliedWabaId || project.wabaId;
    if (!wabaId) {
      throw badRequest('wabaId is required (from embedded signup sessionInfo)');
    }
    try {
      const token = await this.exchangeCode(input.code);
      const waba = await this.graph(`/${encodeURIComponent(wabaId)}?fields=id,name,currency,timezone_id`, 'GET', token);
      const numbers = await this.graph(
        `/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,messaging_limit_tier,status`,
        'GET', token) as { data?: Array<Record<string, unknown>> };
      if (waba.id !== undefined && String(waba.id) !== wabaId) {
        throw new AppError(422, 'meta_waba_mismatch',
          'Meta returned a different WABA than the one from embedded signup; nothing was connected');
      }
      const list = Array.isArray(numbers.data) ? numbers.data : [];
      const wantedPhoneId = suppliedPhoneNumberId || project.phoneNumberId;
      // Exact phone match only — NEVER silently take list[0]. Connecting
      // the wrong number on a multi-number WABA routes another line's
      // customers into this project. No wanted id + several numbers =
      // ask the client to pick; exactly one number is unambiguous.
      let chosen: Record<string, unknown> | undefined;
      if (wantedPhoneId) {
        chosen = list.find((n) => String(n.id) === wantedPhoneId);
        if (!chosen) {
          throw badRequest('phoneNumberId from embedded signup was not found on this WABA — '
            + 're-run Connect WhatsApp and pick the number again; nothing was connected');
        }
      } else if (list.length === 1) {
        chosen = list[0];
      } else if (list.length > 1) {
        throw badRequest('This WABA has multiple phone numbers — phoneNumberId (from embedded '
          + 'signup sessionInfo) is required to choose which one to connect');
      }
      if (!chosen) throw badRequest('No phone number found on this WABA — add a number in Meta Business settings first');
      const chosenPhoneId = validateMetaId(String(chosen.id), 'phoneNumberId');
      if (!chosenPhoneId) throw badRequest('Meta returned an invalid phone number id');
      // WA-A14 claim race: re-check immediately before mutation — a
      // concurrent onboarding may have claimed these ids while the
      // Graph calls above were in flight. Loser gets a clean 409.
      assertMetaIdsAvailable(this.store, project.id, {
        wabaId, phoneNumberId: chosenPhoneId,
      });
      // All validation passed: now mutate.
      project.metaTokenEncrypted = encryptSecret(token, this.opts.tokenEncryptionKey!);
      project.wabaId = wabaId;
      project.phoneNumberId = chosenPhoneId;
      if (typeof waba.name === 'string' && !project.displayName) project.displayName = waba.name;
      project.displayPhone = (chosen.display_phone_number as string) || project.displayPhone;
      project.displayName = (chosen.verified_name as string) || project.displayName;
      project.quality = String(chosen.quality_rating || 'unknown').toLowerCase();
      project.messagingLimit = parseMessagingLimit(chosen.messaging_limit_tier);
      project.onboardingStatus = 'waba_linked';

      if (String(chosen.status || '').toUpperCase() !== 'CONNECTED') {
        await this.registerNumberWithToken(project, token, input.pin);
      }
      project.onboardingStatus = 'number_registered';

      await this.graph(`/${encodeURIComponent(wabaId)}/subscribed_apps`, 'POST', token, {});
      project.onboardingStatus = 'webhook_subscribed';
      project.onboardingStatus = 'complete';
      project.onboardedAt = this.store.now();
      this.store.auditLog(tenantId, actor, 'project.onboarded', `${project.id} waba=${project.wabaId} phone=${project.phoneNumberId}`);
      return this.status(tenantId, projectId);
    } catch (e) {
      // Client validation errors (400: wrong/absent phone choice, bad PIN
      // shape) leave the project untouched — not 'failed', nothing was
      // connected. Genuine Meta/exchange failures still mark 'failed'.
      const isValidation = e instanceof AppError && e.status === 400;
      if (!isValidation && project.onboardingStatus !== 'complete' && !project.metaTokenEncrypted) {
        project.onboardingStatus = 'failed';
      }
      this.store.auditLog(tenantId, actor, 'project.onboarding_failed', e instanceof Error ? e.message : 'unknown');
      throw e;
    }
  }

  private async registerNumberWithToken(project: Project, token: string, pin?: string) {
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
      throw badRequest('A 6-digit PIN is required to register this number for Cloud API (client chooses it; it is never stored)');
    }
    await this.graph(`/${encodeURIComponent(project.phoneNumberId!)}/register`, 'POST', token, {
      messaging_product: 'whatsapp', pin,
    });
  }

  /** Register (or re-register) the project number using its stored token. */
  async registerNumber(tenantId: string, projectId: string, pin: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (!project.phoneNumberId) throw badRequest('Project has no phoneNumberId yet');
    await this.registerNumberWithToken(project, this.tokenFor(project), pin);
    if (project.onboardingStatus !== 'complete') project.onboardingStatus = 'number_registered';
    return this.status(tenantId, projectId);
  }

  /** (Re)subscribe our app to WABA webhooks using the stored token. */
  async subscribeWebhook(tenantId: string, projectId: string) {
    const project = this.contacts.getProject(tenantId, projectId);
    if (!project.wabaId) throw badRequest('Project has no wabaId yet');
    await this.graph(`/${encodeURIComponent(project.wabaId!)}/subscribed_apps`, 'POST', this.tokenFor(project), {});
    if (project.onboardingStatus !== 'complete') project.onboardingStatus = 'webhook_subscribed';
    return this.status(tenantId, projectId);
  }
}

export function parseMessagingLimit(tier: unknown): number {
  const t = String(tier || '').toUpperCase();
  if (t.includes('UNLIMITED')) return 100_000;
  const k = t.match(/(\d+)K/);
  if (k) return Number(k[1]) * 1000;
  const m = t.match(/(\d[\d_]*)/);
  if (m) return Number(m[1].replace(/_/g, '')) || 250;
  return 250;
}
