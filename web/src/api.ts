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
