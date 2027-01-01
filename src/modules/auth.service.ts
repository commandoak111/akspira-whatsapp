import { createHash, randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Store } from '../store/store.ts';
import type { Role, Tenant, User, UserInvite } from '../store/types.ts';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../core/errors.ts';
import { hashPassword, verifyPassword } from '../core/password.ts';
import { signJwt, type JwtPayload } from '../core/jwt.ts';
import { inviteEmail, passwordResetEmail, type EmailProvider } from './email.service.ts';
import { logger } from '../core/logger.ts';

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1h; refresh rotates
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Lost-response grace: a rotated token replayed within this window while
 * its successor was never used (client timed out during Render wake after
 * the server rotated) gets a fresh pair instead of family revocation. */
// WA-A10: 60s, once per family link (was 15 min replayable).
export const REFRESH_REUSE_GRACE_MS = 60 * 1000;
export const CLAIM_MAX_FAILURES = 5;
export const CLAIM_LOCK_MS = 15 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;
/** Per-IP credential-stuffing ceiling across accounts (same window). */
export const LOGIN_IP_MAX_FAILURES = 30;
export const PASSWORD_MAX_LENGTH = 256;
export const RESET_MAX_REQUESTS_PER_HOUR = 5;
const MAX_TRACKED_KEYS = 10_000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const opaqueToken = () => randomBytes(32).toString('base64url');

export interface AuthOptions {
  devMode?: boolean;
  nowFn?: () => number;
  /** Stage 4: reset-link delivery. Console/none by default; real provider later. */
  emailProvider?: EmailProvider;
  publicBaseUrl?: string | null;
  trialDays?: number;
  /** Throws when users + pending invites would exceed the plan quota. */
  assertInviteQuota?: (tenantId: string) => void;
  /** Throws when accepting an invite would exceed the plan quota
   *  (users + pending invites INCLUDING the one being accepted > limit). */
  assertInviteAcceptQuota?: (tenantId: string) => void;
  /**
   * Wave2 (BUG-3): emails that get platform-admin rights. Public
   * registration / invite / direct-create with one of these emails is
   * BLOCKED, so "whoever registers the listed email first" can never
   * become platform admin. The real owner account must be seeded
   * out-of-band (seed/internal register with allowPlatformAdminEmail),
   * after which login works normally. If the owner email was never
   * seeded, nobody can claim it via the API — deliberate fail-closed.
   */
  platformAdminEmails?: string[];
  /** Env one-time claim code: register() with a platform-admin email is
   *  allowed only when input.claimCode matches (constant-time). Unset =
   *  admin emails stay unregistrable (fail-closed). Remove the env var
   *  after the owner account exists. */
  platformOwnerClaimCode?: string | null;
  /** WA-A11 claim-code expiry (epoch ms); null = no expiry (boot warning). */
  platformOwnerClaimExpiresAt?: number | null;
}

/**
 * Auth: short-lived JWT access token + rotating opaque refresh tokens.
 * Refresh tokens are stored hashed, grouped in families; presenting an
 * already-rotated/revoked token = reuse => whole family revoked.
 * Password reset: hashed, 1h, single-use; token returned only in devMode
 * (no email sender yet — Stage 3 wires email/WhatsApp delivery).
 * Login rate limit: 5 failures / 15 min per email.
 */
export class AuthService {
  store: Store;
  jwtSecret: string;
  devMode: boolean;
  nowFn: () => number;
  emailProvider?: EmailProvider;
  publicBaseUrl: string | null;
  trialDays: number;
  assertInviteQuota?: (tenantId: string) => void;
  assertInviteAcceptQuota?: (tenantId: string) => void;
  platformAdminEmails: string[];
  platformOwnerClaimCode: string | null;
  platformOwnerClaimExpiresAt: number | null;
  private claimFailures = { count: 0, lockedUntil: 0 };
  private graceReissuedFor = new Set<string>();
  private loginFailures = new Map<string, { count: number; lockedUntil: number }>();
  private resetRequests = new Map<string, number[]>();
  private dummyHash: string | null = null;
  constructor(store: Store, jwtSecret: string, opts: AuthOptions = {}) {
    this.store = store; this.jwtSecret = jwtSecret;
    this.devMode = Boolean(opts.devMode);
    this.nowFn = opts.nowFn || (() => Date.now());
    this.emailProvider = opts.emailProvider;
    this.publicBaseUrl = opts.publicBaseUrl ?? null;
    this.trialDays = opts.trialDays ?? 14;
    this.assertInviteQuota = opts.assertInviteQuota;
    this.assertInviteAcceptQuota = opts.assertInviteAcceptQuota;
    this.platformAdminEmails = (opts.platformAdminEmails || []).map((e) => e.trim().toLowerCase()).filter(Boolean);
    this.platformOwnerClaimCode = opts.platformOwnerClaimCode?.trim() || null;
    this.platformOwnerClaimExpiresAt = opts.platformOwnerClaimExpiresAt ?? null;
    if (this.platformOwnerClaimCode && !this.platformOwnerClaimExpiresAt) {
      logger.warn('auth.claim_code_no_expiry', {
        hint: 'Set PLATFORM_OWNER_CLAIM_EXPIRES_AT and remove PLATFORM_OWNER_CLAIM_CODE after the owner account exists',
      });
    }
  }

  isPlatformAdminEmail(email: string): boolean {
    return this.platformAdminEmails.includes((email || '').trim().toLowerCase());
  }

  /**
   * Platform root identity: a PLATFORM_ADMIN_EMAILS email AND the owner
   * role of its own workspace. Email alone is not enough — a listed
   * email that somehow exists as an admin/agent teammate (legacy row,
   * direct DB edit) must never gain platform powers, and the flag is
   * recomputed from the store row on every request (never baked into
   * the JWT), so removing the email from PLATFORM_ADMIN_EMAILS or
   * demoting the role revokes root access immediately.
   */
  isPlatformRoot(user: Pick<User, 'email' | 'role'> | null | undefined): boolean {
    return Boolean(user) && user!.role === 'owner' && this.isPlatformAdminEmail(user!.email);
  }

  /** Root-only guard for /platform/* (and platform billing actions). */
  requirePlatformRoot(user: Pick<User, 'email' | 'role'> | null | undefined): void {
    if (!this.isPlatformRoot(user)) {
      throw new AppError(403, 'platform_root_required',
        'Only the Akspira platform root account can access this');
    }
  }

  /** True while PLATFORM_OWNER_CLAIM_CODE is still set (value never exposed). */
  get claimCodeConfigured(): boolean {
    return Boolean(this.platformOwnerClaimCode);
  }

  /** Client-facing user shape with the server-computed root flag. */
  publicUser(u: User) {
    return publicUser(u, this.isPlatformRoot(u));
  }

  /** Block creating an account for a platform-admin email via any API path. */
  assertNotPlatformAdminEmail(email: string): void {
    if (this.isPlatformAdminEmail(email)) {
      throw new AppError(403, 'platform_admin_reserved',
        'This email is reserved for the Akspira platform owner. Enter the owner claim code to register it, or use a different email.');
    }
  }

  /** WA-A11: claim code is single-use (durable via root-claim audit row),
   *  expires when configured, and locks out after repeated failures. */
  private claimAlreadyUsed(): boolean {
    return this.store.audit.some((a) => a.action === 'platform.root_claimed');
  }
  private claimCodeOk(code: unknown): boolean {
    if (!this.platformOwnerClaimCode || typeof code !== 'string' || !code) return false;
    if (this.claimAlreadyUsed()) return false;
    if (this.platformOwnerClaimExpiresAt !== null
      && this.nowFn() > this.platformOwnerClaimExpiresAt) return false;
    if (this.claimFailures.lockedUntil > this.nowFn()) return false;
    const a = Buffer.from(code.trim());
    const b = Buffer.from(this.platformOwnerClaimCode);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  private noteClaimFailure(): void {
    this.claimFailures.count += 1;
    if (this.claimFailures.count >= CLAIM_MAX_FAILURES) {
      this.claimFailures.lockedUntil = this.nowFn() + CLAIM_LOCK_MS;
      this.claimFailures.count = 0;
    }
  }

  private pruneMap<K, V>(map: Map<K, V>): void {
    // Bound memory: evict oldest entries beyond the cap (insertion order).
    while (map.size > MAX_TRACKED_KEYS) {
      const first = map.keys().next().value as K;
      map.delete(first);
    }
  }

  register(input: { tenantName: string; email: string; password: string; plan?: string; claimCode?: string; ownerClaimCode?: string },
    opts: { allowPlatformAdminEmail?: boolean } = {}) {
    if (typeof input?.tenantName !== 'string' || typeof input?.email !== 'string'
      || typeof input?.password !== 'string') {
      throw badRequest('Enter your business name, email and password.');
    }
    const email = input.email.trim().toLowerCase();
    if (!input.tenantName.trim()) throw badRequest('Enter your business name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Enter a valid email address.');
    if (input.password.length < 8) throw badRequest('Password must be at least 8 characters');
    if (input.password.length > PASSWORD_MAX_LENGTH) throw badRequest(`Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
    const rootEmail = this.isPlatformAdminEmail(email);
    const suppliedClaim = input.claimCode ?? input.ownerClaimCode;
    // Duplicate-email conflict first ONLY when a claim code was supplied
    // (second claim attempt after success = 409, WA-A11 single-use);
    // without a claim, a reserved root email stays a plain 403.
    if ((typeof suppliedClaim === 'string' && suppliedClaim || !rootEmail)
      && [...this.store.users.values()].some((u) => u.email === email)) {
      throw conflict('This email is already registered. Log in, or use Forgot password.');
    }
    const claimOk = rootEmail && this.claimCodeOk(suppliedClaim);
    if (!opts.allowPlatformAdminEmail && rootEmail && !claimOk) {
      if (typeof suppliedClaim === 'string' && suppliedClaim) {
        if (this.claimFailures.lockedUntil > this.nowFn()) {
          throw new AppError(429, 'claim_rate_limited',
            'Too many failed owner claim attempts. Try again later.');
        }
        this.noteClaimFailure();
      }
      this.assertNotPlatformAdminEmail(email);
    }
    // Slice 3: plan is server-controlled. Registration ALWAYS lands on the
    // Starter trial; a client-supplied plan is ignored (no self-upgrade).
    void input.plan;
    const tenant: Tenant = {
      id: this.store.id(), name: input.tenantName.trim(), plan: 'starter',
      createdAt: this.store.now(), subscriptionStatus: 'trial',
      trialEndsAt: new Date(this.nowFn() + this.trialDays * 24 * 60 * 60 * 1000).toISOString(),
      currentPeriodEndsAt: null, planAssignedBy: 'system:register', planAssignedAt: this.store.now(),
      suspendedReason: null,
    };
    const user: User = {
      id: this.store.id(), tenantId: tenant.id, email,
      passwordHash: hashPassword(input.password), role: 'owner', createdAt: this.store.now(),
    };
    this.store.tenants.set(tenant.id, tenant);
    this.store.users.set(user.id, user);
    this.store.auditLog(tenant.id, email, 'tenant.registered', tenant.name);
    if (this.isPlatformRoot(user)) {
      // Audit the root claim/creation; the claim code itself is never logged.
      this.store.auditLog(tenant.id, email,
        claimOk && !opts.allowPlatformAdminEmail ? 'platform.root_claimed' : 'platform.root_registered',
        claimOk ? 'claim_code' : 'internal');
    }
    return { tenant, user: this.publicUser(user), ...this.publicSession(this.issueTokens(user)) };
  }

  login(emailRaw: string, password: string, ip = 'unknown') {
    if (typeof emailRaw !== 'string' || typeof password !== 'string') {
      throw badRequest('email and password must be strings');
    }
    if (password.length > PASSWORD_MAX_LENGTH) throw badRequest(`Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
    const email = emailRaw.trim().toLowerCase();
    const now = this.nowFn();
    // Wave2: three buckets — per-email (victim lockout trade-off kept from
    // before), per-IP+email, and per-IP across accounts (credential
    // stuffing). IP comes from the socket, or X-Forwarded-For only when
    // TRUST_PROXY=true (see app.ts).
    const buckets = [
      { key: `email:${email}`, max: LOGIN_MAX_FAILURES },
      { key: `ip-email:${ip}|${email}`, max: LOGIN_MAX_FAILURES },
      { key: `ip:${ip}`, max: LOGIN_IP_MAX_FAILURES },
    ];
    for (const b of buckets) {
      const fail = this.loginFailures.get(b.key);
      if (fail && fail.lockedUntil > now) {
        throw new AppError(429, 'login_rate_limited',
          `Too many failed logins. Try again in ${Math.max(1, Math.ceil((fail.lockedUntil - now) / 60000))} minutes.`);
      }
    }
    const user = [...this.store.users.values()].find((u) => u.email === email);
    // Dummy verify for unknown emails so response timing does not
    // enumerate registered accounts (scrypt dominates).
    if (!this.dummyHash) this.dummyHash = hashPassword('dummy-password-for-timing');
    const passwordOk = user
      ? verifyPassword(password || '', user.passwordHash)
      : (verifyPassword(password || '', this.dummyHash), false);
    if (!user || !passwordOk) {
      for (const b of buckets) {
        const prev = this.loginFailures.get(b.key);
        const rec = prev && prev.lockedUntil <= now && prev.count < b.max
          ? prev : { count: 0, lockedUntil: 0 };
        rec.count += 1;
        if (rec.count >= b.max) rec.lockedUntil = now + LOGIN_LOCK_MS;
        this.loginFailures.set(b.key, rec);
      }
      this.pruneMap(this.loginFailures);
      // Bounded by the login lockout above (max failures per window),
      // so a credential-stuffing run cannot flood the audit log.
      if (user && this.isPlatformRoot(user)) {
        this.store.auditLog(user.tenantId, email, 'platform.root_login_failed', `ip:${ip}`);
      }
      throw unauthorized('Invalid email or password');
    }
    for (const b of buckets) this.loginFailures.delete(b.key);
    if (this.isPlatformRoot(user)) {
      this.store.auditLog(user.tenantId, email, 'platform.root_login', `ip:${ip}`);
    }
    return { user: this.publicUser(user), ...this.publicSession(this.issueTokens(user)) };
  }

  tokenFor(user: User): string {
    return signJwt({
      sub: user.id, tenantId: user.tenantId, role: user.role, email: user.email,
      tv: user.tokenVersion ?? 0,
    }, this.jwtSecret, ACCESS_TOKEN_TTL_SECONDS);
  }

  /** Revoke every live access token for a user (reset/logout). */
  private bumpTokenVersion(user: User): void {
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
  }

  private issueTokens(user: User, familyId: string = randomUUID()) {
    const refreshToken = opaqueToken();
    const record = {
      id: this.store.id(), userId: user.id, tenantId: user.tenantId, familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(this.nowFn() + REFRESH_TOKEN_TTL_MS).toISOString(),
      revokedAt: null, replacedById: null, createdAt: this.store.now(),
    };
    this.store.refreshTokens.set(record.tokenHash, record);
    // expiresIn (seconds) lets the client schedule a proactive refresh
    // 5 min before expiry without guessing the access TTL.
    return {
      token: this.tokenFor(user), refreshToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS, refreshRecordId: record.id,
    };
  }

  /** Client-facing session shape; refreshRecordId never leaves the server. */
  private publicSession(issued: ReturnType<AuthService['issueTokens']>) {
    return { token: issued.token, refreshToken: issued.refreshToken, expiresIn: issued.expiresIn };
  }

  /** Rotate: old token revoked, new pair issued in same family. Reuse revokes family. */
  refresh(refreshTokenRaw: string) {
    if (typeof refreshTokenRaw !== 'string' || !refreshTokenRaw) throw badRequest('refreshToken must be a string');
    const record = this.store.refreshTokens.get(hashToken(refreshTokenRaw));
    if (!record) throw unauthorized('Invalid refresh token');
    if (record.revokedAt) {
      const successor = record.replacedById
        ? [...this.store.refreshTokens.values()].find((r) => r.id === record.replacedById) : undefined;
      const withinGrace = this.nowFn() - new Date(record.revokedAt).getTime() <= REFRESH_REUSE_GRACE_MS;
      if (successor && !successor.revokedAt && withinGrace
        && !this.graceReissuedFor.has(record.id)
        && new Date(record.expiresAt).getTime() > this.nowFn()) {
        this.graceReissuedFor.add(record.id); // WA-A10: once per link
        if (this.graceReissuedFor.size > MAX_TRACKED_KEYS) this.graceReissuedFor.clear();
        // Lost refresh response (timeout/wake): successor never reached the
        // client. Revoke it and issue a fresh pair in the same family.
        const user = this.store.users.get(record.userId);
        if (!user) throw unauthorized('User not found');
        successor.revokedAt = new Date(this.nowFn()).toISOString();
        const issued = this.issueTokens(user, record.familyId);
        record.replacedById = issued.refreshRecordId;
        this.store.auditLog(record.tenantId, 'system', 'auth.refresh_grace_reissue', record.userId);
        return { user: this.publicUser(user), ...this.publicSession(issued) };
      }
      // Reuse of a rotated/revoked token: possible theft — kill the family.
      for (const r of this.store.refreshTokens.values()) {
        if (r.familyId === record.familyId && !r.revokedAt) r.revokedAt = new Date(this.nowFn()).toISOString();
      }
      this.store.auditLog(record.tenantId, 'system', 'auth.refresh_reuse_detected', record.userId);
      throw unauthorized('Refresh token reuse detected; session revoked');
    }
    if (new Date(record.expiresAt).getTime() <= this.nowFn()) throw unauthorized('Refresh token expired');
    const user = this.store.users.get(record.userId);
    if (!user) throw unauthorized('User not found');
    record.revokedAt = new Date(this.nowFn()).toISOString();
    const issued = this.issueTokens(user, record.familyId);
    record.replacedById = issued.refreshRecordId;
    return { user: this.publicUser(user), ...this.publicSession(issued) };
  }

  logout(refreshTokenRaw: string) {
    if (refreshTokenRaw !== undefined && typeof refreshTokenRaw !== 'string') throw badRequest('refreshToken must be a string');
    const record = refreshTokenRaw ? this.store.refreshTokens.get(hashToken(refreshTokenRaw)) : undefined;
    if (record) {
      // Global logout for this user: every refresh session dies and the
      // token-version bump kills access tokens already issued (they were
      // previously valid for their full 1h TTL after logout). A logout
      // with no/unknown refresh token identifies nobody, so it stays a
      // no-op ok (never an oracle for token validity).
      for (const r of this.store.refreshTokens.values()) {
        if (r.userId === record.userId && !r.revokedAt) r.revokedAt = this.store.now();
      }
      const user = this.store.users.get(record.userId);
      if (user) {
        this.bumpTokenVersion(user);
        this.store.auditLog(record.tenantId, user.email, 'auth.logout', '');
      }
    }
    return { ok: true };
  }

  get emailConfigured(): boolean { return Boolean(this.emailProvider) && !['console', 'none'].includes(this.emailProvider!.name); }

  /** Always returns ok (no account enumeration). Token only exposed in devMode. */
  requestPasswordReset(emailRaw: string, ip = 'unknown') {
    if (typeof emailRaw !== 'string') throw badRequest('email must be a string');
    const email = emailRaw.trim().toLowerCase();
    // Enumeration-safe rate cap: beyond the cap we still return ok but
    // mint/send nothing (email-bombing + token-farming guard).
    const now = this.nowFn();
    const key = `${ip}|${email}`;
    const recent = (this.resetRequests.get(key) || []).filter((t) => now - t < 60 * 60 * 1000);
    recent.push(now);
    this.resetRequests.set(key, recent);
    this.pruneMap(this.resetRequests);
    if (recent.length > RESET_MAX_REQUESTS_PER_HOUR) {
      return { ok: true, emailConfigured: this.emailConfigured, ...(this.devMode ? { resetToken: null } : {}) };
    }
    const user = [...this.store.users.values()].find((u) => u.email === email);
    if (!user) return { ok: true, emailConfigured: this.emailConfigured, ...(this.devMode ? { resetToken: null } : {}) };
    // Wave2: a new reset request invalidates every earlier live token, so
    // only the latest emailed link can ever be used.
    for (const r of this.store.passwordResets.values()) {
      if (r.userId === user.id && !r.usedAt) r.usedAt = this.store.now();
    }
    const token = opaqueToken();
    const record = {
      id: this.store.id(), userId: user.id, tokenHash: hashToken(token),
      expiresAt: new Date(this.nowFn() + PASSWORD_RESET_TTL_MS).toISOString(),
      usedAt: null, createdAt: this.store.now(),
    };
    this.store.passwordResets.set(record.tokenHash, record);
    this.store.auditLog(user.tenantId, email, 'auth.password_reset_requested', '');
    // Stage 4: deliver via email provider abstraction (console/none until a
    // real sender is approved). Fire-and-forget: response stays enumeration-safe.
    if (this.emailProvider) {
      const base = (this.publicBaseUrl || 'http://localhost:4174').replace(/\/$/, '');
      const resetUrl = `${base}/#/reset?token=${encodeURIComponent(token)}`;
      void this.emailProvider.send(passwordResetEmail(email, resetUrl)).catch(() => {
        this.store.auditLog(user.tenantId, 'system', 'auth.password_reset_email_failed', email);
      });
    }
    return { ok: true, emailConfigured: this.emailConfigured, ...(this.devMode ? { resetToken: token } : {}) };
  }

  resetPassword(tokenRaw: string, newPassword: string) {
    if (typeof tokenRaw !== 'string' || typeof newPassword !== 'string') throw badRequest('token and newPassword must be strings');
    if (newPassword.length < 8) throw badRequest('Password must be at least 8 characters');
    if (newPassword.length > PASSWORD_MAX_LENGTH) throw badRequest(`Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
    const record = tokenRaw ? this.store.passwordResets.get(hashToken(tokenRaw)) : undefined;
    if (!record || record.usedAt) throw unauthorized('Invalid or already-used reset token');
    if (new Date(record.expiresAt).getTime() <= this.nowFn()) throw unauthorized('Reset token expired');
    const user = this.store.users.get(record.userId);
    if (!user) throw unauthorized('User not found');
    record.usedAt = this.store.now();
    // Invalidate any other live reset tokens for this user too.
    for (const r of this.store.passwordResets.values()) {
      if (r.userId === user.id && !r.usedAt) r.usedAt = this.store.now();
    }
    user.passwordHash = hashPassword(newPassword);
    // Revoke access tokens already issued, not just refresh sessions:
    // a stolen access token must die with the password it was minted under.
    this.bumpTokenVersion(user);
    // Revoke all refresh sessions after password change.
    for (const r of this.store.refreshTokens.values()) {
      if (r.userId === user.id && !r.revokedAt) r.revokedAt = this.store.now();
    }
    this.loginFailures.delete(`email:${user.email}`);
    this.store.auditLog(user.tenantId, user.email, 'auth.password_reset_completed', '');
    return { ok: true };
  }


  // ---- Teammate invites (pilot hardening) ----
  // Invite token is opaque, stored hashed, 7-day expiry, single use.
  // Plaintext token is returned ONCE to the authenticated admin who created
  // the invite (copy-link flow, works before an email provider is approved)
  // and emailed when a provider is configured; never stored/logged.
  createInvite(tenantId: string, input: { email?: string; role?: string }, actor: string,
    actorRole?: Role) {
    if (!input || typeof input.email !== 'string' || (input.role !== undefined && typeof input.role !== 'string')) {
      throw badRequest('email and role must be strings');
    }
    const email = input.email.trim().toLowerCase();
    this.assertNotPlatformAdminEmail(email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Enter a valid email address.');
    if (!['admin', 'agent'].includes(input.role || '')) throw badRequest('role must be admin or agent');
    // Only the owner can mint another admin; an admin inviting an admin
    // would let a compromised admin account entrench itself. Admins may
    // still invite agents. (actorRole omitted = internal/test caller.)
    if (input.role === 'admin' && actorRole !== undefined && actorRole !== 'owner') {
      throw forbidden('Only the owner can invite an admin. Admins can invite agents.');
    }
    if ([...this.store.users.values()].some((u) => u.email === email)) {
      throw conflict('This email is already registered. Log in, or use Forgot password.');
    }
    const pending = [...this.store.userInvites.values()]
      .find((i) => i.tenantId === tenantId && i.email === email && i.status === 'pending'
        && new Date(i.expiresAt).getTime() > this.nowFn());
    if (pending) throw conflict('A pending invite already exists for this email; revoke it first to re-invite');
    this.assertInviteQuota?.(tenantId);
    const tenant = this.store.tenants.get(tenantId);
    if (!tenant) throw badRequest('Business not found. Please log in again.');
    const token = opaqueToken();
    const invite: UserInvite = {
      id: this.store.id(), tenantId, email, role: input.role as 'admin' | 'agent',
      tokenHash: hashToken(token), status: 'pending', invitedBy: actor,
      expiresAt: new Date(this.nowFn() + INVITE_TTL_MS).toISOString(),
      acceptedAt: null, acceptedUserId: null, revokedAt: null,
      createdAt: this.store.now(), updatedAt: this.store.now(),
    };
    this.store.userInvites.set(invite.tokenHash, invite);
    this.store.auditLog(tenantId, actor, 'user.invite_created', `${email}/${invite.role}`);
    if (this.emailProvider) {
      const base = (this.publicBaseUrl || 'http://localhost:4174').replace(/\/$/, '');
      const url = `${base}/#invite?token=${encodeURIComponent(token)}`;
      void this.emailProvider.send(inviteEmail(email, tenant.name, invite.role, url)).catch(() => {
        this.store.auditLog(tenantId, 'system', 'user.invite_email_failed', email);
      });
    }
    return {
      invite: publicInvite(invite, this.nowFn()),
      inviteToken: token,
      note: this.emailConfigured ? 'Invite email sent. You can also copy the invite link below (shown once, expires in 7 days).' : 'Email is not switched on, so share the invite link below securely (shown once, expires in 7 days).',
      emailConfigured: this.emailConfigured,
    };
  }

  listInvites(tenantId: string) {
    return [...this.store.userInvites.values()]
      .filter((i) => i.tenantId === tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((i) => publicInvite(i, this.nowFn()));
  }

  revokeInvite(tenantId: string, inviteId: string, actor: string) {
    const invite = [...this.store.userInvites.values()]
      .find((i) => i.id === inviteId && i.tenantId === tenantId);
    if (!invite) throw badRequest('Invite not found');
    if (invite.status !== 'pending') throw badRequest(`Invite is ${invite.status}; cannot revoke`);
    invite.status = 'revoked'; invite.revokedAt = this.store.now(); invite.updatedAt = this.store.now();
    this.store.auditLog(tenantId, actor, 'user.invite_revoked', invite.email);
    return publicInvite(invite, this.nowFn());
  }

  acceptInvite(input: { token?: string; email?: string; password?: string }) {
    if (!input || typeof input.password !== 'string'
      || (input.token !== undefined && typeof input.token !== 'string')
      || (input.email !== undefined && typeof input.email !== 'string')) {
      throw badRequest('token, email and password must be strings');
    }
    if (input.password.length < 8) throw badRequest('Password must be at least 8 characters');
    if (input.password.length > PASSWORD_MAX_LENGTH) throw badRequest(`Password must be at most ${PASSWORD_MAX_LENGTH} characters`);
    const invite = input.token ? this.store.userInvites.get(hashToken(input.token)) : undefined;
    if (!invite || invite.status !== 'pending') throw unauthorized('Invalid, revoked or already-used invite token');
    if (new Date(invite.expiresAt).getTime() <= this.nowFn()) {
      invite.status = 'expired'; invite.updatedAt = this.store.now();
      throw unauthorized('This invite has expired. Ask your owner/admin to send a new invite.');
    }
    if (input.email && input.email.trim().toLowerCase() !== invite.email) {
      throw badRequest('Email does not match the invited email');
    }
    this.assertNotPlatformAdminEmail(invite.email);
    if ([...this.store.users.values()].some((u) => u.email === invite.email)) {
      throw conflict('This email is already registered. Log in, or use Forgot password.');
    }
    // Quota rechecked at accept time: direct user creation or a plan
    // downgrade since the invite was sent must not let the team grow
    // past the plan limit through a stale invite.
    this.assertInviteAcceptQuota?.(invite.tenantId);
    const user: User = {
      id: this.store.id(), tenantId: invite.tenantId, email: invite.email,
      passwordHash: hashPassword(input.password), role: invite.role, createdAt: this.store.now(),
    };
    this.store.users.set(user.id, user);
    invite.status = 'accepted'; invite.acceptedAt = this.store.now();
    invite.acceptedUserId = user.id; invite.updatedAt = this.store.now();
    this.store.auditLog(invite.tenantId, invite.email, 'user.invite_accepted', invite.role);
    const tenant = this.store.tenants.get(invite.tenantId);
    return { tenant, user: this.publicUser(user), ...this.publicSession(this.issueTokens(user)) };
  }

  requireRole(auth: JwtPayload, roles: Role[]): void {
    if (!roles.includes(auth.role)) throw forbidden(`Only ${roles.join(' or ')} can do this.`);
  }
}

export function publicUser(u: User, platformRoot = false) {
  return {
    id: u.id, tenantId: u.tenantId, email: u.email, role: u.role,
    createdAt: u.createdAt, platformRoot: Boolean(platformRoot),
  };
}

export function publicInvite(i: UserInvite, now = Date.now()) {
  const expired = i.status === 'pending' && new Date(i.expiresAt).getTime() <= now;
  return {
    id: i.id, tenantId: i.tenantId, email: i.email, role: i.role,
    status: expired ? 'expired' : i.status, invitedBy: i.invitedBy,
    expiresAt: i.expiresAt, acceptedAt: i.acceptedAt, revokedAt: i.revokedAt,
    createdAt: i.createdAt,
  };
}
