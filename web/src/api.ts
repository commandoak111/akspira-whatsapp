const API_BASE = (import.meta.env.VITE_API_BASE as string) || 'http://localhost:4174';

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = localStorage.getItem('akspira_token');
  const res = await fetch(API_BASE + path, {
    method: opts.method || 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { message?: string }).message || `Request failed ${res.status}`);
  return data as T;
}

export interface Contact { id: string; waId: string; name: string | null; tags: string[]; optedIn: boolean; lastInboundAt: string | null }
export interface Conversation { id: string; contactId: string; status: string; lastMessageAt: string | null }
export interface Template { id: string; name: string; category: string; body: string; status: string }
export interface Campaign { id: string; name: string; status: string; recipientCount: number; costPaise: number }
export interface Dashboard { projects: number; contacts: number; conversations: number; bookings: number; walletBalancePaise: number; queuedJobs: number }

export interface Project {
  id: string; name: string; package: string; wabaId: string | null;
  phoneNumberId: string | null; displayPhone: string | null;
  quality: string; messagingLimit: number; kycStatus: string;
  onboardingStatus?: string; catalogId?: string | null; metaConnected: boolean;
}
export interface Product {
  id: string; retailerId: string; name: string; description: string;
  pricePaise: number; currency: string; availability: string; active: boolean;
}
export interface ReportSummary {
  messages: { total: number; byCategory: Record<string, number> };
  wallet: { topUpsPaise: number; debitedPaise: number; refundedPaise: number; differencePaise: number; balancePaise?: number };
  bookings: { total: number; confirmed: number };
  contacts: { total: number; optedIn: number; optOutsInRange: number };
}
export interface OnboardingStatus {
  onboardingStatus: string; wabaId: string | null; phoneNumberId: string | null;
  displayPhone: string | null; quality: string; messagingLimit: number;
  metaConnected: boolean; nextStep: string;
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
