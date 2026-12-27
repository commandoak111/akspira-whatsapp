import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { api, downloadContactsCsv, downloadReportCsv, getAccessToken, getProjectId, logout, saveSession, setProjectId, type Campaign, type Contact, type Conversation, type Dashboard, type Message, type OnboardingStatus, type Product, type Project, type ReportSummary, type Session, type Template, type SignupConfig, type CatalogSyncReport, type AuditEntry, type User, type ProjectSettings, type Booking, type CampaignPreview, type BillingView, type UserInvite, type FailedMessage } from './api';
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
  // Mobile bottom nav is horizontally scrollable: keep the active item visible.
  useEffect(() => {
    if (window.innerWidth > 720) return;
    document.querySelector('aside nav button.active')
      ?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [route]);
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

/** Plain-language empty state: what this screen is for + the next step. */
function EmptyState({ title, children, action }: {
  title: string; children?: ReactNode; action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <strong>{title}</strong>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

/** Error with a way out — never a dead-end message. */
function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  if (!message) return null;
  return (
    <div className="error error-banner" role="alert">
      <span>{message}</span>
      {onRetry && <button type="button" className="ghost mini" onClick={onRetry}>Try again</button>}
    </div>
  );
}

function SkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <div className="cards" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="card skeleton" aria-hidden="true"><span>&nbsp;</span><strong>&nbsp;</strong></div>
      ))}
    </div>
  );
}

function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="row skeleton" aria-hidden="true"><span>&nbsp;</span></div>
      ))}
    </div>
  );
}

const rs = (paise: number) => `₹${(paise / 100).toFixed(2)}`;
const fmtWhen = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
/** draft -> Draft, pending_verification -> Pending verification */
const humanStatus = (v?: string | null) =>
  v ? v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—';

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
  const [shellLoading, setShellLoading] = useState(true);
  const [shellError, setShellError] = useState('');

  async function loadShell() {
    setShellLoading(true); setShellError('');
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
    } catch (e) {
      // Only an auth failure should log the user out; a network/server
      // blip gets a retry instead of silently dropping the session.
      const message = e instanceof Error ? e.message : '';
      if (/401|unauthor|invalid token|session/i.test(message)) setToken(null);
      else setShellError(message || 'Could not load your workspace. Check your connection and try again.');
    } finally { setShellLoading(false); }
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
        <ErrorBanner message={shellError} onRetry={() => void loadShell()} />
        {shellLoading && !me && <SkeletonCards count={4} />}
        {!shellLoading && projects.length === 0 && route !== 'dashboard' && (
          <EmptyState title="Create your first project to get started"
            action={isAdmin
              ? <button onClick={openCreateProject}>+ New project</button>
              : <p className="muted">Ask your workspace owner/admin to create a project for your business.</p>}>
            One project = one business and one WhatsApp number. Contacts, inbox,
            bookings and campaigns all live inside a project.
          </EmptyState>
        )}
        {route === 'dashboard' && <DashboardPage project={project} go={go} onCreateProject={isAdmin ? openCreateProject : undefined} />}
        {route === 'inbox' && <InboxPage projectId={project?.id || null} onUnread={setUnread} />}
        {route === 'contacts' && <ContactsPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'flows' && <FlowsPage projectId={project?.id || null} />}
        {route === 'bookings' && <BookingsPage projectId={project?.id || null} />}
        {route === 'templates' && <TemplatesPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'campaigns' && <CampaignsPage projectId={project?.id || null} isAdmin={isAdmin} />}
        {route === 'products' && <ProductsPage projectId={project?.id || null} />}
        {route === 'reports' && <ReportsPage projectId={project?.id || null} isAdmin={isAdmin} />}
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
  const inviteTokenFromUrl = new URLSearchParams(
    window.location.hash.split('?')[1] || '').get('token') || '';
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset' | 'invite'>(
    inviteTokenFromUrl ? 'invite' : 'login');
  const [form, setForm] = useState({ tenantName: '', email: '', password: '', token: inviteTokenFromUrl, newPassword: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit() {
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());
    if (mode === 'register' && form.tenantName.trim().length < 2) { setError('Enter your business name.'); return; }
    if (mode !== 'reset' && !emailOk) { setError('Enter a valid email address.'); return; }
    if ((mode === 'login' || mode === 'register') && form.password.length < 8) {
      setError('Password must be at least 8 characters.'); return;
    }
    if ((mode === 'reset' || mode === 'invite') && form.newPassword.length < 8) {
      setError('New password must be at least 8 characters.'); return;
    }
    if ((mode === 'reset' || mode === 'invite') && !form.token.trim()) {
      setError(mode === 'invite' ? 'Paste the invite token from your workspace owner.' : 'Paste the reset token from your email.'); return;
    }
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
      } else if (mode === 'invite') {
        saveSession(await api<Session>('/auth/invites/accept', {
          method: 'POST',
          body: { token: form.token, email: form.email || undefined, password: form.newPassword },
        }));
        onAuthed();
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
      <div className="auth-tabs" role="group" aria-label="Account options">
        {(['login', 'register', 'forgot', 'invite'] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m || (m === 'forgot' && mode === 'reset')}
            className={mode === m || (m === 'forgot' && mode === 'reset') ? 'active' : ''}
            onClick={() => { setMode(m); setError(''); }}>
            {m === 'login' ? 'Login' : m === 'register' ? 'Create account' : m === 'forgot' ? 'Forgot password' : 'Accept invite'}
          </button>
        ))}
      </div>
      <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {mode === 'register' && <><label htmlFor="auth-business">Business name</label>
          <input id="auth-business" autoComplete="organization" placeholder="e.g. Sri Dental Care" value={form.tenantName} onChange={set('tenantName')} /></>}
        {mode !== 'reset' && <><label htmlFor="auth-email">Email</label>
          <input id="auth-email" autoComplete="email" placeholder="you@business.in" type="email" inputMode="email" value={form.email} onChange={set('email')} /></>}
        {(mode === 'login' || mode === 'register') && <><label htmlFor="auth-password">Password</label>
          <input id="auth-password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder="Minimum 8 characters" type="password" value={form.password}
            onChange={set('password')} /></>}
        {mode === 'reset' && <>
          <label htmlFor="auth-token">Reset token</label>
          <input id="auth-token" autoComplete="one-time-code" placeholder="Reset token from email" value={form.token} onChange={set('token')} />
          <label htmlFor="auth-new-password">New password</label>
          <input id="auth-new-password" autoComplete="new-password" placeholder="Minimum 8 characters" type="password" value={form.newPassword} onChange={set('newPassword')} />
        </>}
        {mode === 'invite' && <>
          <label htmlFor="auth-invite-token">Invite token</label>
          <input id="auth-invite-token" autoComplete="one-time-code" placeholder="Invite token from your workspace owner" value={form.token} onChange={set('token')} />
          <label htmlFor="auth-set-password">Set password</label>
          <input id="auth-set-password" autoComplete="new-password" placeholder="Minimum 8 characters" type="password" value={form.newPassword} onChange={set('newPassword')} />
        </>}
        <button type="submit" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Login' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset token' : mode === 'invite' ? 'Accept invite & login' : 'Reset password'}
        </button>
        {mode === 'forgot' && <button type="button" className="link" onClick={() => setMode('reset')}>I already have a reset token</button>}
        {demo && mode === 'login' && (
          <button type="button" className="link" onClick={() => setForm((f) => ({ ...f, email: 'demo@akspira.local', password: 'demo-password' }))}>
            Fill local demo login
          </button>
        )}
      </form>
      {notice && <p className="muted" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </main>
  );
}

function useData<T>(path: string, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<T>(path)
      .then((d) => { if (!cancelled) { setData(d); setError(''); } })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Loading failed. Please try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [...deps, nonce]); // eslint-disable-line
  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

function DashboardPage({ project, go, onCreateProject }: {
  project: Project | null; go: (r: Route) => void; onCreateProject?: () => void;
}) {
  const { data, error, loading, reload } = useData<Dashboard>('/dashboard');
  const steps = [
    { done: !!project, label: 'Create a project for your business',
      hint: 'One project = one business and one WhatsApp number.',
      action: onCreateProject ? <button className="mini" onClick={onCreateProject}>+ New project</button> : null },
    { done: !!project?.metaConnected, label: 'Connect your WhatsApp number',
      hint: project?.metaConnected
        ? `Connected${project.displayPhone ? ` — ${project.displayPhone}` : ''}.`
        : 'Until this is done the app runs in mock mode and no real messages go out.',
      action: project && !project.metaConnected
        ? <button className="mini ghost" onClick={() => go('settings')}>Connect in Settings</button> : null },
    { done: (data?.contacts ?? 0) > 0, label: 'Add your customers',
      hint: 'Import a CSV of opted-in customers, or they appear automatically when they message you.',
      action: (data?.contacts ?? 0) === 0
        ? <button className="mini ghost" onClick={() => go('contacts')}>Import contacts</button> : null },
    { done: (data?.conversations ?? 0) > 0, label: 'Reply from the inbox',
      hint: 'Customer messages, bot handoff and template sends all happen in Inbox.',
      action: <button className="mini ghost" onClick={() => go('inbox')}>Open inbox</button> },
  ];
  const showChecklist = !loading && steps.some((x) => !x.done);
  return (<>
    <h2>Dashboard</h2>
    <ErrorBanner message={error} onRetry={reload} />
    {showChecklist && (
      <div className="panel checklist">
        <strong>Getting started</strong>
        <span className="muted"> Finish these steps and your WhatsApp system is live.</span>
        <ol>
          {steps.map((step) => (
            <li key={step.label} className={step.done ? 'done' : ''}>
              <span className="check" aria-hidden="true">{step.done ? '✓' : '○'}</span>
              <span className="step-text"><strong>{step.label}</strong>
                <span className="muted">{step.hint}</span></span>
              {step.action}
            </li>
          ))}
        </ol>
      </div>
    )}
    {loading && !data ? <SkeletonCards count={6} /> : (
    <div className="cards">
      <Card label="Contacts" value={data?.contacts} hint="Customers saved" />
      <Card label="Conversations" value={data?.conversations} hint="Chats so far" />
      <Card label="Unread chats" value={data?.unreadConversations} hint="Waiting for a reply" />
      <Card label="Bookings" value={data?.bookings} hint="Appointments taken" />
      <Card label="Wallet balance" value={data ? rs(data.walletBalancePaise) : undefined} hint="For Meta message charges" />
      <Card label="Messages waiting" value={data?.queuedJobs} hint="Queued to send" />
      <Card label="Failed messages" value={data?.failedMessages} hint="See Reports to retry" />
    </div>)}
    {(data?.billingAlerts || []).map((a, i) => (
      <p key={i} className={a.severity === 'critical' ? 'error' : 'muted'}>{a.severity === 'critical' ? '⚠ ' : ''}{a.message}</p>
    ))}
    <p className="muted">Packages: Starter ₹2,500 reply only · Growth ₹4,999 booking/reminder/review · Premium ₹7,999 repeat sales. Meta message charges are separate and come from your wallet.</p>
  </>);
}
function Card({ label, value, hint }: { label: string; value?: number | string; hint?: string }) {
  return <div className="card"><span>{label}</span><strong>{value ?? '…'}</strong>{hint && <small className="card-hint">{hint}</small>}</div>;
}

function InboxPage({ projectId, onUnread }: { projectId: string | null; onUnread: (n: number) => void }) {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<{ conversation: Conversation; messages: Message[] } | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [reply, setReply] = useState('');
  const [filter, setFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [msg, setMsg] = useState('');
  const [live, setLive] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [templateParams, setTemplateParams] = useState('');
  const [search, setSearch] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const paneRef = useRef<HTMLDivElement>(null);

  async function loadList() {
    const q = new URLSearchParams();
    if (projectId) q.set('projectId', projectId);
    if (filter !== 'all') q.set('status', filter);
    const rows = await api<Conversation[]>(`/conversations?${q.toString()}`);
    setConvs(rows);
    setListError('');
    setUpdatedAt(new Date());
    onUnread(rows.reduce((n, c) => n + c.unreadCount, 0));
    return rows;
  }
  useEffect(() => {
    setListLoading(true);
    loadList()
      .catch((e) => setListError(e instanceof Error ? e.message : 'Could not load conversations.'))
      .finally(() => setListLoading(false));
  }, [projectId, filter]); // eslint-disable-line
  useEffect(() => { api<User[]>('/users').then(setUsers).catch(() => {}); }, []);
  useEffect(() => {
    api<Template[]>('/templates')
      .then((rows) => setTemplates(rows.filter((t) =>
        t.status === 'approved' && (!projectId || t.projectId === projectId))))
      .catch(() => {});
  }, [projectId]);
  // Near-realtime inbox: poll list + open thread every 5s while visible.
  // Reply draft state is separate, so polling never eats typed text.
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      loadList().catch(() => {});
      if (selected) {
        api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${selected}`)
          .then(setThread).catch(() => {});
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [live, selected, projectId, filter]); // eslint-disable-line

  async function open(id: string) {
    setSelected(id);
    try {
      const t = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`);
      setThread(t);
      // On mobile the thread sits below the list — bring it into view.
      if (window.innerWidth <= 860) paneRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (t.conversation.unreadCount > 0) {
        await api(`/conversations/${id}/read`, { method: 'POST', body: {} });
        await loadList();
      }
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not open that conversation.'); }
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
  const needle = search.trim().toLowerCase();
  const visibleConvs = convs.filter((c) =>
    (!unreadOnly || c.unreadCount > 0) &&
    (!needle || (c.contactName || '').toLowerCase().includes(needle)
      || (c.contactWaId || '').includes(needle.replace(/\D/g, '') || needle)
      || (c.lastMessagePreview || '').toLowerCase().includes(needle)));

  return (<><h2>Inbox</h2>
    <ErrorBanner message={listError} onRetry={() => void loadList().catch(() => {})} />
    <div className="composer inbox-search">
      <input type="search" aria-label="Search conversations by name, number or message"
        placeholder="Search name, phone number or message…" value={search}
        onChange={(e) => setSearch(e.target.value)} />
      <button type="button" className={unreadOnly ? '' : 'ghost'} aria-pressed={unreadOnly}
        onClick={() => setUnreadOnly(!unreadOnly)}>Unread only</button>
    </div>
    <div className="actions" role="group" aria-label="Conversation status filter">
      {(['open', 'closed', 'all'] as const).map((f) => (
        <button key={f} aria-pressed={filter === f} className={filter === f ? '' : 'ghost'} onClick={() => setFilter(f)}>{humanStatus(f)}</button>
      ))}
      <button className="ghost" onClick={() => loadList().catch((e) => setListError(e.message))}>Refresh</button>
      <button className="ghost" aria-pressed={live} onClick={() => setLive(!live)}>
        {live ? 'Live updates on (5s)' : 'Live updates off'}
      </button>
      {updatedAt && <span className="muted">Updated {updatedAt.toLocaleTimeString('en-IN')}</span>}
      {msg && <span className="muted" role="status">{msg}</span>}
    </div>
    <div className="inbox">
      <div className="thread-list">
        {listLoading && convs.length === 0 && <SkeletonRows count={4} />}
        {visibleConvs.map((c) => (
          <button key={c.id} aria-current={selected === c.id || undefined}
            aria-label={`${c.contactName || `+${c.contactWaId || ''}`}${c.unreadCount > 0 ? `, ${c.unreadCount} unread` : ''}`}
            className={`thread-row ${selected === c.id ? 'active' : ''}`} onClick={() => open(c.id)}>
            <span className="thread-head">
              <strong>{c.contactName || `+${c.contactWaId || ''}`}</strong>
              {c.unreadCount > 0 && <span className="badge" aria-hidden="true">{c.unreadCount}</span>}
              <span className="thread-time">{fmtWhen(c.lastMessageAt)}</span>
            </span>
            <span className="muted">{c.lastMessageDirection === 'out' ? 'You: ' : ''}{c.lastMessagePreview || 'No messages yet'}</span>
            <span className="muted">{humanStatus(c.status)}{c.botPaused ? ' · bot paused (you are handling)' : ' · bot replying'}{c.assignedTo ? ` · ${c.assignedTo}` : ' · unassigned'}</span>
          </button>
        ))}
        {!listLoading && convs.length === 0 && (
          <EmptyState title={`No ${filter} conversations yet`}>
            When a customer messages your WhatsApp number, the chat appears here.
            Make sure the number is connected in Settings.
          </EmptyState>)}
        {!listLoading && convs.length > 0 && visibleConvs.length === 0 && (
          <EmptyState title="No chats match your search"
            action={<button className="ghost mini" onClick={() => { setSearch(''); setUnreadOnly(false); }}>Clear search</button>}>
            Try a different name or number, or turn off “Unread only”.
          </EmptyState>)}
      </div>
      <div className="thread-pane" ref={paneRef}>
        {!conv && <EmptyState title="Select a conversation">
          Pick a chat on the left to read and reply. Replying pauses the bot
          for that customer so you can handle them personally.
        </EmptyState>}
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
                <small>{m.direction === 'out' ? `You · ${humanStatus(m.status)}` : 'Customer'} · {fmtWhen(m.createdAt)}
                  {m.errorMessage ? ` · ${m.errorMessage}` : ''}</small>
              </p>
            ))}
            {thread?.messages.length === 0 && <p className="muted">No messages yet.</p>}
          </div>
          <div className="composer">
            <input aria-label="Reply message" placeholder={conv.contactOptedIn ? 'Reply as staff (pauses bot)…' : 'Contact opted out — replies blocked'}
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
          <p className="muted">{conv.windowOpen
            ? `24-hour window open${conv.windowExpiresAt ? ` until ${new Date(conv.windowExpiresAt).toLocaleString('en-IN')}` : ''} — free-form reply allowed.`
            : '24-hour window closed — free-form reply blocked by WhatsApp. Send an approved template below.'}</p>
          <div className="panel">
            <strong>Send approved template</strong>
            <span className="muted"> Works outside the 24-hour window. Params separated by |.</span>
            <div className="composer">
              <select aria-label="Approved template" value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">Choose approved template…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.category})</option>)}
              </select>
              <input aria-label="Template params separated by |"
                placeholder={(templates.find((t) => t.id === templateId)?.paramLabels || []).join(' | ') || 'Params e.g. Priya | Akspira Dental | tomorrow 11 AM'}
                value={templateParams} onChange={(e) => setTemplateParams(e.target.value)} />
              <button disabled={!templateId || !conv.contactOptedIn} onClick={() => act(async () => {
                await api(`/conversations/${conv.id}/template`, {
                  method: 'POST',
                  body: {
                    templateId,
                    params: templateParams ? templateParams.split('|').map((x) => x.trim()) : [],
                  },
                });
                setTemplateParams('');
              }, 'Template sent. Bot paused for this thread.')}>Send template</button>
            </div>
            {templates.length === 0 && <p className="muted">No approved templates for this project yet — submit the template pack in Templates and wait for Meta approval.</p>}
            {templateId && <p className="muted">{templates.find((t) => t.id === templateId)?.body}</p>}
          </div>
        </>}
      </div>
    </div>
  </>);
}

function ContactsPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const [csv, setCsv] = useState('name,phone,tags\nPriya,9876543211,vip');
  const [msg, setMsg] = useState('');
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  async function importCsv() {
    setImporting(true);
    try {
      const r = await api<{ created: number; skipped: number; errors: unknown[] }>('/contacts/import', {
        method: 'POST', body: { projectId, csv, optInSource: 'manual-import' },
      });
      setMsg(`Imported ${r.created} new contact${r.created === 1 ? '' : 's'}, skipped ${r.skipped} (already saved or invalid), ${r.errors.length} errors.`);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed'); }
    finally { setImporting(false); }
  }
  const needle = search.trim().toLowerCase();
  const rows = (data || []).filter((c) => !needle
    || (c.name || '').toLowerCase().includes(needle)
    || c.waId.includes(needle.replace(/\D/g, '') || needle)
    || c.tags.join(' ').toLowerCase().includes(needle));
  return (<><h2>Contacts</h2>
    <ErrorBanner message={error} onRetry={reload} />
    <div className="panel">
      <strong>Import contacts (CSV)</strong>
      <span className="muted"> One customer per line: name, phone, tags. Only import people who agreed to receive WhatsApp messages from your business — anyone who replies STOP is opted out automatically.</span>
      <label htmlFor="contacts-csv" className="field-label">CSV data</label>
      <textarea id="contacts-csv" value={csv} onChange={(e) => setCsv(e.target.value)} rows={4} />
      <div className="actions"><button onClick={importCsv} disabled={importing || !csv.trim()}>
        {importing ? 'Importing…' : 'Import contacts'}</button>
      {isAdmin
        ? <button className="ghost" onClick={() => downloadContactsCsv(projectId).catch((e) => setMsg(e.message))}>Export CSV</button>
        : <span className="muted">Export is owner/admin only.</span>}</div>
      {msg && <p className="muted" role="status">{msg}</p>}
    </div>
    <div className="composer inbox-search">
      <input type="search" aria-label="Search contacts by name, number or tag"
        placeholder="Search name, phone number or tag…" value={search}
        onChange={(e) => setSearch(e.target.value)} />
      {data && <span className="muted">{rows.length} of {data.length} contacts</span>}
    </div>
    {loading && !data && <SkeletonRows />}
    {rows.map((c) => (
      <div className="row" key={c.id}>
        <span>{c.name || 'No name'}</span><span>+{c.waId}</span>
        <span>{c.tags.length ? c.tags.join(', ') : 'No tags'}</span>
        <span>{c.optedIn ? 'Opted in — can receive campaigns' : 'STOP — opted out'}</span>
      </div>))}
    {!loading && data && data.length === 0 && (
      <EmptyState title="No contacts yet">
        Import your customer list above, or wait — anyone who messages your
        WhatsApp number is saved here automatically.
      </EmptyState>)}
    {!loading && data && data.length > 0 && rows.length === 0 && (
      <EmptyState title="No contacts match your search"
        action={<button className="ghost mini" onClick={() => setSearch('')}>Clear search</button>} />)}
  </>);
}

function FlowsPage({ projectId }: { projectId: string | null }) {
  const { data: contacts, error, loading, reload } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const [text, setText] = useState('hi');
  const [log, setLog] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function simulate() {
    const contact = contacts?.[0];
    if (!contact || !text.trim()) return;
    setBusy(true); setMsg('');
    try {
      const r = await api<{ replies: Array<{ body: string }> }>('/flows/simulate', {
        method: 'POST', body: { contactId: contact.id, text },
      });
      setLog((l) => [...l, `You: ${text}`, ...r.replies.map((x) => `Akspira: ${x.body}`)]);
      setText('');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Simulator failed. It is disabled in production.'); }
    finally { setBusy(false); }
  }
  return (<><h2>Flows — booking simulator</h2>
    <p className="muted">Try your customer chat flow here before going live (demo only — disabled in production). It uses this project's business settings from the Settings page. Try: hi → Price List → Book Appointment → your name → 1 → a future date/time inside opening hours. The human-help keyword hands off to staff. STOP opts out.</p>
    <ErrorBanner message={error} onRetry={reload} />
    {!loading && contacts && contacts.length === 0 && (
      <EmptyState title="Add a contact first">
        The simulator chats as your first saved contact. Import one sample
        contact on the Contacts page, then come back here.
      </EmptyState>)}
    <div className="chat" aria-live="polite">
      {log.length === 0 && <p className="muted">No test messages yet — send “hi” below to start.</p>}
      {log.map((line, i) => <p key={i}>{line}</p>)}
    </div>
    {msg && <p className="error" role="alert">{msg}</p>}
    <div className="composer">
      <input aria-label="Test message as customer" placeholder="Type as the customer, e.g. hi"
        value={text} disabled={!contacts?.length}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && simulate()} />
      <button onClick={simulate} disabled={busy || !contacts?.length || !text.trim()}>
        {busy ? 'Sending…' : 'Send'}</button>
    </div>
  </>);
}

function TemplatesPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Template[]>('/templates');
  const rows = (data || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', category: 'utility', body: '' });
  const [msg, setMsg] = useState('');
  async function sync() {
    try {
      const r = await api<{ synced: number }>('/templates/sync', { method: 'POST', body: { projectId } });
      setMsg(`Synced ${r.synced} templates from Meta.`);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Sync failed (Meta not connected?)'); }
  }
  async function submit(id: string) {
    try { await api(`/templates/${id}/submit`, { method: 'POST', body: {} }); setMsg('Submitted to Meta for approval — approval usually takes a few minutes to a day.'); reload(); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Submit failed'); }
  }
  async function create() {
    try {
      await api('/templates', { method: 'POST', body: { projectId, ...form } });
      setMsg('Template created as pending — submit it to Meta for approval before sending.');
      setForm({ name: '', category: 'utility', body: '' });
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  return (<><h2>Templates</h2>
    <p className="muted">Templates are pre-approved messages for reaching customers outside the 24-hour reply window (reminders, offers, review requests). Meta must approve each one before it can be sent.</p>
    <ErrorBanner message={error} onRetry={reload} />
    {isAdmin && <div className="panel"><strong>New template</strong>
      <span className="muted"> Status is set by Meta approval — it starts pending, never self-approved.</span>
      <div className="composer">
        <input aria-label="Template name, lowercase with underscores" placeholder="name_like_this" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select aria-label="Template category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          <option value="utility">Utility (reminders, confirmations)</option>
          <option value="marketing">Marketing (offers)</option>
          <option value="authentication">Authentication (OTP)</option>
        </select>
        <input aria-label="Template body, use {{1}} for fill-in values" placeholder="Body, e.g. Vanakkam {{1}}, reminder…" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
        <button onClick={create} disabled={!form.name.trim() || !form.body.trim()}>Create</button>
      </div></div>}
    <div className="actions"><button onClick={sync}>Sync from Meta</button>
      {isAdmin && <button className="ghost" onClick={async () => {
        try {
          const r = await api<{ created: string[]; note: string }>(`/projects/${projectId}/template-pack/provision`, { method: 'POST', body: {} });
          setMsg(r.created.length ? `Pack created pending: ${r.created.join(', ')}.` : `Pack already exists. ${r.note}`);
          reload();
        } catch (e) { setMsg(e instanceof Error ? e.message : 'Provision failed'); }
      }}>Provision default pack</button>}
      {msg && <span className="muted">{msg}</span>}</div>
    <p className="muted">Default pack: appointment_confirmation, appointment_reminder, review_request, festive_offer — provisioned pending, send only after Meta approval.</p>
    {loading && !data && <SkeletonRows />}
    {rows.map((t) => <div className="row" key={t.id}><span>{t.name}</span><span>{humanStatus(t.category)}</span>
      <span>{humanStatus(t.status)}{t.status === 'approved' ? ' — ready to send' : t.status === 'pending' ? ' — waiting for Meta' : ''}</span><span>{t.body}</span>
      {(t.status === 'draft' || t.status === 'pending') && isAdmin &&
        <span className="actions"><button onClick={() => submit(t.id)}>Submit to Meta</button></span>}</div>)}
    {!loading && data && rows.length === 0 && (
      <EmptyState title="No templates yet for this project">
        {isAdmin
          ? 'Use “Provision default pack” above for ready-made confirmation, reminder, review and offer templates, then submit each to Meta for approval.'
          : 'Ask your workspace owner/admin to set up the template pack.'}
      </EmptyState>)}
  </>);
}

function CampaignsPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Campaign[]>('/campaigns');
  const { data: templates } = useData<Template[]>('/templates');
  const rows = (data || []).filter((c) => !projectId || c.projectId === projectId);
  const projectTemplates = (templates || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', templateId: '', audienceTag: '', params: '' });
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [testWaId, setTestWaId] = useState('');
  const [msg, setMsg] = useState('');
  const [confirming, setConfirming] = useState<{ campaign: Campaign; action: 'send' | 'cancel' } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  async function act(id: string, action: string) {
    try {
      await api(`/campaigns/${id}/${action}`, { method: 'POST', body: {} });
      setMsg(action === 'send' ? 'Campaign sending — watch the status below.'
        : action === 'cancel' ? 'Campaign cancelled. Messages already sent cannot be recalled.'
        : `${humanStatus(action)} done.`);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); }
  }
  async function runConfirmed() {
    if (!confirming) return;
    setConfirmBusy(true);
    try { await act(confirming.campaign.id, confirming.action); setConfirming(null); }
    finally { setConfirmBusy(false); }
  }
  async function create() {
    try {
      await api('/campaigns', { method: 'POST', body: {
        projectId, name: form.name, templateId: form.templateId || projectTemplates[0]?.id,
        audienceTag: form.audienceTag || undefined,
        params: form.params.split('|').map((x) => x.trim()),
      } });
      setMsg('Campaign created as draft — use Preview to check recipients and cost before sending.');
      setForm({ name: '', templateId: '', audienceTag: '', params: '' });
      reload();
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
  return (<><h2>Campaigns</h2>
    <p className="muted">Send an approved template to many opted-in customers at once (festive offers, announcements). Always Preview first — it shows who receives it and what Meta will charge your wallet.</p>
    <ErrorBanner message={error} onRetry={reload} />
    {msg && <p className="muted" role="status">{msg}</p>}
    {isAdmin && <div className="panel"><strong>New campaign</strong>
      <span className="muted"> Params separated by | — tokens {'{{name}}'} and {'{{business}}'} fill per customer.</span>
      <div className="composer">
        <input aria-label="Campaign name" placeholder="Campaign name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <select aria-label="Template for this campaign" value={form.templateId} onChange={(e) => setForm({ ...form, templateId: e.target.value })}>
          <option value="">Choose template…</option>
          {projectTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({humanStatus(t.status)})</option>)}
        </select>
        <input aria-label="Audience tag (blank = all opted-in)" placeholder="Audience tag (blank = all opted-in)" value={form.audienceTag} onChange={(e) => setForm({ ...form, audienceTag: e.target.value })} />
        <input aria-label="Params e.g. {{name}}|{{business}}|20% off today" placeholder="Params e.g. {{name}}|{{business}}|20% off today" value={form.params} onChange={(e) => setForm({ ...form, params: e.target.value })} />
        <button onClick={create} disabled={!form.name.trim() || projectTemplates.length === 0}>Create draft</button>
      </div>
      {projectTemplates.length === 0 && <p className="muted">No templates yet — create and get one approved on the Templates page first.</p>}
      <div className="composer">
        <input aria-label="Your own WhatsApp number for test-send (91)" placeholder="Your own WhatsApp number for test-send (91…)" inputMode="tel" value={testWaId} onChange={(e) => setTestWaId(e.target.value)} />
      </div>
      <p className="muted">Tip: use “Test to my number” on a campaign to see the exact message on your own phone before sending to customers.</p></div>}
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
    {loading && !data && <SkeletonRows />}
    {rows.map((c) => <div className="row" key={c.id}><span>{c.name}</span><span>{humanStatus(c.status)}</span><span>{c.recipientCount} recipients</span><span>{rs(c.costPaise)}</span>
      <span className="actions">
        <button className="ghost" onClick={() => showPreview(c.id)}>Preview</button>
        {isAdmin && <button className="ghost" disabled={!testWaId.trim()}
          title={testWaId.trim() ? undefined : 'Enter your own WhatsApp number above first'}
          onClick={() => testSend(c.id)}>Test to my number</button>}
        {(c.status === 'draft' || c.status === 'scheduled') &&
          <button onClick={() => setConfirming({ campaign: c, action: 'send' })}>Send</button>}
        {c.status === 'sending' && <button onClick={() => act(c.id, 'pause')}>Pause</button>}
        {c.status === 'paused' && <button onClick={() => act(c.id, 'resume')}>Resume</button>}
        {!['sent', 'cancelled'].includes(c.status) &&
          <button className="ghost" onClick={() => setConfirming({ campaign: c, action: 'cancel' })}>Cancel</button>}
      </span></div>)}
    {!loading && data && rows.length === 0 && (
      <EmptyState title="No campaigns yet for this project">
        Campaigns send an approved template to opted-in contacts only, and
        the wallet balance is checked before anything goes out.
      </EmptyState>)}
    {confirming && (
      <Modal busy={confirmBusy} onClose={() => setConfirming(null)}
        title={confirming.action === 'send' ? 'Send this campaign?' : 'Cancel this campaign?'}
        description={confirming.action === 'send'
          ? `“${confirming.campaign.name}” will go to ${confirming.campaign.recipientCount} opted-in customers and Meta charges will be debited from your wallet (estimated ${rs(confirming.campaign.costPaise)}). Messages already sent cannot be recalled. Use Preview first if you have not checked recipients and cost.`
          : `“${confirming.campaign.name}” will stop. Messages already sent cannot be recalled.`}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={confirmBusy}
            onClick={() => setConfirming(null)}>Go back</button>
          <button type="button" disabled={confirmBusy} onClick={() => void runConfirmed()}>
            {confirmBusy ? 'Please wait…' : confirming.action === 'send' ? 'Yes, send campaign' : 'Yes, cancel campaign'}
          </button>
        </div>
      </Modal>
    )}
  </>);
}

function ProductsPage({ projectId }: { projectId: string | null }) {
  const { data, error, loading, reload } = useData<Product[]>(projectId ? `/products?projectId=${projectId}` : '/products', [projectId]);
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
      setMsg('Product added. Sync to Meta catalogue to show it on WhatsApp.');
      setForm({ retailerId: '', name: '', price: '' });
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
  }
  return (<><h2>Products / Catalogue</h2>
    <p className="muted">Products customers can browse inside WhatsApp. Add them here, then sync to your Meta catalogue.</p>
    <ErrorBanner message={error} onRetry={reload} />
    <div className="panel"><strong>Add product</strong>
      <div className="composer">
        <input aria-label="SKU (retailer id)" placeholder="SKU (retailer id)" value={form.retailerId} onChange={(e) => setForm({ ...form, retailerId: e.target.value })} />
        <input aria-label="Name" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input aria-label="Price in rupees" placeholder="Price ₹" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        <button onClick={create} disabled={!form.retailerId.trim() || !form.name.trim() || !(Number(form.price) > 0)}>Add product</button>
      </div>
      <div className="actions">
        <button onClick={() => catalogAct('sync')}>Sync to Meta catalogue</button>
        <button onClick={() => catalogAct('pull')}>Pull status from Meta</button>
      </div>
      {report && <p className="muted">Sync: {Object.entries(report.byStatus).map(([k, v]) => `${k}=${v}`).join(' · ')}
        {report.lastSyncedAt ? ` · last ${report.lastSyncedAt}` : ''}</p>}
      {msg && <p className="muted" role="status">{msg}</p>}</div>
    {loading && !data && <SkeletonRows />}
    {(data || []).map((p) => <div className="row" key={p.id}><span>{p.name}</span><span>SKU {p.retailerId}</span>
      <span>{rs(p.pricePaise)}</span><span>{humanStatus(p.availability)}</span><span>{p.active ? 'Active' : 'Inactive'}</span><span>{report?.products.find((x) => x.id === p.id)?.catalogSyncStatus || ''}</span></div>)}
    {!loading && data && data.length === 0 && (
      <EmptyState title="No products yet">
        Add your first product above (SKU, name, price), then “Sync to Meta
        catalogue” so customers can see it in WhatsApp.
      </EmptyState>)}
  </>);
}

function ReportsPage({ projectId, isAdmin }: { projectId: string | null; isAdmin: boolean }) {
  const [data, setData] = useState<ReportSummary | null>(null);
  const [failed, setFailed] = useState<FailedMessage[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  async function load() {
    setLoading(true);
    try {
      const q = new URLSearchParams({ timezone: 'Asia/Kolkata' });
      if (projectId) q.set('projectId', projectId);
      setData(await api<ReportSummary>(`/reports/summary?${q.toString()}`));
      const fq = projectId ? `?projectId=${projectId}` : '';
      setFailed(await api<FailedMessage[]>(`/messages/failed${fq}`));
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Reports failed to load.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [projectId]); // eslint-disable-line
  async function retry(id: string) {
    try {
      await api(`/messages/${id}/retry`, { method: 'POST', body: {} });
      setMsg('Retry sent as a new message. Original kept in history.');
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Retry failed'); }
  }
  const days = Object.keys(data?.messages.byDay || {}).sort().slice(-14);
  return (<><h2>Reports</h2>
    <p className="muted">How your WhatsApp is performing: messages in and out, bookings, wallet top-ups versus what Meta actually charged.</p>
    <ErrorBanner message={error} onRetry={() => void load()} />
    {msg && <p className="muted" role="status">{msg}</p>}
    <div className="actions">
      <span className="muted">Day buckets: Asia/Kolkata (IST)</span>
      {isAdmin
        ? <button className="ghost" onClick={() => downloadReportCsv(projectId).catch((e) => setMsg(e.message))}>Export CSV</button>
        : <span className="muted">Export is owner/admin only.</span>}
      <button className="ghost" onClick={() => void load()}>Refresh</button>
    </div>
    {loading && !data ? <SkeletonCards count={6} /> : (
    <div className="cards">
      <Card label="Messages received" value={data?.messages.inbound} hint="From customers" />
      <Card label="Messages sent" value={data?.messages.outbound} hint="Bot + staff + campaigns" />
      <Card label="Failed messages" value={data?.messages.failed} hint="Retry below" />
      <Card label="Bookings" value={data?.bookings.total} hint={data ? `${data.bookings.confirmed} confirmed · ${data.bookings.completed} completed · ${data.bookings.cancelled} cancelled` : undefined} />
      <Card label="Contacts" value={data?.contacts.total} hint={data ? `${data.contacts.optedIn} opted in` : undefined} />
      <Card label="Opt-outs (STOP)" value={data?.contacts.optOutsInRange} hint="In this period" />
      <Card label="Wallet top-ups" value={data ? rs(data.wallet.topUpsPaise) : undefined} hint="Money you added" />
      <Card label="Meta charges (actual)" value={data ? rs(data.wallet.actualSpendPaise) : undefined} hint="What messages cost" />
      <Card label="Billing check" value={data ? rs(data.reconciliation.differencePaise) : undefined} hint="Should always be ₹0.00" />
    </div>)}
    <p className="muted">Billing check compares wallet debits against expected Meta charges — it must stay ₹0.00. If it is not zero, contact Akspira support before topping up. {data?.reconciliation.note}</p>
    <h3>Daily (IST, last 14 days with activity)</h3>
    {days.map((day) => (
      <div className="row" key={day}><span>{day}</span>
        <span>{data?.messages.byDay[day].inbound} received</span>
        <span>{data?.messages.byDay[day].outbound} sent</span></div>
    ))}
    {!loading && days.length === 0 && (
      <EmptyState title="No message activity yet">
        Once customers start messaging your number, daily counts appear here.
      </EmptyState>)}
    <h3>Failed messages — retry centre</h3>
    {failed.map((m) => (
      <div className="row" key={m.id}>
        <span>{m.contactName || (m.contactWaId ? `+${m.contactWaId}` : 'Customer')}</span>
        <span>{humanStatus(m.type)} · {humanStatus(m.category)} · {fmtWhen(m.createdAt)}</span>
        <span>{m.body.slice(0, 80)}</span>
        <span>{m.errorMessage || m.errorCode || 'failed'} · retries {m.retryCount}</span>
        <span className="muted">{m.retryHint}</span>
        <span className="actions">
          <button disabled={!m.retryable} onClick={() => retry(m.id)}>Retry</button>
        </span>
      </div>
    ))}
    {!loading && failed.length === 0 && (
      <EmptyState title="No failed messages">
        Every message went through. If one fails (wrong number, template
        issue, low wallet), it appears here with a retry option.
      </EmptyState>)}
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
  const [loading, setLoading] = useState(true);
  const load = () => {
    setLoading(true);
    api<BillingView>('/billing')
      .then((d) => { setData(d); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Billing failed to load.'))
      .finally(() => setLoading(false));
  };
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
  const topupValid = Number.isFinite(Number(topupRs)) && Number(topupRs) >= 1;
  return (<><h2>Billing</h2>
    <p className="muted">Two separate things: your monthly Akspira package, and your wallet for Meta's per-message charges. Pay by UPI/bank — no card needed.</p>
    <ErrorBanner message={error} onRetry={load} />
    {msg && <p className="muted" role="status">{msg}</p>}
    <div className="panel">
      <strong>How payment works</strong>
      <ol className="steps-inline">
        <li>Choose a package or wallet top-up below — an invoice is created.</li>
        <li>Pay that amount by UPI or bank transfer.</li>
        <li>Enter the transaction reference when asked.</li>
        <li>Akspira verifies receipt and activates it. Until then the invoice shows as pending.</li>
      </ol>
      {!isAdmin && <p className="muted">You can view billing, but only the workspace owner/admin can buy a package or top up the wallet.</p>}
    </div>
    {(data?.alerts || []).map((a, i) => (
      <p key={i} className={a.severity === 'critical' ? 'error' : 'muted'}>{a.message}</p>
    ))}
    {loading && !data ? <SkeletonCards count={6} /> : (
    <div className="cards">
      <Card label="Current package" value={data ? humanStatus(data.plan) : undefined} />
      <Card label="Subscription status" value={data ? humanStatus(data.subscriptionStatus) : undefined}
        hint={data?.suspendedReason || undefined} />
      <Card label="Trial ends" value={data?.trialEndsAt?.slice(0, 10) || '—'} />
      <Card label="Paid period ends" value={data?.currentPeriodEndsAt?.slice(0, 10) || '—'} />
      <Card label="Contacts used" value={data ? `${data.usage.contacts} / ${data.quotas.contacts ?? '∞'}` : undefined} hint="Of your package limit" />
      <Card label="Messages this month" value={data ? `${data.usage.messagesThisMonth} / ${data.quotas.messagesPerMonth ?? '∞'}` : undefined} hint="Of your package limit" />
    </div>)}
    {data?.metaRatesWarning && <p className="error">{data.metaRatesWarning}</p>}
    <p className="muted">{data?.manualPaymentNote}</p>
    {isAdmin && <div className="actions">
      {(data?.catalog || []).map((c) => (
        <button key={c.plan} onClick={() => order({ kind: 'subscription', plan: c.plan }, c.label)}>
          {c.label} — ₹{(c.pricePaise / 100).toLocaleString('en-IN')}/month
        </button>
      ))}
    </div>}
    {isAdmin && projectId && <div className="panel">
      <strong>Wallet top-up</strong>
      <span className="muted"> For Meta message charges (template/campaign messages). Free-form replies inside the 24-hour window do not use the wallet.</span>
      <div className="actions">
        <label htmlFor="topup-amount">Amount ₹</label>
        <input id="topup-amount" placeholder="500" inputMode="decimal" value={topupRs}
          aria-invalid={!!topupRs && !topupValid}
          onChange={(e) => setTopupRs(e.target.value)} />
        <button disabled={!topupValid} onClick={() => order(
          { kind: 'wallet_topup', projectId, amountPaise: Math.round(Number(topupRs) * 100) }, 'Wallet top-up')}>
          Create wallet top-up invoice
        </button>
      </div>
      {!!topupRs && !topupValid && <p className="field-error" role="alert">Enter a top-up amount of at least ₹1.</p>}
    </div>}
    <h3>Invoices / orders</h3>
    {loading && !data && <SkeletonRows />}
    {(data?.orders || []).map((o) => (
      <div className="row" key={o.id}><span>{o.invoiceNumber}</span>
        <span>{o.kind === 'wallet_topup' ? 'Wallet top-up' : `Package${o.plan ? ` — ${humanStatus(o.plan)}` : ''}`}</span>
        <span>{rs(o.amountPaise)}</span><span>{humanStatus(o.status)}</span>
        <span className="muted">{fmtWhen(o.createdAt)}</span>
        <span>{o.reference ? `Ref: ${o.reference}` : 'No payment reference yet'}</span></div>
    ))}
    {!loading && data && data.orders.length === 0 && (
      <EmptyState title="No invoices yet">
        When you choose a package or top up the wallet, the invoice appears
        here with its payment status.
      </EmptyState>)}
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  async function load() {
    const q = new URLSearchParams({ limit: '100' });
    if (actor) q.set('actor', actor);
    if (action) q.set('action', action);
    setLoading(true);
    try {
      const r = await api<{ total: number; entries: AuditEntry[] }>(`/audit?${q.toString()}`);
      setEntries(r.entries); setMsg(`${r.total} entries`); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Audit log failed to load.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []); // eslint-disable-line
  return (<><h2>Audit log</h2>
    <p className="muted">Who did what, and when — useful if a setting or campaign changed and you want to know by whom.</p>
    <ErrorBanner message={error} onRetry={() => void load()} />
    <div className="composer">
      <input aria-label="Filter by person (email) or system" placeholder="Filter by person (email/system)" value={actor} onChange={(e) => setActor(e.target.value)} />
      <input aria-label="Filter by action, e.g. campaign" placeholder="Filter by action (e.g. campaign)" value={action} onChange={(e) => setAction(e.target.value)} />
      <button onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Filter'}</button>
      {(actor || action) && <button className="ghost" onClick={() => { setActor(''); setAction(''); }}>Clear</button>}
    </div>{msg && <p className="muted" role="status">{msg}</p>}
    {loading && entries.length === 0 && <SkeletonRows />}
    {entries.map((e) => <div className="row" key={e.id}><span>{fmtWhen(e.createdAt)}</span><span>{e.actor}</span>
      <span>{humanStatus(e.action)}</span><span>{e.detail}</span></div>)}
    {!loading && entries.length === 0 && (
      <EmptyState title="No audit entries match">
        Try clearing the filters — actions like invites, campaigns and
        billing changes are recorded here.
      </EmptyState>)}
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
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  async function load() {
    const q = new URLSearchParams();
    if (projectId) q.set('projectId', projectId);
    if (filter !== 'all') q.set('status', filter);
    setLoading(true);
    try { setRows(await api<Booking[]>(`/bookings?${q.toString()}`)); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Bookings failed to load.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [projectId, filter]); // eslint-disable-line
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
    <p className="muted">Appointments customers booked on WhatsApp. Reminders go out automatically; double-booked and outside-hours times are rejected.</p>
    <ErrorBanner message={error} onRetry={() => void load()} />
    <div className="actions" role="group" aria-label="Booking status filter">
      {(['confirmed', 'cancelled', 'completed', 'all'] as const).map((f) => (
        <button key={f} aria-pressed={filter === f} className={filter === f ? '' : 'ghost'} onClick={() => setFilter(f)}>{humanStatus(f)}</button>
      ))}
      <button className="ghost" onClick={() => void load()}>Refresh</button>
      {msg && <span className="muted" role="status">{msg}</span>}
    </div>
    {loading && rows.length === 0 && <SkeletonRows />}
    {rows.map((b) => <div className="row" key={b.id}>
      <span>{fmtWhen(b.appointmentAt)}</span>
      <span>{b.customerName}</span><span>{b.serviceName || b.treatment}</span><span>{humanStatus(b.status)}</span>
      {b.status === 'confirmed' && <span className="actions">
        <button className="ghost" onClick={() => openReschedule(b)}>Reschedule</button>
        <button className="ghost" onClick={() => act(b.id, 'complete')}>Mark complete</button>
        <button className="ghost" onClick={() => setCancelling(b)}>Cancel booking</button>
      </span>}
    </div>)}
    {!loading && rows.length === 0 && (
      <EmptyState title={`No ${filter} bookings for this project`}>
        {filter === 'confirmed'
          ? 'When a customer books on WhatsApp, the appointment appears here. Check booking is enabled in Settings and your opening hours are set.'
          : 'Bookings in this state will appear here.'}
      </EmptyState>)}
    {cancelling && (
      <Modal title="Cancel this booking?" busy={cancelBusy}
        description={`${cancelling.customerName} · ${cancelling.serviceName || cancelling.treatment} · ${fmtWhen(cancelling.appointmentAt)}. The slot frees up for other customers. This cannot be undone — the customer would need to book again.`}
        onClose={() => setCancelling(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={cancelBusy}
            onClick={() => setCancelling(null)}>Keep booking</button>
          <button type="button" disabled={cancelBusy} onClick={async () => {
            setCancelBusy(true);
            try { await act(cancelling.id, 'cancel'); setCancelling(null); }
            finally { setCancelBusy(false); }
          }}>{cancelBusy ? 'Cancelling…' : 'Yes, cancel booking'}</button>
        </div>
      </Modal>
    )}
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
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<ProjectSettings>(`/projects/${projectId}/settings`).then((st) => {
      setForm(st);
      setServicesText(st.services.map((x) => `${x.name} | ${x.pricePaise / 100}`).join('\n'));
    }).catch((e) => setMsg(e.message));
  }, [projectId]);
  if (!form) return msg
    ? <ErrorBanner message={msg} />
    : <div className="panel" role="status" aria-label="Loading business settings"><div className="skeleton"><span>&nbsp;</span></div></div>;
  const set = (patch: Partial<ProjectSettings>) => setForm({ ...form, ...patch });
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  async function save() {
    setSaving(true);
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
    finally { setSaving(false); }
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
      <select aria-label="Chat language" value={form.language} disabled={!isAdmin} onChange={(e) => set({ language: e.target.value as ProjectSettings['language'] })}>
        <option value="tanglish">Tanglish</option><option value="en">English</option><option value="ta">Tamil</option>
      </select>
      <input aria-label="Timezone" placeholder="Timezone" value={form.timezone} disabled={!isAdmin}
        onChange={(e) => set({ timezone: e.target.value })} />
      <input aria-label="Human-help keyword" placeholder="Human-help keyword" value={form.humanHelpKeyword} disabled={!isAdmin}
        onChange={(e) => set({ humanHelpKeyword: e.target.value })} />
    </div>
    <textarea aria-label="Greeting (blank = auto welcome with business name)" placeholder="Greeting (blank = auto welcome with business name)" rows={2}
      value={form.greeting} disabled={!isAdmin} onChange={(e) => set({ greeting: e.target.value })} />
    <label htmlFor="settings-services" className="field-label">Services &amp; prices (one per line: Name | Price ₹)</label>
    <textarea id="settings-services" placeholder={'Haircut | 300\nBeard Trim | 150'} rows={5}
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
          <input type="time" aria-label={`${dayNames[h.day]} opening time`} value={h.open} disabled={!isAdmin || h.closed}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, open: e.target.value } : x) })} />
          <input type="time" aria-label={`${dayNames[h.day]} closing time`} value={h.close} disabled={!isAdmin || h.closed}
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
      <button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save business settings'}</button>
      <button className="ghost" onClick={provisionPack}>Provision template pack</button>
    </div>}
    {msg && <p className="muted" role="status">{msg}</p>}
    {!isAdmin && <p className="muted">Only the workspace owner/admin can change these settings.</p>}
  </div>);
}


function TeamPanel({ isAdmin }: { isAdmin: boolean }) {
  const [users, setUsers] = useState<User[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'agent'>('agent');
  const [msg, setMsg] = useState('');
  const [lastToken, setLastToken] = useState('');
  async function load() {
    try {
      setUsers(await api<User[]>('/users'));
      if (isAdmin) setInvites(await api<UserInvite[]>('/users/invites'));
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Team load failed'); }
  }
  useEffect(() => { void load(); }, [isAdmin]); // eslint-disable-line
  async function invite() {
    try {
      const r = await api<{ invite: UserInvite; inviteToken: string; note: string }>(
        '/users/invites', { method: 'POST', body: { email, role } });
      setLastToken(r.inviteToken);
      setMsg(`Invite created for ${r.invite.email} (${r.invite.role}). Share the token below securely — shown once, expires in 7 days.`);
      setEmail('');
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Invite failed'); }
  }
  async function revoke(id: string) {
    try {
      await api(`/users/invites/${id}/revoke`, { method: 'POST', body: {} });
      setMsg('Invite revoked.');
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Revoke failed'); }
  }
  return (<div className="panel">
    <strong>Team</strong>
    <span className="muted"> Invite staff as admin or agent. Agents work inbox/bookings; campaigns, exports and billing stay owner/admin.</span>
    {users.map((u) => (
      <div className="row" key={u.id}><span>{u.email}</span><span>{u.role}</span></div>
    ))}
    {isAdmin && <div className="composer">
      <input aria-label="Teammate email" placeholder="Teammate email" type="email"
        value={email} onChange={(e) => setEmail(e.target.value)} />
      <select aria-label="Teammate role" value={role}
        onChange={(e) => setRole(e.target.value as 'admin' | 'agent')}>
        <option value="agent">Agent</option>
        <option value="admin">Admin</option>
      </select>
      <button disabled={!email.includes('@')} onClick={invite}>Invite teammate</button>
    </div>}
    {lastToken && <p className="muted">Invite token (copy now): <code>{lastToken}</code><br />
      Teammate opens this app → Accept invite → paste token + set password.</p>}
    {invites.map((i) => (
      <div className="row" key={i.id}>
        <span>{i.email}</span><span>{i.role}</span><span>{i.status}</span>
        <span className="muted">expires {i.expiresAt.slice(0, 10)}</span>
        {isAdmin && i.status === 'pending' && (
          <span className="actions"><button className="ghost" onClick={() => revoke(i.id)}>Revoke</button></span>
        )}
      </div>
    ))}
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
  const pinInvalid = pin.length > 0 && pin.length !== 6;
  return (<><h2>Settings</h2>
    <div className="row"><span>Business</span><span>{data?.tenant.name || '…'}</span></div>
    <div className="row"><span>Package</span><span>{data ? humanStatus(data.tenant.plan) : '…'}</span></div>
    <div className="row"><span>Signed in as</span><span>{data ? `${data.user.email} (${humanStatus(data.user.role)})` : '…'}</span></div>
    {project && !project.metaConnected && (
      <div className="panel next-step">
        <strong>Next step: connect your WhatsApp number</strong>
        <p className="muted">{onboarding?.nextStep || 'Use “Connect WhatsApp” below to link your business number through Meta. Until then the app is in mock mode and no real customer messages go out.'}</p>
      </div>
    )}
    <TeamPanel isAdmin={isAdmin} />
    {project && <BusinessSettingsForm projectId={project.id} isAdmin={isAdmin} />}
    <h3>WhatsApp connection — {project?.name || 'no project selected'} (embedded signup)</h3>
    <div className="row"><span>Connection status</span><span>{humanStatus(state.phase === 'complete' ? 'complete' : onboarding?.onboardingStatus || project?.onboardingStatus || 'not_started')}</span></div>
    <div className="row"><span>Number</span><span>{onboarding?.displayPhone || project?.displayPhone || '—'}</span></div>
    <div className="row"><span>Quality / limit</span><span>{onboarding?.quality || project?.quality} / {onboarding?.messagingLimit ?? project?.messagingLimit} per day</span></div>
    <div className="row"><span>Meta connected</span><span>{(onboarding?.metaConnected ?? project?.metaConnected) ? 'Yes' : 'No (mock mode)'}</span></div>
    <div className="row"><span>Catalogue ID</span><span>{project?.catalogId || '—'}</span></div>
    <div className="panel">
      <strong>Connect WhatsApp</strong>
      <p className="muted">Opens Meta embedded signup. You keep ownership of your number and data.
        Set a 6-digit PIN for number registration (never stored by Akspira).</p>
      <div className="composer">
        <input aria-label="6-digit PIN for number registration" placeholder="6-digit PIN" inputMode="numeric" autoComplete="off" maxLength={6} value={pin}
          aria-invalid={pinInvalid}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        <button onClick={connect} disabled={busy || !signup?.configured || pinInvalid}>
          {busy ? `Connecting… (${humanStatus(state.phase)})` : 'Connect WhatsApp'}
        </button>
        {(state.phase === 'error' || state.phase === 'cancelled') &&
          <button onClick={() => dispatch({ type: 'reset' })}>Reset</button>}
      </div>
      {pinInvalid && <p className="field-error" role="alert">PIN must be exactly 6 digits (or leave it blank if Meta does not ask).</p>}
      {signup && !signup.configured && <p className="muted">Embedded signup is not switched on yet on the server — ask Akspira to enable it before connecting a live number.</p>}
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.phase === 'complete' && <p className="muted">Connected. Send a test template message.</p>}
    </div>
    <p className="muted">{onboarding?.nextStep || 'Launch embedded signup to connect your WhatsApp number.'}
      {signup && !signup.configured ? ' Embedded signup is not configured yet (META_APP_ID / config id env).' : ''}
      {signup?.webhookUrl ? ` Webhook: ${signup.webhookUrl}` : ''}</p>
  </>);
}
