import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { api, downloadContactsCsv, getAccessToken, getProjectId, logout, saveSession, setProjectId, type Campaign, type Contact, type Conversation, type Dashboard, type Message, type OnboardingStatus, type Product, type Project, type ReportSummary, type Session, type Template, type SignupConfig, type CatalogSyncReport, type AuditEntry, type User, type ProjectSettings, type Booking, type CampaignPreview, type BillingView } from './api';
import {
  initialSignupState, launchEmbeddedSignup, loadFacebookSdk, parseEmbeddedSignupMessage,
  pollDelayMs, readyToExchange, signupReducer,
} from './embedded-signup';

const ROUTES = ['dashboard', 'inbox', 'contacts', 'flows', 'bookings', 'templates', 'campaigns', 'products', 'reports', 'billing', 'audit', 'settings'] as const;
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


/** Original Akspira in-app modal — replaces native prompt/alert/confirm.
 *  Desktop: centred card. Mobile: bottom sheet. Focus trapped, Escape closes,
 *  focus restored to the opener, labelled for screen readers. */
function Modal({ title, description, onClose, busy, children }: {
  title: string; description?: string; onClose: () => void; busy?: boolean;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useRef(`modal-title-${Math.random().toString(36).slice(2, 8)}`).current;
  const descId = `${titleId}-desc`;
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(
      'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') || []);
    // Focus first field if present, else first button.
    const first = panel?.querySelector<HTMLElement>('input:not([disabled]), textarea:not([disabled]), select:not([disabled])') || focusables()[0];
    first?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); }
      if (e.key === 'Tab') {
        const items = focusables();
        if (!items.length) return;
        const firstEl = items[0]; const lastEl = items[items.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
  }, [onClose, busy]);
  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={panelRef} className="modal-sheet" role="dialog" aria-modal="true"
        aria-labelledby={titleId} aria-describedby={description ? descId : undefined}>
        <div className="modal-head">
          <h3 id={titleId}>{title}</h3>
          <button type="button" className="modal-close" aria-label={`Close ${title}`}
            disabled={busy} onClick={onClose}>×</button>
        </div>
        {description && <p id={descId} className="muted modal-desc">{description}</p>}
        {children}
      </div>
    </div>
  );
}

function FieldError({ id, message }: { id: string; message: string }) {
  return message ? <p id={id} className="field-error" role="alert">{message}</p> : null;
}

export default function App() {
  const [route, go] = useHashRoute();
  const [token, setToken] = useState(getAccessToken());
  const [me, setMe] = useState<{ user: User; tenant: { name: string; plan: string } } | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProject] = useState<string | null>(getProjectId());
  const [unread, setUnread] = useState(0);
  const [projectModal, setProjectModal] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectError, setProjectError] = useState('');
  const [projectBusy, setProjectBusy] = useState(false);

  async function loadShell() {
    try {
      const [meRes, projRes, dash] = await Promise.all([
        api<{ user: User; tenant: { name: string; plan: string } }>('/me'),
        api<Project[]>('/projects'),
        api<Dashboard>('/dashboard').catch(() => null),
      ]);
      setMe(meRes); setProjects(projRes);
      setUnread(dash?.unreadConversations ?? 0);
      const stored = getProjectId();
      const chosen = projRes.find((x) => x.id === stored)?.id || projRes[0]?.id || null;
      setProject(chosen); setProjectId(chosen);
    } catch { setToken(null); }
  }
  useEffect(() => { if (token) void loadShell(); }, [token]); // eslint-disable-line

  if (!token) return <AuthScreen onAuthed={() => setToken(getAccessToken())} />;

  const project = projects.find((x) => x.id === projectId) || projects[0] || null;
  const isAdmin = me?.user.role === 'owner' || me?.user.role === 'admin';

  function openCreateProject() {
    setProjectName(''); setProjectError(''); setProjectModal(true);
  }
  async function createProject() {
    const name = projectName.trim();
    if (name.length < 2) { setProjectError('Enter a business name (at least 2 characters).'); return; }
    setProjectBusy(true); setProjectError('');
    try {
      const created = await api<Project>('/projects', { method: 'POST', body: { name } });
      setProjects((xs) => [...xs, created]);
      setProject(created.id); setProjectId(created.id);
      setProjectModal(false);
    } catch (e) {
      setProjectError(e instanceof Error ? e.message : 'Create project failed. Please try again.');
    } finally { setProjectBusy(false); }
  }

  return (
    <div className="shell">
      <aside>
        <h1>Akspira<span>WhatsApp</span></h1>
        <div className="project-switcher">
          <label htmlFor="project-select">Project</label>
          <select id="project-select" value={project?.id || ''} onChange={(e) => { setProject(e.target.value); setProjectId(e.target.value); }}>
            {projects.length === 0 && <option value="">No project yet</option>}
            {projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          {isAdmin && <button className="mini" onClick={openCreateProject}>+ New project</button>}
          {project && <p className="side-muted">{project.displayPhone || 'Number not connected'} · {project.metaConnected ? 'Meta connected' : 'Mock mode'}</p>}
        </div>
        <nav aria-label="Main">
        {ROUTES.map((r) => (
          <button key={r} type="button" aria-current={route === r ? 'page' : undefined} className={route === r ? 'active' : ''} onClick={() => go(r)}>
            {r[0].toUpperCase() + r.slice(1)}{r === 'inbox' && unread > 0 ? ` (${unread})` : ''}
          </button>
        ))}
        </nav>
        <p className="side-muted">{me?.user.email} ({me?.user.role})</p>
        <button className="logout" onClick={async () => { await logout(); setToken(null); setMe(null); }}>Logout</button>
      </aside>
      <main className="page" key={project?.id || 'none'}>
        {route === 'dashboard' && <DashboardPage />}
        {route === 'inbox' && <InboxPage projectId={project?.id || null} onUnread={setUnread} />}
        {route === 'contacts' && <ContactsPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'flows' && <FlowsPage projectId={project?.id || null} />}
        {route === 'bookings' && <BookingsPage projectId={project?.id || null} />}
        {route === 'templates' && <TemplatesPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'campaigns' && <CampaignsPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'products' && <ProductsPage projectId={project?.id || null} />}
        {route === 'reports' && <ReportsPage />}
        {route === 'billing' && <BillingPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'audit' && <AuditPage />}
        {route === 'settings' && <SettingsPage project={project} isAdmin={isAdmin} />}
      </main>
      {projectModal && (
        <Modal title="New project" busy={projectBusy}
          description="One project per business / WhatsApp number. You can configure services, prices and timings after creating it."
          onClose={() => setProjectModal(false)}>
          <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void createProject(); }}>
            <label htmlFor="new-project-name">Business name</label>
            <input id="new-project-name" autoComplete="organization" placeholder="e.g. Sri Dental Care, Anna Nagar"
              value={projectName} disabled={projectBusy} aria-invalid={!!projectError}
              aria-describedby={projectError ? 'new-project-error' : undefined}
              onChange={(e) => { setProjectName(e.target.value); setProjectError(''); }} />
            <FieldError id="new-project-error" message={projectError} />
            <div className="modal-actions">
              <button type="button" className="ghost" disabled={projectBusy}
                onClick={() => setProjectModal(false)}>Cancel</button>
              <button type="submit" disabled={projectBusy || projectName.trim().length < 2}>
                {projectBusy ? 'Creating…' : 'Create project'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function AuthScreen({ onAuthed }: { onAuthed: () => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset'>('login');
  const [form, setForm] = useState({ tenantName: '', email: '', password: '', token: '', newPassword: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit() {
    setBusy(true); setError(''); setNotice('');
    try {
      if (mode === 'login') {
        saveSession(await api<Session>('/auth/login', { method: 'POST', body: { email: form.email, password: form.password } }));
        onAuthed();
      } else if (mode === 'register') {
        saveSession(await api<Session>('/auth/register', {
          method: 'POST',
          body: { tenantName: form.tenantName, email: form.email, password: form.password },
        }));
        onAuthed();
      } else if (mode === 'forgot') {
        const r = await api<{ message?: string; resetToken?: string }>('/auth/password-reset/request',
          { method: 'POST', body: { email: form.email } });
        setNotice(r.resetToken
          ? `Dev mode reset token: ${r.resetToken} — paste it in Reset password.`
          : 'If that email is registered, a reset link/token has been sent.');
        if (r.resetToken) { setForm((f) => ({ ...f, token: r.resetToken! })); setMode('reset'); }
      } else {
        await api('/auth/password-reset/confirm',
          { method: 'POST', body: { token: form.token, newPassword: form.newPassword } });
        setNotice('Password reset done. Login with the new password.');
        setMode('login');
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Something failed'); }
    finally { setBusy(false); }
  }

  const demo = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  return (
    <main className="login">
      <h1>Akspira WhatsApp</h1>
      <p>Reply, booking, reminder and review system for Chennai local businesses.</p>
      <div className="auth-tabs">
        {(['login', 'register', 'forgot'] as const).map((m) => (
          <button key={m} className={mode === m || (m === 'forgot' && mode === 'reset') ? 'active' : ''}
            onClick={() => setMode(m)}>
            {m === 'login' ? 'Login' : m === 'register' ? 'Create account' : 'Forgot password'}
          </button>
        ))}
      </div>
      <div className="auth-form">
        {mode === 'register' && <input aria-label="Business name" autoComplete="organization" placeholder="Business name" value={form.tenantName} onChange={set('tenantName')} />}
        {mode !== 'reset' && <input aria-label="Email" autoComplete="email" placeholder="Email" type="email" value={form.email} onChange={set('email')} />}
        {(mode === 'login' || mode === 'register') &&
          <input aria-label="Password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder="Password (min 8 characters)" type="password" value={form.password}
            onChange={set('password')} onKeyDown={(e) => e.key === 'Enter' && submit()} />}
        {mode === 'reset' && <>
          <input aria-label="Reset token" autoComplete="one-time-code" placeholder="Reset token from email" value={form.token} onChange={set('token')} />
          <input aria-label="New password" autoComplete="new-password" placeholder="New password (min 8 characters)" type="password" value={form.newPassword} onChange={set('newPassword')} />
        </>}
        <button onClick={submit} disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Login' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset token' : 'Reset password'}
        </button>
        {mode === 'forgot' && <button className="link" onClick={() => setMode('reset')}>I already have a reset token</button>}
        {demo && mode === 'login' && (
          <button className="link" onClick={() => setForm((f) => ({ ...f, email: 'demo@akspira.local', password: 'demo-password' }))}>
            Fill local demo login
          </button>
        )}
      </div>
      {notice && <p className="muted" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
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
    <h2>Dashboard</h2>{error && <p className="error" role="alert">{error}</p>}
    <div className="cards">
      <Card label="Contacts" value={data?.contacts} />
      <Card label="Conversations" value={data?.conversations} />
      <Card label="Unread" value={data?.unreadConversations} />
      <Card label="Bookings" value={data?.bookings} />
      <Card label="Wallet" value={data ? `₹${(data.walletBalancePaise / 100).toFixed(2)}` : undefined} />
      <Card label="Queued jobs" value={data?.queuedJobs} />
    </div>
    {(data?.billingAlerts || []).map((a, i) => (
      <p key={i} className={a.severity === 'critical' ? 'error' : 'muted'}>{a.severity === 'critical' ? '⚠ ' : ''}{a.message}</p>
    ))}
    <p className="muted">Packages: Starter ₹2,500 reply only · Growth ₹4,999 booking/reminder/review · Premium ₹7,999 repeat sales. Meta message charges separate.</p>
  </>);
}
function Card({ label, value }: { label: string; value?: number | string }) {
  return <div className="card"><span>{label}</span><strong>{value ?? '…'}</strong></div>;
}

function InboxPage({ projectId, onUnread }: { projectId: string | null; onUnread: (n: number) => void }) {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<{ conversation: Conversation; messages: Message[] } | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [reply, setReply] = useState('');
  const [filter, setFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [msg, setMsg] = useState('');

  async function loadList() {
    const q = new URLSearchParams();
    if (projectId) q.set('projectId', projectId);
    if (filter !== 'all') q.set('status', filter);
    const rows = await api<Conversation[]>(`/conversations?${q.toString()}`);
    setConvs(rows);
    onUnread(rows.reduce((n, c) => n + c.unreadCount, 0));
    return rows;
  }
  useEffect(() => { loadList().catch((e) => setMsg(e.message)); }, [projectId, filter]); // eslint-disable-line
  useEffect(() => { api<User[]>('/users').then(setUsers).catch(() => {}); }, []);

  async function open(id: string) {
    setSelected(id);
    const t = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`);
    setThread(t);
    if (t.conversation.unreadCount > 0) {
      await api(`/conversations/${id}/read`, { method: 'POST', body: {} });
      await loadList();
    }
  }
  async function refreshThread() {
    if (selected) setThread(await api(`/conversations/${selected}`));
    await loadList();
  }
  async function act(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); setMsg(ok); await refreshThread(); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Action failed'); }
  }
  const conv = thread?.conversation;

  return (<><h2>Inbox</h2>
    <div className="actions">
      {(['open', 'closed', 'all'] as const).map((f) => (
        <button key={f} className={filter === f ? '' : 'ghost'} onClick={() => setFilter(f)}>{f}</button>
      ))}
      <button className="ghost" onClick={() => loadList()}>Refresh</button>
      {msg && <span className="muted">{msg}</span>}
    </div>
    <div className="inbox">
      <div className="thread-list">
        {convs.map((c) => (
          <button key={c.id} className={`thread-row ${selected === c.id ? 'active' : ''}`} onClick={() => open(c.id)}>
            <strong>{c.contactName || `+${c.contactWaId || ''}`}</strong>
            {c.unreadCount > 0 && <span className="badge">{c.unreadCount}</span>}
            <span className="muted">{c.lastMessageDirection === 'out' ? 'You: ' : ''}{c.lastMessagePreview || ''}</span>
            <span className="muted">{c.status}{c.botPaused ? ' · bot paused (human)' : ''}{c.assignedTo ? ` · ${c.assignedTo}` : ' · unassigned'}</span>
          </button>
        ))}
        {convs.length === 0 && <p className="muted">No {filter} conversations for this project yet.</p>}
      </div>
      <div className="thread-pane">
        {!conv && <p className="muted">Select a conversation.</p>}
        {conv && <>
          <div className="actions">
            <strong>{conv.contactName || `+${conv.contactWaId}`}</strong>
            <span className="muted">+{conv.contactWaId} · {conv.contactOptedIn ? 'opted in' : 'STOP (opted out)'}</span>
          </div>
          <div className="actions">
            <label>Assign
              <select value={conv.assignedTo || ''} onChange={(e) => act(
                () => api(`/conversations/${conv.id}`, { method: 'PATCH', body: { assignedTo: e.target.value || null } }),
                'Assignment updated.')}>
                <option value="">Unassigned</option>
                {users.map((u) => <option key={u.id} value={u.email}>{u.email} ({u.role})</option>)}
              </select>
            </label>
            <button className="ghost" onClick={() => act(
              () => api(`/conversations/${conv.id}/handoff`, { method: 'POST', body: { paused: !conv.botPaused } }),
              conv.botPaused ? 'Bot resumed.' : 'Bot paused — human handoff.')}>
              {conv.botPaused ? 'Resume bot' : 'Pause bot (handoff)'}
            </button>
            <button className="ghost" onClick={() => act(
              () => api(`/conversations/${conv.id}`, { method: 'PATCH', body: { status: conv.status === 'open' ? 'closed' : 'open' } }),
              conv.status === 'open' ? 'Conversation closed.' : 'Conversation reopened.')}>
              {conv.status === 'open' ? 'Close' : 'Reopen'}
            </button>
          </div>
          <div className="chat">
            {(thread?.messages || []).map((m) => (
              <p key={m.id} className={m.direction === 'out' ? 'msg-out' : 'msg-in'}>
                <span>{m.body || `(${m.type})`}</span>
                <small>{m.direction === 'out' ? `sent · ${m.status}` : 'customer'} · {new Date(m.createdAt).toLocaleString()}
                  {m.errorMessage ? ` · ${m.errorMessage}` : ''}</small>
              </p>
            ))}
            {thread?.messages.length === 0 && <p className="muted">No messages yet.</p>}
          </div>
          <div className="composer">
            <input placeholder={conv.contactOptedIn ? 'Reply as staff (pauses bot)…' : 'Contact opted out — replies blocked'}
              value={reply} disabled={!conv.contactOptedIn}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && reply.trim() && act(async () => {
                await api(`/conversations/${conv.id}/reply`, { method: 'POST', body: { body: reply } });
                setReply('');
              }, 'Reply sent. Bot paused for this thread.')} />
            <button disabled={!reply.trim() || !conv.contactOptedIn} onClick={() => act(async () => {
              await api(`/conversations/${conv.id}/reply`, { method: 'POST', body: { body: reply } });
              setReply('');
            }, 'Reply sent. Bot paused for this thread.')}>Reply</button>
          </div>
          <p className="muted">Free-form reply needs the 24-hour window (customer messaged recently); otherwise send an approved template.</p>
        </>}
      </div>
    </div>
  </>);
}

function ContactsPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const [csv, setCsv] = useState('name,phone,tags\nPriya,9876543211,vip');
  const [msg, setMsg] = useState('');
  async function importCsv() {
    try {
      const r = await api<{ created: number; skipped: number; errors: unknown[] }>('/contacts/import', {
        method: 'POST', body: { projectId, csv, optInSource: 'manual-import' },
      });
      setMsg(`Imported ${r.created}, skipped ${r.skipped}, errors ${r.errors.length}. Refresh to see contacts.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed'); }
  }
  return (<><h2>Contacts</h2>
    <div className="panel">
      <strong>CSV import</strong> <span className="muted">(name,phone,tags — opt-in source required)</span>
      <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={4} />
      <div className="actions"><button onClick={importCsv}>Import</button>
      {isAdmin
        ? <button className="ghost" onClick={() => downloadContactsCsv(projectId).catch((e) => setMsg(e.message))}>Export CSV</button>
        : <span className="muted">Export is owner/admin only.</span>}</div>
      {msg && <p className="muted">{msg}</p>}
    </div>
    {(data || []).map((c) => (
      <div className="row" key={c.id}>
        <span>{c.name || '—'}</span><span>+{c.waId}</span>
        <span>{c.tags.join(', ')}</span><span>{c.optedIn ? 'Opted in' : 'STOP'}</span>
      </div>))}
  </>);
}

function FlowsPage({ projectId }: { projectId: string | null }) {
  const { data: contacts } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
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
  return (<><h2>Flows — booking simulator</h2>
    <p className="muted">Demo only — this endpoint is disabled in production. Uses this project's business settings (Settings page). Try: hi → Price List → Book Appointment → your name → 1 → a future date/time inside opening hours. Human-help keyword hands off to staff. STOP opts out.</p>
    <div className="chat">{log.map((line, i) => <p key={i}>{line}</p>)}</div>
    <div className="composer">
      <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && simulate()} />
      <button onClick={simulate}>Send</button>
    </div>
  </>);
}

function TemplatesPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data } = useData<Template[]>('/templates');
  const rows = (data || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', category: 'utility', body: '' });
  const [msg, setMsg] = useState('');
  async function sync() {
    try {
      const r = await api<{ synced: number }>('/templates/sync', { method: 'POST', body: { projectId } });
      setMsg(`Synced ${r.synced} templates from Meta. Refresh to see updates.`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Sync failed (Meta not connected?)'); }
  }
  async function submit(id: string) {
    try { await api(`/templates/${id}/submit`, { method: 'POST', body: {} }); setMsg('Submitted to Meta for approval.'); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Submit failed'); }
  }
  async function create() {
    try {
      await api('/templates', { method: 'POST', body: { projectId, ...form } });
      setMsg('Template created as pending — submit to Meta for approval. Refresh to see it.');
      setForm({ name: '', category: 'utility', body: '' });
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  return (<><h2>Templates</h2>
    {isAdmin && <div className="panel"><strong>New template</strong>
      <span className="muted"> Status is set by Meta approval — it starts pending, never self-approved.</span>
      <div className="composer">
        <input aria-label="name_snake_case" placeholder="name_snake_case" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          <option value="utility">utility</option><option value="marketing">marketing</option>
          <option value="authentication">authentication</option>
        </select>
        <input aria-label="Body, e.g. Vanakkam {{1}}, reminder" placeholder="Body, e.g. Vanakkam {{1}}, reminder…" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
        <button onClick={create}>Create</button>
      </div></div>}
    <div className="actions"><button onClick={sync}>Sync from Meta</button>
      {isAdmin && <button className="ghost" onClick={async () => {
        try {
          const r = await api<{ created: string[]; note: string }>(`/projects/${projectId}/template-pack/provision`, { method: 'POST', body: {} });
          setMsg(r.created.length ? `Pack created pending: ${r.created.join(', ')}. Refresh.` : `Pack already exists. ${r.note}`);
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Provision failed'); }
      }}>Provision default pack</button>}
      {msg && <span className="muted">{msg}</span>}</div>
    <p className="muted">Default pack: appointment_confirmation, appointment_reminder, review_request, festive_offer — provisioned pending, send only after Meta approval.</p>
    {rows.map((t) => <div className="row" key={t.id}><span>{t.name}</span><span>{t.category}</span><span>{t.status}</span><span>{t.body}</span>
      {(t.status === 'draft' || t.status === 'pending') && isAdmin && <button onClick={() => submit(t.id)}>Submit to Meta</button>}</div>)}
  </>);
}

function CampaignsPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data } = useData<Campaign[]>('/campaigns');
  const { data: templates } = useData<Template[]>('/templates');
  const rows = (data || []).filter((c) => !projectId || c.projectId === projectId);
  const projectTemplates = (templates || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', templateId: '', audienceTag: '', params: '' });
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [testWaId, setTestWaId] = useState('');
  const [msg, setMsg] = useState('');
  async function act(id: string, action: string) {
    try { await api(`/campaigns/${id}/${action}`, { method: 'POST', body: {} }); setMsg(`${action} done — refresh for status.`); }
    catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); }
  }
  async function create() {
    try {
      await api('/campaigns', { method: 'POST', body: {
        projectId, name: form.name, templateId: form.templateId || projectTemplates[0]?.id,
        audienceTag: form.audienceTag || undefined,
        params: form.params.split('|').map((x) => x.trim()),
      } });
      setMsg('Campaign created as draft — use Preview before sending. Refresh to see it.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  async function showPreview(id: string) {
    try { setPreview(await api<CampaignPreview>(`/campaigns/${id}/preview?sample=5`)); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Preview failed'); }
  }
  async function testSend(id: string) {
    try {
      const r = await api<{ mock: boolean; renderedBody: string; note: string }>(
        `/campaigns/${id}/test-send`, { method: 'POST', body: { waId: testWaId } });
      setMsg(`Test ${r.mock ? '(mock) ' : ''}sent: "${r.renderedBody}" — ${r.note}`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Test send failed'); }
  }
  return (<><h2>Campaigns</h2>{msg && <p className="muted">{msg}</p>}
    {isAdmin && <div className="panel"><strong>New campaign</strong>
      <span className="muted"> Params separated by | — tokens {'{{name}}'} and {'{{business}}'} fill per customer.</span>
      <div className="composer">
        <input aria-label="Campaign name" placeholder="Campaign name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select value={form.templateId} onChange={(e) => setForm({ ...form, templateId: e.target.value })}>
          {projectTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.status})</option>)}
        </select>
        <input aria-label="Audience tag (blank = all opted-in)" placeholder="Audience tag (blank = all opted-in)" value={form.audienceTag} onChange={(e) => setForm({ ...form, audienceTag: e.target.value })} />
        <input aria-label="Params e.g. {{name}}|{{business}}|20% off today" placeholder="Params e.g. {{name}}|{{business}}|20% off today" value={form.params} onChange={(e) => setForm({ ...form, params: e.target.value })} />
        <button onClick={create}>Create draft</button>
      </div>
      <div className="composer">
        <input aria-label="Your own WhatsApp number for test-send (91)" placeholder="Your own WhatsApp number for test-send (91…)" value={testWaId} onChange={(e) => setTestWaId(e.target.value)} />
      </div></div>}
    {preview && <div className="panel"><strong>Preview — {preview.template.name} ({preview.template.status})</strong>
      <p className="muted">{preview.recipientCount} recipients · {preview.excludedOptedOut} opted-out excluded ·
        ₹{(preview.unitCostPaise / 100).toFixed(2)}/message · total ₹{(preview.totalCostPaise / 100).toFixed(2)} ·
        wallet ₹{(preview.walletBalancePaise / 100).toFixed(2)}
        {preview.walletSufficient ? ' (sufficient)' : ` (short by ₹${(preview.shortfallPaise / 100).toFixed(2)})`}
        {preview.templateApproved ? '' : ' · template not approved yet'}
        {preview.canSend ? ' · ready to send' : ' · cannot send yet'}</p>
      {preview.sample.map((x) => <div className="row" key={x.contactId}><span>{x.name || `+${x.waId}`}</span><span>{x.renderedBody}</span></div>)}
      {preview.sample.length === 0 && <p className="muted">No opted-in recipients in this audience.</p>}
    </div>}
    {rows.map((c) => <div className="row" key={c.id}><span>{c.name}</span><span>{c.status}</span><span>{c.recipientCount} recipients</span><span>₹{(c.costPaise / 100).toFixed(2)}</span>
      <span className="actions">
        <button className="ghost" onClick={() => showPreview(c.id)}>Preview</button>
        {isAdmin && <button className="ghost" onClick={() => testSend(c.id)}>Test to my number</button>}
        {(c.status === 'draft' || c.status === 'scheduled') && <button onClick={() => act(c.id, 'send')}>Send</button>}
        {c.status === 'sending' && <button onClick={() => act(c.id, 'pause')}>Pause</button>}
        {c.status === 'paused' && <button onClick={() => act(c.id, 'resume')}>Resume</button>}
        {!['sent', 'cancelled'].includes(c.status) && <button onClick={() => act(c.id, 'cancel')}>Cancel</button>}
      </span></div>)}
    {rows.length === 0 && <p className="muted">No campaigns yet for this project. Campaigns send approved templates to opted-in contacts only, wallet-checked first.</p>}
  </>);
}

function ProductsPage({ projectId }: { projectId: string | null }) {
  const { data } = useData<Product[]>(projectId ? `/products?projectId=${projectId}` : '/products', [projectId]);
  const [form, setForm] = useState({ retailerId: '', name: '', price: '' });
  const [msg, setMsg] = useState('');
  const [report, setReport] = useState<CatalogSyncReport | null>(null);
  async function catalogAct(action: 'sync' | 'pull') {
    try {
      const r = await api<{ report: CatalogSyncReport }>(`/projects/${projectId}/catalog/${action}`, { method: 'POST', body: {} });
      setReport(r.report);
      setMsg(action === 'sync' ? 'Catalogue pushed to Meta.' : 'Catalogue status pulled from Meta.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Catalogue sync failed'); }
  }
  async function create() {
    try {
      await api('/products', { method: 'POST', body: {
        projectId, retailerId: form.retailerId, name: form.name,
        pricePaise: Math.round(Number(form.price || 0) * 100),
      } });
      setMsg('Product created — refresh to see it.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  return (<><h2>Products / Catalogue</h2>
    <div className="panel"><strong>Add product</strong>
      <div className="composer">
        <input aria-label="SKU (retailer id)" placeholder="SKU (retailer id)" value={form.retailerId} onChange={(e) => setForm({ ...form, retailerId: e.target.value })} />
        <input aria-label="Name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input aria-label="Price ₹" placeholder="Price ₹" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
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
      <span>₹{(p.pricePaise / 100).toFixed(2)}</span><span>{p.availability}</span><span>{p.active ? 'active' : 'inactive'}</span><span>{report?.products.find((x) => x.id === p.id)?.catalogSyncStatus || ''}</span></div>)}
  </>);
}

function ReportsPage() {
  const { data, error } = useData<ReportSummary>('/reports/summary');
  return (<><h2>Reports</h2>{error && <p className="error" role="alert">{error}</p>}
    <div className="cards">
      <Card label="Messages" value={data?.messages.total} />
      <Card label="Bookings" value={data?.bookings.total} />
      <Card label="Contacts" value={data?.contacts.total} />
      <Card label="Opt-outs" value={data?.contacts.optOutsInRange} />
      <Card label="Wallet top-ups" value={data ? `₹${(data.wallet.topUpsPaise / 100).toFixed(2)}` : undefined} />
      <Card label="Meta spend (debited)" value={data ? `₹${(data.wallet.debitedPaise / 100).toFixed(2)}` : undefined} />
      <Card label="Reconciliation diff" value={data ? `₹${(data.wallet.differencePaise / 100).toFixed(2)}` : undefined} />
    </div>
    <p className="muted">Reconciliation difference must be ₹0.00 — wallet debits vs expected Meta-category spend.</p>
  </>);
}

function BillingPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const [data, setData] = useState<BillingView | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [topupRs, setTopupRs] = useState('500');
  const [pendingOrder, setPendingOrder] = useState<{ id: string; invoiceNumber: string; label: string } | null>(null);
  const [reference, setReference] = useState('');
  const [referenceError, setReferenceError] = useState('');
  const [referenceBusy, setReferenceBusy] = useState(false);
  const load = () => { api<BillingView>('/billing').then(setData).catch((e) => setError(e.message)); };
  useEffect(load, []);
  async function order(body: Record<string, unknown>, label: string) {
    try {
      const o = await api<{ id: string; invoiceNumber: string }>('/billing/orders', { method: 'POST', body });
      setReference(''); setReferenceError('');
      setPendingOrder({ id: o.id, invoiceNumber: o.invoiceNumber, label });
      load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Order failed'); }
  }
  async function submitReference() {
    if (!pendingOrder) return;
    const ref = reference.trim();
    if (ref.length < 4) { setReferenceError('Enter the UPI/bank transaction reference (at least 4 characters).'); return; }
    setReferenceBusy(true); setReferenceError('');
    try {
      await api(`/billing/orders/${pendingOrder.id}/reference`,
        { method: 'POST', body: { reference: ref } });
      setMsg(`Reference submitted for ${pendingOrder.invoiceNumber}. Activation after Akspira verifies receipt.`);
      setPendingOrder(null); load();
    } catch (e) {
      setReferenceError(e instanceof Error ? e.message : 'Could not submit reference. Please try again.');
    } finally { setReferenceBusy(false); }
  }
  function skipReference() {
    if (pendingOrder) setMsg(`Invoice ${pendingOrder.invoiceNumber} pending — submit the payment reference to activate.`);
    setPendingOrder(null);
  }
  return (<><h2>Billing</h2>{error && <p className="error" role="alert">{error}</p>}{msg && <p className="muted">{msg}</p>}
    {(data?.alerts || []).map((a, i) => (
      <p key={i} className={a.severity === 'critical' ? 'error' : 'muted'}>{a.message}</p>
    ))}
    <div className="cards">
      <Card label="Plan" value={data?.plan} />
      <Card label="Status" value={data?.subscriptionStatus} />
      <Card label="Trial ends" value={data?.trialEndsAt?.slice(0, 10) || '—'} />
      <Card label="Period ends" value={data?.currentPeriodEndsAt?.slice(0, 10) || '—'} />
      <Card label="Contacts used" value={data ? `${data.usage.contacts} / ${data.quotas.contacts ?? '∞'}` : undefined} />
      <Card label="Messages this month" value={data ? `${data.usage.messagesThisMonth} / ${data.quotas.messagesPerMonth ?? '∞'}` : undefined} />
    </div>
    {data?.metaRatesWarning && <p className="error">{data.metaRatesWarning}</p>}
    <p className="muted">{data?.manualPaymentNote}</p>
    {isAdmin && <div className="actions">
      {(data?.catalog || []).map((c) => (
        <button key={c.plan} onClick={() => order({ kind: 'subscription', plan: c.plan }, c.label)}>
          {c.label} — ₹{(c.pricePaise / 100).toLocaleString('en-IN')}/month
        </button>
      ))}
    </div>}
    {isAdmin && projectId && <div className="actions">
      <input aria-label="Top-up ₹" placeholder="Top-up ₹" value={topupRs} onChange={(e) => setTopupRs(e.target.value)} />
      <button onClick={() => order(
        { kind: 'wallet_topup', projectId, amountPaise: Math.round(Number(topupRs) * 100) }, 'Wallet top-up')}>
        Create wallet top-up invoice
      </button>
    </div>}
    <h3>Invoices / orders</h3>
    {(data?.orders || []).map((o) => (
      <div className="row" key={o.id}><span>{o.invoiceNumber}</span><span>{o.kind}{o.plan ? ` ${o.plan}` : ''}</span>
        <span>₹{(o.amountPaise / 100).toFixed(2)}</span><span>{o.status}</span><span>{o.reference || 'no reference'}</span></div>
    ))}
    {data && data.orders.length === 0 && <p className="muted">No billing orders yet.</p>}
    {pendingOrder && (
      <Modal title="Submit payment reference" busy={referenceBusy}
        description={`${pendingOrder.label} invoice ${pendingOrder.invoiceNumber} created. Pay by UPI/bank, then enter the transaction reference. Activation happens after Akspira verifies receipt.`}
        onClose={skipReference}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void submitReference(); }}>
          <label htmlFor="payment-reference">UPI / bank transaction reference</label>
          <input id="payment-reference" autoComplete="off" inputMode="text"
            placeholder="e.g. UPI ref 412345678901" value={reference} disabled={referenceBusy}
            aria-invalid={!!referenceError}
            aria-describedby={referenceError ? 'payment-reference-error' : undefined}
            onChange={(e) => { setReference(e.target.value); setReferenceError(''); }} />
          <FieldError id="payment-reference-error" message={referenceError} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={referenceBusy} onClick={skipReference}>Submit later</button>
            <button type="submit" disabled={referenceBusy || reference.trim().length < 4}>
              {referenceBusy ? 'Submitting…' : 'Submit reference'}
            </button>
          </div>
        </form>
      </Modal>
    )}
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
      <input aria-label="Filter actor (email/system)" placeholder="Filter actor (email/system)" value={actor} onChange={(e) => setActor(e.target.value)} />
      <input aria-label="Filter action (e.g. campaign)" placeholder="Filter action (e.g. campaign)" value={action} onChange={(e) => setAction(e.target.value)} />
      <button onClick={load}>Filter</button>
    </div>{msg && <p className="muted">{msg}</p>}
    {entries.map((e) => <div className="row" key={e.id}><span>{e.createdAt}</span><span>{e.actor}</span>
      <span>{e.action}</span><span>{e.detail}</span></div>)}
  </>);
}

function BookingsPage({ projectId }: { projectId: string | null }) {
  const [rows, setRows] = useState<Booking[]>([]);
  const [filter, setFilter] = useState<'confirmed' | 'cancelled' | 'completed' | 'all'>('confirmed');
  const [msg, setMsg] = useState('');
  const [rescheduling, setRescheduling] = useState<Booking | null>(null);
  const [newWhen, setNewWhen] = useState('');
  const [rescheduleError, setRescheduleError] = useState('');
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  async function load() {
    const q = new URLSearchParams();
    if (projectId) q.set('projectId', projectId);
    if (filter !== 'all') q.set('status', filter);
    setRows(await api<Booking[]>(`/bookings?${q.toString()}`));
  }
  useEffect(() => { load().catch((e) => setMsg(e.message)); }, [projectId, filter]); // eslint-disable-line
  async function act(id: string, action: 'cancel' | 'complete') {
    try {
      await api(`/bookings/${id}/${action}`, { method: 'POST', body: {} });
      setMsg(`${action} done.`); await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); }
  }
  function openReschedule(b: Booking) {
    setRescheduling(b); setRescheduleError('');
    const d = new Date(b.appointmentAt);
    const pad = (n: number) => String(n).padStart(2, '0');
    setNewWhen(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
  }
  async function submitReschedule() {
    if (!rescheduling) return;
    const when = new Date(newWhen);
    if (!newWhen || Number.isNaN(when.getTime())) { setRescheduleError('Choose a valid date and time.'); return; }
    if (when.getTime() <= Date.now()) { setRescheduleError('Choose a future date and time.'); return; }
    setRescheduleBusy(true); setRescheduleError('');
    try {
      await api(`/bookings/${rescheduling.id}/reschedule`,
        { method: 'POST', body: { appointmentAt: when.toISOString() } });
      setMsg('Booking rescheduled. Reminder will follow the new time.');
      setRescheduling(null); await load();
    } catch (e) {
      setRescheduleError(e instanceof Error ? e.message : 'Reschedule failed. Pick another slot inside opening hours.');
    } finally { setRescheduleBusy(false); }
  }
  return (<><h2>Bookings</h2>
    <div className="actions">
      {(['confirmed', 'cancelled', 'completed', 'all'] as const).map((f) => (
        <button key={f} className={filter === f ? '' : 'ghost'} onClick={() => setFilter(f)}>{f}</button>
      ))}
      <button className="ghost" onClick={() => load()}>Refresh</button>
      {msg && <span className="muted">{msg}</span>}
    </div>
    {rows.map((b) => <div className="row" key={b.id}>
      <span>{new Date(b.appointmentAt).toLocaleString()}</span>
      <span>{b.customerName}</span><span>{b.serviceName || b.treatment}</span><span>{b.status}</span>
      {b.status === 'confirmed' && <span className="actions">
        <button className="ghost" onClick={() => openReschedule(b)}>Reschedule</button>
        <button className="ghost" onClick={() => act(b.id, 'complete')}>Complete</button>
        <button className="ghost" onClick={() => act(b.id, 'cancel')}>Cancel</button>
      </span>}
    </div>)}
    {rows.length === 0 && <p className="muted">No {filter} bookings for this project. Double-booking and outside-hours times are rejected automatically.</p>}
    {rescheduling && (
      <Modal title="Reschedule booking" busy={rescheduleBusy}
        description={`${rescheduling.customerName} · ${rescheduling.serviceName || rescheduling.treatment} · currently ${new Date(rescheduling.appointmentAt).toLocaleString()}. Pick a new slot inside opening hours — double-booked times are rejected.`}
        onClose={() => setRescheduling(null)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void submitReschedule(); }}>
          <label htmlFor="reschedule-when">New date and time</label>
          <input id="reschedule-when" type="datetime-local" value={newWhen} disabled={rescheduleBusy}
            aria-invalid={!!rescheduleError}
            aria-describedby={rescheduleError ? 'reschedule-error' : undefined}
            onChange={(e) => { setNewWhen(e.target.value); setRescheduleError(''); }} />
          <FieldError id="reschedule-error" message={rescheduleError} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={rescheduleBusy}
              onClick={() => setRescheduling(null)}>Cancel</button>
            <button type="submit" disabled={rescheduleBusy || !newWhen}>
              {rescheduleBusy ? 'Rescheduling…' : 'Reschedule'}
            </button>
          </div>
        </form>
      </Modal>
    )}
  </>);
}

function BusinessSettingsForm({ projectId, isAdmin }: { projectId: string; isAdmin: boolean }) {
  const [form, setForm] = useState<ProjectSettings | null>(null);
  const [servicesText, setServicesText] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    api<ProjectSettings>(`/projects/${projectId}/settings`).then((st) => {
      setForm(st);
      setServicesText(st.services.map((x) => `${x.name} | ${x.pricePaise / 100}`).join('\n'));
    }).catch((e) => setMsg(e.message));
  }, [projectId]);
  if (!form) return <p className="muted">{msg || 'Loading business settings…'}</p>;
  const set = (patch: Partial<ProjectSettings>) => setForm({ ...form, ...patch });
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  async function save() {
    try {
      const services = servicesText.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const [name, price] = line.split('|').map((x) => x.trim());
        return { name, pricePaise: Math.round(Number(price || 0) * 100) };
      });
      const saved = await api<ProjectSettings>(`/projects/${projectId}/settings`, {
        method: 'PATCH',
        body: { ...form, services },
      });
      setForm(saved);
      setMsg('Business settings saved. The WhatsApp flow uses these immediately.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Save failed'); }
  }
  async function provisionPack() {
    try {
      const r = await api<{ created: string[]; note: string }>(
        `/projects/${projectId}/template-pack/provision`, { method: 'POST', body: {} });
      setMsg(r.created.length
        ? `Template pack created (pending): ${r.created.join(', ')}. ${r.note}`
        : `Template pack already exists. ${r.note}`);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Provision failed'); }
  }
  return (<div className="panel">
    <strong>Business settings — WhatsApp flow</strong>
    <span className="muted"> Package: {form.package}
      {form.planAllowsBooking ? ' (booking/reminders included)' : ' (reply only — booking/reminders need Growth)'}</span>
    <div className="composer">
      <input aria-label="Business name" autoComplete="organization" placeholder="Business name" value={form.businessName} disabled={!isAdmin}
        onChange={(e) => set({ businessName: e.target.value })} />
      <select value={form.language} disabled={!isAdmin} onChange={(e) => set({ language: e.target.value as ProjectSettings['language'] })}>
        <option value="tanglish">Tanglish</option><option value="en">English</option><option value="ta">Tamil</option>
      </select>
      <input aria-label="Timezone" placeholder="Timezone" value={form.timezone} disabled={!isAdmin}
        onChange={(e) => set({ timezone: e.target.value })} />
      <input aria-label="Human-help keyword" placeholder="Human-help keyword" value={form.humanHelpKeyword} disabled={!isAdmin}
        onChange={(e) => set({ humanHelpKeyword: e.target.value })} />
    </div>
    <textarea aria-label="Greeting (blank = auto welcome with business name)" placeholder="Greeting (blank = auto welcome with business name)" rows={2}
      value={form.greeting} disabled={!isAdmin} onChange={(e) => set({ greeting: e.target.value })} />
    <textarea placeholder={'Services, one per line: Name | Price ₹\nHaircut | 300\nBeard Trim | 150'} rows={5}
      value={servicesText} disabled={!isAdmin} onChange={(e) => setServicesText(e.target.value)} />
    <div className="composer">
      <input aria-label="Location / address" placeholder="Location / address" value={form.location} disabled={!isAdmin}
        onChange={(e) => set({ location: e.target.value })} />
      <input aria-label="Timings text (blank = auto from hours)" placeholder="Timings text (blank = auto from hours)" value={form.timingsText} disabled={!isAdmin}
        onChange={(e) => set({ timingsText: e.target.value })} />
      <input aria-label="Google review link (https://)" placeholder="Google review link (https://…)" value={form.reviewLink || ''} disabled={!isAdmin}
        onChange={(e) => set({ reviewLink: e.target.value || null })} />
    </div>
    <div>
      {form.hours.map((h) => (
        <div className="row" key={h.day}><span>{dayNames[h.day]}</span>
          <label><input type="checkbox" checked={!h.closed} disabled={!isAdmin}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, closed: !e.target.checked } : x) })} /> open</label>
          <input type="time" value={h.open} disabled={!isAdmin || h.closed}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, open: e.target.value } : x) })} />
          <input type="time" value={h.close} disabled={!isAdmin || h.closed}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, close: e.target.value } : x) })} />
        </div>
      ))}
    </div>
    <div className="composer">
      <label><input type="checkbox" checked={form.bookingEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ bookingEnabled: e.target.checked })} /> Booking</label>
      <label><input type="checkbox" checked={form.remindersEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ remindersEnabled: e.target.checked })} /> Reminders</label>
      <label><input type="checkbox" checked={form.reviewEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ reviewEnabled: e.target.checked })} /> Review request</label>
      <label>Slot mins <input type="number" min={5} max={480} value={form.slotDurationMinutes} disabled={!isAdmin}
        onChange={(e) => set({ slotDurationMinutes: Number(e.target.value) })} /></label>
      <label>Capacity <input type="number" min={1} max={100} value={form.slotCapacity} disabled={!isAdmin}
        onChange={(e) => set({ slotCapacity: Number(e.target.value) })} /></label>
    </div>
    {isAdmin && <div className="actions">
      <button onClick={save}>Save business settings</button>
      <button className="ghost" onClick={provisionPack}>Provision template pack</button>
    </div>}
    {msg && <p className="muted">{msg}</p>}
  </div>);
}

function SettingsPage({ project, isAdmin }: { project: Project | null; isAdmin: boolean }) {
  const { data } = useData<{ user: { email: string; role: string }; tenant: { name: string; plan: string } }>('/me');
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
    {project && <BusinessSettingsForm projectId={project.id} isAdmin={isAdmin} />}
    <h3>WhatsApp connection — {project?.name || 'no project selected'} (embedded signup)</h3>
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
        <input aria-label="6-digit PIN" placeholder="6-digit PIN" inputMode="numeric" maxLength={6} value={pin}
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
