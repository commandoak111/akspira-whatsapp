// API client with real session handling: access token + rotating refresh
// token, one automatic refresh-and-retry on 401, logout revocation.
// API base: VITE_API_BASE at build time; localhost dev defaults to the local
// API; any other host defaults to same-origin (never hard-coded localhost).
import {
  WAKE_ATTEMPT_TIMEOUT_MS, WAKE_PING_TIMEOUT_MS, WAKE_SLOW_MS,
  createInFlightDeduper, friendlyNetworkMessage, isIdempotentMethod,
  shouldWakeRetry, wakeBackoffMs,
} from './wake-retry';

const API_BASE = (import.meta.env.VITE_API_BASE as string)
  || (['localhost', '127.0.0.1'].includes(window.location.hostname) ? 'http://localhost:4174' : '');

/**
 * Render cold-start visibility: fired when any request runs longer than
 * WAKE_SLOW_MS (probable sleeping free instance) and again when the last
 * slow request settles. The shell renders a "waking server" banner from
 * this; detail.phase is 'waking' | 'awake' | 'failed'.
 */
export const WAKING_EVENT = 'akspira:server-waking';
export interface WakingDetail { phase: 'waking' | 'awake' | 'failed' }
let slowInFlight = 0;
function emitWaking(phase: WakingDetail['phase']) {
  window.dispatchEvent(new CustomEvent<WakingDetail>(WAKING_EVENT, { detail: { phase } }));
}
/**
 * Watch one logical request: if it is still running after WAKE_SLOW_MS,
 * count it as slow (banner on); the returned finisher counts it back
 * down (banner off when none remain). Parallel slow requests share one
 * banner instead of flickering per request.
 */
function watchSlow(): (ok: boolean) => void {
  let counted = false;
  let finished = false;
  const timer = setTimeout(() => {
    if (finished || !navigator.onLine) return;
    counted = true;
    slowInFlight += 1;
    if (slowInFlight === 1) emitWaking('waking');
  }, WAKE_SLOW_MS);
  return (ok: boolean) => {
    finished = true;
    clearTimeout(timer);
    if (!counted) return;
    counted = false;
    slowInFlight = Math.max(0, slowInFlight - 1);
    if (slowInFlight === 0) emitWaking(ok ? 'awake' : 'failed');
  };
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const ACCESS_KEY = 'akspira_token';
const REFRESH_KEY = 'akspira_refresh_token';
const PROJECT_KEY = 'akspira_project_id';

export function getAccessToken() { return localStorage.getItem(ACCESS_KEY); }
export function getProjectId() { return localStorage.getItem(PROJECT_KEY); }
export function setProjectId(id: string | null) {
  if (id) localStorage.setItem(PROJECT_KEY, id); else localStorage.removeItem(PROJECT_KEY);
}

export interface TenantInfo {
  id?: string; name: string; plan: string;
  subscriptionStatus?: string; suspendedReason?: string | null;
}
export interface Session { token: string; refreshToken: string; user?: User; tenant?: TenantInfo }

/** Typed API error: status + machine code (e.g. subscription_suspended). */
export class ApiError extends Error {
  status: number; code: string; requestId: string;
  constructor(message: string, status: number, code = '', requestId = '') {
    // Server errors carry a request id (x-request-id) so a user report
    // can be matched to one log line; show a short ref, never a stack.
    super(status >= 500 && requestId ? `${message} (ref ${requestId.slice(0, 8)})` : message);
    this.name = 'ApiError'; this.status = status; this.code = code; this.requestId = requestId;
  }
}
export const isSuspendedError = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 402 && e.code === 'subscription_suspended';
/** Fired on any 402 subscription_suspended so the shell can banner it. */
export const SUSPENDED_EVENT = 'akspira:subscription-suspended';
export function saveSession(s: Session) {
  localStorage.setItem(ACCESS_KEY, s.token);
  if (s.refreshToken) localStorage.setItem(REFRESH_KEY, s.refreshToken);
}
export function clearSession() {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(PROJECT_KEY);
}

let refreshInFlight: Promise<boolean> | null = null;
async function refreshSession(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const refreshToken = localStorage.getItem(REFRESH_KEY);
    if (!refreshToken) return false;
    // Bounded wait (a sleeping Render instance must not hang the shell
    // forever) but NEVER auto-retry: refresh tokens rotate, and replaying
    // one is treated as reuse/theft by the server.
    const finishWatch = watchSlow();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), WAKE_ATTEMPT_TIMEOUT_MS);
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken }), signal: ctrl.signal,
      });
      if (!res.ok) { clearSession(); finishWatch(false); return false; }
      saveSession(await res.json() as Session);
      finishWatch(true);
      return true;
    } catch { finishWatch(false); return false; }
    finally { clearTimeout(timer); refreshInFlight = null; }
  })();
  return refreshInFlight;
}

type FetchOpts = { method?: string; body?: unknown; idempotencyKey?: string };

async function singleAttempt(path: string, opts: FetchOpts): Promise<Response> {
  const token = getAccessToken();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WAKE_ATTEMPT_TIMEOUT_MS);
  try {
    return await fetch(API_BASE + path, {
      method: opts.method || 'GET',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } finally { clearTimeout(timer); }
}

/**
 * One logical request with Render wake handling (see wake-retry.ts):
 * slow requests surface the waking banner; only idempotent GET/HEAD are
 * retried, bounded, on network/timeout/502/503/504. Mutations get the
 * long wake-tolerant timeout + banner but exactly one attempt.
 */
async function rawFetch(path: string, opts: FetchOpts): Promise<Response> {
  const method = (opts.method || 'GET').toUpperCase();
  if (!navigator.onLine) throw new Error(friendlyNetworkMessage(method, { offline: true }));
  const finishWatch = watchSlow();
  let attemptsMade = 0;
  try {
    for (;;) {
      attemptsMade += 1;
      try {
        const res = await singleAttempt(path, opts);
        if (shouldWakeRetry({ method, attemptsMade, status: res.status, offline: !navigator.onLine })) {
          await res.text().catch(() => undefined); // free the connection
          await sleep(wakeBackoffMs(attemptsMade));
          continue;
        }
        finishWatch(res.ok);
        return res;
      } catch (e) {
        const timedOut = e instanceof DOMException && e.name === 'AbortError';
        if (shouldWakeRetry({ method, attemptsMade, networkError: true, offline: !navigator.onLine })) {
          await sleep(wakeBackoffMs(attemptsMade));
          continue;
        }
        finishWatch(false);
        throw new Error(friendlyNetworkMessage(method, { offline: !navigator.onLine, timedOut }));
      }
    }
  } catch (e) {
    finishWatch(false); // idempotent: finisher counts down at most once
    throw e;
  }
}

let wakePingInFlight: Promise<void> | null = null;
/**
 * Fire-and-forget GET /health so a sleeping Render instance starts
 * waking while the user is still typing their password on the login
 * screen. Deduped, bounded, silent on failure (the real request that
 * follows reports its own error); slow ping shows the waking banner.
 */
export function wakeServer(): void {
  if (wakePingInFlight || !navigator.onLine) return;
  const finishWatch = watchSlow();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WAKE_PING_TIMEOUT_MS);
  wakePingInFlight = fetch(`${API_BASE}/health`, { signal: ctrl.signal })
    .then((res) => { finishWatch(res.ok); })
    .catch(() => { finishWatch(false); })
    .finally(() => { clearTimeout(timer); wakePingInFlight = null; });
}

// Identical concurrent GETs share one network call (shell + page load).
const getDeduper = createInFlightDeduper<unknown>();

export async function api<T>(path: string, opts: FetchOpts = {}): Promise<T> {
  if (isIdempotentMethod(opts.method) && opts.body === undefined) {
    const key = `${getAccessToken() || 'anon'}|${path}`;
    return getDeduper.run(key, () => apiInner<T>(path, opts)) as Promise<T>;
  }
  return apiInner<T>(path, opts);
}

async function apiInner<T>(path: string, opts: FetchOpts): Promise<T> {
  let res = await rawFetch(path, opts);
  if (res.status === 401 && !path.startsWith('/auth/') && await refreshSession()) {
    res = await rawFetch(path, opts); // retry once with the rotated token
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data as { message?: string; error?: string; requestId?: string };
    const err = new ApiError(
      d.message || `Request failed ${res.status}`, res.status, d.error || '',
      d.requestId || res.headers.get('x-request-id') || '');
    // Wave3: suspended tenant — mutations 402, reads/billing stay open.
    // Notify the shell once per failure so it shows the Billing banner
    // wherever the mutation was attempted.
    if (isSuspendedError(err)) {
      window.dispatchEvent(new CustomEvent(SUSPENDED_EVENT, { detail: { message: err.message } }));
    }
    throw err;
  }
  return data as T;
}

export async function logout() {
  const refreshToken = localStorage.getItem(REFRESH_KEY);
  try {
    if (refreshToken) {
      // Short bound: logout must never hang on a sleeping server — the
      // local session is cleared regardless, revocation is best-effort.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8_000);
      try {
        await fetch(`${API_BASE}/auth/logout`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken }), signal: ctrl.signal,
        });
      } finally { clearTimeout(timer); }
    }
  } catch { /* local logout regardless */ }
  clearSession();
}

/** Authenticated report CSV download (IST day buckets by default). */
export async function downloadReportCsv(projectId?: string | null, range?: { from?: string; to?: string }) {
  const q = new URLSearchParams({ timezone: 'Asia/Kolkata' });
  if (projectId) q.set('projectId', projectId);
  if (range?.from) q.set('from', range.from);
  if (range?.to) q.set('to', range.to);
  let res = await rawFetch(`/reports/export.csv?${q.toString()}`, {});
  if (res.status === 401 && await refreshSession()) res = await rawFetch(`/reports/export.csv?${q.toString()}`, {});
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { message?: string };
    throw new ApiError(data.message || `Export failed ${res.status}`, res.status, (data as { error?: string }).error || '', res.headers.get('x-request-id') || '');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'akspira-report.csv'; a.click();
  URL.revokeObjectURL(url);
}

/** Authenticated CSV download (a plain <a href> cannot send the JWT). */
export async function downloadContactsCsv(projectId?: string | null) {
  const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  let res = await rawFetch(`/contacts/export${q}`, {});
  if (res.status === 401 && await refreshSession()) res = await rawFetch(`/contacts/export${q}`, {});
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { message?: string };
    throw new ApiError(data.message || `Export failed ${res.status}`, res.status, (data as { error?: string }).error || '', res.headers.get('x-request-id') || '');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'contacts.csv'; a.click();
  URL.revokeObjectURL(url);
}

export interface User { id: string; tenantId: string; email: string; role: 'owner' | 'admin' | 'agent' }
export interface UserInvite {
  id: string; email: string; role: 'admin' | 'agent';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  invitedBy: string; expiresAt: string; createdAt: string;
}
export interface FailedMessage {
  id: string; projectId: string; conversationId: string; contactId: string;
  type: string; body: string; category: string; status: string; createdAt: string;
  errorCode?: string | null; errorMessage?: string | null;
  retryCount: number; contactName: string | null; contactWaId: string | null;
  retryable: boolean; retryHint: string;
}
export interface Contact { id: string; projectId: string; waId: string; name: string | null; tags: string[]; optedIn: boolean; lastInboundAt: string | null; optInSource?: string | null }
export interface ContactImportReport {
  created: number; wouldCreate?: number; skippedDuplicates: number; skipped?: number;
  errors: Array<{ row: number; value: string; reason: string }>;
  contactIds: string[]; dryRun?: boolean; totalRows?: number;
}
export interface Conversation {
  id: string; projectId: string; contactId: string; status: 'open' | 'closed';
  assignedTo: string | null; lastMessageAt: string | null;
  unreadCount: number; botPaused: boolean; botPausedBy: string | null;
  contactName: string | null; contactWaId: string | null; contactOptedIn: boolean;
  lastInboundAt: string | null; windowOpen: boolean; windowExpiresAt: string | null;
  lastMessagePreview: string | null; lastMessageDirection: 'in' | 'out' | null;
}
export interface Message {
  id: string; direction: 'in' | 'out'; type: string; body: string;
  status: string; createdAt: string; errorMessage?: string | null;
}
export interface Template { id: string; projectId: string; name: string; category: string; body: string; status: string; paramLabels?: string[]; purpose?: string; language?: string; rejectionReason?: string | null }
export interface Campaign {
  id: string; projectId: string; templateId?: string; name: string; status: string;
  recipientCount: number; costPaise: number; audienceTag?: string | null;
  params?: string[]; scheduledAt?: string | null; createdAt?: string;
  // Wave2 live preview fields (owner/admin list only; absent for agents).
  previewRecipientCount?: number; previewCostPaise?: number;
  previewUnitCostPaise?: number | null; previewExcludedOptedOut?: number;
  walletBalancePaise?: number; walletSufficient?: boolean; metaRatesVerified?: boolean;
}
export interface BillingAlert { type: string; severity: 'warning' | 'critical'; message: string; projectId?: string; balancePaise?: number }
export interface Dashboard { projects: number; contacts: number; conversations: number; bookings: number; walletBalancePaise: number | null; queuedJobs: number; unreadConversations: number; billingAlerts?: BillingAlert[]; failedMessages?: number }
export interface BillingOrder {
  id: string; kind: string; plan: string | null; projectId?: string | null; amountPaise: number; status: string;
  invoiceNumber: string; reference: string | null; createdAt: string;
}
export interface BillingView {
  plan: string; subscriptionStatus: string; trialEndsAt: string | null;
  currentPeriodEndsAt: string | null; suspendedReason: string | null;
  catalog: Array<{ plan: string; pricePaise: number; label: string; quotas: Record<string, number | null> }>;
  quotas: Record<string, number | null>; usage: Record<string, number>;
  orders: BillingOrder[]; alerts: BillingAlert[];
  metaRatesPaise: Record<string, number>; metaRatesVerified: boolean; metaRatesWarning?: string;
  metaRatesMilliPaise?: Record<string, number>; metaGstRatePercent?: number;
  metaRatesExcludingGst?: boolean;
  manualPaymentNote: string;
}

export interface Project {
  id: string; name: string; package: string; wabaId: string | null;
  phoneNumberId: string | null; displayPhone: string | null;
  quality: string; messagingLimit: number; kycStatus: string;
  onboardingStatus?: string; catalogId?: string | null; metaConnected: boolean;
}
export interface Product {
  id: string; projectId: string; retailerId: string; name: string; description: string;
  pricePaise: number; currency: string; availability: string; active: boolean;
  imageUrl?: string | null;
  catalogSyncStatus?: string; catalogSyncedAt?: string | null; catalogSyncError?: string | null;
}
/** Wave5 catalogue readiness checklist (GET /projects/:id/catalog/readiness). */
export interface CatalogReadiness {
  projectId: string; catalogId: string | null; metaConnected: boolean;
  total: number; active: number; inStock: number; synced: number;
  ready: boolean;
  issues: Array<{ code: string; severity: 'error' | 'warning'; message: string;
    productId?: string; retailerId?: string }>;
}
/** Wave5 team-shared saved reply (server-side; was localStorage-only). */
export interface SavedReply {
  id: string; projectId: string; label: string; body: string;
  sortOrder: number; createdBy: string; createdAt: string; updatedAt: string;
}
export interface ReportSummary {
  range: { from: string | null; to: string | null; projectId: string | null; timezone: string };
  messages: {
    inbound: number; outbound: number; failed: number;
    byCategory: Record<string, { sent: number; failed: number; expectedSpendPaise: number }>;
    byDay: Record<string, { inbound: number; outbound: number }>;
  };
  wallet: { topUpsPaise: number; debitedPaise: number; refundedPaise: number; actualSpendPaise: number };
  reconciliation: { expectedSpendPaise: number; actualSpendPaise: number; differencePaise: number; reconciled: boolean; note: string };
  bookings: { total: number; confirmed: number; cancelled: number; completed: number };
  contacts: { total: number; optedIn: number; optOutsInRange: number };
}
export interface OnboardingStep {
  key: string; label: string; done: boolean; required: boolean;
  detail: string; nextAction: string | null;
}
export interface OnboardingCompleteness {
  projectId: string; steps: OnboardingStep[];
  requiredDone: number; requiredTotal: number; percentComplete: number;
  readyToSend: boolean; nextStep: string;
}
export interface OnboardingStatus {
  onboardingStatus: string; wabaId: string | null; phoneNumberId: string | null;
  displayPhone: string | null; quality: string; messagingLimit: number;
  metaConnected: boolean; nextStep: string;
  completeness?: OnboardingCompleteness;
}

export interface SignupConfig {
  appId: string | null; configId: string | null; graphVersion: string;
  configured: boolean; webhookUrl: string | null;
}
export interface CatalogSyncReport {
  projectId: string; catalogId: string | null; total: number;
  byStatus: Record<string, number>; lastSyncedAt: string | null;
  products: Array<{ id: string; retailerId: string; name: string; active: boolean;
    catalogSyncStatus: string; catalogSyncedAt: string | null; catalogSyncError: string | null }>;
}
export interface AuditEntry { id: string; actor: string; action: string; detail: string; createdAt: string }
export interface AuditFacets { actors: string[]; actions: string[] }

/** Slice 2: per-project business settings + bookings + campaign preview. */
export interface BusinessService { name: string; pricePaise: number; durationMinutes?: number }
export interface DayHours { day: number; open: string; close: string; closed?: boolean }
export interface ProjectSettings {
  id: string; projectId: string; businessName: string; greeting: string;
  services: BusinessService[]; location: string; timingsText: string;
  hours: DayHours[]; timezone: string;
  bookingEnabled: boolean; remindersEnabled: boolean; reviewEnabled: boolean;
  slotDurationMinutes: number; slotCapacity: number;
  humanHelpKeyword: string; language: 'en' | 'ta' | 'tanglish';
  reviewLink: string | null; package: string; planAllowsBooking: boolean; bookingNeedsEnable?: boolean;
}
export interface Booking {
  id: string; projectId: string; contactId: string; customerName: string;
  serviceName?: string; treatment: string; appointmentAt: string; endsAt?: string;
  status: 'confirmed' | 'cancelled' | 'completed'; createdAt: string;
}
export interface CampaignPreview {
  campaignId: string;
  template: { name: string; category: string; status: string; body: string; paramLabels: string[] };
  totalContacts: number; recipientCount: number; excludedOptedOut: number;
  unitCostPaise: number; totalCostPaise: number; walletBalancePaise: number;
  walletSufficient: boolean; shortfallPaise: number;
  templateApproved: boolean; canSend: boolean;
  audienceTag?: string | null; metaRatesVerified?: boolean;
  gstPaise?: number; totalWithGstPaise?: number; estimateNote?: string;
  // Wave2 rate truth: milli-paise exact rate, GST extra (not in wallet debit).
  unitCostMilliPaise?: number; totalCostMilliPaise?: number;
  gstRatePercent?: number; ratesExcludingGst?: boolean;
  totalCostWithGstPaise?: number; metaRatesWarning?: string;
  alreadyQueuedCount?: number;
  sample: Array<{ contactId: string; name: string | null; waId: string; params: string[]; renderedBody: string }>;
}

export interface WalletLedgerEntry {
  id: string; projectId: string; amountPaise: number; category: string;
  reason: string; balanceAfterPaise: number; createdAt: string; referenceId?: string | null;
}
export interface ServiceAllowance {
  freePerMonth: number; usedThisMonth: number; remainingFree: number;
  month: string; timezone: string; nextServiceCostPaise: number;
}
export interface WalletView {
  projectId: string; balancePaise: number; ledger: WalletLedgerEntry[];
  alerts?: BillingAlert[]; metaRatesPaise: Record<string, number>; metaRatesVerified: boolean;
  metaRatesMilliPaise?: Record<string, number>; metaGstRatePercent?: number;
  metaRatesExcludingGst?: boolean; serviceAllowance?: ServiceAllowance;
}
