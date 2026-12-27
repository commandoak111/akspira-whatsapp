import { createHash, randomUUID, randomBytes } from 'node:crypto';
import type { Store } from '../store/store.ts';
import type { Role, Tenant, User, UserInvite } from '../store/types.ts';
import { AppError, badRequest, conflict, forbidden, unauthorized } from '../core/errors.ts';
import { hashPassword, verifyPassword } from '../core/password.ts';
import { signJwt, type JwtPayload } from '../core/jwt.ts';
import { inviteEmail, passwordResetEmail, type EmailProvider } from './email.service.ts';

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1h; refresh rotates
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MS = 15 * 60 * 1000;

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
  private loginFailures = new Map<string, { count: number; lockedUntil: number }>();
  constructor(store: Store, jwtSecret: string, opts: AuthOptions = {}) {
    this.store = store; this.jwtSecret = jwtSecret;
    this.devMode = Boolean(opts.devMode);
    this.nowFn = opts.nowFn || (() => Date.now());
    this.emailProvider = opts.emailProvider;
    this.publicBaseUrl = opts.publicBaseUrl ?? null;
    this.trialDays = opts.trialDays ?? 14;
    this.assertInviteQuota = opts.assertInviteQuota;
  }

  register(input: { tenantName: string; email: string; password: string; plan?: string }) {
    if (typeof input?.tenantName !== 'string' || typeof input?.email !== 'string'
      || typeof input?.password !== 'string') {
      throw badRequest('tenantName, email and password must be strings');
    }
    const email = input.email.trim().toLowerCase();
    if (!input.tenantName.trim()) throw badRequest('tenantName is required');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Valid email is required');
    if (input.password.length < 8) throw badRequest('Password must be at least 8 characters');
    if ([...this.store.users.values()].some((u) => u.email === email)) throw conflict('Email already registered');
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
    return { tenant, user: publicUser(user), ...this.issueTokens(user) };
  }

  login(emailRaw: string, password: string) {
    if (typeof emailRaw !== 'string' || typeof password !== 'string') {
      throw unauthorized('Invalid email or password');
    }
    const email = emailRaw.trim().toLowerCase();
    const now = this.nowFn();
    const fail = this.loginFailures.get(email);
    if (fail && fail.lockedUntil > now) {
      throw new AppError(429, 'login_rate_limited',
        `Too many failed logins. Try again after ${new Date(fail.lockedUntil).toISOString()}`);
    }
    const user = [...this.store.users.values()].find((u) => u.email === email);
    if (!user || !verifyPassword(password || '', user.passwordHash)) {
      const rec = fail && fail.lockedUntil <= now && fail.count < LOGIN_MAX_FAILURES
        ? fail : { count: 0, lockedUntil: 0 };
      rec.count += 1;
      if (rec.count >= LOGIN_MAX_FAILURES) rec.lockedUntil = now + LOGIN_LOCK_MS;
      this.loginFailures.set(email, rec);
      throw unauthorized('Invalid email or password');
    }
    this.loginFailures.delete(email);
    return { user: publicUser(user), ...this.issueTokens(user) };
  }

  tokenFor(user: User): string {
    return signJwt({ sub: user.id, tenantId: user.tenantId, role: user.role, email: user.email },
      this.jwtSecret, ACCESS_TOKEN_TTL_SECONDS);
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
    return { token: this.tokenFor(user), refreshToken, refreshRecordId: record.id };
  }

  /** Rotate: old token revoked, new pair issued in same family. Reuse revokes family. */
  refresh(refreshTokenRaw: string) {
    if (!refreshTokenRaw) throw unauthorized('Refresh token required');
    const record = this.store.refreshTokens.get(hashToken(refreshTokenRaw));
    if (!record) throw unauthorized('Invalid refresh token');
    if (record.revokedAt) {
      // Reuse of a rotated/revoked token: possible theft — kill the family.
      for (const r of this.store.refreshTokens.values()) {
        if (r.familyId === record.familyId && !r.revokedAt) r.revokedAt = this.store.now();
      }
      this.store.auditLog(record.tenantId, 'system', 'auth.refresh_reuse_detected', record.userId);
      throw unauthorized('Refresh token reuse detected; session revoked');
    }
    if (new Date(record.expiresAt).getTime() <= this.nowFn()) throw unauthorized('Refresh token expired');
    const user = this.store.users.get(record.userId);
    if (!user) throw unauthorized('User not found');
    record.revokedAt = this.store.now();
    const issued = this.issueTokens(user, record.familyId);
    record.replacedById = issued.refreshRecordId;
    return { user: publicUser(user), token: issued.token, refreshToken: issued.refreshToken };
  }

  logout(refreshTokenRaw: string) {
    const record = refreshTokenRaw ? this.store.refreshTokens.get(hashToken(refreshTokenRaw)) : undefined;
    if (record && !record.revokedAt) record.revokedAt = this.store.now();
    return { ok: true };
  }

  /** Always returns ok (no account enumeration). Token only exposed in devMode. */
  requestPasswordReset(emailRaw: string) {
    const email = (emailRaw || '').trim().toLowerCase();
    const user = [...this.store.users.values()].find((u) => u.email === email);
    if (!user) return { ok: true, ...(this.devMode ? { resetToken: null } : {}) };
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
      const resetUrl = `${base}/reset-password?token=${encodeURIComponent(token)}`;
      void this.emailProvider.send(passwordResetEmail(email, resetUrl)).catch(() => {
        this.store.auditLog(user.tenantId, 'system', 'auth.password_reset_email_failed', email);
      });
    }
    return { ok: true, ...(this.devMode ? { resetToken: token } : {}) };
  }

  resetPassword(tokenRaw: string, newPassword: string) {
    if (!newPassword || newPassword.length < 8) throw badRequest('Password must be at least 8 characters');
    const record = tokenRaw ? this.store.passwordResets.get(hashToken(tokenRaw)) : undefined;
    if (!record || record.usedAt) throw unauthorized('Invalid or already-used reset token');
    if (new Date(record.expiresAt).getTime() <= this.nowFn()) throw unauthorized('Reset token expired');
    const user = this.store.users.get(record.userId);
    if (!user) throw unauthorized('User not found');
    record.usedAt = this.store.now();
    user.passwordHash = hashPassword(newPassword);
    // Revoke all refresh sessions after password change.
    for (const r of this.store.refreshTokens.values()) {
      if (r.userId === user.id && !r.revokedAt) r.revokedAt = this.store.now();
    }
    this.loginFailures.delete(user.email);
    this.store.auditLog(user.tenantId, user.email, 'auth.password_reset_completed', '');
    return { ok: true };
  }


  // ---- Teammate invites (pilot hardening) ----
  // Invite token is opaque, stored hashed, 7-day expiry, single use.
  // Plaintext token is returned ONCE to the authenticated admin who created
  // the invite (copy-link flow, works before an email provider is approved)
  // and emailed when a provider is configured; never stored/logged.
  createInvite(tenantId: string, input: { email?: string; role?: string }, actor: string) {
    const email = (input.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Valid email is required');
    if (!['admin', 'agent'].includes(input.role || '')) throw badRequest('role must be admin or agent');
    if ([...this.store.users.values()].some((u) => u.email === email)) {
      throw conflict('Email already registered');
    }
    const pending = [...this.store.userInvites.values()]
      .find((i) => i.tenantId === tenantId && i.email === email && i.status === 'pending'
        && new Date(i.expiresAt).getTime() > this.nowFn());
    if (pending) throw conflict('A pending invite already exists for this email; revoke it first to re-invite');
    this.assertInviteQuota?.(tenantId);
    const tenant = this.store.tenants.get(tenantId);
    if (!tenant) throw badRequest('Tenant not found');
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
      note: 'Share this invite token/link with the teammate securely (shown once, expires in 7 days). Email is also sent when a provider is configured.',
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
    if (!input.password || input.password.length < 8) throw badRequest('Password must be at least 8 characters');
    const invite = input.token ? this.store.userInvites.get(hashToken(input.token)) : undefined;
    if (!invite || invite.status !== 'pending') throw unauthorized('Invalid, revoked or already-used invite token');
    if (new Date(invite.expiresAt).getTime() <= this.nowFn()) {
      invite.status = 'expired'; invite.updatedAt = this.store.now();
      throw unauthorized('Invite expired; ask the workspace owner to re-invite');
    }
    if (input.email && input.email.trim().toLowerCase() !== invite.email) {
      throw badRequest('Email does not match the invited email');
    }
    if ([...this.store.users.values()].some((u) => u.email === invite.email)) {
      throw conflict('Email already registered');
    }
    const user: User = {
      id: this.store.id(), tenantId: invite.tenantId, email: invite.email,
      passwordHash: hashPassword(input.password), role: invite.role, createdAt: this.store.now(),
    };
    this.store.users.set(user.id, user);
    invite.status = 'accepted'; invite.acceptedAt = this.store.now();
    invite.acceptedUserId = user.id; invite.updatedAt = this.store.now();
    this.store.auditLog(invite.tenantId, invite.email, 'user.invite_accepted', invite.role);
    const tenant = this.store.tenants.get(invite.tenantId);
    return { tenant, user: publicUser(user), ...this.issueTokens(user) };
  }

  requireRole(auth: JwtPayload, roles: Role[]): void {
    if (!roles.includes(auth.role)) throw forbidden(`Requires role: ${roles.join(' or ')}`);
  }
}

export function publicUser(u: User) {
  return { id: u.id, tenantId: u.tenantId, email: u.email, role: u.role, createdAt: u.createdAt };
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
