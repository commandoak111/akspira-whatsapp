import { useEffect, useReducer, useRef, useState } from 'react';
import { api, type Campaign, type Contact, type Conversation, type Dashboard, type OnboardingStatus, type Product, type Project, type ReportSummary, type Template, type SignupConfig, type CatalogSyncReport, type AuditEntry } from './api';
import {
  initialSignupState, launchEmbeddedSignup, loadFacebookSdk, parseEmbeddedSignupMessage,
  pollDelayMs, readyToExchange, signupReducer,
} from './embedded-signup';

const ROUTES = ['dashboard', 'inbox', 'contacts', 'flows', 'templates', 'campaigns', 'products', 'reports', 'audit', 'settings'] as const;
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
        <p className="muted">Stage 4. Demo login is local-only.</p>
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
        {route === 'products' && <ProductsPage />}
        {route === 'reports' && <ReportsPage />}
        {route === 'audit' && <AuditPage />}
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
  const { data: projects } = useData<Project[]>('/projects');
  const [csv, setCsv] = useState('name,phone,tags\nPriya,9876543211,vip');
  const [msg, setMsg] = useState('');
  async function importCsv() {
    try {
      const r = await api<{ created: number; skipped: number; errors: unknown[] }>('/contacts/import', {
        method: 'POST', body: { projectId: projects?.[0]?.id, csv, optInSource: 'manual-import' },
      });
      setMsg(`Imported ${r.created}, skipped ${r.skipped}, errors ${r.errors.length}. Refresh to see contacts.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed'); }
  }
  return (<><h2>Contacts</h2>
    <div className="panel">
      <strong>CSV import</strong> <span className="muted">(name,phone,tags — opt-in source required)</span>
      <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={4} />
      <div className="actions"><button onClick={importCsv}>Import</button>
      <a href="http://localhost:4174/contacts/export" target="_blank" rel="noreferrer">Export CSV</a></div>
      {msg && <p className="muted">{msg}</p>}
    </div>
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
  const { data: projects } = useData<Project[]>('/projects');
  const [msg, setMsg] = useState('');
  async function sync() {
    try {
      const r = await api<{ synced: number }>('/templates/sync', { method: 'POST', body: { projectId: projects?.[0]?.id } });
      setMsg(`Synced ${r.synced} templates from Meta. Refresh to see updates.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Sync failed (Meta not connected?)'); }
  }
  async function submit(id: string) {
    try { await api(`/templates/${id}/submit`, { method: 'POST', body: {} }); setMsg('Submitted to Meta for approval.'); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Submit failed'); }
  }
  return (<><h2>Templates</h2>
    <div className="actions"><button onClick={sync}>Sync from Meta</button>{msg && <span className="muted">{msg}</span>}</div>
    {(data || []).map((t) => <div className="row" key={t.id}><span>{t.name}</span><span>{t.category}</span><span>{t.status}</span><span>{t.body}</span>
      {t.status === 'draft' && <button onClick={() => submit(t.id)}>Submit</button>}</div>)}
  </>);
}

function CampaignsPage() {
  const { data } = useData<Campaign[]>('/campaigns');
  const [msg, setMsg] = useState('');
  async function act(id: string, action: string) {
    try { await api(`/campaigns/${id}/${action}`, { method: 'POST', body: {} }); setMsg(`${action} done — refresh for status.`); }
    catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); }
  }
  return (<><h2>Campaigns</h2>{msg && <p className="muted">{msg}</p>}
    {(data || []).map((c) => <div className="row" key={c.id}><span>{c.name}</span><span>{c.status}</span><span>{c.recipientCount} recipients</span><span>Rs.{(c.costPaise / 100).toFixed(2)}</span>
      <span className="actions">
        {(c.status === 'draft' || c.status === 'scheduled') && <button onClick={() => act(c.id, 'send')}>Send</button>}
        {c.status === 'sending' && <button onClick={() => act(c.id, 'pause')}>Pause</button>}
        {c.status === 'paused' && <button onClick={() => act(c.id, 'resume')}>Resume</button>}
        {!['sent', 'cancelled'].includes(c.status) && <button onClick={() => act(c.id, 'cancel')}>Cancel</button>}
      </span></div>)}
    {data?.length === 0 && <p className="muted">No campaigns yet. Campaigns send approved templates to opted-in contacts only, wallet-checked first.</p>}
  </>);
}

function ProductsPage() {
  const { data } = useData<Product[]>('/products');
  const { data: projects } = useData<Project[]>('/projects');
  const [form, setForm] = useState({ retailerId: '', name: '', price: '' });
  const [msg, setMsg] = useState('');
  const [report, setReport] = useState<CatalogSyncReport | null>(null);
  async function catalogAct(action: 'sync' | 'pull') {
    try {
      const r = await api<{ report: CatalogSyncReport }>(`/projects/${projects?.[0]?.id}/catalog/${action}`, { method: 'POST', body: {} });
      setReport(r.report);
      setMsg(action === 'sync' ? 'Catalogue pushed to Meta.' : 'Catalogue status pulled from Meta.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Catalogue sync failed'); }
  }
  async function create() {
    try {
      await api('/products', { method: 'POST', body: {
        projectId: projects?.[0]?.id, retailerId: form.retailerId, name: form.name,
        pricePaise: Math.round(Number(form.price || 0) * 100),
      } });
      setMsg('Product created — refresh to see it.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  return (<><h2>Products / Catalogue</h2>
    <div className="panel"><strong>Add product</strong>
      <div className="composer">
        <input placeholder="SKU (retailer id)" value={form.retailerId} onChange={(e) => setForm({ ...form, retailerId: e.target.value })} />
        <input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input placeholder="Price Rs." value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        <button onClick={create}>Add</button>
      </div>
      <div className="actions">
        <button onClick={() => catalogAct('sync')}>Sync to Meta catalogue</button>
        <button onClick={() => catalogAct('pull')}>Pull status from Meta</button>
      </div>
      {report && <p className="muted">Sync: {Object.entries(report.byStatus).map(([k, v]) => `${k}=${v}`).join(' · ')}
        {report.lastSyncedAt ? ` · last ${report.lastSyncedAt}` : ''}</p>}
      {msg && <p className="muted">{msg}</p>}</div>
    {(data || []).map((p) => <div className="row" key={p.id}><span>{p.name}</span><span>{p.retailerId}</span>
      <span>Rs.{(p.pricePaise / 100).toFixed(2)}</span><span>{p.availability}</span><span>{p.active ? 'active' : 'inactive'}</span><span>{report?.products.find((x) => x.id === p.id)?.catalogSyncStatus || ''}</span></div>)}
  </>);
}

function ReportsPage() {
  const { data, error } = useData<ReportSummary>('/reports/summary');
  return (<><h2>Reports</h2>{error && <p className="error">{error}</p>}
    <div className="cards">
      <Card label="Messages" value={data?.messages.total} />
      <Card label="Bookings" value={data?.bookings.total} />
      <Card label="Contacts" value={data?.contacts.total} />
      <Card label="Opt-outs" value={data?.contacts.optOutsInRange} />
      <Card label="Wallet top-ups" value={data ? `Rs.${(data.wallet.topUpsPaise / 100).toFixed(2)}` : undefined} />
      <Card label="Meta spend (debited)" value={data ? `Rs.${(data.wallet.debitedPaise / 100).toFixed(2)}` : undefined} />
      <Card label="Reconciliation diff" value={data ? `Rs.${(data.wallet.differencePaise / 100).toFixed(2)}` : undefined} />
    </div>
    <p className="muted">Reconciliation difference must be Rs.0.00 — wallet debits vs expected Meta-category spend.</p>
  </>);
}

function AuditPage() {
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [msg, setMsg] = useState('');
  async function load() {
    const q = new URLSearchParams({ limit: '100' });
    if (actor) q.set('actor', actor);
    if (action) q.set('action', action);
    try {
      const r = await api<{ total: number; entries: AuditEntry[] }>(`/audit?${q.toString()}`);
      setEntries(r.entries); setMsg(`${r.total} entries`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Audit load failed'); }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line
  return (<><h2>Audit log</h2>
    <div className="composer">
      <input placeholder="Filter actor (email/system)" value={actor} onChange={(e) => setActor(e.target.value)} />
      <input placeholder="Filter action (e.g. campaign)" value={action} onChange={(e) => setAction(e.target.value)} />
      <button onClick={load}>Filter</button>
    </div>{msg && <p className="muted">{msg}</p>}
    {entries.map((e) => <div className="row" key={e.id}><span>{e.createdAt}</span><span>{e.actor}</span>
      <span>{e.action}</span><span>{e.detail}</span></div>)}
  </>);
}

function SettingsPage() {
  const { data } = useData<{ user: { email: string; role: string }; tenant: { name: string; plan: string } }>('/me');
  const { data: projects } = useData<Project[]>('/projects');
  const project = projects?.[0];
  const { data: onboarding } = useData<OnboardingStatus>(
    project ? `/projects/${project.id}/onboarding/status` : '/onboarding/config', [project?.id]);
  const { data: signup } = useData<SignupConfig>('/onboarding/config');
  const [state, dispatch] = useReducer(signupReducer, initialSignupState);
  const [pin, setPin] = useState('');
  const exchanging = useRef(false);

  // Meta sends WA_EMBEDDED_SIGNUP sessionInfo via postMessage during FB.login.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!String(ev.origin).endsWith('facebook.com')) return;
      const parsed = parseEmbeddedSignupMessage(ev.data);
      if (parsed.kind === 'finish') dispatch({ type: 'session', session: parsed.session });
      else if (parsed.kind === 'cancel') dispatch({ type: 'cancelled', step: parsed.step });
      else if (parsed.kind === 'error') dispatch({ type: 'failed', message: parsed.message });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // When code + sessionInfo are both in, exchange on the backend, then poll.
  useEffect(() => {
    if (!readyToExchange(state) || !project || exchanging.current) return;
    exchanging.current = true;
    (async () => {
      try {
        await api(`/projects/${project.id}/onboarding/complete`, {
          method: 'POST',
          body: { code: state.code, wabaId: state.session.wabaId,
            phoneNumberId: state.session.phoneNumberId, pin: pin || undefined },
        });
        dispatch({ type: 'exchange_done' });
      } catch (e) {
        dispatch({ type: 'failed', message: e instanceof Error ? e.message : 'Onboarding exchange failed' });
      } finally { exchanging.current = false; }
    })();
  }, [state, project, pin]);

  useEffect(() => {
    if (state.phase !== 'polling' || !project) return;
    const t = setTimeout(async () => {
      try {
        const st = await api<OnboardingStatus>(`/projects/${project.id}/onboarding/status`);
        dispatch({ type: 'poll' });
        dispatch({ type: 'status', onboardingStatus: st.onboardingStatus });
        if (st.onboardingStatus === 'complete') window.location.reload();
      } catch { dispatch({ type: 'poll' }); }
    }, pollDelayMs(state.pollAttempt));
    return () => clearTimeout(t);
  }, [state.phase, state.pollAttempt, project]);

  async function connect() {
    if (!signup?.configured || !signup.appId || !signup.configId) {
      dispatch({ type: 'failed', message: 'Embedded signup is not configured yet (META_APP_ID / config id env on the server).' });
      return;
    }
    dispatch({ type: 'launch' });
    try {
      const fb = await loadFacebookSdk(signup.appId, signup.graphVersion);
      dispatch({ type: 'sdk_ready' });
      const code = await launchEmbeddedSignup(fb, signup.configId);
      dispatch({ type: 'login_code', code });
    } catch (e) {
      dispatch({ type: 'login_error', message: e instanceof Error ? e.message : 'Meta login failed' });
    }
  }

  const busy = ['loading_sdk', 'awaiting_login', 'exchanging', 'polling'].includes(state.phase);
  return (<><h2>Settings</h2>
    <div className="row"><span>Business</span><span>{data?.tenant.name}</span></div>
    <div className="row"><span>Plan</span><span>{data?.tenant.plan}</span></div>
    <div className="row"><span>User</span><span>{data?.user.email} ({data?.user.role})</span></div>
    <h3>WhatsApp connection (embedded signup)</h3>
    <div className="row"><span>Status</span><span>{state.phase === 'complete' ? 'complete' : onboarding?.onboardingStatus || project?.onboardingStatus || 'not_started'}</span></div>
    <div className="row"><span>Number</span><span>{onboarding?.displayPhone || project?.displayPhone || '—'}</span></div>
    <div className="row"><span>Quality / limit</span><span>{onboarding?.quality || project?.quality} / {onboarding?.messagingLimit ?? project?.messagingLimit} per day</span></div>
    <div className="row"><span>Meta connected</span><span>{(onboarding?.metaConnected ?? project?.metaConnected) ? 'Yes' : 'No (mock mode)'}</span></div>
    <div className="row"><span>Catalogue ID</span><span>{project?.catalogId || '—'}</span></div>
    <div className="panel">
      <strong>Connect WhatsApp</strong>
      <p className="muted">Opens Meta embedded signup. You keep ownership of your number and data.
        Set a 6-digit PIN for number registration (never stored by Akspira).</p>
      <div className="composer">
        <input placeholder="6-digit PIN" inputMode="numeric" maxLength={6} value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        <button onClick={connect} disabled={busy || !signup?.configured}>
          {busy ? `Connecting… (${state.phase})` : 'Connect WhatsApp'}
        </button>
        {(state.phase === 'error' || state.phase === 'cancelled') &&
          <button onClick={() => dispatch({ type: 'reset' })}>Reset</button>}
      </div>
      {state.error && <p className="error">{state.error}</p>}
      {state.phase === 'complete' && <p className="muted">Connected. Send a test template message.</p>}
    </div>
    <p className="muted">{onboarding?.nextStep || 'Launch embedded signup to connect your WhatsApp number.'}
      {signup && !signup.configured ? ' Embedded signup is not configured yet (META_APP_ID / config id env).' : ''}
      {signup?.webhookUrl ? ` Webhook: ${signup.webhookUrl}` : ''}</p>
  </>);
}
