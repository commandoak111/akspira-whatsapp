import type { Store } from '../store/store.ts';
import type { Plan, Role, Tenant, User } from '../store/types.ts';
import { badRequest, conflict, forbidden, unauthorized } from '../core/errors.ts';
import { hashPassword, verifyPassword } from '../core/password.ts';
import { signJwt, type JwtPayload } from '../core/jwt.ts';

const PLANS: Plan[] = ['starter', 'growth', 'premium'];

export class AuthService {
  store: Store;
  jwtSecret: string;
  constructor(store: Store, jwtSecret: string) { this.store = store; this.jwtSecret = jwtSecret; }

  register(input: { tenantName: string; email: string; password: string; plan?: string }) {
    const email = (input.email || '').trim().toLowerCase();
    if (!input.tenantName?.trim()) throw badRequest('tenantName is required');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('Valid email is required');
    if (!input.password || input.password.length < 8) throw badRequest('Password must be at least 8 characters');
    if ([...this.store.users.values()].some((u) => u.email === email)) throw conflict('Email already registered');
    const plan = (PLANS.includes(input.plan as Plan) ? input.plan : 'starter') as Plan;
    const tenant: Tenant = { id: this.store.id(), name: input.tenantName.trim(), plan, createdAt: this.store.now() };
    const user: User = {
      id: this.store.id(), tenantId: tenant.id, email,
      passwordHash: hashPassword(input.password), role: 'owner', createdAt: this.store.now(),
    };
    this.store.tenants.set(tenant.id, tenant);
    this.store.users.set(user.id, user);
    this.store.auditLog(tenant.id, email, 'tenant.registered', tenant.name);
    return { tenant, user: publicUser(user), token: this.tokenFor(user) };
  }

  login(emailRaw: string, password: string) {
    const email = (emailRaw || '').trim().toLowerCase();
    const user = [...this.store.users.values()].find((u) => u.email === email);
    if (!user || !verifyPassword(password || '', user.passwordHash)) throw unauthorized('Invalid email or password');
    return { user: publicUser(user), token: this.tokenFor(user) };
  }

  tokenFor(user: User): string {
    return signJwt({ sub: user.id, tenantId: user.tenantId, role: user.role, email: user.email }, this.jwtSecret);
  }

  requireRole(auth: JwtPayload, roles: Role[]): void {
    if (!roles.includes(auth.role)) throw forbidden(`Requires role: ${roles.join(' or ')}`);
  }
}

export function publicUser(u: User) {
  return { id: u.id, tenantId: u.tenantId, email: u.email, role: u.role, createdAt: u.createdAt };
}
