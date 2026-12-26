import { useEffect, useState } from 'react';
import { api, type Campaign, type Contact, type Conversation, type Dashboard, type Template } from './api';

const ROUTES = ['dashboard', 'inbox', 'contacts', 'flows', 'templates', 'campaigns', 'settings'] as const;
type Route = (typeof ROUTES)[number];

function useHashRoute(): [Route, (r: Route) => void] {
  const read = (): Route => {
    const h = window.location.hash.replace('#/', '') as Route;
    return ROUTES.includes(h) ? h : 'dashboard';
  };
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route, (r) => { window.location.hash = `/${r}`; }];
}

export default function App() {
  const [route, go] = useHashRoute();
  const [token, setToken] = useState(localStorage.getItem('akspira_token'));
  const [error, setError] = useState('');

  async function login() {
    try {
      const r = await api<{ token: string }>('/auth/login', {
        method: 'POST', body: { email: 'demo@akspira.local', password: 'demo-password' },
      });
      localStorage.setItem('akspira_token', r.token);
      setToken(r.token);
    } catch (e) { setError(e instanceof Error ? e.message : 'Login failed'); }
  }

  if (!token) {
    return (
      <main className="login">
        <h1>Akspira WhatsApp</h1>
        <p>Reply, booking, reminder and review system for Chennai local businesses.</p>
        <button onClick={login}>Open demo (dental clinic)</button>
        {error && <p className="error">{error}</p>}
        <p className="muted">Stage 1 foundation. Demo login is local-only.</p>
      </main>
    );
  }

  return (
    <div className="shell">
      <aside>
        <h1>Akspira<span>WhatsApp</span></h1>
        {ROUTES.map((r) => (
          <button key={r} className={route === r ? 'active' : ''} onClick={() => go(r)}>
            {r[0].toUpperCase() + r.slice(1)}
          </button>
        ))}
        <button className="logout" onClick={() => { localStorage.removeItem('akspira_token'); setToken(null); }}>Logout</button>
      </aside>
      <section className="page">
        {route === 'dashboard' && <DashboardPage />}
        {route === 'inbox' && <InboxPage />}
        {route === 'contacts' && <ContactsPage />}
        {route === 'flows' && <FlowsPage />}
        {route === 'templates' && <TemplatesPage />}
        {route === 'campaigns' && <CampaignsPage />}
        {route === 'settings' && <SettingsPage />}
      </section>
    </div>
  );
}

function useData<T>(path: string, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<T>(path).then(setData).catch((e) => setError(e.message)); }, deps); // eslint-disable-line
  return { data, error };
}

function DashboardPage() {
  const { data, error } = useData<Dashboard>('/dashboard');
  return (<>
    <h2>Dashboard</h2>{error && <p className="error">{error}</p>}
    <div className="cards">
      <Card label="Contacts" value={data?.contacts} />
      <Card label="Conversations" value={data?.conversations} />
      <Card label="Bookings" value={data?.bookings} />
      <Card label="Wallet" value={data ? `Rs.${(data.walletBalancePaise / 100).toFixed(2)}` : undefined} />
      <Card label="Queued jobs" value={data?.queuedJobs} />
    </div>
    <p className="muted">Packages: Starter Rs.2,500 reply only · Growth Rs.4,999 booking/reminder/review · Premium Rs.7,999 repeat sales. Meta message charges separate.</p>
  </>);
}
function Card({ label, value }: { label: string; value?: number | string }) {
  return <div className="card"><span>{label}</span><strong>{value ?? '…'}</strong></div>;
}

function InboxPage() {
  const { data } = useData<Conversation[]>('/conversations');
  return (<><h2>Inbox</h2>
    {(data || []).map((c) => <div className="row" key={c.id}><span>{c.contactId.slice(0, 8)}…</span><span>{c.status}</span><span>{c.lastMessageAt || ''}</span></div>)}
    {data?.length === 0 && <p className="muted">No conversations yet. Try Flows → simulate “hi”.</p>}
  </>);
}

function ContactsPage() {
  const { data } = useData<Contact[]>('/contacts');
  return (<><h2>Contacts</h2>
    {(data || []).map((c) => (
      <div className="row" key={c.id}>
        <span>{c.name || '—'}</span><span>+{c.waId}</span>
        <span>{c.tags.join(', ')}</span><span>{c.optedIn ? 'Opted in' : 'STOP'}</span>
      </div>))}
  </>);
}

function FlowsPage() {
  const { data: contacts } = useData<Contact[]>('/contacts');
  const [text, setText] = useState('hi');
  const [log, setLog] = useState<string[]>([]);
  async function simulate() {
    const contact = contacts?.[0];
    if (!contact) return;
    const r = await api<{ replies: Array<{ body: string }> }>('/flows/simulate', {
      method: 'POST', body: { contactId: contact.id, text },
    });
    setLog((l) => [...l, `You: ${text}`, ...r.replies.map((x) => `Akspira: ${x.body}`)]);
  }
  return (<><h2>Flows — dental booking simulator</h2>
    <p className="muted">Try: hi → Price List → Book Appointment → your name → 1 → a future date/time. STOP opts out.</p>
    <div className="chat">{log.map((line, i) => <p key={i}>{line}</p>)}</div>
    <div className="composer">
      <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && simulate()} />
      <button onClick={simulate}>Send</button>
    </div>
  </>);
}

function TemplatesPage() {
  const { data } = useData<Template[]>('/templates');
  return (<><h2>Templates</h2>
    {(data || []).map((t) => <div className="row" key={t.id}><span>{t.name}</span><span>{t.category}</span><span>{t.status}</span><span>{t.body}</span></div>)}
  </>);
}

function CampaignsPage() {
  const { data } = useData<Campaign[]>('/campaigns');
  return (<><h2>Campaigns</h2>
    {(data || []).map((c) => <div className="row" key={c.id}><span>{c.name}</span><span>{c.status}</span><span>{c.recipientCount} sent</span><span>Rs.{(c.costPaise / 100).toFixed(2)}</span></div>)}
    {data?.length === 0 && <p className="muted">No campaigns yet. Campaigns send approved templates to opted-in contacts only, wallet-checked first.</p>}
  </>);
}

function SettingsPage() {
  const { data } = useData<{ user: { email: string; role: string }; tenant: { name: string; plan: string } }>('/me');
  return (<><h2>Settings</h2>
    <div className="row"><span>Business</span><span>{data?.tenant.name}</span></div>
    <div className="row"><span>Plan</span><span>{data?.tenant.plan}</span></div>
    <div className="row"><span>User</span><span>{data?.user.email} ({data?.user.role})</span></div>
    <p className="muted">Stage 2: Meta WABA connect (embedded signup), display-name/KYC status, business hours, away message.</p>
  </>);
}
