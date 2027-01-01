import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, ApiError, clearSession, downloadContactsCsv, downloadReportCsv, getAccessToken, getProjectId, getStoredSessionState, logout, refreshStoredSession, saveSession, setProjectId, wakeServer, WAKING_EVENT, type WakingDetail, type Campaign, type Contact, type Conversation, type Dashboard, type Message, type OnboardingStatus, type Product, type Project, type ReportSummary, type Session, type Template, type SignupConfig, type CatalogSyncReport, type AuditEntry, type User, type ProjectSettings, type Booking, type CampaignPreview, type BillingView, type SubscriptionChangeRequest, type UserInvite, type FailedMessage, type WalletView, type ContactImportReport, type OnboardingCompleteness, type TenantInfo, type PlatformStatus, type PlatformTenant, type SavedReply, type CatalogReadiness, type AuditFacets, SUSPENDED_EVENT, SESSION_CHANGED_EVENT, SESSION_EXPIRED_EVENT, type SessionChangedDetail } from './api';
import { classifyToast, pushToast, toastDurationMs, TOAST_TITLES, type ToastInput, type ToastKind } from './toast';
import {
  initialSignupState, launchEmbeddedSignup, loadFacebookSdk, parseEmbeddedSignupMessage,
  pollDelayMs, readyToExchange, signupReducer,
} from './embedded-signup';

import {
  Ban, BarChart3, Bell, Calendar, CalendarPlus, Check, ChevronLeft, CircleCheck, CircleHelp,
  CircleX, Clock, Copy, CreditCard, Download, Ellipsis, Eye, FileText, Info, LayoutDashboard,
  Megaphone, MessageSquare, Package, PanelRight, Pause, Pencil, Phone, Play, Plus, Receipt,
  LogOut, RefreshCw, ScrollText, Search, Send, Settings, ShieldCheck, Smile, Trash2, TriangleAlert, UserCheck,
  Upload, Users, Workflow, X, Zap, type LucideIcon,
} from 'lucide-react';

const ROUTES = ['dashboard', 'inbox', 'contacts', 'flows', 'bookings', 'campaigns', 'templates', 'products', 'reports', 'billing', 'audit', 'settings', 'root'] as const;
type Route = (typeof ROUTES)[number];

/* Professional shell metadata: grouped nav, icons, page titles. */
const NAV_META: Record<Route, { label: string; group: string; icon: LucideIcon; title: string; desc: string }> = {
  dashboard: { label: 'Dashboard', group: 'Overview', icon: LayoutDashboard, title: 'Dashboard', desc: 'Today at a glance — chats, bookings and wallet.' },
  inbox: { label: 'Inbox', group: 'Overview', icon: MessageSquare, title: 'Inbox', desc: 'Customer conversations. Reply, pause the bot, or hand off to staff.' },
  bookings: { label: 'Bookings', group: 'Overview', icon: Calendar, title: 'Bookings', desc: 'WhatsApp, phone and walk-in appointments (IST).' },
  contacts: { label: 'Contacts', group: 'Customers', icon: Users, title: 'Contacts', desc: 'Opted-in customers, tags and import.' },
  campaigns: { label: 'Campaigns', group: 'Customers', icon: Megaphone, title: 'Campaigns', desc: 'Approved-template sends to opted-in customers, cost preview first.' },
  templates: { label: 'Templates', group: 'Customers', icon: FileText, title: 'Templates', desc: 'Meta-approved messages for outside the 24-hour window.' },
  products: { label: 'Products', group: 'Customers', icon: Package, title: 'Products / Catalogue', desc: 'Items customers browse inside WhatsApp.' },
  flows: { label: 'Flows', group: 'Automate', icon: Workflow, title: 'Flows', desc: 'Booking simulator and industry presets. Test before going live.' },
  reports: { label: 'Reports', group: 'Automate', icon: BarChart3, title: 'Reports', desc: 'Messages, bookings and Meta charges (IST).' },
  billing: { label: 'Billing', group: 'Account', icon: CreditCard, title: 'Billing', desc: 'Akspira package plus Meta wallet at actuals, no markup.' },
  audit: { label: 'Audit log', group: 'Account', icon: ScrollText, title: 'Audit log', desc: 'Who did what, and when.' },
  settings: { label: 'Settings', group: 'Account', icon: Settings, title: 'Settings', desc: 'Business profile, WhatsApp connection and team.' },
  root: { label: 'Root', group: 'Platform', icon: ShieldCheck, title: 'Root account', desc: 'Platform owner only — tenants, status and claim security.' },
};
const NAV_GROUPS = ['Overview', 'Customers', 'Automate', 'Account', 'Platform'] as const;

function Icon({ d: Glyph, size = 16 }: { d: LucideIcon; size?: number }) {
  return <Glyph className="icon" size={size} strokeWidth={2} aria-hidden="true" />;
}

/* Meaningful action icons: icon-only buttons, text on hover/focus
   tooltip (data-tooltip) + aria-label for screen readers/touch. */
const ACTION_ICONS = {
  edit: Pencil, trash: Trash2, pause: Pause, play: Play, send: Send, eye: Eye,
  phone: Phone, check: Check, x: X, calendar: CalendarPlus, refresh: RefreshCw,
  ban: Ban, userCheck: UserCheck, copy: Copy, download: Download, plus: Plus,
  receipt: Receipt, search: Search, smile: Smile, bolt: Zap, panel: PanelRight, upload: Upload,
  template: FileText, clock: Clock,
} as const;
type ActionIcon = keyof typeof ACTION_ICONS;
function IconBtn({ icon, label, onClick, disabled, tone, busy }: {
  icon: ActionIcon; label: string; onClick?: () => void; disabled?: boolean;
  tone?: 'danger' | 'primary'; busy?: boolean;
}) {
  return (<button type="button" disabled={disabled || busy} aria-busy={busy || undefined} onClick={onClick}
    className={`icon-btn${tone === 'danger' ? ' icon-btn-danger' : ''}${tone === 'primary' ? ' icon-btn-primary' : ''}`}
    aria-label={label} data-tooltip={busy ? 'Working…' : label}>
    {busy ? <span className="icon-spin" aria-hidden="true" /> : <Icon d={ACTION_ICONS[icon]} size={16} />}
  </button>);
}

/** Consistent page header: breadcrumb, title, one-line purpose. */
function PageHead({ route, projectName: _projectName, actions }: {
  route: Route; projectName?: string | null; actions?: ReactNode;
}) {
  const m = NAV_META[route];
  return (<header className="page-head">
    <div className="page-head-text">
      <h2>{m.title}</h2>
      <p className="page-desc">{m.desc}</p>
    </div>
    {actions && <div className="page-head-actions">{actions}</div>}
  </header>);
}

/** Status pill — one component replaces dot-soup status text everywhere. */
const initialsOf = (name?: string | null, fallback = '?') =>
  (name || fallback).trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || fallback;
function Avatar({ name, size = 'md' }: { name?: string | null; size?: 'sm' | 'md' | 'lg' }) {
  const seed = [...(name || '?')].reduce((n, ch) => n + ch.charCodeAt(0), 0);
  return <span className={`avatar avatar-${size} avatar-t${seed % 6}`} aria-hidden="true">{initialsOf(name)}</span>;
}
/** True data table: column headers on desktop, labelled cards on mobile
 *  (each td carries data-label). Caption names the dataset for SR users. */
function DataTable({ caption, columns, children, className }: {
  caption: string; columns: string[]; children: ReactNode; className?: string;
}) {
  return (<div className="table-wrap"><table className={`data-table${className ? ` ${className}` : ''}`}>
    <caption className="sr-only">{caption}</caption>
    <thead><tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>);
}

function Pill({ tone = 'neutral', children }: {
  tone?: 'ok' | 'warn' | 'danger' | 'neutral' | 'brand'; children: ReactNode;
}) {
  return <span className={`pill pill-${tone}`}><span className="pill-dot" aria-hidden="true" />{children}</span>;
}
const statusTone = (st: string): 'ok' | 'warn' | 'danger' | 'neutral' =>
  /approved|active|confirmed|completed|paid|sent|delivered|connected|in stock/i.test(st) ? 'ok'
  : /pending|draft|scheduled|queued|trial|mock/i.test(st) ? 'warn'
  : /rejected|failed|cancelled|inactive|out of stock|suspended|opted out/i.test(st) ? 'danger'
  : 'neutral';

/** Shared pagination: consistent footer for every long list.
 *  Filters/search live in the page; paging never clears them.
 *  Page resets only when resetKey (search/filter/project) changes. */
function usePagination(total: number, defaultSize: number, resetKey: string) {
  const [page, setPage] = useState(1);
  const [size, setSizeState] = useState(defaultSize);
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) { setSeenKey(resetKey); setPage(1); }
  const pages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(page, pages);
  const start = total === 0 ? 0 : (safePage - 1) * size;
  const end = Math.min(total, start + size);
  const setSize = (n: number) => { setSizeState(n); setPage(Math.floor(start / n) + 1); };
  return { page: safePage, setPage, size, setSize, pages, start, end };
}
function Pagination({ total, page, size, pages, start, end, setPage, setSize, sizes, label }: {
  total: number; page: number; size: number; pages: number; start: number; end: number;
  setPage: (n: number) => void; setSize: (n: number) => void; sizes: number[]; label: string;
}) {
  if (total === 0) return null;
  const nums: number[] = [];
  for (let n = Math.max(1, page - 2); n <= Math.min(pages, page + 2); n++) nums.push(n);
  return (<nav className="pagination" aria-label={`${label} pagination`}>
    <span className="pagination-range">{start + 1}–{end} of {total} {label}</span>
    <span className="pagination-controls">
      <label className="pagination-size">Per page
        <select value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label={`${label} per page`}>
          {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
        </select></label>
      <button type="button" className="icon-btn" disabled={page <= 1} aria-label="Previous page" data-tooltip="Previous page" onClick={() => setPage(page - 1)}>‹</button>
      {nums.map((n) => (<button key={n} type="button" aria-current={n === page ? 'page' : undefined}
        className={`pagination-num${n === page ? ' active' : ''}`} onClick={() => setPage(n)}>{n}</button>))}
      <button type="button" className="icon-btn" disabled={page >= pages} aria-label="Next page" data-tooltip="Next page" onClick={() => setPage(page + 1)}>›</button>
    </span>
  </nav>);
}

function useHashRoute(): [Route, (r: Route) => void] {
  // Only '#/<route>' is routing. In-page hashes (skip link target,
  // invite/reset tokens) must never bounce the user to the dashboard.
  const read = (): Route | null => {
    const h = window.location.hash.replace(/^#\//, '') as Route;
    return ROUTES.includes(h) ? h : null;
  };
  const [route, setRoute] = useState<Route>(() => read() ?? 'dashboard');
  useEffect(() => {
    const on = () => { const next = read(); if (next) setRoute(next); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return [route, (r) => { window.location.hash = `/${r}`; }];
}


/** Original Akspira modal system — Venue-style dialog on every screen:
 *  header (icon tile + title + subtitle + close), body form, sticky footer
 *  (Cancel / Save in .modal-actions). Desktop centred card, mobile bottom
 *  sheet. Focus trapped + restored.
 *  Dirty guard is OPT-IN (guardUnsaved) — only true form modals where
 *  closing would lose entered work (create/edit/import/invite/settings/
 *  top-up). Simulator, preview, view/details, export, confirm actions
 *  and info modals close immediately with no alert (Karuna).
 *  Busy (saving) blocks every close path. */
const MODAL_ICONS = {
  default: Info, danger: TriangleAlert, warning: TriangleAlert, success: CircleCheck,
} as const;
function Modal({ title, description, onClose, busy, children, variant = 'default',
  size = 'md', icon, guardUnsaved = false }: {
  title: string; description?: string; onClose: () => void; busy?: boolean;
  children: ReactNode; variant?: keyof typeof MODAL_ICONS;
  size?: 'sm' | 'md' | 'lg'; icon?: LucideIcon;
  /** Opt-in: ask "Discard changes?" only for unsaved form data. */
  guardUnsaved?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useRef(`modal-title-${Math.random().toString(36).slice(2, 8)}`).current;
  const descId = `${titleId}-desc`;
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const busyRef = useRef(busy); busyRef.current = busy;
  const touchY = useRef<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const snapshotRef = useRef<Map<string, string> | null>(null);
  // Snapshot compare (not touched): typing then undoing, or using a
  // search box inside the modal, must not trigger a discard prompt.
  const fieldValues = () => {
    const m = new Map<string, string>();
    panelRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      'input, select, textarea').forEach((el, i) => {
      const type = (el as HTMLInputElement).type;
      if (type === 'search' || type === 'hidden' || type === 'file') return;
      if (el.dataset.dirtyIgnore !== undefined) return;
      const key = el.id || el.name || `field-${i}`;
      m.set(key, type === 'checkbox' || type === 'radio'
        ? String((el as HTMLInputElement).checked) : el.value);
    });
    return m;
  };
  const computeDirty = () => {
    if (!guardUnsaved || !snapshotRef.current) return false;
    const now = fieldValues();
    for (const [k, v] of now) if (snapshotRef.current.get(k) !== v) return true;
    for (const k of snapshotRef.current.keys()) if (!now.has(k)) return true;
    return false;
  };
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const confirmRef = useRef(false);
  const keepBtnRef = useRef<HTMLButtonElement>(null);
  const markDirty = () => { const d = computeDirty(); dirtyRef.current = d; setDirty(d); };
  const attemptClose = () => {
    if (busyRef.current) return;
    dirtyRef.current = computeDirty(); setDirty(dirtyRef.current);
    if (guardUnsaved && dirtyRef.current) { confirmRef.current = true; setConfirmDiscard(true); }
    else closeRef.current();
  };
  const attemptRef = useRef(attemptClose); attemptRef.current = attemptClose;
  useEffect(() => {
    if (confirmDiscard) keepBtnRef.current?.focus();
  }, [confirmDiscard]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (guardUnsaved) snapshotRef.current = fieldValues();
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(
      'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') || [])
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    const safe = panel?.querySelector<HTMLElement>('.modal-actions .ghost:not([disabled])');
    const field = panel?.querySelector<HTMLElement>(
      'input:not([disabled]):not([type="checkbox"]), textarea:not([disabled]), select:not([disabled])');
    const primary = panel?.querySelector<HTMLElement>('.modal-actions button:not(.ghost):not([disabled])');
    // Touch devices: focusing a text field pops the keyboard over the
    // sheet before the user has read it — focus the panel instead.
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    (variant === 'danger' ? safe || panel
      : coarse ? panel : field || primary || safe || focusables()[0])?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busyRef.current) {
        e.preventDefault();
        if (confirmRef.current) { confirmRef.current = false; setConfirmDiscard(false); }
        else attemptRef.current();
      }
      if (e.key === 'Tab') {
        const items = confirmRef.current
          ? Array.from(panel?.querySelectorAll<HTMLElement>('.discard-confirm button:not([disabled])') || [])
          : focusables();
        if (!items.length) return;
        const firstEl = items[0]; const lastEl = items[items.length - 1];
        if (!panel?.contains(document.activeElement)) {
          e.preventDefault(); (e.shiftKey ? lastEl : firstEl).focus();
        } else if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
    // Mount-once: inline onClose arrows must not steal focus mid-typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Portal to body: a modal opened inside a sticky/z-index container
  // (inbox composer) must still paint above the topbar.
  return createPortal(
    <div className="modal-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) attemptClose(); }}>
      <div ref={panelRef} tabIndex={-1} className={`modal-sheet modal-${size} modal-variant-${variant}`}
        role={variant === 'danger' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-busy={!!busy} data-dirty={dirty || undefined}
        aria-labelledby={titleId} aria-describedby={description ? descId : undefined}>
        <div className="modal-head"
          onTouchStart={(e) => { touchY.current = e.touches[0].clientY; }}
          onTouchEnd={(e) => {
            if (touchY.current !== null
              && e.changedTouches[0].clientY - touchY.current > 80) attemptClose();
            touchY.current = null;
          }}>
          <span className="modal-grab" aria-hidden="true" />
          <span className="modal-icon" aria-hidden="true">
            <Icon d={icon || MODAL_ICONS[variant]} size={17} /></span>
          <div className="modal-head-text">
            <h3 id={titleId}>{title}</h3>
            {description && <p id={descId} className="modal-subtitle">{description}</p>}
          </div>
          <button type="button" className="modal-close" aria-label={`Close ${title}`}
            disabled={busy} onClick={attemptClose}>
            <Icon d={X} size={15} /></button>
        </div>
        <div className="modal-body"
          onInputCapture={markDirty} onChangeCapture={markDirty}
          onClickCapture={(e) => {
            // Footer Cancel/Keep/Go-back is a close path too: guard it the
            // same way instead of letting each screen bypass the check.
            const btn = (e.target as HTMLElement).closest('.modal-actions .ghost');
            dirtyRef.current = computeDirty();
            if (btn && guardUnsaved && dirtyRef.current && !busyRef.current) {
              e.preventDefault(); e.stopPropagation();
              confirmRef.current = true; setConfirmDiscard(true);
            }
          }}>{children}</div>
        {confirmDiscard && (
          <div className="discard-overlay">
            <div className="discard-confirm" role="alertdialog" aria-modal="true"
              aria-labelledby={`${titleId}-discard`}>
              <strong id={`${titleId}-discard`}>Discard changes?</strong>
              <p>You have unsaved changes in “{title}”. Closing now will lose them.</p>
              <div className="modal-actions discard-actions">
                <button type="button" ref={keepBtnRef} className="ghost"
                  onClick={() => { confirmRef.current = false; setConfirmDiscard(false); }}>
                  Keep editing</button>
                <button type="button" className="danger-btn"
                  onClick={() => { confirmRef.current = false; setConfirmDiscard(false); closeRef.current(); }}>
                  Discard</button>
              </div>
            </div>
          </div>)}
      </div>
    </div>, document.body);
}

function FieldError({ id, message }: { id: string; message: string }) {
  // Toast-only validation (Karuna): the visible message is the toaster;
  // this sr-only node exists so aria-describedby points at real text.
  // Documented inline exceptions (persistent data, not transient errors):
  // suspended-account banner, per-message send error, import row errors,
  // template rejection reason, unverified-rates warning, booking-off
  // notice, campaign send-block reason. Everything else toasts.
  if (!message) return null;
  return <span id={id} className="sr-only">{message}</span>;
}

/** Plain-language empty state: what this screen is for + the next step. */
function EmptyState({ title, children, action }: {
  title: string; children?: ReactNode; action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        <Icon d={Package} size={19} /></span>
      <strong>{title}</strong>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

/** Error with a way out — never a dead-end message. */
function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  useEffect(() => {
    if (!message) return;
    toast.error(message, retryRef.current
      ? { action: { label: 'Try again', onClick: () => retryRef.current?.() } } : {});
  }, [message]);
  // Toast-only (Karuna): no duplicate inline error box. Retry lives in toast.
  return null;
}


/* ---- Professional toast notifications ----
 * Global emitter so any screen (auth, CRUD, import, billing, demo-seed,
 * network wake) can notify without prop drilling. Stack: top-right on
 * desktop, bottom (above mobile nav) on phones. Auto-dismiss, close,
 * optional retry action, aria-live (assertive for errors). Field-level
 * validation stays inline next to the field. */
interface ToastItem extends ToastInput { id: number }
let toastSeq = 0;
const toastListeners = new Set<(t: ToastItem) => void>();
function emitToast(input: ToastInput) {
  if (!input.message?.trim()) return;
  const item: ToastItem = { ...input, id: ++toastSeq };
  toastListeners.forEach((fn) => fn(item));
}
const toast = {
  success: (message: string, opts: Partial<ToastInput> = {}) => emitToast({ kind: 'success', message, ...opts }),
  error: (message: string, opts: Partial<ToastInput> = {}) => emitToast({ kind: 'error', message, ...opts }),
  warning: (message: string, opts: Partial<ToastInput> = {}) => emitToast({ kind: 'warning', message, ...opts }),
  info: (message: string, opts: Partial<ToastInput> = {}) => emitToast({ kind: 'info', message, ...opts }),
  /** Classify an existing plain-language status message. */
  fromMessage: (message: string, opts: Partial<ToastInput> = {}) =>
    emitToast({ kind: classifyToast(message), message, ...opts }),
};
const TOAST_ICONS: Record<ToastKind, LucideIcon> = {
  success: CircleCheck, error: CircleX, warning: TriangleAlert, info: Info,
};
function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const dismissRef = useRef<(id: number) => void>(() => {});
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const dismiss = (id: number) => {
      dismissRef.current = dismiss;
      const t = timers.current.get(id);
      if (t) clearTimeout(t);
      timers.current.delete(id);
      setItems((xs) => xs.filter((x) => x.id !== id));
    };
    const onToast = (item: ToastItem) => {
      setItems((xs) => pushToast(xs, item));
      const ms = item.durationMs ?? toastDurationMs(item.kind, item.message);
      if (ms > 0) {
        const old = timers.current.get(item.id);
        if (old) clearTimeout(old);
        timers.current.set(item.id, setTimeout(() => dismiss(item.id), ms));
      }
    };
    toastListeners.add(onToast);
    return () => { toastListeners.delete(onToast); };
  }, []);
  if (!items.length) return null;
  return (
    <div className="toast-stack" aria-label="Notifications">
      {items.map((t) => (
        <div key={t.id} className={`toast-card toast-${t.kind}`}
          onMouseEnter={() => { const tm = timers.current.get(t.id); if (tm) clearTimeout(tm); }}
          onMouseLeave={() => { timers.current.set(t.id,
            setTimeout(() => dismissRef.current(t.id), 4000)); }}
          onFocus={() => { const tm = timers.current.get(t.id); if (tm) clearTimeout(tm); }}
          onBlur={() => { timers.current.set(t.id,
            setTimeout(() => dismissRef.current(t.id), 4000)); }}
          role={t.kind === 'error' ? 'alert' : 'status'}
          aria-live={t.kind === 'error' ? 'assertive' : 'polite'}>
          <span className="toast-icon" aria-hidden="true"><Icon d={TOAST_ICONS[t.kind]} size={16} /></span>
          <span className="toast-body">
            <strong>{t.title || TOAST_TITLES[t.kind]}</strong>
            <span>{t.message}</span>
            {t.action && (
              <button type="button" className="toast-action"
                onClick={() => { t.action?.onClick(); setItems((xs) => xs.filter((x) => x.id !== t.id)); }}>
                {t.action.label}
              </button>
            )}
          </span>
          <button type="button" className="toast-close" aria-label="Dismiss notification"
            onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}>×</button>
          <span className="toast-progress" aria-hidden="true"
            style={{ animationDuration: `${t.durationMs ?? toastDurationMs(t.kind, t.message)}ms` }} />
        </div>
      ))}
    </div>
  );
}
/** Portal tooltip (U6): one fixed-position node on document.body, so
 *  overflow ancestors (tables, inbox panes, sticky bars) can never clip
 *  it. Driven by data-tooltip on hover/focus; aria-label stays the
 *  accessible name. Hidden on scroll/resize/Escape. */
function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  useEffect(() => {
    const show = (e: Event) => {
      const el = (e.target as HTMLElement).closest?.('[data-tooltip]') as HTMLElement | null;
      const text = el?.dataset.tooltip?.trim();
      if (!el || !text || el.hasAttribute('disabled')) { setTip(null); return; }
      const r = el.getBoundingClientRect();
      const below = r.top < 96;
      setTip({ text, below,
        x: Math.min(Math.max(r.left + r.width / 2, 84), window.innerWidth - 84),
        y: below ? r.bottom + 8 : r.top - 8 });
    };
    const hide = () => setTip(null);
    document.addEventListener('mouseover', show);
    document.addEventListener('focusin', show);
    document.addEventListener('mouseout', hide);
    document.addEventListener('focusout', hide);
    document.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mouseover', show);
      document.removeEventListener('focusin', show);
      document.removeEventListener('mouseout', hide);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  if (!tip) return null;
  return createPortal(
    <div className="portal-tooltip" role="tooltip"
      style={{ left: tip.x, top: tip.y,
        transform: tip.below ? 'translate(-50%, 0)' : 'translate(-50%, -100%)' }}>
      {tip.text}
    </div>, document.body);
}

/** Drop-in replacement for `useState('')` status messages: every non-empty
 *  message also becomes a toast (kind inferred), state kept for inline
 *  contexts that still need it (e.g. load-error banners). */
function useErrorToast(): [string, (m: string) => void] {
  const [err, setErrState] = useState('');
  const setErr = (m: string) => { setErrState(m); if (m) toast.error(m, { title: 'Please check' }); };
  return [err, setErr];
}
/** Toast-only validation: explain in a toaster AND focus the field.
 *  Submit buttons stay enabled while invalid so this can fire —
 *  a silently disabled button explains nothing. */
function validationToast(message: string, fieldId: string) {
  toast.error(message, { title: 'Please check' });
  const el = document.getElementById(fieldId);
  el?.focus();
  el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
/** Roving tabindex for tablists: arrows move + select (U18). */
function tabListKeys(e: { key: string; currentTarget: HTMLElement; preventDefault: () => void }) {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const i = tabs.indexOf(document.activeElement as HTMLElement);
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
  if (next) { e.preventDefault(); next.focus(); next.click(); }
}
function useMsgToast(): [string, (m: string) => void] {
  const [msg, setMsgState] = useState('');
  const setMsg = (m: string) => { setMsgState(m); if (m) toast.fromMessage(m); };
  return [msg, setMsg];
}
/** Wallet changed somewhere (demo-seed, billing, campaign): header refreshes. */
const WALLET_REFRESH_EVENT = 'akspira:wallet-refresh';
const notifyWalletChanged = () => window.dispatchEvent(new Event(WALLET_REFRESH_EVENT));

/**
 * Render cold-start + offline banner. Free hosting sleeps when idle, so
 * the first request can take up to a minute — say so plainly instead of
 * leaving a silent spinner that looks broken (and invites double taps).
 * Driven by WAKING_EVENT from the API client; offline wins over waking.
 */
function WakingBanner() {
  const [waking, setWaking] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    let wasWaking = false;
    const onWaking = (e: Event) => {
      const wakingNow = (e as CustomEvent<WakingDetail>).detail?.phase === 'waking';
      setWaking(wakingNow);
      if (wakingNow && !wasWaking) {
        toast.warning('Taking longer than usual — please wait, no need to tap again.', { title: 'Please wait' });
      }
      if (!wakingNow && wasWaking) toast.success('Connected — continuing.', { title: 'Connected' });
      wasWaking = wakingNow;
    };
    const onOnline = () => { setOffline(false); toast.success('Back online.', { title: 'Connected' }); };
    const onOffline = () => {
      setOffline(true);
      toast.error('You are offline. Reconnect to continue — nothing is being sent right now.', { title: 'Offline' });
    };
    window.addEventListener(WAKING_EVENT, onWaking);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener(WAKING_EVENT, onWaking);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  void offline; void waking;
  return null; // toast-only: slow/offline are toasters, no banner duplicate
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

const rs = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** One IST date/time format everywhere (U10): en-IN, Asia/Kolkata, year. */
const fmtDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN',
    { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
};
const fmtDateTime = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN',
    { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const fmtWhen = fmtDateTime;
/** draft -> Draft, pending_verification -> Pending verification */
const humanStatus = (v?: string | null) =>
  v ? v.replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase()) : '—';


/* ---- Wave 2 helpers: template params, IST ranges, honest cost estimates ---- */
const paramCount = (body: string) => {
  const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
};
const labelsFor = (t: { body: string; paramLabels?: string[] } | null | undefined) =>
  Array.from({ length: paramCount(t?.body || '') }, (_, i) => t?.paramLabels?.[i] || `value ${i + 1}`);
const SAMPLE_VALUES = ['Priya', 'your business', 'Haircut', 'tomorrow 11 AM', 'Anna Nagar', '20% off today'];
const sampleFor = (label: string, i: number) => {
  const l = label.toLowerCase();
  if (l.includes('name') && !l.includes('business')) return 'Priya';
  if (l.includes('business')) return 'your business';
  if (l.includes('offer')) return '20% off today';
  if (l.includes('link') || l.includes('review')) return 'https://g.page/r/example';
  if (l.includes('service')) return 'Haircut';
  if (l.includes('date') || l.includes('time')) return 'tomorrow 11 AM';
  if (l.includes('location') || l.includes('address')) return 'Anna Nagar';
  if (l.includes('price') || l.includes('amount')) return '₹999';
  return SAMPLE_VALUES[i] || `value ${i + 1}`;
};
const renderTemplate = (body: string, values: string[], labels: string[] = []) =>
  body.replace(/\{\{(\d+)\}\}/g, (_, n) => values[Number(n) - 1]?.trim()
    || sampleFor(labels[Number(n) - 1] || '', Number(n) - 1));
function templateBodyError(body: string): string {
  const nums = [...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
  if (/\{\{[^}]*\}\}/.test(body.replace(/\{\{\d+\}\}/g, ''))) return 'Fill-ins must look like {{1}}, {{2}} — numbers only inside the braces.';
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  for (let i = 0; i < uniq.length; i++) if (uniq[i] !== i + 1)
    return `Fill-ins must start at {{1}} and go in order — {{${i + 1}}} is missing. Meta rejects gaps.`;
  if (uniq.length > 10) return 'Keep it to 10 fill-ins or fewer.';
  return '';
}
/** WhatsApp-style preview bubble with sample/entered values. */
function TemplateBubble({ body, values, caption, labels }: { body: string; values?: string[]; caption?: string; labels?: string[] }) {
  if (!body.trim()) return null;
  return (<div className="wa-bubble" aria-label="Message preview as the customer sees it">
    <p>{renderTemplate(body, values || [], labels || [])}</p>
    <small>{caption || 'Preview with sample values — customer sees their own details'}</small>
  </div>);
}
/** Honest money wording used wherever a campaign/message cost is estimated. */
function EstimateNote({ verified, warning }: { verified?: boolean; warning?: string }) {
  return <p className="estimate-note">Estimate only. Rates are <strong>ex-GST</strong> —
    <strong> +18% GST extra</strong> (GST is not in the wallet debit yet). Meta charges at its
    actual per-message rate; Akspira adds <strong>no markup</strong> on Meta charges.
    {verified === false && <> <strong>Rates not yet verified</strong> against Meta —
    confirm current Meta India pricing before billing clients.</>}
    {warning && <> {warning}</>}</p>;
}
/** Inbox template cost line (U4): same honesty as Campaigns — rate,
 *  wallet balance and shortfall before sending. Wallet is admin-only,
 *  so agents get the estimate note + server-check wording, no numbers
 *  invented. */
function TemplateCostNote({ tpl, wallet, isAdmin }: {
  tpl?: Template | null; wallet: WalletView | null; isAdmin: boolean;
}) {
  if (!tpl) return null;
  const milli = wallet?.metaRatesMilliPaise?.[tpl.category];
  const paise = wallet?.metaRatesPaise?.[tpl.category];
  const unit = milli !== undefined ? Math.round(milli / 1000) : paise;
  return (<div className="estimate-box" aria-live="polite">
    {wallet && unit !== undefined
      ? <p>Estimated Meta charge (ex-GST): <strong>{milli !== undefined ? milliP(milli) : rs(unit)}/message</strong>
          {' '}({humanStatus(tpl.category)}) · wallet {rs(wallet.balancePaise)}
          {wallet.balancePaise >= unit ? ' (sufficient)' : ` — SHORT by ${rs(unit - wallet.balancePaise)}, top up in Billing`}</p>
      : <p>{isAdmin
          ? 'Meta rate/wallet not loaded yet — the server checks the wallet before sending and blocks if it is short.'
          : 'This template debits the project wallet at the Meta rate. The server checks the balance before sending; ask your owner/admin for the balance.'}</p>}
    <EstimateNote verified={wallet?.metaRatesVerified} />
  </div>);
}
/** Exact milli-paise rate as paise, e.g. 86310 -> "86.31p". */
const milliP = (milli: number) => `${(milli / 1000).toFixed(2).replace(/\.?0+$/, '')}p`;
const gstEstimatePaise = (paise: number) => Math.round(paise * 0.18);
/** IST calendar helpers (Asia/Kolkata, no DST). */
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const istDayStartIso = (yyyyMmDd: string) => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - 5.5 * 3600_000).toISOString();
};
const istAddDays = (yyyyMmDd: string, days: number) => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const istDateKey = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(iso));
const fmtIst = fmtDateTime;
function TagChips({ tags, active, onPick, allLabel }: {
  tags: Array<[string, number]>; active: string; onPick: (t: string) => void; allLabel: string;
}) {
  if (!tags.length) return null;
  return (<div className="chip-row" role="group" aria-label="Filter by tag">
    <button type="button" className={`chip ${active === '' ? 'chip-active' : ''}`}
      aria-pressed={active === ''} onClick={() => onPick('')}>{allLabel}</button>
    {tags.map(([tag, n]) => (
      <button key={tag} type="button" className={`chip ${active === tag ? 'chip-active' : ''}`}
        aria-pressed={active === tag} onClick={() => onPick(active === tag ? '' : tag)}>
        {tag} ({n})</button>))}
  </div>);
}
const tagCounts = (contacts: Contact[]): Array<[string, number]> => {
  const m = new Map<string, number>();
  for (const c of contacts) for (const t of c.tags) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

export default function App() {
  const [route, go] = useHashRoute();
  const [token, setToken] = useState(getAccessToken());
  // Stale stored session (expired or incomplete access token): gate the
  // shell on one bootstrap refresh-or-clear instead of rendering the
  // dashboard skeletons and toasting "Token expired or incomplete".
  const [bootstrapping, setBootstrapping] = useState(() => {
    const state = getStoredSessionState();
    return state === 'expired' || state === 'incomplete';
  });
  const [me, setMe] = useState<{ user: User; tenant: TenantInfo } | null>(null);
  const [suspendedMsg, setSuspendedMsg] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProject] = useState<string | null>(getProjectId());
  const [unread, setUnread] = useState(0);
  const [projectModal, setProjectModal] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [projectError, setProjectError] = useErrorToast();
  const [projectBusy, setProjectBusy] = useState(false);
  const [shellLoading, setShellLoading] = useState(true);
  const [shellError, setShellError] = useState('');
  const [walletPaise, setWalletPaise] = useState<number | null>(null);
  const [cmd, setCmd] = useState('');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdIdx, setCmdIdx] = useState(0);
  const [userMenu, setUserMenu] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    document.querySelector<HTMLElement>('.more-sheet .modal-close')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); opener?.focus?.(); };
  }, [moreOpen]);

  async function loadShell() {
    setShellLoading(true); setShellError('');
    try {
      const [meRes, projRes, dash] = await Promise.all([
        api<{ user: User; tenant: TenantInfo }>('/me'),
        api<Project[]>('/projects'),
        api<Dashboard>('/dashboard').catch(() => null),
      ]);
      setMe(meRes); setProjects(projRes);
      if (meRes.tenant?.subscriptionStatus === 'suspended') {
        setSuspendedMsg(`Account is suspended (${meRes.tenant.suspendedReason || 'unpaid'}). `
          + 'You can still view everything; changes are blocked until the subscription is renewed in Billing.');
      }
      setUnread(dash?.unreadConversations ?? 0);
      const stored = getProjectId();
      const chosen = projRes.find((x) => x.id === stored)?.id || projRes[0]?.id || null;
      setProject(chosen); setProjectId(chosen);
      if (chosen && meRes.user.role !== 'agent') {
        const w = await api<WalletView>(`/wallet?projectId=${chosen}`).catch(() => null);
        setWalletPaise(w ? w.balancePaise : (dash?.walletBalancePaise ?? null));
      } else {
        setWalletPaise(dash?.walletBalancePaise ?? null);
      }
    } catch (e) {
      // A 401 here means the access token was rejected and refresh
      // could not restore the session (api.ts wake-retries first, then
      // clears + fires SESSION_EXPIRED_EVENT). Never strand the user
      // on the dashboard: drop to login, with the session-expired
      // toast as the only explanation — no generic error toast/banner.
      if (e instanceof ApiError && e.status === 401) {
        if (getAccessToken()) clearSession({ expired: true });
        setToken(null); setMe(null); setShellError('');
      } else {
        // Network/server blip: keep the session, offer a retry.
        const message = e instanceof Error ? e.message : '';
        const m = message || 'Could not load your workspace. Check your connection and try again.';
        // One toast only: <ErrorBanner message={shellError} onRetry> below
        // emits it (with Try again). Toasting here too showed it twice.
        setShellError(m);
      }
    } finally { setShellLoading(false); }
  }
  useEffect(() => { if (token && !bootstrapping) void loadShell(); }, [token, bootstrapping]); // eslint-disable-line
  // Header wallet must never go stale: refresh on project change and
  // whenever demo-seed / billing / campaigns change the balance.
  async function refreshWallet(pid?: string | null) {
    const target = pid ?? projectId;
    try {
      if (target) {
        const w = await api<WalletView>(`/wallet?projectId=${target}`);
        setWalletPaise(w.balancePaise);
      } else {
        const dash = await api<Dashboard>('/dashboard').catch(() => null);
        setWalletPaise(dash?.walletBalancePaise ?? null);
        setUnread(dash?.unreadConversations ?? 0);
      }
    } catch { /* keep last known balance; page-level errors toast separately */ }
  }
  const firstProjectRef = useRef(true);
  useEffect(() => {
    if (!token || !projectId) return;
    if (firstProjectRef.current) { firstProjectRef.current = false; return; }
    void refreshWallet(projectId);
  }, [projectId, token]); // eslint-disable-line
  useEffect(() => {
    const on = () => { void refreshWallet(); };
    window.addEventListener(WALLET_REFRESH_EVENT, on);
    return () => window.removeEventListener(WALLET_REFRESH_EVENT, on);
  }, [projectId]); // eslint-disable-line
  // Any mutation that hits 402 subscription_suspended banners here.
  // Popovers: outside-click + Escape close (account menu).
  useEffect(() => {
    if (!userMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.user-menu-wrap')) setUserMenu(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setUserMenu(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey); };
  }, [userMenu]);
  // Route change: move focus to main so keyboard/SR users land on content.
  const firstRouteRef = useRef(true);
  useEffect(() => {
    if (firstRouteRef.current) { firstRouteRef.current = false; return; }
    setMoreOpen(false);
    document.getElementById('main-content')?.focus({ preventScroll: true });
    // Main column is the scroller now (fixed shell), not the document.
    document.getElementById('main-wrap')?.scrollTo({ top: 0 });
  }, [route]);
  useEffect(() => {
    const on = (e: Event) => setSuspendedMsg(
      (e as CustomEvent<{ message?: string }>).detail?.message
      || 'Account is suspended. Renew in Billing to resume changes.');
    window.addEventListener(SUSPENDED_EVENT, on);
    return () => window.removeEventListener(SUSPENDED_EVENT, on);
  }, []);
  // Keep token state in sync with the stored session: proactive/cross-tab
  // rotation adopts the new token, logout in another tab drops this tab
  // to the login screen, and an unrestorable session (rejected/missing
  // refresh, or expired token + refresh failure after wake retries)
  // ends with an explanation.
  useEffect(() => {
    const onChanged = (e: Event) => {
      const next = (e as CustomEvent<SessionChangedDetail>).detail?.token ?? null;
      setToken(next);
      if (!next) { setMe(null); setBootstrapping(false); }
    };
    const onExpired = () => {
      setToken(null); setMe(null); setProjects([]); setShellError('');
      setBootstrapping(false);
      toast.error('Session expired. Please sign in again.');
    };
    window.addEventListener(SESSION_CHANGED_EVENT, onChanged);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => {
      window.removeEventListener(SESSION_CHANGED_EVENT, onChanged);
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    };
  }, []);
  // Bootstrap gate: an expired/incomplete stored session gets ONE
  // refresh attempt (wake retries + waking banner inside api.ts)
  // before the shell renders. Success adopts the rotated token and
  // loadShell runs; failure has already cleared the session and
  // fired SESSION_EXPIRED_EVENT, so this lands on login.
  const bootstrapStartedRef = useRef(false);
  useEffect(() => {
    if (!bootstrapping || bootstrapStartedRef.current) return;
    bootstrapStartedRef.current = true;
    void refreshStoredSession().finally(() => {
      setToken(getAccessToken());
      setBootstrapping(false);
    });
  }, [bootstrapping]);

  if (!token) return (<><WakingBanner /><ToastViewport /><TooltipLayer /><AuthScreen onAuthed={() => setToken(getAccessToken())} /></>);
  if (bootstrapping) return (<><WakingBanner /><ToastViewport /><TooltipLayer />
    <main className="login"><h1>Akspira WhatsApp</h1>
      <p role="status" aria-live="polite">Checking your session…</p>
    </main></>);

  const project = projects.find((x) => x.id === projectId) || projects[0] || null;
  const isAdmin = me?.user.role === 'owner' || me?.user.role === 'admin';
  // Wave2 BUG-13: billing/wallet/users/reports/jobs/connect are 403 for
  // agents — hide those surfaces instead of showing broken screens.
  const isRoot = me?.user.platformRoot === true;
  const visibleRoutes = ROUTES.filter((r) =>
    (r !== 'root' || isRoot) && (isAdmin || !['reports', 'billing', 'audit'].includes(r)));

  function openCreateProject() {
    setProjectName(''); setProjectError(''); setProjectModal(true);
  }
  async function createProject() {
    const name = projectName.trim();
    if (name.length < 2) { setProjectError('Enter a business name (at least 2 characters).'); document.getElementById('new-project-name')?.focus(); return; }
    setProjectBusy(true); setProjectError('');
    try {
      const created = await api<Project>('/projects', { method: 'POST', body: { name } });
      setProjects((xs) => [...xs, created]);
      setProject(created.id); setProjectId(created.id);
      setProjectModal(false);
      toast.success(`Project “${created.name}” created. Configure services and timings in Settings.`);
      void refreshWallet(created.id);
    } catch (e) {
      const m = e instanceof Error ? e.message : 'Create project failed. Please try again.'; setProjectError(m); // toasts once
    } finally { setProjectBusy(false); }
  }

  const effectiveRoute: Route = visibleRoutes.includes(route) ? route : 'dashboard';
  // Mobile bottom nav: 4 primary tabs + More sheet (never sideways scroll).
  const primaryRoutes = (['dashboard', 'inbox', 'bookings', 'contacts'] as Route[])
    .filter((r) => visibleRoutes.includes(r));
  const moreRoutes = visibleRoutes.filter((r) => !primaryRoutes.includes(r));
  const moreActive = moreRoutes.includes(effectiveRoute);
  const cmdMatches = visibleRoutes.filter((r) =>
    NAV_META[r].label.toLowerCase().includes(cmd.trim().toLowerCase()));
  const initials = initialsOf(me?.tenant?.name || me?.user.email || 'A');
  return (<>
    <WakingBanner />
    <ToastViewport />
    <TooltipLayer />
    <div className="shell">
      <a className="skip-link" href={`#/${effectiveRoute}`}
        onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
      <aside>
        <div className="brand">
          <span className="brand-mark"><img src="/favicon.svg" alt="" width="30" height="30" /></span>
          <h1 className="brand-text"><strong>Akspira</strong><span>WhatsApp</span></h1>
          {isRoot && <span className="root-badge" title="Platform root account">Root</span>}
        </div>
        <nav aria-label="Main">
        {NAV_GROUPS.map((group) => {
          const items = visibleRoutes.filter((r) => NAV_META[r].group === group);
          if (!items.length) return null;
          return (<div className="nav-group" key={group}>
            <p className="nav-group-label">{group}</p>
            {items.map((r) => (
              <button key={r} type="button" aria-current={effectiveRoute === r ? 'page' : undefined}
                className={effectiveRoute === r ? 'active' : ''} onClick={() => go(r)}>
                <Icon d={NAV_META[r].icon} />
                <span className="nav-label">{NAV_META[r].label}</span>
                {r === 'inbox' && unread > 0 && <span className="nav-badge">{unread}</span>}
              </button>
            ))}
          </div>);
        })}
        </nav>
        <div className="side-foot">
          <button type="button" className="side-user" onClick={() => go('settings')}
            title="Workspace settings" aria-label="Open workspace settings">
            <span className="avatar" aria-hidden="true">{initials}</span>
            <span className="side-user-text">
              <strong>{me?.tenant?.name || 'Workspace'}</strong>
              <small title={me?.user.email}>{me?.user.email}</small>
              <small className="side-role">{isRoot ? 'Platform root' : me?.user.role} · {me?.tenant?.plan || 'starter'}</small>
            </span>
          </button>
          <div className="side-foot-actions">
            <button type="button" className="side-foot-btn" title="Help" aria-label="Help"
              onClick={() => setHelpOpen(true)}><Icon d={CircleHelp} size={16} /><span>Help</span></button>
            <button type="button" className="side-foot-btn danger" title="Logout" aria-label="Logout"
              onClick={() => setLogoutOpen(true)}>
              <Icon d={LogOut} size={16} /><span>Logout</span></button>
          </div>
          <p className="side-version">Akspira WhatsApp · v0.6.0</p>
        </div>
      </aside>
      <div className="main-wrap" id="main-wrap">
      <header className="topbar">
        <div className="topbar-project">
          <label className="topbar-label" htmlFor="project-select">Project</label>
          <span className={`status-dot ${project?.metaConnected ? 'on' : ''}`} aria-hidden="true" />
          <select id="project-select" value={project?.id || ''}
            onChange={(e) => { setProject(e.target.value); setProjectId(e.target.value); }}>
            {projects.length === 0 && <option value="">No project yet</option>}
            {projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          {isAdmin && <button type="button" className="icon-btn" data-tooltip="New project"
            aria-label="New project" onClick={openCreateProject}>+</button>}
        </div>
        <div className="topbar-search">
          <Icon d={Search} size={16} />
          <input id="cmd-search" type="search" value={cmd} placeholder="Jump to section…"
            aria-label="Jump to a section" role="combobox" aria-expanded={cmdOpen && !!cmd.trim()}
            aria-controls="cmd-menu" aria-activedescendant={cmdMatches[cmdIdx] ? `cmd-${cmdMatches[cmdIdx]}` : undefined}
            onFocus={() => setCmdOpen(true)}
            onBlur={() => setTimeout(() => setCmdOpen(false), 150)}
            onChange={(e) => { setCmd(e.target.value); setCmdOpen(true); setCmdIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setCmdIdx((i) => Math.min(i + 1, cmdMatches.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setCmdIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter' && cmdMatches[cmdIdx]) { go(cmdMatches[cmdIdx]); setCmd(''); setCmdOpen(false); }
              if (e.key === 'Escape') { setCmd(''); setCmdOpen(false); }
            }} />
          {cmdOpen && cmd.trim() && (
            <div className="cmd-menu" id="cmd-menu" role="listbox" aria-label="Sections">
              {cmdMatches.length === 0 && <p className="cmd-empty">No section matches “{cmd}”.</p>}
              {cmdMatches.map((r, i) => (
                <div key={r} id={`cmd-${r}`} role="option" aria-selected={i === cmdIdx}
                  className="cmd-option"
                  onMouseEnter={() => setCmdIdx(i)}
                  onMouseDown={(e) => { e.preventDefault(); go(r); setCmd(''); setCmdOpen(false); }}>
                  <Icon d={NAV_META[r].icon} size={15} /> {NAV_META[r].label}
                  <small>{NAV_META[r].group}</small>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="topbar-actions">
          <span className={`status-pill ${project?.metaConnected ? 'connected' : 'mock'}`}
            title={project?.displayPhone || 'Number not connected'}>
            {project?.metaConnected ? '● Connected' : '● Mock mode'}
          </span>
          {isAdmin && walletPaise !== null && (
            <button type="button" className="wallet-chip" onClick={() => go('billing')}
              title="Wallet balance — Meta message charges">
              Wallet <strong>{rs(walletPaise)}</strong>
            </button>
          )}
          <button type="button" className="icon-btn bell" aria-label={unread ? `Inbox, ${unread} unread` : 'Inbox'}
            data-tooltip="Inbox" onClick={() => go('inbox')}>
            <Icon d={Bell} size={18} />
            {unread > 0 && <span className="bell-badge">{unread}</span>}
          </button>
          <button type="button" className="icon-btn" aria-label="Help" data-tooltip="Help"
            onClick={() => setHelpOpen(true)}>
            <Icon d={CircleHelp} size={18} />
          </button>
          <div className="user-menu-wrap">
            <button type="button" className="avatar-btn" aria-haspopup="menu" aria-expanded={userMenu}
              aria-label="Account menu" onClick={() => setUserMenu((v) => !v)}>
              <span className="avatar" aria-hidden="true">{initials}</span>
            </button>
            {userMenu && (
              <div className="user-menu" role="menu">
                <p className="user-menu-head"><strong>{me?.tenant?.name || 'Workspace'}</strong>
                  <small>{me?.user.email} · {isRoot ? 'platform root' : me?.user.role}</small></p>
                {isRoot && <button type="button" role="menuitem" onClick={() => { setUserMenu(false); go('root'); }}>Root account</button>}
                <button type="button" role="menuitem" onClick={() => { setUserMenu(false); go('settings'); }}>Settings</button>
                {isAdmin && <button type="button" role="menuitem" onClick={() => { setUserMenu(false); go('billing'); }}>Billing & wallet</button>}
                <hr />
                <button type="button" role="menuitem" className="menu-danger" onClick={() => { setUserMenu(false); setLogoutOpen(true); }}>Logout</button>
              </div>
            )}
          </div>
        </div>
      </header>
      <main className="page" id="main-content" tabIndex={-1} key={project?.id || 'none'}>
        <ErrorBanner message={shellError} onRetry={() => void loadShell()} />
        {suspendedMsg && (
          <div className="error error-banner suspended-banner persistent-notice" role="alert">
            <span>⚠ {suspendedMsg}</span>
            {isAdmin
              ? <button type="button" className="mini" onClick={() => go('billing')}>Open Billing to renew</button>
              : <span>Ask your workspace owner/admin to renew in Billing.</span>}
          </div>
        )}
        {shellLoading && !me && <SkeletonCards count={4} />}
        {!shellLoading && projects.length === 0 && effectiveRoute !== 'dashboard' && effectiveRoute !== 'root' && (
          <EmptyState title="Create your first project to get started"
            action={isAdmin
              ? <button onClick={openCreateProject}>+ New project</button>
              : <p className="muted">Ask your workspace owner/admin to create a project for your business.</p>}>
            One project = one business and one WhatsApp number. Contacts, inbox,
            bookings and campaigns all live inside a project.
          </EmptyState>
        )}
        {effectiveRoute === 'dashboard' && <DashboardPage project={project} go={go} isAdmin={isAdmin} isOwner={me?.user.role === 'owner'} onCreateProject={isAdmin ? openCreateProject : undefined} />}
        {effectiveRoute === 'inbox' && projects.length > 0 && <InboxPage projectId={project?.id || null} projectName={project?.name || null} onUnread={setUnread} meEmail={me?.user.email || ''} isAdmin={isAdmin} onGoContacts={() => go('contacts')} />}
        {effectiveRoute === 'contacts' && projects.length > 0 && <ContactsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'flows' && projects.length > 0 && <FlowsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'bookings' && projects.length > 0 && <BookingsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'templates' && projects.length > 0 && <TemplatesPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'campaigns' && projects.length > 0 && <CampaignsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'products' && projects.length > 0 && <ProductsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'reports' && projects.length > 0 && <ReportsPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} />}
        {effectiveRoute === 'billing' && <BillingPage projectId={project?.id || null} projectName={project?.name || null} isAdmin={isAdmin} isOwner={me?.user.role === 'owner'} />}
        {effectiveRoute === 'audit' && <AuditPage projectName={project?.name || null} />}
        {effectiveRoute === 'settings' && <SettingsPage project={project} isAdmin={isAdmin} go={go} />}
        {effectiveRoute === 'root' && isRoot && <RootPage />}
      </main>
      </div>
      <nav className="mobile-bottom" aria-label="Primary">
        {primaryRoutes.map((r) => (
          <button key={r} type="button" aria-current={effectiveRoute === r ? 'page' : undefined}
            className={effectiveRoute === r ? 'active' : ''} onClick={() => go(r)}>
            <span className="mobile-tab-icon"><Icon d={NAV_META[r].icon} size={19} />
              {r === 'inbox' && unread > 0 && <span className="nav-badge">{unread}</span>}</span>
            <span>{NAV_META[r].label}</span>
          </button>
        ))}
        <button type="button" aria-haspopup="dialog" aria-expanded={moreOpen}
          className={moreActive ? 'active' : ''} onClick={() => setMoreOpen(true)}>
          <span className="mobile-tab-icon"><Icon d={Ellipsis} size={19} /></span>
          <span>More</span>
        </button>
      </nav>
      {moreOpen && (
        <div className="more-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setMoreOpen(false); }}>
          <div className="more-sheet" role="dialog" aria-modal="true" aria-label="More sections">
            <div className="more-head">
              <span className="modal-grab" aria-hidden="true" />
              <div><strong>{me?.tenant?.name || 'Workspace'}</strong>
                <small>{project?.name || 'No project'} · {me?.user.email}</small></div>
              <button type="button" className="modal-close" aria-label="Close more menu"
                onClick={() => setMoreOpen(false)}><Icon d={X} size={15} /></button>
            </div>
            <div className="more-grid">
              {moreRoutes.map((r) => (
                <button key={r} type="button" aria-current={effectiveRoute === r ? 'page' : undefined}
                  className={effectiveRoute === r ? 'active' : ''}
                  onClick={() => { setMoreOpen(false); go(r); }}>
                  <Icon d={NAV_META[r].icon} size={18} />
                  <span>{NAV_META[r].label}</span>
                  <small>{NAV_META[r].group}</small>
                </button>
              ))}
              <button type="button" onClick={() => { setMoreOpen(false); setHelpOpen(true); }}>
                <Icon d={CircleHelp} size={18} />
                <span>Help</span><small>Support</small>
              </button>
            </div>
            <button type="button" className="ghost more-logout"
              onClick={() => { setMoreOpen(false); setLogoutOpen(true); }}>
              Logout</button>
          </div>
        </div>
      )}
      {helpOpen && (
        <Modal size="lg" icon={CircleHelp} title="Help — getting around" onClose={() => setHelpOpen(false)}
          description="Akspira WhatsApp replies, bookings, reminders and reviews for your business.">
          <div className="help-body">
            <p><strong>Mock mode</strong> means no real WhatsApp messages go out yet — safe to explore and load demo data.</p>
            <p><strong>Search</strong> in the top bar jumps to any section. The bell opens your inbox; wallet opens Billing.</p>
            <p>Support: WhatsApp <a href="https://wa.me/919123540915">+91 91235 40915</a></p>
            <div className="modal-actions">
              <button type="button" className="ghost" onClick={() => setHelpOpen(false)}>Close</button>
              <button type="button" onClick={() => { setHelpOpen(false); go('dashboard'); }}>Go to Dashboard</button>
            </div>
          </div>
        </Modal>
      )}
      {logoutOpen && (
        <Modal variant="warning" size="sm" title="Log out of Akspira WhatsApp?"
          description="You will need your email and password to log in again. Nothing is deleted — chats, bookings and wallet stay as they are."
          onClose={() => setLogoutOpen(false)}>
          <div className="modal-actions">
            <button type="button" className="ghost" onClick={() => setLogoutOpen(false)}>Stay logged in</button>
            <button type="button" onClick={async () => { setLogoutOpen(false); await logout(); setToken(null); setMe(null); }}>Log out</button>
          </div>
        </Modal>)}
      {projectModal && (
        <Modal guardUnsaved icon={Plus} title="New project" busy={projectBusy}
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
              <button type="submit" disabled={projectBusy} aria-disabled={projectName.trim().length < 2}>
                {projectBusy ? 'Creating…' : 'Create project'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  </>);
}

function RootPage() {
  const status = useData<PlatformStatus>('/platform/status');
  const tenants = useData<PlatformTenant[]>('/platform/tenants');
  const subReqs = useData<SubscriptionChangeRequest[]>('/platform/subscription-requests');
  const [deciding, setDeciding] = useState('');
  const [decision, setDecision] = useState<{ req: SubscriptionChangeRequest; action: 'approve' | 'reject' } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  async function decide() {
    if (!decision) return;
    const { req, action } = decision;
    setDeciding(req.id + action);
    try {
      await api(`/platform/subscription-requests/${req.id}/${action}`,
        { method: 'POST', body: { reason: decisionReason.trim() || undefined } });
      toast.success(action === 'approve' ? 'Plan change approved and applied.' : 'Plan change rejected.');
      setDecision(null); setDecisionReason('');
      subReqs.reload(); tenants.reload();
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Decision failed'); }
    finally { setDeciding(''); }
  }
  const s = status.data;
  return (<section className="root-page">
    <PageHead route="root" actions={<button type="button" className="ghost" onClick={() => { status.reload(); tenants.reload(); }}>
      <Icon d={RefreshCw} size={15} /> Refresh</button>} />
    <ErrorBanner message={status.error || tenants.error} onRetry={() => { status.reload(); tenants.reload(); }} />
    {(status.loading || tenants.loading) && !s && <SkeletonCards count={4} />}
    {s && <>
      <div className="cards root-cards">
        <div className="card"><span>Tenants</span><strong>{s.tenants}</strong><small className="card-hint">{s.suspendedTenants} suspended</small></div>
        <div className="card"><span>Users</span><strong>{s.users}</strong><small className="card-hint">All workspaces</small></div>
        <div className="card"><span>Projects</span><strong>{s.projects}</strong><small className="card-hint">{s.connectedProjects} WhatsApp connected</small></div>
        <div className="card"><span>Version</span><strong>{s.version}</strong><small className="card-hint">Root: {s.rootEmail}</small></div>
      </div>
      <div className={`panel root-security ${s.claimCodeConfigured ? 'warn' : ''}`}>
        <strong><Icon d={ShieldCheck} size={16} /> Root authentication</strong>
        <p>{s.claimCodeConfigured
          ? 'Owner claim code is still configured on the server. After the root account exists, remove PLATFORM_OWNER_CLAIM_CODE from the server .env (Oracle VM: /opt/akspira-whatsapp/.env) and restart the API.'
          : 'Owner claim code is not configured. Root login uses the reserved platform email + password; claim registration stays fail-closed.'}</p>
        <p className="muted">Root access is checked on the server for every platform request. Normal tenant owners and agents cannot open this page or its APIs.</p>
      </div>
    </>}
    <div className="panel">
      <strong>Subscription change requests</strong>
      {(subReqs.data || []).filter((r) => r.status === 'pending').length === 0
        ? <p className="muted">No pending plan change requests.</p>
        : <DataTable caption="Subscription change requests" columns={['Business', 'Change', 'Requested by', 'Date', 'Actions']}>
            {(subReqs.data || []).filter((r) => r.status === 'pending').map((r) => (<tr key={r.id}>
              <td data-label="Business"><strong>{r.tenantName}</strong>{r.note && <small className="cell-sub">{r.note}</small>}</td>
              <td data-label="Change">{humanStatus(r.currentPlan)} → {humanStatus(r.requestedPlan)} ({r.direction})</td>
              <td data-label="Requested by">{r.requestedBy}</td>
              <td data-label="Date">{fmtIst(r.createdAt)}</td>
              <td data-label="Actions"><span className="table-actions">
                <button type="button" className="mini" disabled={!!deciding} onClick={() => { setDecision({ req: r, action: 'approve' }); setDecisionReason(''); }}>Approve</button>
                <button type="button" className="mini ghost" disabled={!!deciding} onClick={() => { setDecision({ req: r, action: 'reject' }); setDecisionReason(''); }}>Reject</button>
              </span></td>
            </tr>))}
          </DataTable>}
    </div>
    <div className="panel">
      <strong>Tenants</strong>
      {!tenants.loading && (tenants.data?.length || 0) === 0
        ? <p className="muted">No tenants yet.</p>
        : <DataTable caption="Platform tenants" columns={['Business', 'Plan', 'Status', 'Users', 'Projects', 'Created']}>
            {(tenants.data || []).map((t) => (<tr key={t.id}>
              <td data-label="Business"><strong>{t.name}</strong>{t.suspendedReason && <small className="cell-sub">{t.suspendedReason}</small>}</td>
              <td data-label="Plan">{t.plan}</td>
              <td data-label="Status"><Pill tone={statusTone(t.subscriptionStatus)}>{t.subscriptionStatus}</Pill></td>
              <td data-label="Users">{t.users}</td><td data-label="Projects">{t.projects}</td>
              <td data-label="Created">{fmtDate(t.createdAt)}</td>
            </tr>))}
          </DataTable>}
    </div>
    {decision && (
      <Modal guardUnsaved variant={decision.action === 'reject' ? 'danger' : 'default'} size="sm"
        title={`${decision.action === 'approve' ? 'Approve' : 'Reject'} plan change — ${decision.req.tenantName}`}
        description={`${humanStatus(decision.req.currentPlan)} → ${humanStatus(decision.req.requestedPlan)} (${decision.req.direction}), requested by ${decision.req.requestedBy}. ${decision.action === 'approve' ? 'Approval applies the new plan immediately — confirm payment/terms are verified first.' : 'The client keeps their current plan.'}`}
        busy={!!deciding} onClose={() => setDecision(null)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void decide(); }}>
          <label htmlFor="decision-reason">Reason / note for the client (optional)</label>
          <textarea id="decision-reason" rows={2} value={decisionReason} disabled={!!deciding}
            placeholder={decision.action === 'approve' ? 'e.g. Payment verified' : 'e.g. Payment not received yet'}
            onChange={(e) => setDecisionReason(e.target.value)} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={!!deciding} onClick={() => setDecision(null)}>Cancel</button>
            <button type="submit" disabled={!!deciding}>
              {deciding ? 'Saving…' : decision.action === 'approve' ? 'Approve & apply' : 'Reject request'}</button>
          </div>
        </form>
      </Modal>)}
  </section>);
}

function AuthScreen({ onAuthed }: { onAuthed: () => void }) {
  useEffect(() => { wakeServer(); }, []);
  const hashRoute = window.location.hash.split('?')[0].replace(/^#\/?/, '');
  const inviteTokenFromUrl = new URLSearchParams(
    window.location.hash.split('?')[1] || '').get('token') || '';
  const [mode, setMode] = useState<'login' | 'register' | 'forgot' | 'reset' | 'invite'>(
    inviteTokenFromUrl ? (hashRoute.startsWith('reset') ? 'reset' : 'invite') : 'login');
  const [form, setForm] = useState({ tenantName: '', email: '', password: '', token: inviteTokenFromUrl, newPassword: '', claimCode: '' });
  const [showPw, setShowPw] = useState(false);
  const [showClaim, setShowClaim] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invalidField, setInvalidField] = useState('');
  // Toast-only: every auth error/notice is a toaster, never inline.
  // Validation also focuses the field and marks it aria-invalid.
  const setError = (m: string, fieldId = '') => {
    if (!m) return;
    setInvalidField(fieldId);
    if (fieldId) validationToast(m, fieldId);
    else toast.error(m, { title: 'Please check' });
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setInvalidField('');
    if (k === 'email') { setShowClaim(false); setForm((f) => ({ ...f, claimCode: '' })); }
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  async function submit() {
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim());
    if (mode === 'register' && form.tenantName.trim().length < 2) { setError('Enter your business name.', 'auth-business'); return; }
    if (mode !== 'reset' && !emailOk) { setError('Enter a valid email address.', 'auth-email'); return; }
    if (mode === 'login' && !form.password) { setError('Enter your password.', 'auth-password'); return; }
    if (mode === 'register' && form.password.length < 8) {
      setError('Password must be at least 8 characters.', 'auth-password'); return;
    }
    if ((mode === 'reset' || mode === 'invite') && form.newPassword.length < 8) {
      setError('New password must be at least 8 characters.', mode === 'reset' ? 'auth-new-password' : 'auth-set-password'); return;
    }
    if ((mode === 'reset' || mode === 'invite') && !form.token.trim()) {
      setError(mode === 'invite' ? 'Paste the invite token from your owner/admin.' : 'Open the reset link from your email, or paste the reset token.', mode === 'invite' ? 'auth-invite-token' : 'auth-token'); return;
    }
    if (mode === 'register' && showClaim && !form.claimCode.trim()) {
      setError('Enter the owner claim code given by Akspira support, then tap Create account again.', 'auth-claim'); return;
    }
    setBusy(true);
    try {
      if (mode === 'login') {
        saveSession(await api<Session>('/auth/login', { method: 'POST', body: { email: form.email, password: form.password } }));
        onAuthed();
      } else if (mode === 'register') {
        saveSession(await api<Session>('/auth/register', {
          method: 'POST',
          body: { tenantName: form.tenantName, email: form.email, password: form.password, ...(form.claimCode.trim() ? { claimCode: form.claimCode.trim(), ownerClaimCode: form.claimCode.trim() } : {}) },
        }));
        onAuthed();
      } else if (mode === 'forgot') {
        const r = await api<{ message?: string; resetToken?: string; emailConfigured?: boolean }>('/auth/password-reset/request',
          { method: 'POST', body: { email: form.email } });
        const noticeMsg = r.resetToken
          ? 'Reset token ready — set your new password below.'
          : r.emailConfigured === false
            ? 'Password reset email is not switched on yet. Please contact Akspira support to reset your password.'
            : 'If that email is registered, a reset link has been sent. It is valid for 1 hour; only the latest link works.';
        if (r.emailConfigured === false && !r.resetToken) toast.warning(noticeMsg, { title: 'Email not switched on' });
        else toast.info(noticeMsg);
        if (r.resetToken) { setForm((f) => ({ ...f, token: r.resetToken! })); setMode('reset'); }
      } else if (mode === 'invite') {
        saveSession(await api<Session>('/auth/invites/accept', {
          method: 'POST',
          body: { token: form.token, email: form.email || undefined, password: form.newPassword },
        }));
        window.history.replaceState(null, '', window.location.pathname);
        onAuthed();
      } else {
        await api('/auth/password-reset/confirm',
          { method: 'POST', body: { token: form.token, newPassword: form.newPassword } });
        toast.success('Password reset done. Log in with the new password.'); window.history.replaceState(null, '', window.location.pathname);
        setMode('login');
      }
    } catch (e) {
      // Reveal the claim field on the machine code OR the message text, so
      // a proxy/older API that drops the code still shows where to type it.
      if ((e instanceof ApiError && e.code === 'platform_admin_reserved')
        || (e instanceof Error && e.message.includes('reserved for the Akspira platform owner'))) setShowClaim(true);
      const m = e instanceof Error ? e.message : 'Something failed'; toast.error(m, { title: 'Could not continue' });
    }
    finally { setBusy(false); }
  }

  const demo = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const go = (m: typeof mode) => { setMode(m); setShowClaim(false); setForm((f) => ({ ...f, claimCode: '' })); };
  const heading = mode === 'login' ? 'Welcome back' : mode === 'register' ? 'Create your account'
    : mode === 'forgot' ? 'Forgot password?' : mode === 'reset' ? 'Reset password' : 'Accept invite';
  const sub = mode === 'login' ? 'Log in to Akspira WhatsApp'
    : mode === 'register' ? '14-day free trial. No card needed.'
    : mode === 'forgot' ? 'Enter your email, we will send a reset link.'
    : mode === 'reset' ? 'Set a new password for your account.'
    : 'Use the exact email this invite was sent to, and set your password.';
  return (
    <div className="auth-wrap">
      <div className="auth-brand" aria-hidden="true">
        <img src="/favicon.svg" alt="" width="52" height="52" style={{ borderRadius: 13 }} />
        <p className="auth-brand-title">Reply, booking, reminder and review — on WhatsApp.</p>
        <p>Akspira WhatsApp helps Chennai local businesses answer customers,
          take bookings and bring them back, in Tamil-first flows.</p>
        <ul>
          <li>✓ Instant replies, price & timing</li>
          <li>✓ Booking, reminder & review requests</li>
          <li>✓ Meta charges at actuals, no markup</li>
        </ul>
      </div>
      <div className="auth-main">
    <main className="login">
      <img className="login-icon" src="/favicon.svg" alt="" width="56" height="56" />
      <h1>{heading}</h1>
      <p>{sub}</p>
      <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {mode === 'register' && <><label htmlFor="auth-business">Business name</label>
          <input id="auth-business" aria-invalid={invalidField === 'auth-business'} autoComplete="organization" placeholder="e.g. Sri Dental Care" value={form.tenantName} onChange={set('tenantName')} /></>}
        {mode !== 'reset' && <><label htmlFor="auth-email">Email</label>
          <input id="auth-email" aria-invalid={invalidField === 'auth-email'} autoComplete="email" placeholder="you@business.in" type="email" inputMode="email" value={form.email} onChange={set('email')} /></>}
        {(mode === 'login' || mode === 'register') && <><label htmlFor="auth-password">Password</label>
          <span className="pw-wrap">
            <input id="auth-password" aria-invalid={invalidField === 'auth-password'} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Your password'} type={showPw ? 'text' : 'password'} value={form.password}
              onChange={set('password')} />
            <button type="button" className="pw-toggle" aria-pressed={showPw}
              onClick={() => setShowPw((v) => !v)}>{showPw ? 'Hide' : 'Show'}</button>
          </span></>}
        {mode === 'register' && showClaim && <><label htmlFor="auth-claim">Owner claim code</label>
          <input id="auth-claim" aria-invalid={invalidField === 'auth-claim'} autoComplete="off" type="password" autoFocus placeholder="Paste owner claim code" value={form.claimCode} onChange={set('claimCode')} />
          <p className="muted">This is the reserved platform-owner email. Paste the owner claim code given by Akspira support, then tap Create account again. Your password above stays as typed.</p></>}
        {mode === 'reset' && <>
          <label htmlFor="auth-token">Reset token</label>
          <input id="auth-token" aria-invalid={invalidField === 'auth-token'} autoComplete="one-time-code" placeholder="Reset token from email" value={form.token} onChange={set('token')} />
          <label htmlFor="auth-new-password">New password</label>
          <input id="auth-new-password" aria-invalid={invalidField === 'auth-new-password'} autoComplete="new-password" placeholder="Minimum 8 characters" type="password" value={form.newPassword} onChange={set('newPassword')} />
        </>}
        {mode === 'invite' && <>
          <label htmlFor="auth-invite-token">Invite token</label>
          <input id="auth-invite-token" aria-invalid={invalidField === 'auth-invite-token'} autoComplete="one-time-code" placeholder="Invite token from your workspace owner" value={form.token} onChange={set('token')} />
          <label htmlFor="auth-set-password">Set password</label>
          <input id="auth-set-password" aria-invalid={invalidField === 'auth-set-password'} autoComplete="new-password" placeholder="Minimum 8 characters" type="password" value={form.newPassword} onChange={set('newPassword')} />
        </>}
        <button type="submit" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Login' : mode === 'register' ? 'Create account' : mode === 'forgot' ? 'Send reset link' : mode === 'invite' ? 'Accept invite & log in' : 'Reset password'}
        </button>
        {demo && mode === 'login' && (
          <button type="button" className="link" onClick={() => setForm((f) => ({ ...f, email: 'demo@akspira.local', password: 'demo-password' }))}>
            Fill local demo login
          </button>
        )}
      </form>
      <nav className="auth-links" aria-label="Account help">
        {mode === 'login' && <>
          <button type="button" className="link" onClick={() => go('forgot')}>Forgot password?</button>
          <span>New business? <button type="button" className="link strong" onClick={() => go('register')}>Create account</button></span>
        </>}
        {mode === 'register' && <span>Already have an account? <button type="button" className="link strong" onClick={() => go('login')}>Log in</button></span>}
        {mode === 'forgot' && <>
          <button type="button" className="link" onClick={() => go('reset')}>I already have a reset token</button>
          <button type="button" className="link strong" onClick={() => go('login')}>Back to log in</button>
        </>}
        {(mode === 'reset' || mode === 'invite') &&
          <button type="button" className="link strong" onClick={() => go('login')}>Back to log in</button>}
      </nav>
      <p className="auth-invite-hint"><a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · <a href="/data-deletion">Data Deletion</a></p>
      {mode === 'login' && <p className="auth-invite-hint">Got a teammate invite? <button type="button" className="link" onClick={() => go('invite')}>Accept invite</button></p>}
    </main>
      </div>
    </div>
  );
}

/** Keep server-changing lists fresh: poll while `active` (campaign
 *  sending, template pending Meta approval) and refresh on return to
 *  the tab/window. Throttled, hidden/offline tabs never poll. */
function useAutoRefresh(refresh: () => void, intervalMs: number, active: boolean) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const lastRef = useRef(0);
  useEffect(() => {
    const run = () => {
      if (document.hidden || !navigator.onLine) return;
      const now = Date.now();
      if (now - lastRef.current < 4000) return;
      lastRef.current = now;
      refreshRef.current();
    };
    const onVisible = () => { if (!document.hidden) run(); };
    window.addEventListener('focus', run);
    document.addEventListener('visibilitychange', onVisible);
    const timer = active ? setInterval(run, intervalMs) : undefined;
    return () => {
      window.removeEventListener('focus', run);
      document.removeEventListener('visibilitychange', onVisible);
      if (timer) clearInterval(timer);
    };
  }, [intervalMs, active]);
}

function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!path) { setData(null); setError(''); setLoading(false); return; }
    setLoading(true);
    api<T>(path)
      .then((d) => { if (!cancelled) { setData(d); setError(''); } })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Loading failed. Please try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [...deps, nonce]); // eslint-disable-line
  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
}

/** One-click mock demo data (owner only, not-connected projects).
 *  Confirm modal first; server refuses connected projects and never sends.
 *  Result/error stays INSIDE the modal until dismissed — closing the modal
 *  on completion with the message below the panel read as a silent failure
 *  (2026-12-29: plan_gate error unseen, counts stayed zero). */
function DemoSeedPanel({ project, onLoaded, compact }: { project: Project; onLoaded?: () => void; compact?: boolean }) {
  const [confirming, setConfirming] = useState<null | 'load' | 'reset'>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  if (project.metaConnected) return null;
  function open(kind: 'load' | 'reset') { setMsg(''); setErr(''); setConfirming(kind); }
  async function run() {
    setBusy(true); setErr(''); setMsg('');
    try {
      const r = await api<{ note: string; totals: Record<string, number> }>(
        `/projects/${project.id}/demo-seed`,
        { method: 'POST', body: { reset: confirming === 'reset' } });
      setMsg(`${r.note} Contacts ${r.totals.contacts} · Conversations ${r.totals.conversations} · `
        + `Bookings ${r.totals.bookings} · Products ${r.totals.products} · Campaigns ${r.totals.campaigns}.`);
      // No success toast: the modal itself shows the result + counts
      // until dismissed — a toast on top was a duplicate.
      notifyWalletChanged();
      onLoaded?.();
    } catch (e) {
      const m = e instanceof Error ? e.message : 'Demo data load failed. Please try again.';
      setErr(m); // <ErrorBanner onRetry> in the modal toasts it once, with Try again
    } finally { setBusy(false); }
  }
  const done = Boolean(msg || err);
  return (
    <div className={compact ? 'panel compact-row' : 'panel'}>
      <div className="compact-row-text"><strong>Demo data</strong>
      {!compact && <p className="muted">Load sample dental contacts, inbox chats, bookings, products and campaigns
        into “{project.name}” to try every screen. No WhatsApp messages are sent.
        Loading again adds no duplicates.</p>}
      {compact && <span className="muted"> Sample data to try every screen — no messages sent.</span>}</div>
      <div className="chip-row">
        <button type="button" disabled={busy} onClick={() => open('load')}>Load demo data</button>
        <button type="button" className="ghost" disabled={busy} onClick={() => open('reset')}>Reset demo data</button>
      </div>
      {confirming && (
        <Modal busy={busy} size="sm" onClose={() => setConfirming(null)}
          variant={done ? (err ? 'danger' : 'success') : confirming === 'reset' ? 'warning' : 'default'}
          description={done ? undefined : confirming === 'reset'
            ? 'Refresh demo dates to today. No messages are sent.'
            : 'Mock sample data only. No WhatsApp messages are sent.'}
          title={done
            ? (err ? 'Demo data failed' : 'Demo data loaded ✓')
            : confirming === 'reset' ? 'Reset demo data?' : 'Load demo data?'}>
          {!done && <p className="modal-desc">
            {confirming === 'reset'
              ? 'Demo booking dates and unread chats refresh to today. Your own data is not deleted, and no messages are sent.'
              : `Sample dental demo data will be added to “${project.name}” (mock only, clearly labelled Demo). No WhatsApp messages are sent.`}
          </p>}
          {msg && <p className="modal-desc" role="status">{msg}</p>}
          <ErrorBanner message={err} onRetry={() => void run()} />
          <div className="modal-actions">
            {done ? <>
              {err && <button type="button" disabled={busy} onClick={() => void run()}>Try again</button>}
              <button type="button" className={err ? 'ghost' : ''} disabled={busy}
                onClick={() => setConfirming(null)}>Close</button>
            </> : <>
              <button type="button" className="ghost" disabled={busy} onClick={() => setConfirming(null)}>Cancel</button>
              <button type="button" disabled={busy} onClick={() => void run()}>
                {busy ? 'Loading…' : confirming === 'reset' ? 'Reset demo data' : 'Load demo data'}
              </button>
            </>}
          </div>
        </Modal>)}
    </div>);
}

function AttentionPanel({ alerts }: { alerts: { severity?: string; message: string }[] }) {
  const [open, setOpen] = useState(false);
  if (!alerts.length) return null;
  const critical = alerts.some((a) => a.severity === 'critical');
  return (<>
    <div className={critical ? 'error error-banner attention-row' : 'panel next-step attention-row'}
      role={critical ? 'alert' : undefined}>
      <span><strong>Needs attention ({alerts.length})</strong> — {alerts[0].message}</span>
      {alerts.length > 1 && <button type="button" className="mini ghost" onClick={() => setOpen(true)}>
        View all {alerts.length}</button>}
    </div>
    {open && (
      <Modal icon={TriangleAlert} title={`Needs attention (${alerts.length})`}
        description="Account notices for this workspace. Nothing here blocks daily work unless marked critical."
        onClose={() => setOpen(false)}>
        <ul className="attention-list">
          {alerts.map((a, i) => <li key={i}>{a.severity === 'critical' ? '⚠ ' : ''}{a.message}</li>)}
        </ul>
        <div className="modal-actions">
          <button type="button" onClick={() => setOpen(false)}>Close</button>
        </div>
      </Modal>)}
  </>);
}

function DashboardPage({ project, go, isAdmin, isOwner, onCreateProject }: {
  project: Project | null; go: (r: Route) => void; isAdmin: boolean; isOwner?: boolean; onCreateProject?: () => void;
}) {
  const { data, error, loading, reload } = useData<Dashboard>('/dashboard');
  // Wave3: onboarding completeness.steps from the API (owner/admin only —
  // it contains wallet balance). Agents never call wallet/completeness.
  const [completeness, setCompleteness] = useState<OnboardingCompleteness | null>(null);
  const [doneOpen, setDoneOpen] = useState(false);
  const [extraNonce, setExtraNonce] = useState(0);
  const [extra, setExtra] = useState<{ contacts: number | null;
    approvedTemplates: number | null; walletPaise: number | null; freeServiceLeft: number | null }>(
    { contacts: null, approvedTemplates: null, walletPaise: null, freeServiceLeft: null });
  useEffect(() => {
    if (!project) return;
    let live = true;
    Promise.all([
      api<Contact[]>(`/contacts?projectId=${project.id}`).catch(() => null),
      api<Template[]>('/templates').catch(() => null),
      isAdmin ? api<WalletView>(`/wallet?projectId=${project.id}`).catch(() => null) : Promise.resolve(null),
      isAdmin ? api<OnboardingCompleteness>(`/projects/${project.id}/onboarding/completeness`).catch(() => null)
        : Promise.resolve(null),
    ]).then(([contacts, templates, wallet, comp]) => {
      if (!live) return;
      setCompleteness(comp);
      setExtra({
        contacts: contacts ? contacts.length : null,
        approvedTemplates: templates
          ? templates.filter((t) => t.projectId === project.id && t.status === 'approved').length : null,
        walletPaise: wallet ? wallet.balancePaise : null,
        freeServiceLeft: wallet?.serviceAllowance ? wallet.serviceAllowance.remainingFree : null,
      });
    });
    return () => { live = false; };
  }, [project?.id, isAdmin, extraNonce]); // eslint-disable-line
  const stepRoute: Record<string, Route> = {
    business_settings: 'settings', meta_connected: 'settings',
    template_approved: 'templates', contacts_added: 'contacts',
    wallet_funded: 'billing', team_invited: 'settings', test_message_sent: 'flows',
    booking_enabled: 'settings',
  };
  // Agent-safe fallback steps (no wallet/connect/billing surfaces).
  const agentSteps = [
    { done: !!project, label: 'Project for your business', hint: 'One project = one business and one WhatsApp number.', action: null as ReactNode },
    { done: (extra.contacts ?? data?.contacts ?? 0) > 0, label: 'Customers added',
      hint: 'Customers appear here when they message you, or the team imports them.',
      action: (extra.contacts ?? 0) === 0 ? <button className="mini ghost" onClick={() => go('contacts')}>Open contacts</button> : null },
    { done: (extra.approvedTemplates ?? 0) > 0, label: 'Approved template ready',
      hint: 'Needed for messages outside the 24-hour window.',
      action: (extra.approvedTemplates ?? 0) === 0 ? <button className="mini ghost" onClick={() => go('templates')}>Open templates</button> : null },
    { done: (data?.conversations ?? 0) > 0, label: 'Reply from the inbox',
      hint: 'Real customer chats land in Inbox.',
      action: <button className="mini ghost" onClick={() => go('inbox')}>Open inbox</button> },
  ];
  const apiSteps = completeness?.steps;
  const doneCount = apiSteps ? completeness!.requiredDone : agentSteps.filter((x) => x.done).length;
  const totalCount = apiSteps ? completeness!.requiredTotal : agentSteps.length;
  const bookingOff = !!apiSteps?.some((x) => x.key === 'booking_enabled' && !x.done);
  const showChecklist = !loading && (!apiSteps || doneCount < totalCount || !completeness!.readyToSend || bookingOff)
    && (isAdmin ? !!apiSteps || !project : doneCount < totalCount);
  const walletValue = !isAdmin ? undefined
    : extra.walletPaise !== null ? rs(extra.walletPaise)
    : data && data.walletBalancePaise !== null ? rs(data.walletBalancePaise) : undefined;
  return (<>
    <PageHead route="dashboard" projectName={project?.name || null} />
    <ErrorBanner message={error} onRetry={reload} />
    {!project && isAdmin && (
      <EmptyState title="Create your first project to get started"
        action={onCreateProject ? <button onClick={onCreateProject}>+ New project</button> : undefined}>
        One project = one business and one WhatsApp number.
      </EmptyState>)}
    {showChecklist && (
      <div className="panel checklist dashboard-checklist">
        <strong>Getting started — {doneCount} of {totalCount} required done</strong>
        {apiSteps
          ? <span className="muted"> {completeness!.percentComplete}% complete
              {completeness!.readyToSend ? ' · ready to send ✓' : ''}. Next: {completeness!.nextStep}</span>
          : <span className="muted"> Finish these and your WhatsApp system is ready.</span>}
        <div className="progress" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0}
          aria-valuemax={totalCount} aria-label="Setup completeness">
          <span style={{ width: `${totalCount ? Math.round((doneCount / totalCount) * 100) : 0}%` }} /></div>
        {(() => {
          const steps = apiSteps
            ? apiSteps.map((step) => ({ key: step.key, done: step.done, label: step.label + (!step.required ? ' (optional)' : ''),
                hint: (step.done ? step.detail : (step.nextAction || step.detail))
                  .replace(/balance (\d+) paise/, (_m, n) => `balance ${rs(Number(n))}`),
                action: !step.done && stepRoute[step.key]
                  ? <button className="mini ghost" onClick={() => go(stepRoute[step.key])}>Open</button> : null }))
            : agentSteps.map((step) => ({ key: step.label, done: step.done, label: step.label, hint: step.hint, action: step.action }));
          const pending = steps.filter((x) => !x.done);
          const done = steps.filter((x) => x.done);
          const render = (step: typeof steps[number]) => (
            <li key={step.key} className={step.done ? 'done' : ''}>
              <span className="check" aria-hidden="true">{step.done ? '✓' : '○'}</span>
              <span className="step-text"><strong>{step.label}</strong>
                <span className="muted">{step.hint}</span></span>
              {step.action}
            </li>);
          return <>
            {pending.length > 0 && <ol>{pending.map(render)}</ol>}
            {done.length > 0 && <div className="done-steps">
              <span className="muted">✓ {done.length} step{done.length === 1 ? '' : 's'} done</span>{' '}
              <button type="button" className="mini ghost" onClick={() => setDoneOpen(true)}>View done steps</button>
              {doneOpen && (
                <Modal icon={CircleCheck} title={`Done steps (${done.length})`}
                  description="Setup steps already complete for this project."
                  onClose={() => setDoneOpen(false)}>
                  <ol className="checklist-modal-list">{done.map(render)}</ol>
                  <div className="modal-actions">
                    <button type="button" onClick={() => setDoneOpen(false)}>Close</button>
                  </div>
                </Modal>)}
            </div>}
          </>;
        })()}
      </div>
    )}
    {loading && !data ? <SkeletonCards count={4} /> : (<>
    <div className="cards">
      <Card tone={(data?.unreadConversations ?? 0) > 0 ? 'warn' : undefined} label="Unread chats" value={data?.unreadConversations} hint="Waiting for a reply" onClick={() => go('inbox')} />
      <Card label="Bookings" value={data?.bookings} hint="Appointments taken" onClick={() => go('bookings')} />
      <Card label="Conversations" value={data?.conversations} hint="Chats so far" onClick={() => go('inbox')} />
      {isAdmin
        ? <Card label="Wallet balance" value={walletValue}
            hint={extra.freeServiceLeft !== null
              ? `${extra.freeServiceLeft} free service replies left this month`
              : extra.walletPaise !== null ? 'This project — Meta charges' : 'All projects — Meta charges'}
            onClick={() => go('billing')} />
        : <Card label="Contacts" value={extra.contacts ?? data?.contacts} hint="This project" onClick={() => go('contacts')} />}
    </div>
    {isAdmin && (
      <div className="panel stat-strip" aria-label="More numbers">
        <button type="button" onClick={() => go('contacts')}>Contacts <strong>{extra.contacts ?? data?.contacts ?? '…'}</strong></button>
        <span>Messages waiting <strong>{data?.queuedJobs ?? '…'}</strong></span>
        <button type="button" className={(data?.failedMessages ?? 0) > 0 ? 'stat-alert' : ''}
          onClick={() => go('reports')}>Failed messages <strong>{data?.failedMessages ?? '…'}</strong>
          {(data?.failedMessages ?? 0) > 0 ? ' — retry in Reports' : ''}</button>
      </div>)}
    </>)}
    {isAdmin && <AttentionPanel alerts={data?.billingAlerts || []} />}
    {isOwner && project && <DemoSeedPanel compact project={project} onLoaded={() => { reload(); setExtraNonce((n) => n + 1); }} />}
  </>);
}
function Card({ label, value, hint, onClick, tone }: { label: string; value?: number | string; hint?: string; onClick?: () => void; tone?: 'alert' | 'warn' }) {
  const inner = <><span>{label}</span><strong>{value ?? '…'}</strong>{hint && <small className="card-hint">{hint}</small>}</>;
  const cls = `card${tone ? ` card-${tone}` : ''}`;
  return onClick
    ? <button type="button" className={`${cls} card-button`} onClick={onClick} aria-label={`${label}: ${value ?? ''}. ${hint || ''}`}>{inner}</button>
    : <div className={cls}>{inner}</div>;
}

const SAVED_REPLIES_KEY = 'akspira_saved_replies';
function InboxPage({ projectId, projectName: _projectName, onUnread, meEmail, isAdmin, onGoContacts }: { projectId: string | null; projectName?: string | null; onUnread: (n: number) => void; meEmail: string; isAdmin: boolean; onGoContacts: () => void }) {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<{ conversation: Conversation; messages: Message[] } | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  // Per-conversation drafts: text typed for one customer can never appear
  // (or be sent) in another customer's thread.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [tplDrafts, setTplDrafts] = useState<Record<string, { templateId: string; params: string[] }>>({});
  const [filter, setFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [triage, setTriage] = useState('all');
  const [, setMsg] = useMsgToast();
  const [live, setLive] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [inboxWallet, setInboxWallet] = useState<WalletView | null>(null);
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  // Debounce server search so typing does not fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);
  const listSeq = useRef(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [busy, setBusy] = useState(false);
  // Wave5 saved replies: server rows (team-shared) are the source of truth.
  // Legacy browser-only replies (localStorage) are migrated up once, and
  // kept as a visible fallback if the API cannot be reached — never lost.
  const [customReplies, setCustomReplies] = useState<Array<{ label: string; text: string }>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_REPLIES_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((r) => r?.label && r?.text) : [];
    } catch { return []; }
  });
  const [serverReplies, setServerReplies] = useState<SavedReply[] | null>(null);
  const [repliesOffline, setRepliesOffline] = useState(false);
  const [newReply, setNewReply] = useState({ label: '', text: '' });
  const [editingReply, setEditingReply] = useState<SavedReply | null>(null);
  const [deleteReplyTarget, setDeleteReplyTarget] = useState<SavedReply | null>(null);
  const [replyBusy, setReplyBusy] = useState(false);
  // Thread race guard: every thread fetch takes a sequence number and
  // only the newest fetch for the still-selected chat may paint/mark.
  const threadSeq = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const autoOpenedRef = useRef('');
  const replyRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1360);
  const [showEmoji, setShowEmoji] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignDraft, setAssignDraft] = useState('');
  const [chatAction, setChatAction] = useState<'bot' | 'status' | null>(null);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [listLimit, setListLimit] = useState(25);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [ncSearch, setNcSearch] = useState('');
  const [ncContacts, setNcContacts] = useState<Contact[]>([]);
  const [ncContactId, setNcContactId] = useState('');
  const [ncTemplateId, setNcTemplateId] = useState('');
  const [ncParams, setNcParams] = useState<string[]>([]);
  const [ncBusy, setNcBusy] = useState(false);
  const [ncLoading, setNcLoading] = useState(false);
  const ncSeq = useRef(0);

  async function loadList() {
    // Wave3: search/filter on the server (search matches name, number, or
    // ANY message body). Client triage below stays as a safety net, and
    // 'needs-human' (botPaused OR unread) has no single server param.
    const q = new URLSearchParams({ limit: String(listLimit) });
    if (projectId) q.set('projectId', projectId);
    if (filter !== 'all') q.set('status', filter);
    if (debouncedSearch) q.set('search', debouncedSearch);
    if (triage === 'unread') q.set('unreadOnly', 'true');
    else if (triage === 'mine') q.set('assignedTo', 'me');
    else if (triage === 'unassigned') q.set('assignedTo', 'unassigned');
    else if (triage === 'bot-paused') q.set('botPaused', 'true');
    else if (triage === 'window-closed') q.set('windowOpen', 'false');
    else if (triage === 'opted-out') q.set('optedOut', 'true');
    const seq = ++listSeq.current;
    const rows = await api<Conversation[]>(`/conversations?${q.toString()}`);
    if (seq !== listSeq.current) return rows; // stale response, newer load wins
    setConvs(rows);
    setListError('');
    setUpdatedAt(new Date());
    // Filtered rows must not shrink the global unread badge.
    if (!debouncedSearch && triage === 'all' && filter === 'all') {
      onUnread(rows.reduce((n, c) => n + c.unreadCount, 0));
    }
    return rows;
  }
  useEffect(() => {
    setListLoading(true);
    loadList()
      .catch((e) => setListError(e instanceof Error ? e.message : 'Could not load conversations.'))
      .finally(() => setListLoading(false));
  }, [projectId, filter, debouncedSearch, triage, listLimit]); // eslint-disable-line
  // /users is owner/admin only (403 for agents) — agents assign to self/unassigned.
  useEffect(() => { if (isAdmin) api<User[]>('/users').then(setUsers).catch(() => {}); }, [isAdmin]);
  useEffect(() => {
    api<Template[]>('/templates')
      .then((rows) => setTemplates(rows.filter((t) =>
        t.status === 'approved' && (!projectId || t.projectId === projectId))))
      .catch(() => {});
    if (projectId) api<ProjectSettings>(`/projects/${projectId}/settings`).then(setSettings).catch(() => setSettings(null));
    // Wallet/rates for template cost preview — admin-only endpoint.
    if (isAdmin && projectId) api<WalletView>(`/wallet?projectId=${projectId}`).then(setInboxWallet).catch(() => setInboxWallet(null));
    else setInboxWallet(null);
  }, [projectId, isAdmin]);
  useEffect(() => {
    if (!projectId) { setServerReplies(null); return; }
    let cancelled = false;
    (async () => {
      try {
        let rows = await api<SavedReply[]>(`/saved-replies?projectId=${projectId}`);
        // One-time migration of browser-only replies from before Wave5.
        let legacy: Array<{ label: string; text: string }> = [];
        try {
          const raw = JSON.parse(localStorage.getItem(SAVED_REPLIES_KEY) || '[]');
          if (Array.isArray(raw)) legacy = raw.filter((r) => r?.label?.trim() && r?.text?.trim());
        } catch { legacy = []; }
        if (legacy.length) {
          const known = new Set(rows.map((r) => r.label.toLowerCase()));
          let migrated = 0; let failed = 0;
          for (const item of legacy) {
            if (known.has(item.label.trim().toLowerCase())) { migrated += 1; continue; }
            try {
              const created = await api<SavedReply>('/saved-replies', { method: 'POST', body: {
                projectId, label: item.label.trim().slice(0, 40), body: item.text.trim().slice(0, 2000),
              } });
              rows = [...rows, created]; migrated += 1;
            } catch { failed += 1; }
          }
          if (!failed) {
            localStorage.removeItem(SAVED_REPLIES_KEY);
            if (!cancelled) setCustomReplies([]);
          }
          if (!cancelled && migrated > 0) {
            setMsg(`${migrated} saved ${migrated === 1 ? 'reply' : 'replies'} from this browser moved to your team list — everyone can use them now.`);
          }
        }
        if (!cancelled) { setServerReplies(rows); setRepliesOffline(false); }
      } catch {
        // Offline/API down: keep showing browser replies, labelled as such.
        if (!cancelled) { setServerReplies(null); setRepliesOffline(true); }
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);
  useEffect(() => {
    if (!live) return;
    // Never stack polls: during a Render wake a GET can run ~45s, and
    // firing every 5s regardless would pile up requests (and rate-limit
    // budget) against a server that is still booting.
    let polling = false;
    const timer = setInterval(() => {
      if (document.hidden || polling || !navigator.onLine) return;
      polling = true;
      const jobs: Array<Promise<unknown>> = [loadList().catch(() => {})];
      if (selected) {
        const pollId = selected;
        const seq = threadSeq.current; // capture, don't invalidate open()
        jobs.push(api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${pollId}`)
          .then((t) => {
            if (seq === threadSeq.current && selectedRef.current === pollId) setThread(t);
          }).catch(() => {}));
      }
      void Promise.allSettled(jobs).finally(() => { polling = false; });
    }, 5000);
    return () => clearInterval(timer);
  }, [live, selected, projectId, filter, debouncedSearch, triage]); // eslint-disable-line

  async function open(id: string, opts?: { markRead?: boolean }) {
    // Only an explicit tap marks read. Desktop auto-open (first chat,
    // incl. after a filter/search change) is a preview: unread badge
    // and count stay until the user actually taps the chat.
    const markRead = opts?.markRead !== false;
    selectedRef.current = id;
    setSelected(id);
    const seq = ++threadSeq.current;
    const isCurrent = () => seq === threadSeq.current && selectedRef.current === id;
    try {
      const t = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${id}`);
      if (!isCurrent()) return; // a newer tap won — never paint/mark stale
      setThread(t);
      if (markRead && t.conversation.unreadCount > 0) {
        await api(`/conversations/${id}/read`, { method: 'POST', body: {} });
        if (isCurrent()) await loadList();
      }
    } catch (e) {
      if (isCurrent()) setMsg(e instanceof Error ? e.message : 'Could not open that conversation.');
    }
  }
  async function refreshThread(id?: string | null) {
    const target = id ?? selectedRef.current;
    if (target && selectedRef.current === target) {
      const seq = threadSeq.current; // capture, don't invalidate open()
      const t = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${target}`);
      if (seq === threadSeq.current && selectedRef.current === target) setThread(t);
    }
    await loadList();
  }
  async function act(fn: () => Promise<unknown>, ok: string) {
    if (busy) return;
    setBusy(true);
    const actedOn = selectedRef.current;
    try { await fn(); setMsg(ok); await refreshThread(actedOn); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Action failed'); }
    finally { setBusy(false); }
  }
  const conv = thread?.conversation;
  const reply = selected ? (drafts[selected] || '') : '';
  const setReply = (v: string) => { if (selected) setDrafts((d) => ({ ...d, [selected]: v })); };
  const tpl = selected ? (tplDrafts[selected] || { templateId: '', params: [] }) : { templateId: '', params: [] as string[] };
  const setTpl = (patch: Partial<{ templateId: string; params: string[] }>) => {
    if (selected) setTplDrafts((d) => ({ ...d, [selected]: { ...tpl, ...patch } }));
  };
  const chosenTpl = templates.find((t) => t.id === tpl.templateId);
  const tplLabels = labelsFor(chosenTpl);
  const tplParamsOk = !!chosenTpl && tplLabels.every((_, i) => (tpl.params[i] || '').trim().length > 0);

  // Tanglish saved replies built from this project's own settings.
  const biz = settings?.businessName || 'enga business';
  const priceText = settings?.services.length
    ? settings.services.map((s) => `${s.name} — ₹${(s.pricePaise / 100).toLocaleString('en-IN')}`).join('\n')
    : 'Price details seekiram solren nga.';
  const savedReplies = [
    { label: 'Booking', text: `Vanakkam nga! ${biz} la appointment book panna, unga peru + entha service + entha date/time nu sollunga, naan confirm panren.` },
    { label: 'Price', text: `Vanakkam nga! Enga price list:\n${priceText}\nVera doubt irundha kelunga.` },
    { label: 'Timing', text: `Vanakkam nga! Enga timings: ${settings?.timingsText || 'seekiram update panren'}. Andha nerathula vaanga, service ready-a irukkum.` },
    { label: 'Location', text: `Vanakkam nga! Enga address: ${settings?.location || '(address update panren)'}. Vandhuttu call pannunga, guide panren.` },
    { label: 'Review', text: `Romba thanks nga! Unga experience nalla irundha, oru Google review podunga${settings?.reviewLink ? `: ${settings.reviewLink}` : ''}. Unga support dhaan enga strength.` },
    { label: 'Thank you', text: 'Romba thanks nga! Vera edhavadhu help venumna indha number-ke message pannunga.' },
    // Team replies from the server; browser-only ones only as fallback.
    ...(serverReplies
      ? serverReplies.map((r) => ({ label: r.label, text: r.body }))
      : customReplies),
  ];
  const canManageReply = (r: SavedReply) =>
    isAdmin || (!!meEmail && r.createdBy.toLowerCase() === meEmail.toLowerCase());
  function insertSaved(text: string) {
    // Insert into the draft for editing — never auto-sends.
    setReply(reply.trim() ? `${reply.replace(/\s+$/, '')}\n${text}` : text);
    setMsg('Saved reply added to your draft — edit pannittu Reply press pannunga. (Not sent yet.)');
    replyRef.current?.focus();
  }
  async function saveCustom() {
    if (replyBusy) return;
    if (!newReply.label.trim()) { validationToast('Give the saved reply a short label, e.g. Offer.', 'saved-reply-label'); return; }
    if (!newReply.text.trim()) { validationToast('Type the reply text staff will insert.', 'saved-reply-text'); return; }
    const label = newReply.label.trim().slice(0, 40);
    const text = newReply.text.trim();
    // Server first (team-shared). Only if the API is unreachable do we
    // fall back to this browser, and we say so plainly.
    if (projectId && !repliesOffline) {
      setReplyBusy(true);
      try {
        const created = await api<SavedReply>('/saved-replies', { method: 'POST',
          body: { projectId, label, body: text } });
        setServerReplies((rows) => [...(rows || []), created]);
        setNewReply({ label: '', text: '' });
        setMsg('Saved reply added for your whole team.');
        return;
      } catch (e) {
        // A validation/conflict answer is final — do not silently stash
        // a rejected reply in the browser instead.
        const status = (e as { status?: number })?.status;
        if (status && status >= 400 && status < 500) {
          setMsg(e instanceof Error ? e.message : 'Could not save that reply.');
          return;
        }
        setRepliesOffline(true);
      } finally { setReplyBusy(false); }
    }
    const next = [...customReplies, { label, text }];
    setCustomReplies(next);
    localStorage.setItem(SAVED_REPLIES_KEY, JSON.stringify(next));
    setNewReply({ label: '', text: '' });
    setMsg('Server unreachable — saved reply kept in this browser only. It will move to your team list when the connection is back.');
  }
  async function saveEditedReply() {
    if (!editingReply || replyBusy) return;
    if (!editingReply.label.trim()) { validationToast('Give the saved reply a short label.', 'edit-reply-label'); return; }
    if (!editingReply.body.trim()) { validationToast('Type the reply text staff will insert.', 'edit-reply-body'); return; }
    setReplyBusy(true);
    try {
      const updated = await api<SavedReply>(`/saved-replies/${editingReply.id}`, {
        method: 'PATCH', body: { label: editingReply.label.trim(), body: editingReply.body.trim() },
      });
      setServerReplies((rows) => (rows || []).map((r) => (r.id === updated.id ? updated : r)));
      setEditingReply(null);
      setMsg('Saved reply updated for your whole team.');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not update that reply.'); }
    finally { setReplyBusy(false); }
  }
  async function confirmDeleteReply() {
    if (!deleteReplyTarget || replyBusy) return;
    setReplyBusy(true);
    try {
      await api(`/saved-replies/${deleteReplyTarget.id}`, { method: 'DELETE' });
      setServerReplies((rows) => (rows || []).filter((r) => r.id !== deleteReplyTarget.id));
      setMsg(`Saved reply "${deleteReplyTarget.label}" deleted for your whole team.`);
      setDeleteReplyTarget(null);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not delete that reply.'); }
    finally { setReplyBusy(false); }
  }
  const triageOk = (c: Conversation) => {
    switch (triage) {
      case 'unread': return c.unreadCount > 0;
      case 'mine': return !!meEmail && c.assignedTo === meEmail;
      case 'unassigned': return !c.assignedTo;
      case 'needs-human': return c.botPaused || c.unreadCount > 0;
      case 'bot-paused': return c.botPaused;
      case 'window-closed': return !c.windowOpen;
      case 'opted-out': return !c.contactOptedIn;
      default: return true;
    }
  };
  const visibleConvs = convs.filter((c) => triageOk(c));
  const sendReply = () => conv && reply.trim() && act(async () => {
    await api(`/conversations/${conv.id}/reply`, { method: 'POST', body: { body: reply } });
    setDrafts((d) => ({ ...d, [conv.id]: '' }));
  }, 'Reply sent. Bot paused for this thread.');

  const ncTpl = templates.find((t) => t.id === ncTemplateId);
  const ncLabels = labelsFor(ncTpl);
  const ncContact = ncContacts.find((c) => c.id === ncContactId);
  const ncOk = !!ncContact && ncContact.optedIn && !!ncTpl
    && ncLabels.every((_, i) => (ncParams[i] || '').trim().length > 0);
  async function openNewConv() {
    setNewConvOpen(true); setNcSearch(''); setNcContactId(''); setNcTemplateId(''); setNcParams([]);
    setNcLoading(true);
    try {
      const q = new URLSearchParams({ limit: '50' });
      if (projectId) q.set('projectId', projectId);
      setNcContacts(await api<Contact[]>(`/contacts?${q.toString()}`));
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not load contacts.'); }
    finally { setNcLoading(false); }
  }
  useEffect(() => {
    if (!newConvOpen) return;
    const seq = ++ncSeq.current;
    const t = setTimeout(() => {
      const q = new URLSearchParams({ limit: '50' });
      if (projectId) q.set('projectId', projectId);
      if (ncSearch.trim()) q.set('search', ncSearch.trim());
      api<Contact[]>(`/contacts?${q.toString()}`)
        .then((rows) => { if (seq === ncSeq.current) setNcContacts(rows); }).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [ncSearch, newConvOpen, projectId]);
  async function sendNewConv() {
    if (ncBusy) return;
    if (!ncContact) { validationToast('Pick a contact first.', 'nc-contact-search'); return; }
    if (!ncContact.optedIn) { toast.error('This contact opted out (STOP) — pick another contact.', { title: 'Please check' }); return; }
    if (!ncTpl) { validationToast('Choose an approved template.', 'nc-template'); return; }
    if (!ncOk) {
      const i = ncLabels.findIndex((_, j) => !(ncParams[j] || '').trim());
      validationToast(`Fill in {{${i + 1}}} ${ncLabels[i] || ''} — empty values reach the customer as blanks.`, `nc-param-${i}`);
      return;
    }
    setNcBusy(true);
    try {
      const r = await api<{ message?: { conversationId?: string } }>('/messages/template', {
        method: 'POST',
        body: { contactId: ncContactId, templateId: ncTemplateId,
          params: ncLabels.map((_, i) => (ncParams[i] || '').trim()) },
      });
      setNewConvOpen(false);
      notifyWalletChanged();
      if (isAdmin && projectId) api<WalletView>(`/wallet?projectId=${projectId}`).then(setInboxWallet).catch(() => {});
      setMsg('Template sent. Conversation opened in Inbox.');
      await loadList().catch(() => {});
      if (r.message?.conversationId) await open(r.message.conversationId);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not send that template.'); }
    finally { setNcBusy(false); }
  }
  const backToList = () => {
    threadSeq.current += 1; selectedRef.current = null;
    setSelected(null); setThread(null);
  };
  // Desktop master/detail: open first chat so detail pane is never a
  // wasted empty half. Mobile stays list-first (tap to open, back to list).
  const [, setViewportTick] = useState(0);
  useEffect(() => {
    const onResize = () => setViewportTick((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    const key = `${projectId || ''}|${filter}|${triage}|${debouncedSearch}`;
    if (selected || listLoading || !visibleConvs.length) return;
    if (window.innerWidth <= 900 || autoOpenedRef.current === key) return;
    autoOpenedRef.current = key;
    void open(visibleConvs[0].id, { markRead: false });
  }, [visibleConvs, selected, listLoading, projectId, filter, triage, debouncedSearch]); // eslint-disable-line
  const nearBottomRef = useRef(true);
  const lastThreadRef = useRef<{ id: string | null; count: number }>({ id: null, count: 0 });
  const [newBelow, setNewBelow] = useState(0);
  const scrollToLatest = () => {
    const pane = paneRef.current; const chat = chatRef.current;
    if (pane && chat) pane.scrollTop = chat.offsetTop + chat.scrollHeight;
    nearBottomRef.current = true; setNewBelow(0);
  };
  useEffect(() => {
    // Thread pane is the scroller. Land on latest when opening a chat,
    // when already near the bottom, or after our own send — never yank
    // someone reading history on a poll; show a "N new" pill instead.
    const count = thread?.messages.length || 0;
    const prev = lastThreadRef.current;
    const switched = prev.id !== selected;
    const grew = !switched && count > prev.count;
    const lastOut = thread?.messages[count - 1]?.direction === 'out';
    lastThreadRef.current = { id: selected, count };
    if (switched) { nearBottomRef.current = true; setNewBelow(0); scrollToLatest(); }
    else if (grew && (nearBottomRef.current || lastOut)) scrollToLatest();
    else if (grew) setNewBelow((n) => n + (count - prev.count));
  }, [thread?.messages.length, selected]); // eslint-disable-line

  const listTime = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(iso); const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    if (sameDay) return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === yest.toDateString()) return 'Yesterday';
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  };
  const dayLabel = (iso: string) => {
    const d = new Date(iso); const now = new Date();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'Today';
    if (d.toDateString() === yest.toDateString()) return 'Yesterday';
    return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  };
  const msgTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const ticks = (st: string) => st === 'read' ? '✓✓' : st === 'delivered' ? '✓✓' : st === 'failed' ? '!' : '✓';
  const unreadTotal = visibleConvs.reduce((n, c) => n + c.unreadCount, 0);
  const tplShown = tplOpen;
  return (<section className={`inbox-page ${selected ? 'has-thread' : ''}`}
    onKeyDown={(e) => {
      const t = e.target as HTMLElement;
      const typing = /INPUT|TEXTAREA|SELECT/.test(t.tagName);
      if (e.key === '/' && !typing) { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape' && detailsOpen && window.innerWidth <= 1100) setDetailsOpen(false);
    }}>
    <ErrorBanner message={listError} onRetry={() => void loadList().catch(() => {})} />
    {newConvOpen && (
      <Modal guardUnsaved icon={MessageSquare} title="New conversation" busy={ncBusy}
        description="First message to a contact must be an approved template. When they reply, the 24-hour window opens for normal chat."
        onClose={() => setNewConvOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void sendNewConv(); }}>
          <label htmlFor="nc-contact-search">Contact</label>
          <input id="nc-contact-search" type="search" placeholder="Search name or number…"
            value={ncSearch} onChange={(e) => setNcSearch(e.target.value)} />
          {ncLoading ? <p className="muted">Loading contacts…</p>
            : ncContacts.length === 0 ? (
              <p className="muted">No contacts found. <button type="button" className="link strong"
                onClick={() => { setNewConvOpen(false); onGoContacts(); }}>Add contact</button> first, then come back.</p>)
            : (
              <div className="nc-contact-list" role="group" aria-label="Choose contact">
                {ncContacts.map((c) => (
                  <button key={c.id} type="button" aria-pressed={ncContactId === c.id}
                    className={`nc-contact-row ${ncContactId === c.id ? 'active' : ''}`}
                    onClick={() => setNcContactId(c.id)}>
                    <Avatar name={c.name || c.waId} size="sm" />
                    <span className="nc-contact-main"><strong>{c.name || `+${c.waId}`}</strong>
                      <small>+{c.waId}{c.optedIn ? '' : ' · opted out (STOP)'}</small></span>
                    {ncContactId === c.id && <Icon d={Check} size={16} />}
                  </button>))}
              </div>)}
          {ncContacts.length >= 50 && (
            <p className="muted">Showing the first 50 contacts — search by name or number to narrow the list.</p>)}
          {ncContact && !ncContact.optedIn && (
            <p className="muted">This contact opted out — template cannot be sent. Pick another contact.</p>)}
          <label htmlFor="nc-template">Approved template</label>
          <select id="nc-template" value={ncTemplateId}
            onChange={(e) => { setNcTemplateId(e.target.value); setNcParams([]); }}>
            <option value="">Choose approved template…</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.category})</option>)}
          </select>
          {templates.length === 0 && (
            <p className="muted">No approved templates for this project yet — submit the template pack in Templates and wait for Meta approval.</p>)}
          {ncTpl && <>
            {ncLabels.map((label, i) => (
              <div className="field" key={i}>
                <label htmlFor={`nc-param-${i}`}>{`{{${i + 1}}}`} {label}</label>
                <input id={`nc-param-${i}`} value={ncParams[i] || ''} placeholder={label}
                  aria-invalid={!(ncParams[i] || '').trim()}
                  onChange={(e) => { const v = [...ncParams]; v[i] = e.target.value; setNcParams(v); }} />
              </div>))}
            <TemplateBubble body={ncTpl.body} values={ncParams} labels={ncLabels} />
            <TemplateCostNote tpl={ncTpl} wallet={inboxWallet} isAdmin={isAdmin} />
          </>}
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={ncBusy}
              onClick={() => setNewConvOpen(false)}>Cancel</button>
            <button type="submit" disabled={ncBusy} aria-disabled={!ncOk}>
              {ncBusy ? 'Sending…' : 'Send template'}</button>
          </div>
        </form>
      </Modal>)}
    <div className={`inbox-shell ${detailsOpen && conv ? 'details-open' : ''}`}>
    <section className="inbox-master" aria-label="Conversation list">
      <div className="inbox-tools">
        <div className="inbox-master-head">
          <h2>Inbox{unreadTotal > 0 && <span className="badge"
            title={(filter !== 'all' || triage !== 'all' || debouncedSearch)
              ? `${unreadTotal} unread in this view (filter/search applied)` : `${unreadTotal} unread`}
            aria-label={(filter !== 'all' || triage !== 'all' || debouncedSearch)
              ? `${unreadTotal} unread in this view` : `${unreadTotal} unread`}>{unreadTotal}</span>}</h2>
          <span className="muted inbox-count">{visibleConvs.length} chats</span>
          <span className="inbox-head-actions">
            <IconBtn icon="plus" label="New conversation" tone="primary"
              onClick={() => void openNewConv()} />
            <button type="button" className={`live-dot ${live ? 'on' : ''}`} aria-pressed={live}
              data-tooltip={live
                ? `Live updates on${updatedAt ? ` · updated ${updatedAt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : ''} — tap to pause`
                : 'Live updates off — tap to resume'}
              onClick={() => setLive(!live)}>{live ? 'Live' : 'Paused'}</button>
            <IconBtn icon="refresh" label="Refresh conversations" busy={listLoading}
              onClick={() => { setListLoading(true); loadList().catch((e) => setListError(e.message)).finally(() => setListLoading(false)); }} />
          </span>
        </div>
        <div className="inbox-search">
          <Icon d={ACTION_ICONS.search} size={16} />
          <input id="inbox-search" ref={searchRef} type="search" aria-label="Search conversations"
            placeholder="Search name, number or message…  ( / )"
            value={search} onChange={(e) => setSearch(e.target.value)} />
          {search && <button type="button" className="search-clear" aria-label="Clear search"
            onClick={() => setSearch('')}><Icon d={ACTION_ICONS.x} size={14} /></button>}
        </div>
        <div className="inbox-filter-row">
          <div className="segmented" role="group" aria-label="Conversation status filter">
            {(['open', 'closed', 'all'] as const).map((f) => (
              <button key={f} type="button" aria-pressed={filter === f}
                className={filter === f ? 'active' : ''} onClick={() => { setFilter(f); setListLimit(25); }}>{humanStatus(f)}</button>
            ))}
          </div>
          <select id="inbox-triage" className="inbox-triage" aria-label="Show chats" value={triage}
            onChange={(e) => { setTriage(e.target.value); setListLimit(25); }}>
            <option value="all">All chats</option>
            <option value="needs-human">Needs human</option>
            <option value="unread">Unread</option>
            <option value="mine">Mine</option>
            <option value="unassigned">Unassigned</option>
            <option value="bot-paused">Bot paused</option>
            <option value="window-closed">Window closed</option>
            <option value="opted-out">Opted out</option>
          </select>
        </div>
      </div>
      <div className="thread-list" aria-label="Conversations"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.thread-row')];
          const i = rows.indexOf(document.activeElement as HTMLElement);
          const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
          if (next) { e.preventDefault(); next.focus(); }
        }}>
        {listLoading && convs.length === 0 && <SkeletonRows count={4} />}
        {visibleConvs.map((c) => (
          <button key={c.id} type="button" aria-current={selected === c.id || undefined}
            aria-label={`${c.contactName || `+${c.contactWaId || ''}`}${c.unreadCount > 0 ? `, ${c.unreadCount} unread` : ''}${drafts[c.id]?.trim() ? ', draft saved' : ''}`}
            className={`thread-row ${selected === c.id ? 'active' : ''} ${c.unreadCount > 0 ? 'unread' : ''}`} onClick={() => open(c.id)}>
            <Avatar name={c.contactName || c.contactWaId} size="lg" />
            <span className="thread-main">
              <span className="thread-head">
                <strong>{c.contactName || `+${c.contactWaId || ''}`}</strong>
                <span className={`thread-time ${c.unreadCount > 0 ? 'unread-time' : ''}`}>{listTime(c.lastMessageAt)}</span>
              </span>
              <span className="thread-preview">
                {c.lastMessageDirection === 'out' && <span className="preview-ticks" aria-hidden="true">✓✓ </span>}
                {drafts[c.id]?.trim()
                  ? <span className="draft-preview">Draft: {drafts[c.id]}</span>
                  : (c.lastMessagePreview || 'No messages yet')}
              </span>
              {(c.botPaused || !c.windowOpen || !c.contactOptedIn || c.status !== 'open' || c.assignedTo) && (
              <span className="thread-meta">
                {c.status !== 'open' && <span className="meta-tag">Closed</span>}
                {c.botPaused && <span className="meta-tag meta-warn">● You</span>}
                {!c.windowOpen && <span className="meta-tag meta-warn">Window closed</span>}
                {!c.contactOptedIn && <span className="meta-tag meta-danger">STOP</span>}
                {c.assignedTo && <span className="meta-assignee" title={`Assigned to ${c.assignedTo}`}>{initialsOf(c.assignedTo.split('@')[0])}</span>}
              </span>)}
            </span>
            {c.unreadCount > 0 && <span className="badge unread-badge" aria-hidden="true">{c.unreadCount}</span>}
          </button>
        ))}
        {!listLoading && convs.length === 0 && !debouncedSearch && triage === 'all' && (
          <EmptyState title={`No ${filter} conversations yet`}>
            When a customer messages your WhatsApp number, the chat appears here.
            Make sure the number is connected in Settings.
          </EmptyState>)}
        {convs.length >= listLimit && (
          <div className="inbox-load-more">
            <span className="muted">Showing {visibleConvs.length} chats</span>
            <button type="button" className="mini ghost" onClick={() => setListLimit((n) => n + 25)}>Load more</button>
          </div>)}
        {!listLoading && visibleConvs.length === 0 && (debouncedSearch || triage !== 'all') && (
          <EmptyState title="No chats match this filter"
            action={<button className="ghost mini" onClick={() => { setSearch(''); setTriage('all'); }}>Clear search & filter</button>}>
            Try a different name, number or word from the chat, or choose
            “All chats”. Search covers name, number and every message.
          </EmptyState>)}
      </div>
    </section>
    <section className="thread-pane" ref={paneRef} aria-label="Conversation detail"
      onScroll={(e) => {
        const el = e.currentTarget;
        nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
        if (nearBottomRef.current) setNewBelow(0);
      }}>
        {!conv && <EmptyState title="Select a conversation">
          Pick a chat on the left to read and reply. Replying pauses the bot
          for that customer so you can handle them personally. Drafts are kept
          separately for each customer.
        </EmptyState>}
        {conv && <>
          <div className="thread-detail-head">
            <button type="button" className="icon-btn thread-back" aria-label="Back to conversation list" data-tooltip="Back to chats"
              onClick={backToList}><Icon d={ChevronLeft} size={18} /></button>
            <Avatar name={conv.contactName || conv.contactWaId} size="lg" />
            <div className="thread-detail-title">
              <strong>{conv.contactName || `+${conv.contactWaId}`}</strong>
              <small><span className={`presence-dot ${conv.windowOpen ? 'open' : 'closed'}`} aria-hidden="true" />
                +{conv.contactWaId} · {conv.contactOptedIn
                  ? (conv.windowOpen ? '24h window open' : '24h window closed')
                  : 'Opted out (STOP)'}
                {conv.assignedTo ? ` · ${conv.assignedTo.split('@')[0]}` : ''}</small>
            </div>
            <span className={`bot-chip ${conv.botPaused ? 'paused' : ''}`}>
              {conv.botPaused ? 'You are handling' : 'Bot replying'}</span>
            <span className="thread-head-actions">
              <IconBtn icon={conv.botPaused ? 'play' : 'pause'} disabled={busy}
                label={conv.botPaused ? 'Resume bot' : 'Pause bot (human handoff)'}
                onClick={() => setChatAction('bot')} />
              <IconBtn icon={conv.status === 'open' ? 'check' : 'refresh'} disabled={busy}
                label={conv.status === 'open' ? 'Close conversation' : 'Reopen conversation'}
                onClick={() => setChatAction('status')} />
              <IconBtn icon="panel" label={detailsOpen ? 'Hide customer details' : 'Show customer details'}
                onClick={() => setDetailsOpen(!detailsOpen)} />
            </span>
          </div>
          <div className="chat" ref={chatRef} aria-label="Message history">
            {(thread?.messages || []).map((m, i, all) => {
              const showDay = i === 0 || dayLabel(m.createdAt) !== dayLabel(all[i - 1].createdAt);
              const grouped = i > 0 && !showDay && all[i - 1].direction === m.direction;
              return (<div key={m.id} className="msg-wrap">
                {showDay && <div className="day-divider"><span>{dayLabel(m.createdAt)}</span></div>}
                <div className={`${m.direction === 'out' ? 'msg-out' : 'msg-in'}${grouped ? ' grouped' : ''}`}>
                  <span className="msg-body">{m.body || `(${m.type})`}</span>
                  <span className="msg-meta">{msgTime(m.createdAt)}
                    {m.direction === 'out' && <span className={`msg-ticks ${m.status === 'read' ? 'read' : ''} ${m.status === 'failed' ? 'failed' : ''}`}
                      title={humanStatus(m.status)}> <span aria-hidden="true">{ticks(m.status)}</span>
                      <span className="sr-only">{humanStatus(m.status)}</span></span>}
                  </span>
                  {m.errorMessage && <span className="msg-error">{m.errorMessage}</span>}
                </div>
              </div>);
            })}
            {thread?.messages.length === 0 && <p className="muted">No messages yet.</p>}
          </div>
          {newBelow > 0 && (
            <button type="button" className="new-below-pill" onClick={scrollToLatest}>
              ↓ {newBelow} new message{newBelow === 1 ? '' : 's'}</button>)}
          <div className="composer-zone">
          <div className="saved-replies" aria-label="Saved replies — tap to insert into draft, not auto-send">
            <span className="saved-label" title="Saved replies — tap inserts into your draft, never auto-sends">
              <Icon d={ACTION_ICONS.bolt} size={14} /></span>
            <div className="chip-row saved-chip-row">
              {savedReplies.map((r, i) => (
                <button key={`${r.label}-${i}`} type="button" className="chip" disabled={!conv.contactOptedIn}
                  onClick={() => insertSaved(r.text)}>{r.label}</button>
              ))}
            </div>
            <IconBtn icon="plus" label="Add / manage saved replies" onClick={() => setRepliesOpen(true)} />
            {repliesOpen && (
              <Modal guardUnsaved icon={Zap} size="lg" title="Saved replies" busy={replyBusy}
                description="Tap a reply chip to insert it into your draft — never auto-sent. Add new replies for your whole team here."
                onClose={() => setRepliesOpen(false)}>
                <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void saveCustom(); }}>
              {repliesOffline && (
                <p className="muted" role="status">Team saved replies could not be loaded —
                  showing this browser's replies. New ones stay in this browser until the
                  connection is back, then move to the team list automatically.</p>)}
              <div className="form-grid saved-reply-form">
                <div className="field"><label htmlFor="saved-reply-label">Saved reply label</label>
                <input id="saved-reply-label" placeholder="e.g. Offer" maxLength={40}
                  value={newReply.label}
                  onChange={(e) => setNewReply({ ...newReply, label: e.target.value })} /></div>
                <div className="field"><label htmlFor="saved-reply-text">Saved reply text</label>
                <input id="saved-reply-text" placeholder="Tanglish text…" maxLength={2000}
                  value={newReply.text}
                  onChange={(e) => setNewReply({ ...newReply, text: e.target.value })} /></div>
              </div>
              {serverReplies && serverReplies.length > 0 && (
                <div className="saved-reply-manage">
                  {serverReplies.map((r) => (
                    <div className="row" key={r.id}>
                      <span>{r.label}</span>
                      <span className="muted">{r.body.length > 60 ? `${r.body.slice(0, 60)}…` : r.body}</span>
                      <span className="muted">by {r.createdBy}</span>
                      {canManageReply(r) && (
                        <span className="actions">
                          <IconBtn icon="edit" label={`Edit saved reply ${r.label}`}
                            onClick={() => setEditingReply({ ...r })} />
                          <IconBtn icon="trash" tone="danger" label={`Delete saved reply ${r.label}`}
                            onClick={() => setDeleteReplyTarget(r)} />
                        </span>)}
                    </div>))}
                </div>)}
              {serverReplies && serverReplies.length === 0 && (
                <p className="muted">No team saved replies yet — add the first one above and
                  every teammate can tap it into a draft.</p>)}
              {!serverReplies && customReplies.length > 0 && <div className="chip-row">
                {customReplies.map((r, i) => (
                  <button key={i} type="button" className="chip" aria-label={`Delete saved reply ${r.label}`}
                    onClick={() => {
                      const next = customReplies.filter((_, j) => j !== i);
                      setCustomReplies(next);
                      localStorage.setItem(SAVED_REPLIES_KEY, JSON.stringify(next));
                    }}>✕ {r.label}</button>))}
              </div>}
                              <div className="modal-actions">
                    <button type="button" className="ghost" disabled={replyBusy}
                      onClick={() => setRepliesOpen(false)}>Cancel</button>
                    <button type="submit" disabled={replyBusy}
                      aria-disabled={!newReply.label.trim() || !newReply.text.trim()}>
                      {replyBusy ? 'Saving…' : 'Save reply'}</button>
                  </div>
                </form>
              </Modal>)}
            {editingReply && (
              <Modal guardUnsaved icon={MessageSquare} title={`Edit saved reply — ${editingReply.label}`} busy={replyBusy}
                description="This changes the reply for your whole team. It is only inserted into drafts — never auto-sent."
                onClose={() => setEditingReply(null)}>
                <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void saveEditedReply(); }}>
                  <label htmlFor="edit-reply-label">Label</label>
                  <input id="edit-reply-label" maxLength={40} value={editingReply.label}
                    onChange={(e) => setEditingReply({ ...editingReply, label: e.target.value })} />
                  <label htmlFor="edit-reply-body">Reply text</label>
                  <textarea id="edit-reply-body" rows={4} maxLength={2000} value={editingReply.body}
                    onChange={(e) => setEditingReply({ ...editingReply, body: e.target.value })} />
                  <div className="modal-actions">
                    <button type="button" className="ghost" disabled={replyBusy}
                      onClick={() => setEditingReply(null)}>Cancel</button>
                    <button type="submit" disabled={replyBusy}
                      aria-disabled={!editingReply.label.trim() || !editingReply.body.trim()}>
                      {replyBusy ? 'Saving…' : 'Save for team'}</button>
                  </div>
                </form>
              </Modal>)}
            {deleteReplyTarget && (
              <Modal variant="danger" size="sm" title={`Delete saved reply — ${deleteReplyTarget.label}?`} busy={replyBusy}
                description="This removes it for your whole team. Messages already sent are not affected."
                onClose={() => setDeleteReplyTarget(null)}>
                <p className="muted">{deleteReplyTarget.body}</p>
                <div className="modal-actions">
                  <button type="button" className="ghost" disabled={replyBusy}
                    onClick={() => setDeleteReplyTarget(null)}>Keep it</button>
                  <button type="button" disabled={replyBusy} onClick={() => void confirmDeleteReply()}>
                    {replyBusy ? 'Deleting…' : 'Delete for team'}</button>
                </div>
              </Modal>)}
          </div>
          {(!conv.windowOpen || !conv.contactOptedIn) && (
            <p className="window-banner" role="status">
              {!conv.contactOptedIn
                ? 'Customer sent STOP — replies are blocked.'
                : '24-hour window closed — free-form reply blocked by WhatsApp. Send an approved template.'}
            </p>)}
          {showEmoji && (
            <div className="emoji-row" aria-label="Insert emoji">
              {['🙏','😊','👍','✅','📅','⏰','📍','💰','🦷','❤️'].map((e) => (
                <button key={e} type="button" aria-label={`Insert ${e}`}
                  onClick={() => { setReply(reply + e); replyRef.current?.focus(); }}>{e}</button>
              ))}
            </div>)}
          <div className="composer-reply">
            <button type="button" className="composer-icon" aria-label="Insert emoji" data-tooltip="Emoji"
              disabled={!conv.contactOptedIn || !conv.windowOpen || busy}
              aria-pressed={showEmoji} onClick={() => setShowEmoji(!showEmoji)}>
              <Icon d={ACTION_ICONS.smile} size={18} /></button>
            <button type="button" className="composer-icon" aria-label="Send approved template"
              data-tooltip="Send approved template" aria-haspopup="dialog"
              onClick={() => setTplOpen(true)}>
              <Icon d={ACTION_ICONS.template} size={17} /></button>
            <textarea id="inbox-reply" ref={replyRef} rows={1}
              aria-label={`Reply to ${conv.contactName || `+${conv.contactWaId}`}`}
              placeholder={!conv.contactOptedIn ? 'Contact opted out — replies blocked' : !conv.windowOpen ? '24-hour window closed — send an approved template' : 'Type a reply… Enter to send, Shift+Enter for new line'}
              value={reply} disabled={!conv.contactOptedIn || !conv.windowOpen || busy}
              onChange={(e) => { setReply(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`; }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (!e.shiftKey || e.ctrlKey || e.metaKey)) { e.preventDefault(); sendReply(); }
              }} />
            <button type="button" className="send-btn" aria-label="Send reply" data-tooltip="Send reply"
              disabled={!reply.trim() || !conv.contactOptedIn || !conv.windowOpen || busy} onClick={sendReply}>
              {busy ? <span className="icon-spin" aria-hidden="true" /> : <Icon d={ACTION_ICONS.send} size={16} />}
            </button>
          </div>
          </div>
          {tplShown && (
            <Modal guardUnsaved icon={FileText} size="lg" title="Send approved template" busy={busy}
              description="Works outside the 24-hour window. Fill each value — preview shows exactly what the customer gets."
              onClose={() => setTplOpen(false)}>
              <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault();
                if (!conv.contactOptedIn) { toast.error('This contact opted out (STOP) — templates cannot be sent.', { title: 'Please check' }); return; }
                if (!chosenTpl) { validationToast('Choose an approved template.', 'inbox-template'); return; }
                if (!tplParamsOk) {
                  const i = tplLabels.findIndex((_, j) => !(tpl.params[j] || '').trim());
                  validationToast(`Fill in {{${i + 1}}} ${tplLabels[i] || ''} — empty values reach the customer as blanks.`, `inbox-tpl-param-${i}`);
                  return;
                }
                void act(async () => {
                await api(`/conversations/${conv.id}/template`, {
                  method: 'POST', body: { templateId: tpl.templateId, params: tplLabels.map((_, i) => (tpl.params[i] || '').trim()) },
                });
                setTplDrafts((d) => ({ ...d, [conv.id]: { templateId: '', params: [] } }));
                setTplOpen(false); notifyWalletChanged();
                if (isAdmin && projectId) api<WalletView>(`/wallet?projectId=${projectId}`).then(setInboxWallet).catch(() => {});
              }, 'Template sent. Bot paused for this thread.'); }}>
            <div className="field">
              <label htmlFor="inbox-template">Approved template</label>
              <select id="inbox-template" value={tpl.templateId}
                onChange={(e) => setTpl({ templateId: e.target.value, params: [] })}>
                <option value="">Choose approved template…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.category})</option>)}
              </select>
            </div>
            {chosenTpl && <>
              {tplLabels.map((label, i) => (
                <div className="composer" key={i}>
                  <label htmlFor={`inbox-tpl-param-${i}`}>{`{{${i + 1}}}`} {label}</label>
                  <input id={`inbox-tpl-param-${i}`} value={tpl.params[i] || ''}
                    aria-invalid={!(tpl.params[i] || '').trim()}
                    placeholder={label} onChange={(e) => {
                      const params = [...tpl.params]; params[i] = e.target.value; setTpl({ params });
                    }} />
                </div>
              ))}
              <TemplateBubble body={chosenTpl.body} values={tpl.params} labels={tplLabels} />
              <TemplateCostNote tpl={chosenTpl} wallet={inboxWallet} isAdmin={isAdmin} />
            </>}
            {templates.length === 0 && <p className="muted">No approved templates for this project yet — submit the template pack in Templates and wait for Meta approval.</p>}
            <div className="modal-actions">
              <button type="button" className="ghost" disabled={busy}
                onClick={() => setTplOpen(false)}>Cancel</button>
              <button type="submit" disabled={busy} aria-disabled={!tplParamsOk || !conv.contactOptedIn}>Send template</button>
            </div>
                        </form>
            </Modal>)}
        </>}
    </section>
    {conv && detailsOpen && (
      <aside className="customer-panel" aria-label="Customer details">
        <div className="customer-panel-head">
          <strong>Customer</strong>
          <IconBtn icon="x" label="Hide customer details" onClick={() => setDetailsOpen(false)} />
        </div>
        <div className="customer-card">
          <Avatar name={conv.contactName || conv.contactWaId} size="lg" />
          <strong>{conv.contactName || `+${conv.contactWaId}`}</strong>
          <span className="muted">+{conv.contactWaId}</span>
          <span className="customer-actions">
            <button type="button" className="ghost mini" onClick={() => {
              void navigator.clipboard?.writeText(`+${conv.contactWaId || ''}`)
                .then(() => setMsg('Phone number copied.'))
                .catch(() => setMsg('Could not copy — long-press the number to copy manually.'));
            }}><Icon d={ACTION_ICONS.copy} size={14} /> Copy number</button>
            <a className="ghost mini btn-link" href={`https://wa.me/${conv.contactWaId || ''}`}
              target="_blank" rel="noreferrer">Open in WhatsApp</a>
          </span>
        </div>
        <div className="field customer-assign"><span>Assigned to</span>
          <span className="customer-assign-row">
            <strong>{conv.assignedTo || 'Unassigned'}</strong>
            <button type="button" className="ghost mini" disabled={busy}
              onClick={() => { setAssignDraft(conv.assignedTo || ''); setAssignOpen(true); }}>
              Assign</button>
          </span>
        </div>
        <dl className="customer-facts">
          <div><dt>Status</dt><dd>{humanStatus(conv.status)}</dd></div>
          <div><dt>Bot</dt><dd>{conv.botPaused ? `Paused${conv.botPausedBy ? ` by ${conv.botPausedBy.split('@')[0]}` : ''}` : 'Replying'}</dd></div>
          <div><dt>Opt-in</dt><dd>{conv.contactOptedIn ? 'Opted in' : 'STOP (opted out)'}</dd></div>
          <div><dt>24h window</dt><dd>{conv.windowOpen
            ? `Open${conv.windowExpiresAt ? ` until ${fmtWhen(conv.windowExpiresAt)}` : ''}` : 'Closed'}</dd></div>
          <div><dt>Last customer msg</dt><dd>{fmtWhen(conv.lastInboundAt)}</dd></div>
          <div><dt>Assigned</dt><dd>{conv.assignedTo || 'Unassigned'}</dd></div>
        </dl>
      </aside>)}
    {conv && assignOpen && (
      <Modal guardUnsaved icon={Users} size="sm" title={`Assign conversation — ${conv.contactName || `+${conv.contactWaId}`}`}
        description="The assigned teammate owns this chat. They still see it in the shared inbox."
        busy={busy} onClose={() => setAssignOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault();
          void act(() => api(`/conversations/${conv.id}`, { method: 'PATCH', body: { assignedTo: assignDraft || null } }),
            'Assignment updated.').then(() => setAssignOpen(false)); }}>
          <label htmlFor="assign-to">Assign to</label>
          <select id="assign-to" value={assignDraft} disabled={busy}
            onChange={(e) => setAssignDraft(e.target.value)}>
            <option value="">Unassigned</option>
            {users.map((u) => <option key={u.id} value={u.email}>{u.email} ({u.role})</option>)}
            {!isAdmin && meEmail && <option value={meEmail}>{meEmail} (me)</option>}
            {!isAdmin && conv.assignedTo && conv.assignedTo !== meEmail &&
              <option value={conv.assignedTo}>{conv.assignedTo}</option>}
          </select>
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy} onClick={() => setAssignOpen(false)}>Cancel</button>
            <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save assignment'}</button>
          </div>
        </form>
      </Modal>)}
    {conv && chatAction && (
      <Modal icon={chatAction === 'bot' ? (conv.botPaused ? Play : Pause) : CircleCheck} size="sm"
        title={chatAction === 'bot'
          ? (conv.botPaused ? 'Resume bot for this customer?' : 'Pause bot — human handoff?')
          : (conv.status === 'open' ? 'Close this conversation?' : 'Reopen this conversation?')}
        description={chatAction === 'bot'
          ? (conv.botPaused
            ? 'The bot starts replying to this customer again automatically.'
            : 'The bot stops replying to this customer. Your team handles the chat until someone resumes the bot.')
          : (conv.status === 'open'
            ? 'The chat moves out of the open list. History is kept and it reopens if the customer messages again.'
            : 'The chat returns to the open list for your team to handle.')}
        busy={busy} onClose={() => setChatAction(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => setChatAction(null)}>Cancel</button>
          <button type="button" disabled={busy} onClick={() => {
            const done = chatAction === 'bot'
              ? act(() => api(`/conversations/${conv.id}/handoff`, { method: 'POST', body: { paused: !conv.botPaused } }),
                  conv.botPaused ? 'Bot resumed.' : 'Bot paused — human handoff.')
              : act(() => api(`/conversations/${conv.id}`, { method: 'PATCH', body: { status: conv.status === 'open' ? 'closed' : 'open' } }),
                  conv.status === 'open' ? 'Conversation closed.' : 'Conversation reopened.');
            void done.then(() => setChatAction(null));
          }}>{busy ? 'Working…'
            : chatAction === 'bot' ? (conv.botPaused ? 'Resume bot' : 'Pause bot')
            : (conv.status === 'open' ? 'Close conversation' : 'Reopen conversation')}</button>
        </div>
      </Modal>)}
    </div>
  </section>);
}

function ContactsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const [csv, setCsv] = useState('name,phone,tags\n');
  const [, setMsg] = useMsgToast();
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<ContactImportReport | null>(null);
  // Dry-run preview snapshot: confirm is only valid for the exact CSV previewed.
  const [preview, setPreview] = useState<{ csv: string; report: ContactImportReport } | null>(null);
  const [addForm, setAddForm] = useState({ name: '', phone: '', tags: '', consent: false });
  const [addBusy, setAddBusy] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [editForm, setEditForm] = useState({ name: '', tags: '' });
  const [editBusy, setEditBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [optTarget, setOptTarget] = useState<{ contact: Contact; optedIn: boolean } | null>(null);
  async function previewImport() {
    setImporting(true); setReport(null);
    try {
      const r = await api<ContactImportReport>('/contacts/import', {
        method: 'POST', body: { projectId, csv, optInSource: 'manual-import', dryRun: true },
      });
      setPreview({ csv, report: r });
      setMsg('Preview ready — nothing imported yet. Check the numbers, then confirm.');
    } catch (e) { setPreview(null); setMsg(e instanceof Error ? e.message : 'Import preview failed'); }
    finally { setImporting(false); }
  }
  async function importCsv() {
    if (!preview || preview.csv !== csv) {
      setMsg('Preview this exact list first — the CSV changed since the last preview.');
      return;
    }
    setImporting(true);
    try {
      const r = await api<ContactImportReport>('/contacts/import', {
        method: 'POST', body: { projectId, csv, optInSource: 'manual-import' },
      });
      setReport(r); setPreview(null);
      setMsg(`Imported ${r.created} new contact${r.created === 1 ? '' : 's'}, skipped ${r.skippedDuplicates} duplicate${r.skippedDuplicates === 1 ? '' : 's'} (already saved), ${r.errors.length} row error${r.errors.length === 1 ? '' : 's'}${r.errors.length ? ' — details below' : ''}.`);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Import failed'); }
    finally { setImporting(false); }
  }
  const importErrors = (r: ContactImportReport, heading: string) => r.errors.length > 0 && (
    <div className="import-errors" role="alert">
      <strong>{r.errors.length} row{r.errors.length === 1 ? '' : 's'} {heading}:</strong>
      <ul>{r.errors.slice(0, 50).map((err, i) => (
        <li key={i}>Row {err.row}: {err.value || '(blank)'} — {err.reason}</li>))}</ul>
      {r.errors.length > 50 && <p className="muted">…and {r.errors.length - 50} more.</p>}
    </div>);
  async function addContact() {
    if (addBusy) return;
    const phone = addForm.phone.replace(/\D/g, '');
    if (phone.length < 10) { validationToast('Enter a valid 10-digit Indian mobile number.', 'add-contact-phone'); return; }
    if (!addForm.consent) { validationToast('Tick the consent box — only add people who agreed to WhatsApp messages from your business.', 'add-contact-consent'); return; }
    setAddBusy(true);
    try {
      await api('/contacts', { method: 'POST', body: {
        projectId, waId: phone, name: addForm.name.trim() || undefined,
        tags: addForm.tags.split(',').map((x) => x.trim()).filter(Boolean),
        optInSource: 'manual-add',
      } });
      setMsg('Contact saved.');
      setAddForm({ name: '', phone: '', tags: '', consent: false });
      setAddOpen(false);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not add contact'); }
    finally { setAddBusy(false); }
  }
  async function saveEdit() {
    if (!editing) return;
    setEditBusy(true);
    try {
      await api(`/contacts/${editing.id}`, { method: 'PATCH', body: {
        name: editForm.name.trim(),
        tags: editForm.tags.split(',').map((x) => x.trim()).filter(Boolean),
      } });
      setMsg('Contact updated.'); setEditing(null); reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Update failed'); }
    finally { setEditBusy(false); }
  }
  async function setOptIn(c: Contact, optedIn: boolean) {
    setRowBusy(c.id);
    try {
      await api(`/contacts/${c.id}/${optedIn ? 'opt-in' : 'opt-out'}`, { method: 'POST', body: {} });
      setMsg(optedIn ? `${c.name || c.waId} opted back in.` : `${c.name || c.waId} opted out — campaigns will skip them.`);
      setOptTarget(null);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not update opt-in'); }
    finally { setRowBusy(''); }
  }
  const needle = search.trim().toLowerCase();
  const rowsAll = (data || []).filter((c) =>
    (!tagFilter || c.tags.includes(tagFilter)) &&
    (!needle || (c.name || '').toLowerCase().includes(needle)
      || c.waId.includes(needle.replace(/\D/g, '') || needle)
      || c.tags.join(' ').toLowerCase().includes(needle)));
  const pg = usePagination(rowsAll.length, 10, `${projectId}|${search}|${tagFilter}`);
  const rows = rowsAll.slice(pg.start, pg.end);
  return (<><PageHead route="contacts" projectName={projectName} actions={<>
      <IconBtn icon="download" label="Export contacts (CSV)" onClick={() => setExportOpen(true)} />
      <IconBtn icon="upload" label="Import contacts (CSV)" onClick={() => setImportOpen(true)} />
      <IconBtn icon="plus" tone="primary" label="Add contact" onClick={() => setAddOpen(true)} />
    </>} />
    <ErrorBanner message={error} onRetry={reload} />
    {addOpen && (
      <Modal guardUnsaved icon={Users} size="lg" title="Add contact" busy={addBusy}
        description="Counter / walk-in customer — no CSV needed. Only add people who agreed to WhatsApp messages from your business."
        onClose={() => setAddOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void addContact(); }}>
<div className="form-grid">
        <div className="field field-4"><label htmlFor="add-contact-name">Customer name</label>
        <input id="add-contact-name" placeholder="e.g. Priya Sharma" autoComplete="name" value={addForm.name}
          onChange={(e) => setAddForm({ ...addForm, name: e.target.value })} /></div>
        <div className="field field-3"><label htmlFor="add-contact-phone">Mobile number</label>
        <input id="add-contact-phone" placeholder="e.g. 9876543211" inputMode="tel" autoComplete="tel"
          value={addForm.phone} onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })} /></div>
        <div className="field field-3"><label htmlFor="add-contact-tags">Tags (comma separated)</label>
        <input id="add-contact-tags" placeholder="e.g. vip, regular" value={addForm.tags}
          onChange={(e) => setAddForm({ ...addForm, tags: e.target.value })} /></div>
        <label className="check-field field-8"><input id="add-contact-consent" type="checkbox" checked={addForm.consent}
          onChange={(e) => setAddForm({ ...addForm, consent: e.target.checked })} />
          They agreed to WhatsApp messages from us</label>
      </div>
              <div className="modal-actions">
            <button type="button" className="ghost" disabled={addBusy}
              onClick={() => setAddOpen(false)}>Cancel</button>
            <button type="submit" disabled={addBusy} aria-disabled={!addForm.phone.trim() || !addForm.consent}>
              {addBusy ? 'Saving…' : 'Add contact'}</button>
          </div>
        </form>
      </Modal>)}
    {importOpen && (
      <Modal guardUnsaved icon={Upload} size="lg" title="Import contacts (CSV)" busy={importing}
        description="One customer per line: name, phone, tags. Only import people who agreed to receive WhatsApp messages — anyone who replies STOP is opted out automatically."
        onClose={() => setImportOpen(false)}>
      {!isAdmin && <p className="muted">Bulk import is owner/admin only. You can still add one contact above.</p>}
      <label htmlFor="contacts-csv" className="field-label">CSV data</label>
      <textarea id="contacts-csv" value={csv} disabled={!isAdmin}
        onChange={(e) => { setCsv(e.target.value); setPreview(null); }} rows={4} />
      <label htmlFor="contacts-file" className="field-label import-file">Or choose a .csv file
          <input id="contacts-file" type="file" accept=".csv,text/csv,text/plain" onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void f.text().then((t) => { setCsv(t); setPreview(null); setMsg(`Loaded ${f.name} — check it, then Preview import.`); });
          }} /></label>
      <div className="modal-actions import-actions">
        <button type="button" className="ghost" disabled={importing}
          onClick={() => setImportOpen(false)}>Cancel</button>
        <button type="button" aria-disabled={!isAdmin || !csv.trim()} disabled={importing}
          onClick={() => {
            if (!isAdmin) { toast.error('Bulk import is owner/admin only.', { title: 'Please check' }); return; }
            if (!csv.trim()) { validationToast('Paste CSV data or choose a .csv file first.', 'contacts-csv'); return; }
            void previewImport();
          }}>
          {importing ? 'Checking…' : '1. Preview import (dry run)'}</button>
        <button type="button" disabled={importing}
          aria-disabled={!isAdmin || !preview || preview.csv !== csv || (preview.report.wouldCreate ?? 0) === 0}
          onClick={() => {
            if (!isAdmin) { toast.error('Bulk import is owner/admin only.', { title: 'Please check' }); return; }
            if (!preview || preview.csv !== csv) { toast.error('Preview this exact list first — the CSV changed since the last preview.', { title: 'Please check' }); return; }
            if ((preview.report.wouldCreate ?? 0) === 0) { toast.error('Nothing new to import — fix the rows or check duplicates, then preview again.', { title: 'Please check' }); return; }
            void importCsv();
          }}>
          {importing ? 'Importing…' : `2. Confirm import${preview ? ` (${preview.report.wouldCreate ?? 0} new)` : ''}`}</button>
      </div>
      {preview && preview.csv === csv && (
        <div className="import-preview" role="status">
          <strong>Preview — nothing imported yet.</strong>
          <p>{preview.report.wouldCreate ?? 0} new contact{(preview.report.wouldCreate ?? 0) === 1 ? '' : 's'} will be created
            {' '}· {preview.report.skippedDuplicates} duplicate{preview.report.skippedDuplicates === 1 ? '' : 's'} skipped (already saved)
            {typeof preview.report.totalRows === 'number' ? ` · ${preview.report.totalRows} rows checked` : ''}
            {' '}· {preview.report.errors.length} row error{preview.report.errors.length === 1 ? '' : 's'}.
            {(preview.report.wouldCreate ?? 0) === 0
              ? ' Nothing new to import — fix the rows below or check duplicates.'
              : ' Press “Confirm import” to save exactly these.'}</p>
          {importErrors(preview.report, 'will not be imported — fix them, then preview again')}
        </div>)}
      {report && importErrors(report, 'not imported — fix and re-import only these')}
          </Modal>)}
    <div className="toolbar">
      <div className="field toolbar-search"><label htmlFor="contacts-search">Search contacts</label>
      <input id="contacts-search" type="search" placeholder="Name, phone number or tag…"
        value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      {data && <span className="muted toolbar-count">{rowsAll.length} of {data.length} contacts · {data.filter((c) => c.optedIn).length} opted in</span>}
    </div>
    <TagChips tags={tagCounts(data || [])} active={tagFilter} onPick={setTagFilter} allLabel="All tags" />
    {loading && !data && <SkeletonRows />}
    {rows.length > 0 && (
    <DataTable caption="Contacts" columns={['Customer', 'Phone', 'Tags', 'Status', 'Actions']}>
    {rows.map((c) => (
      <tr key={c.id}>
        <td data-label="Customer"><span className="cell-main"><Avatar name={c.name || c.waId} size="sm" />
          <strong>{c.name || 'No name'}</strong></span></td>
        <td data-label="Phone" className="cell-nowrap">+{c.waId}</td>
        <td data-label="Tags">{c.tags.length
          ? c.tags.map((t) => <button key={t} type="button" className="chip chip-small"
              onClick={() => setTagFilter(t)} aria-label={`Filter by tag ${t}`}>{t}</button>)
          : <span className="muted">No tags</span>}</td>
        <td data-label="Status">{c.optedIn ? <Pill tone="ok">Opted in</Pill> : <Pill tone="danger">STOP — opted out</Pill>}</td>
        <td data-label="Actions"><span className="table-actions">
          <IconBtn icon="edit" label={`Edit ${c.name || 'contact'}`} disabled={rowBusy === c.id} busy={rowBusy === c.id}
            onClick={() => { setEditing(c); setEditForm({ name: c.name || '', tags: c.tags.join(', ') }); }} />
          {c.optedIn
            ? <IconBtn icon="ban" tone="danger" label={`Opt out ${c.name || 'contact'} (STOP)`} disabled={rowBusy === c.id} onClick={() => setOptTarget({ contact: c, optedIn: false })} />
            : isAdmin
              ? <IconBtn icon="userCheck" label={`Opt back in ${c.name || 'contact'}`} disabled={rowBusy === c.id} onClick={() => setOptTarget({ contact: c, optedIn: true })} />
              : <span className="muted">Re-opt-in: admin only</span>}
        </span></td>
      </tr>))}
    </DataTable>)}
    {!loading && data && data.length === 0 && (
      <EmptyState title="No contacts yet">
        Tap the + icon above to add one contact, or the import icon for CSV — or wait:
        anyone who messages your WhatsApp number is saved here automatically.
      </EmptyState>)}
    <Pagination total={rowsAll.length} {...pg} sizes={[10, 25, 50]} label="contacts" />
    {!loading && data && data.length > 0 && rowsAll.length === 0 && (
      <EmptyState title="No contacts match"
        action={<button className="ghost mini" onClick={() => { setSearch(''); setTagFilter(''); }}>Clear search & tag</button>} />)}
    {exportOpen && (
      <Modal icon={Download} size="sm" title="Export contacts (CSV)"
        description={isAdmin ? 'Downloads every contact in this project (name, phone, tags, opt-in status) as a CSV file.' : 'Export is owner/admin only.'}
        onClose={() => setExportOpen(false)}>
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={() => setExportOpen(false)}>Cancel</button>
          {isAdmin && <button type="button" disabled={exportBusy} onClick={() => {
            if (exportBusy) return; setExportBusy(true);
            downloadContactsCsv(projectId).then(() => setExportOpen(false))
              .catch((e) => setMsg(e.message)).finally(() => setExportBusy(false));
          }}>{exportBusy ? 'Preparing…' : 'Download CSV'}</button>}
        </div>
      </Modal>)}
    {optTarget && (
      <Modal variant={optTarget.optedIn ? 'default' : 'danger'} size="sm"
        title={optTarget.optedIn ? `Opt back in — ${optTarget.contact.name || `+${optTarget.contact.waId}`}?`
          : `Opt out — ${optTarget.contact.name || `+${optTarget.contact.waId}`}?`}
        description={optTarget.optedIn
          ? 'Only opt them back in if they asked to receive messages again. Campaigns and templates can reach them after this.'
          : 'Campaigns will skip them and template sends will be blocked, same as if they replied STOP.'}
        busy={rowBusy === optTarget.contact.id} onClose={() => setOptTarget(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={rowBusy === optTarget.contact.id}
            onClick={() => setOptTarget(null)}>Cancel</button>
          <button type="button" disabled={rowBusy === optTarget.contact.id}
            onClick={() => void setOptIn(optTarget.contact, optTarget.optedIn)}>
            {rowBusy === optTarget.contact.id ? 'Saving…' : optTarget.optedIn ? 'Opt back in' : 'Opt out'}</button>
        </div>
      </Modal>)}
    {editing && (
      <Modal guardUnsaved icon={Users} title={`Edit ${editing.name || `+${editing.waId}`}`} busy={editBusy}
        description="Name and tags only — the WhatsApp number cannot change. Tags decide campaign audiences."
        onClose={() => setEditing(null)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void saveEdit(); }}>
          <label htmlFor="edit-contact-name">Name</label>
          <input id="edit-contact-name" value={editForm.name} disabled={editBusy}
            onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
          <label htmlFor="edit-contact-tags">Tags (comma separated)</label>
          <input id="edit-contact-tags" value={editForm.tags} disabled={editBusy} placeholder="vip, regular"
            onChange={(e) => setEditForm({ ...editForm, tags: e.target.value })} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={editBusy} onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" disabled={editBusy}>{editBusy ? 'Saving…' : 'Save contact'}</button>
          </div>
        </form>
      </Modal>
    )}
  </>);
}

/** Wave5 flow presets: one-tap starting settings per vertical. Applying a
 *  preset replaces services/greeting/hours/timings/slot settings only —
 *  business name, location, review link and language are kept. Prices are
 *  sample starting points the owner edits in Settings. */
const FLOW_PRESETS = [
  {
    id: 'dental', label: 'Dental clinic',
    blurb: 'Cleaning, filling, root canal, free braces consult. Mon–Sat 10–8, Sunday holiday.',
    greeting: 'Vanakkam! Enga dental clinic ku welcome nga. Eppadi help pannanum?',
    services: [
      { name: 'Cleaning', pricePaise: 99_900, durationMinutes: 30 },
      { name: 'Filling', pricePaise: 150_000, durationMinutes: 45 },
      { name: 'Root Canal', pricePaise: 450_000, durationMinutes: 60 },
      { name: 'Braces Consultation', pricePaise: 0, durationMinutes: 30 },
      { name: 'Teeth Whitening', pricePaise: 799_900, durationMinutes: 60 },
    ],
    timingsText: 'Open Mon-Sat 10 AM-8 PM, Sunday holiday.',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '20:00', closed: day === 0 })),
    slotDurationMinutes: 30, slotCapacity: 1,
  },
  {
    id: 'boutique', label: 'Boutique / tailoring',
    blurb: 'Stitching, free trial session, alteration. All days 10–9.',
    greeting: 'Vanakkam! Enga boutique ku welcome nga. New collection paakalaama, illa stitching/trial booking venuma?',
    services: [
      { name: 'Blouse Stitching', pricePaise: 60_000, durationMinutes: 30 },
      { name: 'Churidar Stitching', pricePaise: 90_000, durationMinutes: 30 },
      { name: 'Saree Trial Session', pricePaise: 0, durationMinutes: 45 },
      { name: 'Alteration', pricePaise: 20_000, durationMinutes: 15 },
    ],
    timingsText: 'Open all days 10 AM-9 PM.',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '21:00', closed: false })),
    slotDurationMinutes: 30, slotCapacity: 2,
  },
  {
    id: 'salon', label: 'Salon / spa',
    blurb: 'Haircut, beard trim, facial, bridal package. All days 9–9.',
    greeting: 'Vanakkam! Enga salon ku welcome nga. Haircut, facial, illa vera service venuma?',
    services: [
      { name: 'Haircut', pricePaise: 30_000, durationMinutes: 30 },
      { name: 'Beard Trim', pricePaise: 15_000, durationMinutes: 15 },
      { name: 'Facial', pricePaise: 99_900, durationMinutes: 60 },
      { name: 'Hair Colour', pricePaise: 149_900, durationMinutes: 90 },
      { name: 'Bridal Package', pricePaise: 999_900, durationMinutes: 180 },
    ],
    timingsText: 'Open all days 9 AM-9 PM.',
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '09:00', close: '21:00', closed: false })),
    slotDurationMinutes: 30, slotCapacity: 3,
  },
] as const;

function FlowsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const { data: contacts, error, loading, reload } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [settingsError, setSettingsError] = useState('');
  const [contactId, setContactId] = useState('');
  const [text, setText] = useState('hi');
  const [log, setLog] = useState<Array<{ from: 'you' | 'akspira'; body: string; buttons?: string[] }>>([]);
  const [, setMsg] = useMsgToast();
  const [busy, setBusy] = useState(false);
  const [presetTarget, setPresetTarget] = useState<(typeof FLOW_PRESETS)[number] | null>(null);
  const [presetOpen, setPresetOpen] = useState(false);
  const [simOpen, setSimOpen] = useState(false);
  // Ephemeral dry-run state echoed to the server each turn (production
  // simulator writes nothing; multi-step booking lives in this state).
  const [simState, setSimState] = useState<unknown>(null);

  const loadSettings = () => {
    if (!projectId) return;
    api<ProjectSettings>(`/projects/${projectId}/settings`)
      .then((st) => { setSettings(st); setSettingsError(''); })
      .catch((e) => setSettingsError(e instanceof Error ? e.message : 'Could not load business settings.'));
  };
  useEffect(loadSettings, [projectId]); // eslint-disable-line
  useEffect(() => {
    if (contacts?.length && !contacts.some((c) => c.id === contactId)) {
      setContactId(contacts.find((c) => c.optedIn)?.id || contacts[0].id);
    }
  }, [contacts]); // eslint-disable-line
  const contact = contacts?.find((c) => c.id === contactId) || contacts?.[0];

  async function simulate(raw?: string) {
    const value = (raw ?? text).trim();
    if (!contact || !value || busy) return;
    if (!isAdmin) { setMsg('The simulator is owner/admin only — agents cannot fabricate customer messages.'); return; }
    setBusy(true); setMsg('');
    try {
      const r = await api<{
        replies: Array<{ body: string; buttons?: string[] }>;
        simulation?: unknown; botPaused?: boolean; optedOut?: boolean;
      }>('/flows/simulate', {
        method: 'POST', body: { contactId: contact.id, text: value, state: simState },
      });
      if (r.simulation) setSimState(r.simulation);
      setLog((l) => [...l, { from: 'you', body: value },
        ...r.replies.map((x) => ({ from: 'akspira' as const, body: x.body, buttons: x.buttons }))]);
      if (r.replies.length === 0) {
        setMsg(r.optedOut
          ? 'No reply — this contact opted out (STOP). Type START in the simulator to opt back in for the test.'
          : 'No reply — the bot is paused for this contact (human handoff). Clear the chat to reset the test, resume the bot in Inbox, or pick another contact.');
      }
      setText('');
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Simulator failed. Please try again.'); }
    finally { setBusy(false); }
  }

  async function applyPreset() {
    if (!presetTarget || !projectId || busy) return;
    setBusy(true);
    try {
      const saved = await api<ProjectSettings>(`/projects/${projectId}/settings`, {
        method: 'PATCH',
        body: {
          greeting: presetTarget.greeting,
          services: presetTarget.services,
          timingsText: presetTarget.timingsText,
          hours: presetTarget.hours,
          slotDurationMinutes: presetTarget.slotDurationMinutes,
          slotCapacity: presetTarget.slotCapacity,
          // Booking switches on only when the package includes it; the
          // server plan-gates Starter, so never force it there.
          ...(settings?.planAllowsBooking
            ? { bookingEnabled: true, remindersEnabled: true, reviewEnabled: true } : {}),
        },
      });
      setSettings(saved);
      setMsg(`${presetTarget.label} preset applied — services, greeting, hours and slots updated. `
        + 'Edit prices in Settings, then try the simulator below.'
        + (saved.planAllowsBooking ? '' : ' Your Starter package is reply-only, so booking stays off until Growth.'));
      setPresetTarget(null);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not apply that preset.'); }
    finally { setBusy(false); }
  }

  // Plain-language flow validation: what a customer would hit, and the fix.
  const checks: Array<{ ok: boolean; warn?: boolean; label: string; fix: string }> = settings ? [
    { ok: !!settings.businessName.trim(), label: 'Business name set',
      fix: 'Add your business name in Settings — the welcome message uses it.' },
    { ok: settings.services.length > 0, label: `Services & prices (${settings.services.length})`,
      fix: 'No services yet — "Price List" will say prices are coming soon. Add services in Settings or apply a preset above.' },
    { ok: settings.services.length > 0 && settings.services.every((x) => x.pricePaise > 0), warn: true,
      label: 'Service prices look right',
      fix: 'A ₹0 service shows as free — correct for a free consultation, wrong if you meant to charge. Check Settings.' },
    { ok: !!settings.location.trim(), label: 'Location / address set',
      fix: '"Location & Timings" has no address yet. Add it in Settings.' },
    { ok: settings.hours.some((h) => !h.closed), label: 'At least one open day',
      fix: 'Every day is marked closed — bookings will always be refused. Fix hours in Settings.' },
    { ok: !!settings.greeting.trim(), warn: true, label: 'Custom greeting',
      fix: 'Blank is fine — an auto welcome with your business name is used. Add a Tanglish greeting in Settings for a personal touch.' },
    { ok: !settings.planAllowsBooking || settings.bookingEnabled,
      label: settings.planAllowsBooking ? 'Booking switched on' : 'Reply-only package (Starter)',
      fix: 'Your package includes booking but it is OFF — customers cannot book. Tick Booking in Settings and save.' },
    { ok: !!settings.humanHelpKeyword.trim(), label: `Human-help keyword "${settings.humanHelpKeyword || '—'}"`,
      fix: 'Set a keyword (e.g. human) in Settings so customers can reach staff.' },
    { ok: !settings.reviewEnabled || !!settings.reviewLink, warn: true, label: 'Review link',
      fix: 'Review requests are on but no Google review link is set — add it in Settings.' },
  ] : [];
  const blockers = checks.filter((c) => !c.ok && !c.warn);
  const humanKw = settings?.humanHelpKeyword || 'human';
  const quickButtons = ['hi', 'Price List', 'Book Appointment', 'Location & Timings', humanKw];

  return (<><PageHead route="flows" projectName={projectName} actions={<>
      <button type="button" className="ghost btn-with-icon" onClick={() => setSimOpen(true)}>
        <Icon d={MessageSquare} size={14} />Open simulator</button>
      <IconBtn icon="bolt" tone="primary" label="Start from a preset" onClick={() => setPresetOpen(true)} /></>} />
    <ErrorBanner message={error || settingsError} onRetry={() => { reload(); loadSettings(); }} />

    {presetOpen && (
      <Modal icon={Workflow} size="lg" title="Start from a preset" busy={busy}
        description="One tap fills services, greeting, hours and slots for your business type. Business name, location and review link stay untouched; edit prices afterwards in Settings."
        onClose={() => setPresetOpen(false)}>
      <div className="preset-grid">
        {FLOW_PRESETS.map((preset) => (
          <button key={preset.id} type="button" className="preset-card" disabled={!isAdmin || !projectId || busy}
            aria-label={`Apply ${preset.label} preset`}
            onClick={() => { setPresetOpen(false); setPresetTarget(preset); }}>
            <strong>{preset.label}</strong><span>{preset.blurb}</span>
          </button>))}
      </div>
      {!isAdmin && <p className="muted">Presets change business settings, so only the workspace owner/admin can apply them.</p>}
            <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy}
            onClick={() => setPresetOpen(false)}>Cancel</button>
        </div>
      </Modal>)}
    {settings && (
      <div className="panel checklist">
        <strong>Flow check — {blockers.length === 0 ? 'ready for customers ✓' : `${blockers.length} thing${blockers.length === 1 ? '' : 's'} to fix first`}</strong>
        <ol className="checklist-grid">{[...checks].sort((a, b) => Number(a.ok) - Number(b.ok)).map((c) => (
          <li key={c.label} className={c.ok ? 'done' : ''}>
            <span className="check" aria-hidden="true">{c.ok ? '✓' : c.warn ? '○' : '!'}</span>
            <span className="step-text"><strong>{c.label}</strong>
              {!c.ok && <span className="muted">{c.fix}</span>}</span>
          </li>))}</ol>
      </div>)}

    {simOpen && (
      <Modal guardUnsaved icon={MessageSquare} size="lg" title="Booking simulator"
        description="Chat as a customer and see exactly what the bot replies. Dry-run test — nothing is sent to a real phone and no booking/message is saved."
        busy={busy} onClose={() => setSimOpen(false)}>
    {!loading && contacts && contacts.length === 0 && (
      <EmptyState title="Add a contact first">
        The simulator chats as one of your saved contacts. Import one sample
        contact on the Contacts page, then come back here.
      </EmptyState>)}
    {contacts && contacts.length > 0 && (
      <div className="field simulator-contact">
        <label htmlFor="sim-contact">Chat as customer</label>
          <select id="sim-contact" value={contact?.id || ''}
            onChange={(e) => { setContactId(e.target.value); setLog([]); setSimState(null); }}>
            {contacts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name || `+${c.waId}`}{c.optedIn ? '' : ' (STOP — opted out)'}
              </option>))}
          </select>
        {contact && !contact.optedIn && (
          <span className="muted">This contact opted out — the bot stays silent until they send START.</span>)}
      </div>)}
    <div className="chip-row" aria-label="Quick test messages">
      <span className="muted">Quick taps:</span>
      {quickButtons.map((q) => (
        <button key={q} type="button" className="chip" disabled={busy || !contact || !isAdmin}
          onClick={() => void simulate(q)}>{q}</button>))}
      {log.length > 0 && (
        <button type="button" className="chip" onClick={() => { setLog([]); setSimState(null); }}>Clear chat</button>)}
    </div>
    {!isAdmin && <p className="muted">The simulator is owner/admin only — agents cannot fabricate customer messages. You can still read the preset and flow-check panels above.</p>}
    <div className="chat" aria-live="polite">
      {log.length === 0 && <p className="muted">No test messages yet — tap “hi” above to start.</p>}
      {log.map((line, i) => (
        <div key={i}>
          <p className={line.from === 'you' ? 'msg-out' : 'msg-in'}>
            <span>{line.body}</span>
            <small>{line.from === 'you' ? 'You (as customer)' : 'Akspira bot'}</small>
          </p>
          {line.buttons && line.buttons.length > 0 && (
            <div className="chip-row">
              {line.buttons.map((b) => (
                <button key={b} type="button" className="chip" disabled={busy || !isAdmin}
                  onClick={() => void simulate(b)}>{b}</button>))}
            </div>)}
        </div>))}
    </div>
    <div className="composer simulator-send">
      <div className="field"><label htmlFor="sim-message">Test message as customer</label>
      <input id="sim-message" placeholder="Type as the customer, e.g. hi"
        value={text} disabled={!contacts?.length || !isAdmin}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void simulate()} /></div>
      <button onClick={() => void simulate()} disabled={busy || !contacts?.length || !text.trim() || !isAdmin}>
        {busy ? 'Sending…' : 'Send'}</button>
    </div>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => setSimOpen(false)}>Close simulator</button>
        </div>
      </Modal>)}
    {presetTarget && (
      <Modal variant="warning" title={`Apply ${presetTarget.label} preset?`} busy={busy}
        description="This replaces services & prices, greeting, timings, opening hours and slot settings for this project. Business name, location, review link and language are kept."
        onClose={() => setPresetTarget(null)}>
        <p className="muted">{presetTarget.blurb}</p>
        <ul className="preset-services">
          {presetTarget.services.map((svc) => (
            <li key={svc.name}>{svc.name} — {svc.pricePaise === 0 ? 'Free' : rs(svc.pricePaise)}</li>))}
        </ul>
        <p className="muted">Sample prices — edit them in Settings after applying.
          {settings && !settings.planAllowsBooking
            ? ' Your Starter package is reply-only: booking stays off until Growth.' : ''}</p>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => setPresetTarget(null)}>Cancel</button>
          <button type="button" disabled={busy} onClick={() => void applyPreset()}>
            {busy ? 'Applying…' : 'Apply preset'}</button>
        </div>
      </Modal>)}
  </>);
}

function TemplatesPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Template[]>('/templates');
  // Meta approval lands server-side: poll while anything is pending,
  // refresh on tab/window return — never a stale "pending" forever.
  useAutoRefresh(reload, 20000, (data || []).some((t) => t.status === 'pending'));
  const rows = (data || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', category: 'utility', body: '', language: 'en' });
  const [labelText, setLabelText] = useState('');
  const [, setMsg] = useMsgToast();
  const [busy, setBusy] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [packOpen, setPackOpen] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  const [submitTarget, setSubmitTarget] = useState<Template | null>(null);
  const visibleAll = rows.filter((t) => (statusFilter === 'all' || t.status === statusFilter)
    && (!query.trim() || `${t.name} ${t.category} ${t.body}`.toLowerCase().includes(query.trim().toLowerCase())));
  const pg = usePagination(visibleAll.length, 5, `${projectId}|${query}|${statusFilter}`);
  const visibleRows = visibleAll.slice(pg.start, pg.end);
  const nameError = form.name && !/^[a-z0-9_]+$/.test(form.name)
    ? 'Template name: small letters, numbers and _ only (e.g. festive_offer). No spaces or capitals — Meta rejects those.'
    : rows.some((t) => t.name === form.name) ? 'A template with this name already exists in this project.' : '';
  const bodyError = form.body ? templateBodyError(form.body) : '';
  const formLabels = labelsFor({ body: form.body, paramLabels: labelText.split('|').map((x) => x.trim()) });
  const canCreate = !!form.name.trim() && !!form.body.trim() && !nameError && !bodyError && !busy;
  async function sync() {
    setBusy('sync');
    try {
      const r = await api<{ synced: number }>('/templates/sync', { method: 'POST', body: { projectId } });
      setMsg(`Synced ${r.synced} templates from Meta.`);
      setSyncOpen(false);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Sync failed (Meta not connected?)'); }
    finally { setBusy(''); }
  }
  async function submit(id: string) {
    setBusy(id);
    try { await api(`/templates/${id}/submit`, { method: 'POST', body: {} }); setMsg('Submitted to Meta for approval — approval usually takes a few minutes to a day.'); setSubmitTarget(null); reload(); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Submit failed'); }
    finally { setBusy(''); }
  }
  async function create() {
    if (busy) return;
    if (!form.name.trim()) { validationToast('Enter a template name (small letters, numbers and _ only, e.g. festive_offer).', 'tpl-name'); return; }
    if (nameError) { validationToast(nameError, 'tpl-name'); return; }
    if (!form.body.trim()) { validationToast('Enter the message body — use {{1}}, {{2}} for fill-in values.', 'tpl-body'); return; }
    if (bodyError) { validationToast(bodyError, 'tpl-body'); return; }
    setBusy('create');
    try {
      await api('/templates', { method: 'POST', body: {
        projectId, name: form.name.trim(), category: form.category, body: form.body.trim(),
        language: form.language,
        paramLabels: formLabels.map((l, i) => labelText.split('|')[i]?.trim() || l),
      } });
      setMsg('Template created as pending — submit it to Meta for approval before sending.');
      setForm({ name: '', category: 'utility', body: '', language: 'en' }); setLabelText('');
      setCreateOpen(false);
      reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
    finally { setBusy(''); }
  }
  function clone(t: Template) {
    const taken = new Set(rows.map((x) => x.name));
    let n = 2; let name = `${t.name}_v${n}`.slice(0, 60);
    while (taken.has(name)) { n += 1; name = `${t.name}_v${n}`.slice(0, 60); }
    setForm({ name, category: t.category, body: t.body, language: t.language || 'en' });
    setLabelText((t.paramLabels || []).join(' | '));
    setMsg(`Copied “${t.name}” into the form as ${name} — fix the wording, then Create and submit again.`);
    setCreateOpen(true);
  }
  return (<><PageHead route="templates" projectName={projectName} actions={<>
      {isAdmin && <button className="ghost btn-with-icon" onClick={() => setSyncOpen(true)} disabled={!!busy}><Icon d={ACTION_ICONS.refresh} size={14} />Sync from Meta</button>}
      {isAdmin && <IconBtn icon="plus" tone="primary" label="New template" onClick={() => setCreateOpen(true)} />}
    </>} />
    <ErrorBanner message={error} onRetry={reload} />
    {isAdmin && createOpen && (
      <Modal guardUnsaved icon={FileText} size="lg" title="New template" busy={busy === 'create'}
        description="Status is set by Meta approval — it starts pending, never self-approved."
        onClose={() => setCreateOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <div className="form-grid">
        <div className="field field-4"><label htmlFor="tpl-name">Template name (lowercase_with_underscores)</label>
        <input id="tpl-name" placeholder="name_like_this" value={form.name} aria-invalid={!!nameError}
          aria-describedby={nameError ? 'tpl-name-error' : undefined}
          onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field field-4"><label htmlFor="tpl-category">Template category</label>
        <select id="tpl-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          <option value="utility">Utility (reminders, confirmations) — lower Meta rate</option>
          <option value="marketing">Marketing (offers) — higher Meta rate</option>
          <option value="authentication">Authentication (OTP)</option>
        </select></div>
        <div className="field field-4"><label htmlFor="tpl-language">Template language</label>
        <select id="tpl-language" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
          <option value="en">English</option>
          <option value="ta">Tamil</option>
        </select></div>
      </div>
      <FieldError id="tpl-name-error" message={nameError} />
      <label htmlFor="tpl-body" className="field-label">Message body — use {'{{1}}'}, {'{{2}}'} for fill-in values</label>
      <textarea id="tpl-body" rows={3} placeholder="Vanakkam {{1}}, unga {{2}} appointment {{3}} ku confirm aayiduchu."
        value={form.body} aria-invalid={!!bodyError} aria-describedby={bodyError ? 'tpl-body-error' : undefined}
        onChange={(e) => setForm({ ...form, body: e.target.value })} />
      <FieldError id="tpl-body-error" message={bodyError} />
      {paramCount(form.body) > 0 && <>
        <label htmlFor="tpl-labels" className="field-label">
          What each fill-in means (separated by |) — staff see these labels when sending</label>
        <input id="tpl-labels" placeholder={formLabels.join(' | ')} value={labelText}
          onChange={(e) => setLabelText(e.target.value)} />
        <p className="muted">{formLabels.map((l, i) => `{{${i + 1}}} = ${labelText.split('|')[i]?.trim() || l}`).join(' · ')}</p>
      </>}
      <TemplateBubble body={form.body} labels={formLabels} />
              <div className="modal-actions">
            <button type="button" className="ghost" disabled={!!busy}
              onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="submit" disabled={!!busy} aria-disabled={!canCreate}>
              {busy === 'create' ? 'Creating…' : 'Create template'}</button>
          </div>
        </form>
      </Modal>)}
    <div className="toolbar">
      <div className="field toolbar-search"><label htmlFor="tpl-search">Search templates</label>
        <input id="tpl-search" type="search" placeholder="Name, category or message…" value={query}
          onChange={(e) => setQuery(e.target.value)} /></div>
      <div className="segmented" role="group" aria-label="Template status">
        {['all','approved','pending','draft','rejected'].map((st) => (
          <button key={st} type="button" className={statusFilter === st ? 'active' : ''}
            aria-pressed={statusFilter === st} onClick={() => setStatusFilter(st)}>{humanStatus(st)}</button>))}
      </div>
      <span className="toolbar-count">{visibleAll.length} of {rows.length} templates</span>
      {isAdmin && <button className="ghost" disabled={!!busy} onClick={() => setPackOpen(true)}>Add ready-made templates</button>}
    </div>
    {loading && !data && <SkeletonRows />}
    <div role="list" aria-label="Templates">
    {visibleRows.map((t) => <div className="row row-template" role="listitem" key={t.id}>
      <span className="template-name"><strong>{t.name}</strong><small className="cell-sub">{humanStatus(t.category)}{t.language ? ` · ${t.language === 'ta' ? 'Tamil' : t.language === 'en' ? 'English' : humanStatus(t.language)}` : ''}</small>
      <Pill tone={statusTone(t.status)}>{humanStatus(t.status)}{t.status === 'approved' ? ' — ready' : t.status === 'pending' ? '' : ''}</Pill></span>
      {t.status === 'rejected' && <span className="error persistent-notice">Meta rejected{t.rejectionReason ? `: ${t.rejectionReason}` : ' (no reason given)'} — clone it below, fix the wording, create and submit again.</span>}
      <TemplateBubble body={t.body} labels={labelsFor(t)} caption={labelsFor(t).length
        ? `Fill-ins: ${labelsFor(t).map((l, i) => `{{${i + 1}}} ${l}`).join(' · ')}` : 'No fill-ins'} />
      <span className="actions">
        {(t.status === 'draft' || t.status === 'pending') && isAdmin &&
          <button disabled={!!busy} onClick={() => setSubmitTarget(t)}>Submit to Meta</button>}
        {t.status === 'rejected' && isAdmin &&
          <button className="ghost btn-with-icon" onClick={() => clone(t)}><Icon d={ACTION_ICONS.copy} size={14} /> Clone &amp; fix</button>}
      </span></div>)}
    </div>
    {syncOpen && (
      <Modal icon={RefreshCw} size="sm" title="Sync templates from Meta?"
        description="Pulls the latest approval status of every template from Meta. Nothing is sent to customers."
        busy={busy === 'sync'} onClose={() => setSyncOpen(false)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy === 'sync'} onClick={() => setSyncOpen(false)}>Cancel</button>
          <button type="button" disabled={busy === 'sync'} onClick={() => void sync()}>
            {busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
        </div>
      </Modal>)}
    {packOpen && (
      <Modal icon={FileText} size="sm" title="Add ready-made templates?"
        description="Creates the standard pack (booking confirmation, reminder, review request, offer) as pending templates. Each still needs Meta approval before sending. Existing templates are not duplicated."
        busy={packBusy} onClose={() => setPackOpen(false)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={packBusy} onClick={() => setPackOpen(false)}>Cancel</button>
          <button type="button" disabled={packBusy} onClick={async () => {
            setPackBusy(true);
            try {
              const r = await api<{ created: string[]; note: string }>(`/projects/${projectId}/template-pack/provision`, { method: 'POST', body: {} });
              setMsg(r.created.length ? `Pack created pending: ${r.created.join(', ')}.` : `Pack already exists. ${r.note}`);
              setPackOpen(false); reload();
            } catch (e) { setMsg(e instanceof Error ? e.message : 'Provision failed'); }
            finally { setPackBusy(false); }
          }}>{packBusy ? 'Adding…' : 'Add template pack'}</button>
        </div>
      </Modal>)}
    {submitTarget && (
      <Modal icon={Send} size="lg" title={`Submit to Meta — ${submitTarget.name}`}
        description="Meta reviews the exact wording below. Approval usually takes a few minutes to a day; the status updates here automatically."
        busy={busy === submitTarget.id} onClose={() => setSubmitTarget(null)}>
        <TemplateBubble body={submitTarget.body} labels={labelsFor(submitTarget)}
          caption={`${humanStatus(submitTarget.category)}${submitTarget.language ? ` · ${submitTarget.language === 'ta' ? 'Tamil' : submitTarget.language === 'en' ? 'English' : humanStatus(submitTarget.language)}` : ''}`} />
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy === submitTarget.id}
            onClick={() => setSubmitTarget(null)}>Cancel</button>
          <button type="button" disabled={busy === submitTarget.id}
            onClick={() => void submit(submitTarget.id)}>
            {busy === submitTarget.id ? 'Submitting…' : 'Submit for approval'}</button>
        </div>
      </Modal>)}
    <Pagination total={visibleAll.length} {...pg} sizes={[5, 10, 20]} label="templates" />
    {!loading && data && rows.length > 0 && visibleAll.length === 0 && (
      <EmptyState title="No templates match your search">Clear the search or status filter to see all templates.</EmptyState>)}
    {!loading && data && rows.length === 0 && (
      <EmptyState title="No templates yet for this project">
        {isAdmin
          ? 'Tap the + icon above to write one, or use “Add ready-made templates” above for confirmation, reminder, review and offer templates — then submit each to Meta for approval.'
          : 'Ask your workspace owner/admin to set up the template pack.'}
      </EmptyState>)}
  </>);
}

function CampaignsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Campaign[]>('/campaigns');
  const { data: templates, reload: reloadTemplates } = useData<Template[]>('/templates');
  // Sending/scheduled counts and template approval change server-side:
  // poll while active, refresh on tab/window return.
  useAutoRefresh(() => { reload(); reloadTemplates(); }, 10000,
    (data || []).some((c) => c.status === 'sending' || c.status === 'scheduled')
    || (templates || []).some((t) => t.status === 'pending'));
  const { data: contacts } = useData<Contact[]>(projectId ? `/contacts?projectId=${projectId}` : '/contacts', [projectId]);
  const { data: billing } = useData<BillingView>(isAdmin ? '/billing' : null, [isAdmin]);
  const { data: wallet } = useData<WalletView>(
    isAdmin ? (projectId ? `/wallet?projectId=${projectId}` : '/wallet') : null, [projectId, isAdmin]);
  const rows = (data || []).filter((c) => !projectId || c.projectId === projectId);
  const projectTemplates = (templates || []).filter((t) => !projectId || t.projectId === projectId);
  const [form, setForm] = useState({ name: '', templateId: '', audienceTag: '' });
  const [params, setParams] = useState<string[]>([]);
  const [formError, setFormError] = useErrorToast();
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [testWaId, setTestWaId] = useState('');
  const [, setMsg] = useMsgToast();
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState<{ campaign: Campaign; action: 'send' | 'cancel';
    preview: CampaignPreview | null; previewError: string; loadingPreview: boolean } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [campQuery, setCampQuery] = useState('');
  const [campStatus, setCampStatus] = useState('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [testTarget, setTestTarget] = useState<Campaign | null>(null);
  const [pauseTarget, setPauseTarget] = useState<{ campaign: Campaign; action: 'pause' | 'resume' } | null>(null);

  const chosen = projectTemplates.find((t) => t.id === form.templateId);
  const chosenLabels = labelsFor(chosen);
  const paramsOk = chosenLabels.every((_, i) => (params[i] || '').trim().length > 0);
  // Live audience + cost estimate BEFORE creating the draft, from real
  // contacts and the configured Meta category rate. Never 0/₹0 by default:
  // if data has not loaded, we say so instead of inventing numbers.
  const audience = (contacts || []).filter((c) => !form.audienceTag || c.tags.includes(form.audienceTag));
  const optedIn = audience.filter((c) => c.optedIn);
  const rates = billing?.metaRatesPaise || wallet?.metaRatesPaise;
  const ratesMilli = billing?.metaRatesMilliPaise || wallet?.metaRatesMilliPaise;
  const gstPercent = billing?.metaGstRatePercent ?? wallet?.metaGstRatePercent ?? 18;
  const unitPaise = chosen && rates ? (rates[chosen.category] ?? null) : null;
  const unitMilli = chosen && ratesMilli ? (ratesMilli[chosen.category] ?? null) : null;
  const estPaise = unitPaise !== null ? unitPaise * optedIn.length : null;
  const estWithGstPaise = unitMilli !== null
    ? Math.round(optedIn.length * unitMilli * (1 + gstPercent / 100) / 1000)
    : estPaise !== null ? estPaise + gstEstimatePaise(estPaise) : null;
  const ratesVerified = billing ? billing.metaRatesVerified : wallet?.metaRatesVerified;
  const ratesWarning = billing?.metaRatesWarning;

  async function act(id: string, action: string) {
    setBusy(`${id}-${action}`);
    try {
      await api(`/campaigns/${id}/${action}`, { method: 'POST', body: {} });
      notifyWalletChanged(); setMsg(action === 'send' ? 'Campaign sending — watch the status below.'
        : action === 'cancel' ? 'Campaign cancelled. Messages already sent cannot be recalled.'
        : `${humanStatus(action)} done.`);
      reload(); return true;
    } catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); return false; }
    finally { setBusy(''); }
  }
  async function openConfirm(campaign: Campaign, action: 'send' | 'cancel') {
    if (action === 'cancel') {
      setConfirming({ campaign, action, preview: null, previewError: '', loadingPreview: false });
      return;
    }
    // Send confirm is backed by a FRESH server preview — a draft row stores
    // 0 recipients/₹0 until send, and the owner must never approve that.
    setConfirming({ campaign, action, preview: null, previewError: '', loadingPreview: true });
    try {
      const p = await api<CampaignPreview>(`/campaigns/${campaign.id}/preview?sample=3`);
      if (!p.canSend) toast.warning('This campaign cannot send yet — see the reason in the dialog and fix it first.', { title: 'Please check' });
      setConfirming((c) => c && c.campaign.id === campaign.id
        ? { ...c, preview: p, loadingPreview: false } : c);
    } catch (e) {
      const m = e instanceof Error ? e.message : 'Preview failed';
      toast.error(`Could not verify recipients/cost (${m}). Sending is blocked until the preview loads.`, { title: 'Please check' });
      setConfirming((c) => c && c.campaign.id === campaign.id
        ? { ...c, previewError: m, loadingPreview: false } : c);
    }
  }
  async function runConfirmed() {
    if (!confirming) return;
    setConfirmBusy(true);
    try { if (await act(confirming.campaign.id, confirming.action)) setConfirming(null); }
    finally { setConfirmBusy(false); }
  }
  async function create() {
    if (busy === 'create') return;
    if (!form.name.trim()) { validationToast('Give the campaign a name, e.g. Diwali offer.', 'camp-name'); return; }
    // Explicit template choice is mandatory — never silently pick the first.
    if (!form.templateId || !chosen) { setFormError('Choose a template first — the campaign will use exactly that one.'); document.getElementById('camp-template')?.focus(); return; }
    if (!paramsOk) {
      const i = chosenLabels.findIndex((_, j) => !(params[j] || '').trim());
      validationToast('Fill every template value below ({{name}} and {{business}} tokens are allowed). Empty values reach customers as blanks.', `camp-param-${i}`);
      return;
    }
    if (contacts && optedIn.length === 0) {
      setFormError(form.audienceTag
        ? `No opted-in contacts have the tag “${form.audienceTag}” — this campaign would reach nobody. Pick another audience.`
        : 'No opted-in contacts yet — import contacts first, this campaign would reach nobody.');
      return;
    }
    setBusy('create'); setFormError('');
    try {
      await api('/campaigns', { method: 'POST', body: {
        projectId, name: form.name.trim(), templateId: form.templateId,
        audienceTag: form.audienceTag || undefined,
        params: chosenLabels.map((_, i) => (params[i] || '').trim()),
      } });
      setMsg('Campaign created as draft — use Preview to check recipients and cost before sending.');
      setForm({ name: '', templateId: '', audienceTag: '' }); setParams([]);
      setCreateOpen(false);
      reload();
    } catch (e) { setFormError(e instanceof Error ? e.message : 'Create failed'); }
    finally { setBusy(''); }
  }
  async function showPreview(id: string) {
    setBusy(`${id}-preview`);
    try { setPreview(await api<CampaignPreview>(`/campaigns/${id}/preview?sample=5`)); setPreviewOpen(true); }
    catch (e) { setMsg(e instanceof Error ? e.message : 'Preview failed'); }
    finally { setBusy(''); }
  }
  async function testSend(id: string) {
    if (!testWaId.trim()) { validationToast('Enter your own WhatsApp number for the test.', 'camp-test-number'); return; }
    setBusy(`${id}-test`);
    try {
      const r = await api<{ mock: boolean; renderedBody: string; note: string }>(
        `/campaigns/${id}/test-send`, { method: 'POST', body: { waId: testWaId } });
      setMsg(`Test ${r.mock ? '(mock) ' : ''}sent: "${r.renderedBody}" — ${r.note}`);
      setTestTarget(null);
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Test send failed'); }
    finally { setBusy(''); }
  }
  const costBlock = (p: CampaignPreview) => {
    const withGst = p.totalCostWithGstPaise ?? p.totalWithGstPaise
      ?? p.totalCostPaise + (p.gstPaise ?? gstEstimatePaise(p.totalCostPaise));
    return (<>
    <p><strong>{p.recipientCount} opted-in recipient{p.recipientCount === 1 ? '' : 's'}</strong>
      {p.audienceTag ? ` with tag “${p.audienceTag}”` : ' (all opted-in contacts)'}
      {' '}· {p.excludedOptedOut} opted-out excluded
      {(p.alreadyQueuedCount ?? 0) > 0 ? ` · ${p.alreadyQueuedCount} already queued/sent (not charged again)` : ''}
      {' '}· template “{p.template.name}” ({humanStatus(p.template.status)})</p>
    <p>Estimated Meta charge (ex-GST): {p.unitCostMilliPaise ? `${milliP(p.unitCostMilliPaise)}/message` : `${rs(p.unitCostPaise)}/message`}
      {' '}× {p.recipientCount} = <strong>{rs(p.totalCostPaise)}</strong> wallet debit
      {' '}· +{p.gstRatePercent ?? 18}% GST extra = <strong>{rs(withGst)} with GST</strong>
      {' '}(GST not in wallet debit yet)</p>
    <p>Wallet balance {rs(p.walletBalancePaise)}
      {p.walletSufficient ? ' — sufficient for the estimated charge.' : ` — SHORT by ${rs(p.shortfallPaise)}. Top up in Billing before sending.`}
      {!p.templateApproved && ' Template is not Meta-approved yet — it cannot send.'}
      {p.recipientCount === 0 && ' No opted-in recipients — nothing would be sent.'}</p>
    <EstimateNote verified={p.metaRatesVerified ?? ratesVerified} warning={p.metaRatesWarning} />
    {p.estimateNote && <p className="muted">{p.estimateNote}</p>}
  </>); };
  const visibleCampaigns = rows.filter((c) => (campStatus === 'all' || c.status === campStatus)
    && (!campQuery.trim() || c.name.toLowerCase().includes(campQuery.trim().toLowerCase())));
  const pg = usePagination(visibleCampaigns.length, 10, `${projectId}|${campQuery}|${campStatus}`);
  const pagedCampaigns = visibleCampaigns.slice(pg.start, pg.end);
  const confirmPreview = confirming?.preview;
  const confirmCanSend = !!confirmPreview && confirmPreview.canSend && !confirmBusy;
  return (<><PageHead route="campaigns" projectName={projectName} actions={isAdmin
      ? <IconBtn icon="plus" tone="primary" label="New campaign" onClick={() => setCreateOpen(true)} /> : undefined} />
    <ErrorBanner message={error} onRetry={reload} />
    {isAdmin && createOpen && (
      <Modal guardUnsaved icon={Megaphone} size="lg" title="New campaign" busy={busy === 'create'}
        description="Tokens {{name}} and {{business}} fill per customer. Created as a draft — Preview checks recipients and cost before sending."
        onClose={() => setCreateOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <div className="form-grid">
        <div className="field field-4"><label htmlFor="camp-name">Campaign name</label>
        <input id="camp-name" placeholder="e.g. Diwali offer" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field field-4"><label htmlFor="camp-template">Template (required)</label>
        <select id="camp-template" value={form.templateId} aria-invalid={!!formError && !form.templateId}
          onChange={(e) => { setForm({ ...form, templateId: e.target.value }); setParams([]); setFormError(''); }}>
          <option value="">Choose template (required)…</option>
          {projectTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({humanStatus(t.category)} · {humanStatus(t.status)})</option>)}
        </select></div>
        <div className="field field-4"><label htmlFor="camp-audience">Audience</label>
        <select id="camp-audience" value={form.audienceTag}
          onChange={(e) => setForm({ ...form, audienceTag: e.target.value })}>
          <option value="">All opted-in contacts</option>
          {tagCounts(contacts || []).map(([tag, n]) => {
            const opted = (contacts || []).filter((c) => c.optedIn && c.tags.includes(tag)).length;
            return <option key={tag} value={tag}>Tag: {tag} ({opted} opted-in of {n})</option>;
          })}
        </select></div>
      </div>
      {chosen && chosenLabels.length > 0 && <div className="form-grid">
        {chosenLabels.map((label, i) => (
          <div className="field field-4" key={i}>
            <label htmlFor={`camp-param-${i}`}>{`{{${i + 1}}}`} {label}</label>
            <input id={`camp-param-${i}`} value={params[i] || ''}
              aria-invalid={!!formError && !(params[i] || '').trim()}
              placeholder={label.toLowerCase().includes('name') ? '{{name}}' : label}
              onChange={(e) => { const next = [...params]; next[i] = e.target.value; setParams(next); setFormError(''); }} />
          </div>
        ))}
      </div>}
      {chosen && <TemplateBubble body={chosen.body}
        labels={chosenLabels} values={chosenLabels.map((_, i) => (params[i] || '').replace(/\{\{name\}\}/g, 'Priya').replace(/\{\{business\}\}/g, 'your business'))} />}
      {chosen && <div className="estimate-box" aria-live="polite">
        {contacts === null || contacts === undefined
            ? <p>Loading contacts to estimate recipients…</p>
            : <>
              <p><strong>{optedIn.length} opted-in recipient{optedIn.length === 1 ? '' : 's'}</strong>
                {form.audienceTag ? ` with tag “${form.audienceTag}”` : ' (all opted-in contacts)'}
                {' '}· {audience.length - optedIn.length} opted-out excluded
                {chosen.status !== 'approved' && <> · <strong>template not approved yet ({humanStatus(chosen.status)}) — draft can be created, sending waits for Meta</strong></>}</p>
              {estPaise !== null
                ? <p>Estimated Meta charge (ex-GST): {unitMilli !== null ? milliP(unitMilli) : rs(unitPaise!)}/message ({humanStatus(chosen.category)}) × {optedIn.length}
                    {' '}= <strong>{rs(estPaise)}</strong> wallet debit · +{gstPercent}% GST extra
                    {' '}= <strong>{rs(estWithGstPaise!)} with GST</strong> (GST not in wallet debit yet)
                    {wallet && <> · wallet {rs(wallet.balancePaise)}{wallet.balancePaise >= estPaise ? ' (sufficient)' : ` (short by ${rs(estPaise - wallet.balancePaise)})`}</>}</p>
                : <p>Meta rate for {humanStatus(chosen.category)} is not loaded yet — the draft Preview will show the server-calculated cost before you send.</p>}
              <EstimateNote verified={ratesVerified} warning={ratesWarning} />
            </>}
      </div>}
      <FieldError id="camp-form-error" message={formError} />
      {projectTemplates.length === 0 && <p className="muted">No templates yet — create and get one approved on the Templates page first.</p>}
      <p className="muted">Tip: after creating, use the phone icon on the campaign to test-send it to your own number before sending to customers.</p>          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy === 'create'}
              onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="submit" disabled={busy === 'create'} aria-disabled={!form.name.trim() || !form.templateId || !paramsOk}>
              {busy === 'create' ? 'Creating…' : 'Create draft'}</button>
          </div>
        </form>
      </Modal>)}
    {preview && previewOpen && (
      <Modal icon={Eye} size="lg" title={`Preview — ${preview.template.name} (${humanStatus(preview.template.status)})`}
        description="Live recipients and cost, checked before you send. Nothing is sent from this preview."
        onClose={() => setPreviewOpen(false)}>
        {costBlock(preview)}
        {preview.sample.map((x) => <div className="row" key={x.contactId}><span>{x.name || `+${x.waId}`}</span>
          <TemplateBubble body={x.renderedBody} caption="As this customer receives it" /></div>)}
        {preview.sample.length === 0 && <p className="muted">No opted-in recipients in this audience.</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" onClick={() => setPreviewOpen(false)}>Close</button>
        </div>
      </Modal>)}
    {testTarget && (
      <Modal guardUnsaved icon={Phone} size="sm" title={`Test-send — ${testTarget.name}`}
        description="Sends this campaign's exact message to your own WhatsApp number only. Customers are not messaged."
        busy={busy === `${testTarget.id}-test`} onClose={() => setTestTarget(null)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void testSend(testTarget.id); }}>
          <label htmlFor="camp-test-number">Your own WhatsApp number</label>
          <input id="camp-test-number" placeholder="91…" inputMode="tel" autoComplete="tel"
            value={testWaId} disabled={busy === `${testTarget.id}-test`}
            onChange={(e) => setTestWaId(e.target.value)} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy === `${testTarget.id}-test`}
              onClick={() => setTestTarget(null)}>Cancel</button>
            <button type="submit" disabled={busy === `${testTarget.id}-test`} aria-disabled={!testWaId.trim()}>
              {busy === `${testTarget.id}-test` ? 'Sending…' : 'Send test to my number'}</button>
          </div>
        </form>
      </Modal>)}
    {pauseTarget && (
      <Modal icon={pauseTarget.action === 'pause' ? Pause : Play} size="sm"
        title={`${pauseTarget.action === 'pause' ? 'Pause' : 'Resume'} — ${pauseTarget.campaign.name}?`}
        description={pauseTarget.action === 'pause'
          ? 'Sending stops for recipients not yet messaged. Messages already sent cannot be recalled.'
          : 'Sending continues to the remaining opted-in recipients. Wallet is charged per message as it goes.'}
        busy={busy === `${pauseTarget.campaign.id}-${pauseTarget.action}`}
        onClose={() => setPauseTarget(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={!!busy} onClick={() => setPauseTarget(null)}>Cancel</button>
          <button type="button" disabled={!!busy} onClick={async () => {
            if (await act(pauseTarget.campaign.id, pauseTarget.action)) setPauseTarget(null);
          }}>{busy ? 'Working…' : pauseTarget.action === 'pause' ? 'Pause campaign' : 'Resume campaign'}</button>
        </div>
      </Modal>)}
    <div className="toolbar">
      <div className="field toolbar-search"><label htmlFor="camp-search">Search campaigns</label>
        <input id="camp-search" type="search" placeholder="Campaign name…" value={campQuery}
          onChange={(e) => setCampQuery(e.target.value)} /></div>
      <div className="segmented" role="group" aria-label="Campaign status">
        {['all','draft','sending','sent','cancelled'].map((st) => (
          <button key={st} type="button" className={campStatus === st ? 'active' : ''}
            aria-pressed={campStatus === st} onClick={() => setCampStatus(st)}>{humanStatus(st)}</button>))}
      </div>
      <span className="toolbar-count">{visibleCampaigns.length} of {rows.length} campaigns</span>
    </div>
    {loading && !data && <SkeletonRows />}
    {pagedCampaigns.length > 0 && (
    <DataTable caption="Campaigns" columns={['Campaign', 'Status', 'Audience & cost', 'Created', 'Actions']}>
    {pagedCampaigns.map((c) => {
      const draftLike = ['draft', 'scheduled', 'paused'].includes(c.status);
      const sendable = ['draft', 'scheduled'].includes(c.status);
      const previewRecipients = c.previewRecipientCount ?? c.recipientCount;
      const previewCost = c.previewCostPaise ?? c.costPaise;
      return <tr key={c.id}>
      <td data-label="Campaign"><strong>{c.name}</strong>
        <small className="cell-sub">{c.audienceTag ? `Tag “${c.audienceTag}”` : 'All opted-in contacts'}</small></td>
      <td data-label="Status"><Pill tone={statusTone(c.status)}>{humanStatus(c.status)}</Pill></td>
      <td data-label="Audience & cost">
      {!isAdmin
        ? <span>{c.audienceTag ? `Audience tag “${c.audienceTag}”` : 'All opted-in contacts'} · cost details are owner/admin only</span>
        : draftLike
        ? <span><strong>{previewRecipients} opted-in recipient{previewRecipients === 1 ? '' : 's'}</strong>
            {' '}· est. <strong>{rs(previewCost)}</strong> ex-GST (+18% GST extra)
            {c.previewUnitCostPaise ? ` · ${rs(c.previewUnitCostPaise)}/message` : ''}
            {(c.previewExcludedOptedOut ?? 0) > 0 ? ` · ${c.previewExcludedOptedOut} opted-out excluded` : ''}
            {c.walletSufficient === false ? ` · ⚠ wallet ${rs(c.walletBalancePaise ?? 0)} is short — top up in Billing` : ''}
            {c.metaRatesVerified === false ? ' · ⚠ rates not yet verified' : ''}
            {c.audienceTag ? ` · tag “${c.audienceTag}”` : ''}</span>
        : <span>{previewRecipients} recipients · {rs(previewCost)} charged/estimated (ex-GST)</span>}
      </td>
      <td data-label="Created" className="cell-nowrap">{fmtDate(c.createdAt)}
        {c.scheduledAt && <small className="cell-sub">Scheduled {fmtDateTime(c.scheduledAt)}</small>}</td>
      <td data-label="Actions"><span className="table-actions">
        {isAdmin && <IconBtn icon="eye" label={`Preview ${c.name}`} disabled={busy === `${c.id}-preview`}
          busy={busy === `${c.id}-preview`} onClick={() => showPreview(c.id)} />}
        {isAdmin && <IconBtn icon="phone" label={`Test ${c.name} to my number`}
          disabled={busy === `${c.id}-test`} busy={busy === `${c.id}-test`}
          onClick={() => setTestTarget(c)} />}
        {sendable && isAdmin &&
          <IconBtn icon="send" tone="primary" label={`Send ${c.name}…`} disabled={!!busy} onClick={() => void openConfirm(c, 'send')} />}
        {c.status === 'sending' && isAdmin && <IconBtn icon="pause" label={`Pause ${c.name}`} disabled={!!busy} onClick={() => setPauseTarget({ campaign: c, action: 'pause' })} />}
        {c.status === 'paused' && isAdmin && <IconBtn icon="play" label={`Resume ${c.name}`} disabled={!!busy} onClick={() => setPauseTarget({ campaign: c, action: 'resume' })} />}
        {!['sent', 'cancelled'].includes(c.status) && isAdmin &&
          <IconBtn icon="x" tone="danger" label={`Cancel ${c.name}`} disabled={!!busy} onClick={() => void openConfirm(c, 'cancel')} />}
      </span></td></tr>;
    })}
    </DataTable>)}
    <Pagination total={visibleCampaigns.length} {...pg} sizes={[5, 10, 20]} label="campaigns" />
    {!loading && data && rows.length > 0 && visibleCampaigns.length === 0 && (
      <EmptyState title="No campaigns match your search">Clear the search or status filter to see all campaigns.</EmptyState>)}
    {!loading && data && rows.length === 0 && (
      <EmptyState title="No campaigns yet for this project">
        {isAdmin
          ? 'Tap the + icon above to create your first draft. Campaigns send an approved template to opted-in contacts only, and the wallet balance is checked before anything goes out.'
          : 'Campaigns send an approved template to opted-in contacts only. Ask your workspace owner/admin to create the first one.'}
      </EmptyState>)}
    {confirming && (
      <Modal busy={confirmBusy} size="lg" onClose={() => setConfirming(null)}
        variant={confirming.action === 'cancel' ? 'danger' : 'warning'}
        description={confirming.action === 'cancel'
          ? 'Messages already sent cannot be recalled.'
          : 'Check recipients and cost before you approve. Messages already sent cannot be recalled.'}
        title={confirming.action === 'send' ? 'Send this campaign?' : 'Cancel this campaign?'}>
        {confirming.action === 'cancel'
          ? <p className="modal-desc">“{confirming.campaign.name}” will stop. Messages already sent cannot be recalled.</p>
          : confirming.loadingPreview
            ? <p className="modal-desc" role="status">Checking live recipients and cost before you approve…</p>
            : confirming.previewError
              ? <p className="error persistent-notice" role="alert">Could not verify recipients/cost ({confirming.previewError}).
                  Sending is blocked until the preview loads — you will never be asked to approve 0 recipients / ₹0.</p>
              : confirmPreview && <>
                  <p className="modal-desc">“{confirming.campaign.name}” — check these numbers, then confirm.
                    Messages already sent cannot be recalled.</p>
                  {costBlock(confirmPreview)}
                  {confirmPreview.sample[0] && <TemplateBubble body={confirmPreview.sample[0].renderedBody}
                    caption={`Sample for ${confirmPreview.sample[0].name || 'first recipient'}`} />}
                  {!confirmPreview.canSend && <p className="error persistent-notice" role="alert">
                    Cannot send yet: {!confirmPreview.templateApproved ? 'template not Meta-approved. '
                      : confirmPreview.recipientCount === 0 ? 'no opted-in recipients. '
                      : !confirmPreview.walletSufficient ? 'wallet balance is short — top up in Billing. ' : ''}
                    Fix that first, then Preview again.</p>}
                </>}
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={confirmBusy}
            onClick={() => setConfirming(null)}>Go back</button>
          <button type="button" disabled={confirmBusy}
            aria-disabled={confirming.action === 'send' && !confirmCanSend}
            onClick={() => {
              if (confirming.action === 'send' && !confirmCanSend) {
                toast.error(confirming.loadingPreview
                  ? 'Still checking live recipients and cost — wait for the preview.'
                  : confirming.previewError
                    ? 'Sending is blocked until the preview loads — go back and try Preview again.'
                    : 'Cannot send yet — fix the reason shown above first.', { title: 'Please check' });
                return;
              }
              void runConfirmed();
            }}>
            {confirmBusy ? 'Please wait…'
              : confirming.action === 'send'
                ? confirmPreview ? `Send to ${confirmPreview.recipientCount} · est. ${rs(confirmPreview.totalCostPaise)} ex-GST` : 'Yes, send campaign'
                : 'Yes, cancel campaign'}
          </button>
        </div>
      </Modal>
    )}
  </>);
}

function ProductsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const { data, error, loading, reload } = useData<Product[]>(projectId ? `/products?projectId=${projectId}` : '/products', [projectId]);
  const { data: readiness, reload: reloadReadiness } = useData<CatalogReadiness>(
    projectId ? `/projects/${projectId}/catalog/readiness` : null, [projectId]);
  const [form, setForm] = useState({ retailerId: '', name: '', price: '', description: '', imageUrl: '' });
  const [, setMsg] = useMsgToast();
  const [report, setReport] = useState<CatalogSyncReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ product: Product; name: string; price: string;
    description: string; imageUrl: string; availability: string; active: boolean } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [catalogTarget, setCatalogTarget] = useState<'sync' | 'pull' | null>(null);
  const visibleAll = (data || []).filter((x) => !query.trim() || `${x.name} ${x.retailerId} ${x.description || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const pg = usePagination(visibleAll.length, 10, `${projectId}|${query}`);
  const visibleProducts = visibleAll.slice(pg.start, pg.end);
  const refreshAll = () => { reload(); reloadReadiness(); };

  async function catalogAct(action: 'sync' | 'pull') {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ report: CatalogSyncReport }>(`/projects/${projectId}/catalog/${action}`, { method: 'POST', body: {} });
      setReport(r.report);
      setMsg(action === 'sync' ? 'Catalogue pushed to Meta.' : 'Catalogue status pulled from Meta.');
      setCatalogTarget(null);
      refreshAll();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Catalogue sync failed'); }
    finally { setBusy(false); }
  }
  async function create() {
    if (busy) return;
    if (!form.retailerId.trim()) { validationToast('Enter a SKU (retailer id), e.g. dental-cleaning.', 'product-sku'); return; }
    if (!form.name.trim()) { validationToast('Enter the product name customers will see.', 'product-name'); return; }
    if (form.price === '' || !(Number(form.price) >= 0)) { validationToast('Enter a valid price in ₹ (0 is allowed for a free item).', 'product-price'); return; }
    if (imageInvalid) { validationToast('Image URL must start with https:// — or leave it blank.', 'product-image'); return; }
    setBusy(true);
    try {
      await api('/products', { method: 'POST', body: {
        projectId, retailerId: form.retailerId.trim(), name: form.name.trim(),
        pricePaise: Math.round(Number(form.price || 0) * 100),
        description: form.description.trim() || undefined,
        imageUrl: form.imageUrl.trim() || undefined,
      } });
      setMsg('Product added. Sync to Meta catalogue to show it on WhatsApp.');
      setForm({ retailerId: '', name: '', price: '', description: '', imageUrl: '' });
      setCreateOpen(false);
      refreshAll();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Create failed'); }
    finally { setBusy(false); }
  }
  async function saveEdit() {
    if (!editing || busy) return;
    if (!editing.name.trim()) { validationToast('Enter the product name customers will see.', 'edit-product-name'); return; }
    if (editPriceInvalid) { validationToast('Enter a valid price in ₹ (0 is allowed for a free item).', 'edit-product-price'); return; }
    if (editImageInvalid) { validationToast('Image URL must start with https:// — or leave it blank.', 'edit-product-image'); return; }
    setBusy(true);
    try {
      await api(`/products/${editing.product.id}`, { method: 'PATCH', body: {
        name: editing.name.trim(),
        pricePaise: Math.round(Number(editing.price || 0) * 100),
        description: editing.description.trim(),
        imageUrl: editing.imageUrl.trim() || null,
        availability: editing.availability,
        active: editing.active,
      } });
      setMsg(`"${editing.name.trim()}" updated. Sync to Meta catalogue to publish the change.`);
      setEditing(null);
      refreshAll();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Update failed'); }
    finally { setBusy(false); }
  }
  async function confirmDelete() {
    if (!deleteTarget || busy) return;
    setBusy(true);
    try {
      await api(`/products/${deleteTarget.id}`, { method: 'DELETE' });
      setMsg(`"${deleteTarget.name}" deleted. If it was already synced, deactivate + sync is what removes it from Meta — check the readiness list below.`);
      setDeleteTarget(null);
      refreshAll();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Delete failed'); }
    finally { setBusy(false); }
  }
  const priceInvalid = form.price !== '' && !(Number(form.price) >= 0);
  const imageInvalid = !!form.imageUrl.trim() && !/^https:\/\//.test(form.imageUrl.trim());
  const editPriceInvalid = !!editing && !(Number(editing.price) >= 0);
  const editImageInvalid = !!editing?.imageUrl.trim() && !/^https:\/\//.test(editing.imageUrl.trim());

  return (<><PageHead route="products" projectName={projectName} actions={isAdmin ? <>
      <button className="ghost btn-with-icon" disabled={busy} aria-disabled={!projectId}
        onClick={() => projectId ? setCatalogTarget('pull') : toast.error('Select or create a project first.', { title: 'Please check' })}><Icon d={ACTION_ICONS.download} size={14} />Pull status</button>
      <button className="btn-with-icon" disabled={busy} aria-disabled={!projectId}
        onClick={() => projectId ? setCatalogTarget('sync') : toast.error('Select or create a project first.', { title: 'Please check' })}><Icon d={ACTION_ICONS.refresh} size={14} />Sync to Meta</button>
      <IconBtn icon="plus" tone="primary" label="Add product" onClick={() => setCreateOpen(true)} />
    </> : undefined} />
    <ErrorBanner message={error} onRetry={reload} />
    {readiness && (
      <div className="panel checklist">
        <strong>Catalogue readiness — {readiness.ready ? 'ready to sync ✓' : 'not ready yet'}</strong>
        <span className="muted"> {readiness.active} active of {readiness.total} products
          {' '}· {readiness.inStock} in stock · {readiness.synced} synced to Meta
          {' '}· catalogue {readiness.catalogId ? 'linked' : 'not linked'}
          {' '}· WhatsApp {readiness.metaConnected ? 'connected' : 'not connected (mock mode)'}</span>
        {readiness.issues.length === 0
          ? <p className="muted">Everything looks complete — sync to Meta catalogue to publish.</p>
          : <div className="readiness-details"><strong>{readiness.issues.length} thing{readiness.issues.length === 1 ? '' : 's'} to fix</strong><ol>{readiness.issues.map((issue, i) => (
              <li key={`${issue.code}-${issue.productId || i}`}>
                <span className="check" aria-hidden="true">{issue.severity === 'error' ? '!' : '○'}</span>
                <span className="step-text">
                  <strong>{issue.severity === 'error' ? 'Fix first' : 'Improve'}</strong>
                  <span className="muted">{issue.message}</span>
                </span>
              </li>))}</ol></div>}
      </div>)}
    {isAdmin ? (<>
    {createOpen && (
      <Modal guardUnsaved icon={Package} size="lg" title="Add product" busy={busy}
        description="SKU, name and price customers will see in WhatsApp. Sync to Meta catalogue after adding to publish it."
        onClose={() => setCreateOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <div className="form-grid">
        <div className="field field-3"><label htmlFor="product-sku">SKU (retailer id)</label>
        <input id="product-sku" placeholder="e.g. dental-cleaning" value={form.retailerId} onChange={(e) => setForm({ ...form, retailerId: e.target.value })} /></div>
        <div className="field field-4"><label htmlFor="product-name">Product name</label>
        <input id="product-name" placeholder="e.g. Teeth Cleaning" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field field-2"><label htmlFor="product-price">Price (₹)</label>
        <input id="product-price" placeholder="e.g. 999" inputMode="decimal" value={form.price}
          aria-invalid={priceInvalid} onChange={(e) => setForm({ ...form, price: e.target.value })} /></div>
        <div className="field field-6"><label htmlFor="product-desc">Description (optional)</label>
        <input id="product-desc" placeholder="Short customer-facing description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        <div className="field field-6"><label htmlFor="product-image">Image URL (https, optional)</label>
        <input id="product-image" placeholder="https://…" value={form.imageUrl}
          aria-invalid={imageInvalid} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} /></div>
      </div>

          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy}
              onClick={() => setCreateOpen(false)}>Cancel</button>
            <button type="submit" disabled={busy}>{busy ? 'Working…' : 'Add product'}</button>
          </div>
        </form>
      </Modal>)}
      {report && <p className="muted">Sync: {Object.entries(report.byStatus).map(([k, v]) => `${k}=${v}`).join(' · ')}
        {report.lastSyncedAt ? ` · last ${fmtDateTime(report.lastSyncedAt)}` : ''}</p>}
    </>) : (
    <div className="panel">
      <strong>Products are managed by your workspace owner/admin</strong>
      <p className="muted">You can view the catalogue and its readiness here. Adding, editing,
        deleting and syncing products needs an owner/admin login.</p>
      </div>)}
    <div className="toolbar">
      <div className="field toolbar-search"><label htmlFor="products-search">Search products</label>
        <input id="products-search" type="search" placeholder="Name, SKU or description…" value={query}
          onChange={(e) => setQuery(e.target.value)} /></div>
      <span className="toolbar-count">{visibleAll.length} of {(data || []).length} products</span>
    </div>
    {loading && !data && <SkeletonRows />}
    {visibleProducts.length > 0 && (
    <DataTable caption="Products" columns={['Product', 'SKU', 'Price', 'Status', 'Meta sync', 'Actions']}>
    {visibleProducts.map((p) => <tr key={p.id}>
      <td data-label="Product"><span className="cell-main">
        {p.imageUrl ? <img className="thumb" src={p.imageUrl} alt="" loading="lazy" />
          : <span className="thumb thumb-empty" aria-hidden="true">{p.name.slice(0, 1).toUpperCase()}</span>}
        <span><strong>{p.name}</strong>{p.description && <small className="cell-sub">{p.description}</small>}</span>
      </span></td>
      <td data-label="SKU" className="cell-nowrap">{p.retailerId}</td>
      <td data-label="Price" className="cell-amount">{rs(p.pricePaise)}</td>
      <td data-label="Status"><Pill tone={p.active ? statusTone(p.availability) : 'danger'}>{p.active ? `Active · ${humanStatus(p.availability)}` : 'Inactive'}</Pill></td>
      <td data-label="Meta sync"><Pill tone={statusTone(report?.products.find((x) => x.id === p.id)?.catalogSyncStatus || p.catalogSyncStatus || 'never')}>{humanStatus(report?.products.find((x) => x.id === p.id)?.catalogSyncStatus || p.catalogSyncStatus || 'never synced')}</Pill></td>
      <td data-label="Actions">{isAdmin
        ? <span className="table-actions">
            <IconBtn icon="edit" label={`Edit product ${p.name}`}
              onClick={() => setEditing({ product: p, name: p.name, price: String(p.pricePaise / 100),
                description: p.description || '', imageUrl: p.imageUrl || '',
                availability: p.availability, active: p.active })} />
            <IconBtn icon="trash" tone="danger" label={`Delete product ${p.name}`}
              onClick={() => setDeleteTarget(p)} />
          </span>
        : <span className="muted">—</span>}</td>
    </tr>)}
    </DataTable>)}
    <Pagination total={visibleAll.length} {...pg} sizes={[10, 25, 50]} label="products" />
    {!loading && data && data.length > 0 && visibleAll.length === 0 && (
      <EmptyState title="No products match your search">Clear the search to see all products.</EmptyState>)}
    {!loading && data && data.length === 0 && (
      <EmptyState title="No products yet">
        {isAdmin
          ? 'Tap the + icon above for your first product (SKU, name, price), then "Sync to Meta" so customers can see it in WhatsApp.'
          : 'Your owner/admin has not added products yet. Once added and synced, customers can browse them in WhatsApp.'}
      </EmptyState>)}
    {catalogTarget && (
      <Modal icon={RefreshCw} size="sm"
        title={catalogTarget === 'sync' ? 'Sync catalogue to Meta?' : 'Pull catalogue status from Meta?'}
        description={catalogTarget === 'sync'
          ? 'Pushes active products to your Meta catalogue so customers see them inside WhatsApp. Inactive items are removed from Meta.'
          : 'Fetches the latest Meta sync status for each product. Nothing is changed on Meta.'}
        busy={busy} onClose={() => setCatalogTarget(null)}>
        {readiness && <p className="muted">{readiness.active} active of {readiness.total} products
          {' '}· {readiness.synced} synced · catalogue {readiness.catalogId ? 'linked' : 'not linked'}
          {' '}· WhatsApp {readiness.metaConnected ? 'connected' : 'not connected (mock mode)'}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => setCatalogTarget(null)}>Cancel</button>
          <button type="button" disabled={busy} onClick={() => void catalogAct(catalogTarget)}>
            {busy ? 'Working…' : catalogTarget === 'sync' ? 'Sync to Meta' : 'Pull status'}</button>
        </div>
      </Modal>)}
    {editing && (
      <Modal guardUnsaved size="lg" icon={Package} title={`Edit product — ${editing.product.name}`} busy={busy}
        description={`SKU ${editing.product.retailerId} stays the same (Meta identifies the item by it). Changes publish on the next catalogue sync.`}
        onClose={() => setEditing(null)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void saveEdit(); }}>
          <label htmlFor="edit-product-name">Name</label>
          <input id="edit-product-name" value={editing.name}
            onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          <label htmlFor="edit-product-price">Price ₹</label>
          <input id="edit-product-price" inputMode="decimal" value={editing.price} aria-invalid={editPriceInvalid}
            onChange={(e) => setEditing({ ...editing, price: e.target.value })} />
          <label htmlFor="edit-product-desc">Description</label>
          <input id="edit-product-desc" value={editing.description}
            onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
          <label htmlFor="edit-product-image">Image URL (https://…)</label>
          <input id="edit-product-image" value={editing.imageUrl} aria-invalid={editImageInvalid}
            placeholder="https://…" onChange={(e) => setEditing({ ...editing, imageUrl: e.target.value })} />
          <label>Availability
            <select aria-label="Availability" value={editing.availability}
              onChange={(e) => setEditing({ ...editing, availability: e.target.value })}>
              <option value="in stock">In stock</option>
              <option value="out of stock">Out of stock</option>
            </select></label>
          <label><input type="checkbox" checked={editing.active}
            onChange={(e) => setEditing({ ...editing, active: e.target.checked })} />
            {' '}Active (inactive items are removed from Meta on sync)</label>
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save product'}</button>
          </div>
        </form>
      </Modal>)}
    {deleteTarget && (
      <Modal variant="danger" size="sm" title={`Delete product — ${deleteTarget.name}?`} busy={busy}
        description="This removes it from Akspira and frees the SKU for re-use. If it was already synced to Meta, deactivate + sync first to remove it from WhatsApp at once."
        onClose={() => setDeleteTarget(null)}>
        <p className="muted">SKU {deleteTarget.retailerId} · {rs(deleteTarget.pricePaise)} · {humanStatus(deleteTarget.availability)}</p>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => setDeleteTarget(null)}>Keep it</button>
          <button type="button" disabled={busy} onClick={() => void confirmDelete()}>
            {busy ? 'Deleting…' : 'Delete product'}</button>
        </div>
      </Modal>)}
  </>);
}

function ReportsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const [data, setData] = useState<ReportSummary | null>(null);
  const [failed, setFailed] = useState<FailedMessage[]>([]);
  const [error, setError] = useState('');
  const [, setMsg] = useMsgToast();
  const [loading, setLoading] = useState(true);
  const [preset, setPreset] = useState<'today' | '7d' | '30d' | 'all' | 'custom'>('7d');
  const [custom, setCustom] = useState({ from: istAddDays(istToday(), -6), to: istToday() });
  const [retryBusy, setRetryBusy] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [retryTarget, setRetryTarget] = useState<FailedMessage | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [reportTab, setReportTab] = useState<'overview' | 'daily' | 'failed'>('overview');
  const [customDraft, setCustomDraft] = useState(custom);
  // IST day boundaries: from = IST midnight of start day, to = IST midnight
  // after end day (exclusive), so cards and CSV cover exactly the same days.
  const range = (() => {
    const today = istToday();
    if (preset === 'all') return {};
    if (preset === 'today') return { from: istDayStartIso(today), to: istDayStartIso(istAddDays(today, 1)) };
    if (preset === '7d') return { from: istDayStartIso(istAddDays(today, -6)), to: istDayStartIso(istAddDays(today, 1)) };
    if (preset === '30d') return { from: istDayStartIso(istAddDays(today, -29)), to: istDayStartIso(istAddDays(today, 1)) };
    return { from: istDayStartIso(custom.from), to: istDayStartIso(istAddDays(custom.to, 1)) };
  })();
  const periodLabel = preset === 'today' ? 'Today (IST)' : preset === '7d' ? 'Last 7 days (IST)'
    : preset === '30d' ? 'Last 30 days (IST)' : preset === 'all' ? 'All time'
    : `${custom.from} to ${custom.to} (IST)`;
  async function load() {
    setLoading(true);
    try {
      const q = new URLSearchParams({ timezone: 'Asia/Kolkata' });
      if (projectId) q.set('projectId', projectId);
      if (range.from) q.set('from', range.from);
      if (range.to) q.set('to', range.to);
      setData(await api<ReportSummary>(`/reports/summary?${q.toString()}`));
      const fq = projectId ? `?projectId=${projectId}` : '';
      setFailed(await api<FailedMessage[]>(`/messages/failed${fq}`));
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Reports failed to load.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { if (isAdmin) void load(); else setLoading(false); }, [projectId, preset, custom.from, custom.to, isAdmin]); // eslint-disable-line
  async function retry(id: string) {
    setRetryBusy(id);
    try {
      await api(`/messages/${id}/retry`, { method: 'POST', body: {} });
      setMsg('Retry sent as a new message. Original kept in history.');
      setRetryTarget(null);
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Retry failed'); }
    finally { setRetryBusy(''); }
  }
  const allDays = Object.keys(data?.messages.byDay || {}).sort();
  const dayPg = usePagination(allDays.length, 7, `${projectId}|${preset}|${custom.from}|${custom.to}`);
  const days = allDays.slice(dayPg.start, dayPg.end);
  const failPg = usePagination(failed.length, 10, `${projectId}|${preset}`);
  const pagedFailed = failed.slice(failPg.start, failPg.end);
  if (!isAdmin) return (<><PageHead route="reports" projectName={projectName} />
    <EmptyState title="Reports are owner/admin only">
      Message, wallet and billing reports are hidden for agent accounts.
      Ask your workspace owner/admin if you need a number from here.
    </EmptyState></>);
  return (<><PageHead route="reports" projectName={projectName} />
    <ErrorBanner message={error} onRetry={() => void load()} />
    <div className="toolbar" role="group" aria-label="Report period">
      <div className="segmented">
      {([['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'All time'], ['custom', 'Custom']] as const).map(([v, label]) => (
        <button key={v} aria-pressed={preset === v} className={preset === v ? 'active' : ''}
          onClick={() => { if (v === 'custom') { setCustomDraft(custom); setCustomOpen(true); } else setPreset(v); }}>{label}</button>
      ))}
      </div>
      <span className="toolbar-count">{periodLabel}</span>
      <span className="toolbar-spacer" />
      {isAdmin
        ? <button className="ghost btn-with-icon" disabled={exportBusy} onClick={() => setExportOpen(true)}>
            <Icon d={ACTION_ICONS.download} size={14} />Export CSV</button>
        : <span className="muted">Export is owner/admin only.</span>}
      <IconBtn icon="refresh" label="Refresh reports" busy={loading} onClick={() => void load()} />
    </div>
    <div className="tabs" role="tablist" aria-label="Report sections" onKeyDown={tabListKeys}>
      {([['overview', 'Overview'], ['daily', 'Daily'],
        ['failed', `Failed messages${failed.length ? ` (${failed.length})` : ''}`]] as const).map(([v, label]) => (
        <button key={v} id={`reports-tab-${v}`} type="button" role="tab" aria-selected={reportTab === v}
          aria-controls={`reports-panel-${v}`} tabIndex={reportTab === v ? 0 : -1}
          className={reportTab === v ? 'active' : ''} onClick={() => setReportTab(v)}>{label}</button>
      ))}
    </div>
    {reportTab === 'overview' && (<div role="tabpanel" id="reports-panel-overview" aria-labelledby="reports-tab-overview">
    {data && !loading && (
      <div className="panel owner-summary">
        <strong>{periodLabel} — owner summary</strong>
        <p>{data.messages.inbound} customer message{data.messages.inbound === 1 ? '' : 's'} vandhuchu,
          {' '}{data.messages.outbound} reply/message anuppiyachu, {data.bookings.total} booking
          {data.bookings.total === 1 ? '' : 's'} ({data.bookings.confirmed} confirmed),
          {' '}Meta charges {rs(data.wallet.actualSpendPaise)},
          {' '}{data.contacts.optOutsInRange} STOP opt-out{data.contacts.optOutsInRange === 1 ? '' : 's'},
          {' '}{data.messages.failed} failed message{data.messages.failed === 1 ? '' : 's'}.
          {data.reconciliation.differencePaise === 0
            ? ' Wallet kanakku sariya irukku (billing check ₹0.00).'
            : ` Billing check ${rs(data.reconciliation.differencePaise)} — Akspira support kitta kelunga.`}</p>
      </div>)}
    {loading && !data ? <SkeletonCards count={6} /> : (<>
    <div className="cards reports-cards">
      <Card label="Messages received" value={data?.messages.inbound} hint={periodLabel} />
      <Card label="Messages sent" value={data?.messages.outbound} hint="Bot + staff + campaigns" />
      <Card label="Bookings" value={data?.bookings.total} hint={data ? `${data.bookings.confirmed} confirmed · ${data.bookings.completed} completed · ${data.bookings.cancelled} cancelled` : undefined} />
      <Card label="Meta charges (actual)" value={data ? rs(data.wallet.actualSpendPaise) : undefined} hint="What messages cost in period" />
      <Card label="Failed messages" value={data?.messages.failed} hint="Open Failed tab to retry" tone={data && data.messages.failed > 0 ? 'alert' : undefined} onClick={() => setReportTab('failed')} />
      <Card label="Opt-outs (STOP)" value={data?.contacts.optOutsInRange} hint={periodLabel} />
    </div>
    {data && (
      <div className="panel stat-strip" aria-label="More report numbers">
        <span>Contacts (all time) <strong>{data.contacts.total}</strong> · {data.contacts.optedIn} opted in now</span>
        <span>Wallet top-ups <strong>{rs(data.wallet.topUpsPaise)}</strong> in period</span>
        <span className={data.reconciliation.differencePaise !== 0 ? 'stat-alert' : ''}>
          Billing check <strong>{rs(data.reconciliation.differencePaise)}</strong>
          {data.reconciliation.differencePaise === 0 ? ' ✓' : ' — contact Akspira support before topping up'}</span>
      </div>)}
    </>)}
    <p className="muted">Billing check compares wallet debits against expected Meta charges — it must stay ₹0.00. {data?.reconciliation.note}</p>
    </div>)}
    {reportTab === 'daily' && (<div role="tabpanel" id="reports-panel-daily" aria-labelledby="reports-tab-daily">
    <h3>Daily (IST{preset === 'all' ? ', last 14 days with activity' : `, ${periodLabel.toLowerCase()}`})</h3>
    {days.length > 0 && (
    <DataTable caption="Daily message counts" columns={['Date (IST)', 'Received', 'Sent']}>
    {days.map((day) => (
      <tr key={day}><td data-label="Date (IST)"><strong>{fmtDate(`${day}T12:00:00+05:30`)}</strong></td>
        <td data-label="Received" className="cell-amount">{data?.messages.byDay[day].inbound}</td>
        <td data-label="Sent" className="cell-amount">{data?.messages.byDay[day].outbound}</td></tr>
    ))}
    </DataTable>)}
    <Pagination total={allDays.length} {...dayPg} sizes={[7, 14, 30]} label="days" />
    {!loading && allDays.length === 0 && (
      <EmptyState title="No message activity in this period">
        Try a wider period above. Once customers start messaging your number,
        daily counts appear here.
      </EmptyState>)}
    </div>)}
    {reportTab === 'failed' && (<div role="tabpanel" id="reports-panel-failed" aria-labelledby="reports-tab-failed">
    <h3>Failed messages — retry centre</h3>
    {failed.length > 0 && (
    <DataTable caption="Failed messages" columns={['Customer', 'Message', 'Error', 'Actions']}>
    {pagedFailed.map((m) => (
      <tr key={m.id}>
        <td data-label="Customer"><strong>{m.contactName || (m.contactWaId ? `+${m.contactWaId}` : 'Customer')}</strong>
          <small className="cell-sub">{humanStatus(m.type)} · {humanStatus(m.category)} · {fmtWhen(m.createdAt)}</small></td>
        <td data-label="Message">{m.body.slice(0, 80)}</td>
        <td data-label="Error">{m.errorMessage || m.errorCode || 'failed'} · retries {m.retryCount}
          <small className="cell-sub">{m.retryHint}</small></td>
        <td data-label="Actions"><span className="table-actions">
          <IconBtn icon="refresh" label={m.retryable ? 'Retry this message' : `Retry not available — ${m.retryHint || 'see error'}`}
            busy={retryBusy === m.id}
            onClick={() => m.retryable ? setRetryTarget(m)
              : toast.error(m.retryHint || 'This message cannot be retried — see the error shown.', { title: 'Please check' })} />
        </span></td>
      </tr>
    ))}
    </DataTable>)}
    <Pagination total={failed.length} {...failPg} sizes={[10, 25, 50]} label="failed messages" />
    {!loading && failed.length === 0 && (
      <p className="muted empty-strip">No failed messages — every message went through.</p>)}
    </div>)}
    {customOpen && (
      <Modal guardUnsaved icon={Calendar} size="sm" title="Custom report period"
        description="IST dates. The report cards, daily table and CSV export all use exactly this range."
        onClose={() => setCustomOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => {
          e.preventDefault();
          if (!customDraft.from) { validationToast('Pick the start date.', 'report-from'); return; }
          if (!customDraft.to) { validationToast('Pick the end date.', 'report-to'); return; }
          if (customDraft.from > customDraft.to) { validationToast('End date must be on or after the start date.', 'report-to'); return; }
          setCustom(customDraft); setPreset('custom'); setCustomOpen(false);
        }}>
          <label htmlFor="report-from">From (IST date)</label>
          <input id="report-from" type="date" value={customDraft.from} max={customDraft.to}
            onChange={(e) => setCustomDraft({ ...customDraft, from: e.target.value })} />
          <label htmlFor="report-to">To (IST date, included)</label>
          <input id="report-to" type="date" value={customDraft.to} min={customDraft.from} max={istToday()}
            onChange={(e) => setCustomDraft({ ...customDraft, to: e.target.value })} />
          <div className="modal-actions">
            <button type="button" className="ghost" onClick={() => setCustomOpen(false)}>Cancel</button>
            <button type="submit" aria-disabled={!customDraft.from || !customDraft.to || customDraft.from > customDraft.to}>
              Apply period</button>
          </div>
        </form>
      </Modal>)}
    {exportOpen && (
      <Modal icon={Download} size="sm" title="Export report (CSV)"
        description={`Downloads the ${periodLabel} report — messages, bookings, wallet and billing check — as a CSV file.`}
        busy={exportBusy} onClose={() => setExportOpen(false)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={exportBusy} onClick={() => setExportOpen(false)}>Cancel</button>
          <button type="button" disabled={exportBusy} onClick={async () => {
            setExportBusy(true);
            try { await downloadReportCsv(projectId, range); setExportOpen(false); }
            catch (e) { setMsg(e instanceof Error ? e.message : 'Export failed'); }
            finally { setExportBusy(false); }
          }}>{exportBusy ? 'Preparing…' : 'Download CSV'}</button>
        </div>
      </Modal>)}
    {retryTarget && (
      <Modal icon={RefreshCw} size="sm" title="Retry this message?"
        description={`To ${retryTarget.contactName || (retryTarget.contactWaId ? `+${retryTarget.contactWaId}` : 'customer')} — “${retryTarget.body.slice(0, 80)}”. It is sent again as a new message and may debit the wallet; the original stays in history.`}
        busy={retryBusy === retryTarget.id} onClose={() => setRetryTarget(null)}>
        {retryTarget.errorMessage && <p className="muted">Last error: {retryTarget.errorMessage}
          {retryTarget.retryHint ? ` — ${retryTarget.retryHint}` : ''}</p>}
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={retryBusy === retryTarget.id}
            onClick={() => setRetryTarget(null)}>Cancel</button>
          <button type="button" disabled={retryBusy === retryTarget.id}
            onClick={() => void retry(retryTarget.id)}>
            {retryBusy === retryTarget.id ? 'Retrying…' : 'Retry message'}</button>
        </div>
      </Modal>)}
  </>);
}

function BillingPage({ projectId, projectName, isAdmin, isOwner }: {
  projectId: string | null; projectName: string | null; isAdmin: boolean; isOwner?: boolean;
}) {
  const [data, setData] = useState<BillingView | null>(null);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [walletError, setWalletError] = useState('');
  const [error, setError] = useState('');
  const [, setMsg] = useMsgToast();
  const [topupRs, setTopupRs] = useState('500');
  const [pendingOrder, setPendingOrder] = useState<{ id: string; invoiceNumber: string; label: string; amountPaise: number } | null>(null);
  const [reference, setReference] = useState('');
  const [referenceError, setReferenceError] = useErrorToast();
  const [referenceBusy, setReferenceBusy] = useState(false);
  const [orderBusy, setOrderBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'overview' | 'packages' | 'wallet' | 'invoices'>('overview');
  const [topupOpen, setTopupOpen] = useState(false);
  const [planTarget, setPlanTarget] = useState<{ plan: string; label: string; pricePaise: number; renew: boolean } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const load = () => {
    setLoading(true);
    api<BillingView>('/billing')
      .then((d) => { setData(d); setError(''); })
      .catch((e) => setError(e instanceof Error ? e.message : 'Billing failed to load.'))
      .finally(() => setLoading(false));
    if (projectId) {
      api<WalletView>(`/wallet?projectId=${projectId}`)
        .then((w) => { setWallet(w); setWalletError(''); notifyWalletChanged(); })
        .catch((e) => setWalletError(e instanceof Error ? e.message : 'Wallet failed to load.'));
    } else { setWallet(null); }
  };
  useEffect(() => { if (isAdmin) load(); else setLoading(false); }, [projectId, isAdmin]); // eslint-disable-line
  async function order(body: Record<string, unknown>, label: string, busyKey: string) {
    if (orderBusy) return; // double-click must not create two invoices
    setOrderBusy(busyKey);
    try {
      const o = await api<{ id: string; invoiceNumber: string; amountPaise?: number }>('/billing/orders', { method: 'POST', body });
      setReference(''); setReferenceError('');
      setTopupOpen(false); setPlanTarget(null);
      const amountPaise = o.amountPaise
        ?? (typeof body.amountPaise === 'number' ? body.amountPaise : planTarget?.pricePaise ?? 0);
      setPendingOrder({ id: o.id, invoiceNumber: o.invoiceNumber, label, amountPaise });
      toast.success(`Invoice ${o.invoiceNumber} created for ${label}. Pay by UPI/bank, then submit the reference.`);
      load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Order failed'); } // ErrorBanner toasts once
    finally { setOrderBusy(''); }
  }
  async function requestPlanChange(plan: string) {
    if (orderBusy) return;
    setOrderBusy(`change-${plan}`);
    try {
      await api('/billing/change-requests', { method: 'POST', body: { requestedPlan: plan } });
      toast.success(`Plan change to ${humanStatus(plan)} requested. Akspira approval pending — current plan continues until approved.`);
      setPlanTarget(null);
      load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Plan change request failed'); }
    finally { setOrderBusy(''); }
  }
  async function cancelPlanChange(id: string) {
    setCancelBusy(true);
    try { await api(`/billing/change-requests/${id}/cancel`, { method: 'POST', body: {} }); toast.success('Plan change request cancelled.'); setCancelTarget(null); load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Cancel failed'); }
    finally { setCancelBusy(false); }
  }
  async function submitReference() {
    if (!pendingOrder) return;
    const ref = reference.trim();
    if (ref.length < 4) { setReferenceError('Enter the UPI/bank transaction reference (at least 4 characters).'); document.getElementById('payment-reference')?.focus(); return; }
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
    if (pendingOrder) setMsg(`Invoice ${pendingOrder.invoiceNumber} pending — use “Submit reference” on that invoice below whenever you have paid. No need to create a new invoice.`);
    setPendingOrder(null);
  }
  const topupValid = Number.isFinite(Number(topupRs)) && Number(topupRs) >= 1;
  const ledgerAll = [...(wallet?.ledger || [])].reverse();
  const ledgerPg = usePagination(ledgerAll.length, 10, `${projectId}|wallet`);
  const ledger = ledgerAll.slice(ledgerPg.start, ledgerPg.end);
  const ordersAll = data?.orders || [];
  const ordersPg = usePagination(ordersAll.length, 10, `${projectId}|invoices`);
  const orders = ordersAll.slice(ordersPg.start, ordersPg.end);
  const quotaLabel = (k: string) => humanStatus(k.replace(/PerMonth$/, ' / month'));
  if (!isAdmin) return (<><PageHead route="billing" projectName={projectName} />
    <EmptyState title="Billing is owner/admin only">
      Package, wallet and invoice details are hidden for agent accounts.
      Ask your workspace owner/admin for billing changes.
    </EmptyState></>);
  const usagePct = (used?: number, limit?: number | null) =>
    limit ? Math.min(100, Math.round(((used ?? 0) / limit) * 100)) : 0;
  return (<><PageHead route="billing" projectName={projectName} />
    <ErrorBanner message={error} onRetry={load} />
    <section className="billing-hero" aria-label="Billing summary">
      <div className="billing-hero-main">
        <p className="billing-hero-label">Wallet balance{projectName ? ` · ${projectName}` : ''}</p>
        <p className="billing-balance">{wallet ? rs(wallet.balancePaise) : loading ? '…' : '—'}</p>
        <p className="billing-hero-sub">
          {wallet && wallet.balancePaise <= 0
            ? '₹0 — template/campaign sends are blocked until top-up.'
            : 'Available for Meta message charges at actuals, no markup.'}
          {wallet?.serviceAllowance
            ? ` ${wallet.serviceAllowance.remainingFree.toLocaleString('en-IN')} free service replies left this month.`
            : ''}
        </p>
        <div className="billing-hero-actions">
          <button type="button" aria-disabled={!projectId} onClick={() => {
            if (!projectId) { toast.error('Select or create a project first — each project (business number) has its own wallet.', { title: 'Please check' }); return; }
            setTopupOpen(true);
          }}>Top up wallet</button>
        </div>
      </div>
      <div className="billing-hero-side">
        <div className="billing-fact"><span>Package</span>
          <strong>{data ? humanStatus(data.plan) : '…'}</strong>
          <small>{data?.catalog.find((c) => c.plan === data.plan)?.label || ''}</small></div>
        <div className="billing-fact"><span>Status</span>
          <strong>{data ? humanStatus(data.subscriptionStatus) : '…'}</strong>
          <small>{data?.suspendedReason || (data?.trialEndsAt ? `Trial ends ${fmtDate(data.trialEndsAt)}` : '')}</small></div>
        <div className="billing-fact"><span>Paid period ends</span>
          <strong>{fmtDate(data?.currentPeriodEndsAt)}</strong>
          <small>{data?.trialEndsAt ? `Trial ends ${fmtDate(data.trialEndsAt)}` : ''}</small></div>
      </div>
    </section>
    <div className="tabs" role="tablist" aria-label="Billing sections" onKeyDown={tabListKeys}>
      {([['overview', 'Overview'], ['packages', 'Packages'], ['wallet', 'Wallet'],
        ['invoices', `Invoices${data?.orders.length ? ` (${data.orders.length})` : ''}`]] as const).map(([v, label]) => (
        <button key={v} id={`billing-tab-${v}`} type="button" role="tab" aria-selected={tab === v}
          aria-controls={`billing-panel-${v}`} tabIndex={tab === v ? 0 : -1}
          className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>{label}</button>
      ))}
    </div>
    {tab === 'overview' && <div role="tabpanel" id="billing-panel-overview" aria-labelledby="billing-tab-overview">
    <div className="panel compact-row">
      <div className="compact-row-text"><strong>How payment works</strong>
        <span className="muted"> Invoice → pay by UPI/bank → submit reference → Akspira activates.</span></div>
      <button type="button" className="ghost" onClick={() => setHowOpen(true)}>View steps</button>
    </div>
    {howOpen && (
      <Modal icon={Info} title="How payment works"
        description="Only the workspace owner/admin can buy a package or top up the wallet."
        onClose={() => setHowOpen(false)}>
        <ol className="steps-list">
          <li>Choose a package or wallet top-up — an invoice is created.</li>
          <li>Pay that amount by UPI or bank transfer.</li>
          <li>Enter the transaction reference (now, or later from the Invoices tab).</li>
          <li>Akspira verifies receipt and activates it. Until then the invoice shows as pending — nothing is charged twice.</li>
        </ol>
        <div className="modal-actions">
          <button type="button" onClick={() => setHowOpen(false)}>Close</button>
        </div>
      </Modal>)}
    <AttentionPanel alerts={data?.alerts || []} />
    {loading && !data && <SkeletonRows />}
    {data && (
      <div className="panel usage-panel">
        <strong>Package usage</strong>
        <div className="usage-grid">
          <div className="usage-meter usage-meter-light">
          <span>Contacts <strong>{data?.usage.contacts ?? 0} / {data?.quotas.contacts ?? '∞'}</strong></span>
          <div className="progress" role="progressbar" aria-label="Contacts used"
            aria-valuenow={usagePct(data?.usage.contacts, data?.quotas.contacts)} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${usagePct(data?.usage.contacts, data?.quotas.contacts)}%` }} /></div>
        </div>
          <div className="usage-meter usage-meter-light">
          <span>Messages this month <strong>{data?.usage.messagesThisMonth ?? 0} / {data?.quotas.messagesPerMonth ?? '∞'}</strong></span>
          <div className="progress" role="progressbar" aria-label="Messages used this month"
            aria-valuenow={usagePct(data?.usage.messagesThisMonth, data?.quotas.messagesPerMonth)} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${usagePct(data?.usage.messagesThisMonth, data?.quotas.messagesPerMonth)}%` }} /></div>
        </div>
        </div>
        {Object.keys(data.quotas).length > 2 && (
          <p className="muted billing-limits">Other package limits: {Object.entries(data.quotas)
            .filter(([k]) => k !== 'contacts' && k !== 'messagesPerMonth')
            .map(([k, v]) => `${quotaLabel(k)} ${data.usage[k] ?? 0}/${v ?? '∞'}`).join(' · ')}</p>)}
      </div>)}
    </div>}
    {tab === 'wallet' && <div role="tabpanel" id="billing-panel-wallet" aria-labelledby="billing-tab-wallet">
    <div className="panel">
      <strong>Wallet{projectName ? ` — ${projectName}` : ''}</strong>
      <span className="muted"> Meta message charges debit this project's wallet (ex-GST; +18% GST extra, not in the debit yet).
        Top-ups credit only this project's wallet, after payment reference approval — use Top up wallet above.</span>
      {!projectId && <p className="muted">Select or create a project first — each project (business number) has its own wallet.</p>}
      {walletError && <ErrorBanner message={walletError} onRetry={load} />}
      {wallet && <>
        <div className="cards">
          <Card label="Ledger entries" value={wallet.ledger.length} hint="Top-ups, debits & refunds" />
          {wallet.serviceAllowance && (
            <Card label="Free service replies left"
              value={`${wallet.serviceAllowance.remainingFree} / ${wallet.serviceAllowance.freePerMonth}`}
              hint={`${wallet.serviceAllowance.usedThisMonth} used in ${wallet.serviceAllowance.month} (IST) · next service reply ${wallet.serviceAllowance.nextServiceCostPaise === 0 ? '₹0 (free)' : rs(wallet.serviceAllowance.nextServiceCostPaise)}`} />)}
        </div>
        {wallet.serviceAllowance && <p className="muted">
          First {wallet.serviceAllowance.freePerMonth.toLocaleString('en-IN')} service replies
          per project each IST calendar month are free —
          {' '}<strong>{wallet.serviceAllowance.remainingFree.toLocaleString('en-IN')} free remaining</strong>
          {' '}for {wallet.serviceAllowance.month}. After that, service replies debit the wallet.</p>}
        <h3>Wallet activity</h3>
        {ledger.length === 0 && <p className="muted">No wallet activity yet. Your first top-up (after Akspira approval) and every Meta debit/refund will appear here.</p>}
        {ledger.length > 0 && (
        <DataTable caption="Wallet ledger" columns={['Date', 'Category', 'Reason', 'Amount', 'Balance after']}>
        {ledger.map((e) => (
          <tr key={e.id}>
            <td data-label="Date" className="cell-nowrap">{fmtIst(e.createdAt)}</td>
            <td data-label="Category">{humanStatus(e.category)}</td>
            <td data-label="Reason">{e.reason}</td>
            <td data-label="Amount" className={`cell-amount ${e.amountPaise >= 0 ? 'amount-in' : 'amount-out'}`}>
              {e.amountPaise >= 0 ? '+' : '−'}{rs(Math.abs(e.amountPaise))}</td>
            <td data-label="Balance after" className="cell-amount muted">{rs(e.balanceAfterPaise)}</td>
          </tr>))}
        </DataTable>)}
        <Pagination total={ledgerAll.length} {...ledgerPg} sizes={[10, 25, 50]} label="ledger entries" />
      </>}
    </div>
    {data && <div className="panel">
      <strong>Meta per-message rates (configured)</strong>
      {data.metaRatesVerified
        ? <p className="muted">Verified rates, ex-GST (+{data.metaGstRatePercent ?? 18}% GST extra; GST not in wallet debit yet). Charged at Meta actuals — Akspira adds no markup.</p>
        : <p className="error persistent-notice" role="alert">⚠ Rates not yet verified — researched India rates, ex-GST
            (+{data.metaGstRatePercent ?? 18}% GST extra; GST not in wallet debit yet).
            Do not quote or bill clients from them until Akspira verifies current Meta rates.
            {data.metaRatesWarning ? ` ${data.metaRatesWarning}` : ''}</p>}
      <div className="chip-row">
        {Object.entries(data.metaRatesMilliPaise || {}).length > 0
          ? Object.entries(data.metaRatesMilliPaise!).map(([cat, milli]) => (
            <span key={cat} className="chip chip-static">{humanStatus(cat)}: {milliP(milli)}/message ex-GST
              {' '}(wallet debit {rs(data.metaRatesPaise[cat] ?? Math.round(milli / 1000))})</span>))
          : Object.entries(data.metaRatesPaise).map(([cat, paise]) => (
            <span key={cat} className="chip chip-static">{humanStatus(cat)}: {rs(paise)}/message ex-GST</span>))}
      </div>
    </div>}
    <p className="muted">{data?.manualPaymentNote}</p>
    </div>}
    {tab === 'packages' && <div role="tabpanel" id="billing-panel-packages" aria-labelledby="billing-tab-packages">
    <h3>Packages (Akspira service fee, monthly)</h3>
    <p className="muted">Package = our software + setup/support. Meta message charges are always separate, from the wallet above. Plan changes need Akspira approval — your current plan continues until then.</p>
    {(data?.changeRequests || []).filter((r) => r.status === 'pending').map((r) => (
      <div className="panel" key={r.id}><strong>Pending approval:</strong> {humanStatus(r.currentPlan)} → {humanStatus(r.requestedPlan)} ({r.direction}), requested {fmtIst(r.createdAt)}.
        {isOwner && <button type="button" className="mini ghost" onClick={() => setCancelTarget(r.id)}>Cancel request</button>}
      </div>))}
    {(data?.changeRequests || []).filter((r) => r.status !== 'pending').slice(0, 3).map((r) => (
      <p className="muted" key={r.id}>Last plan request: {humanStatus(r.currentPlan)} → {humanStatus(r.requestedPlan)} — {humanStatus(r.status)}{r.decisionReason ? ` (${r.decisionReason})` : ''}</p>))}
    <div className="cards">
      {(data?.catalog || []).map((c) => (
        <div className="card" key={c.plan}>
          <span>{c.label}{data?.plan === c.plan ? ' · current' : ''}</span>
          <strong>₹{(c.pricePaise / 100).toLocaleString('en-IN')}/month</strong>
          <small className="card-hint">{c.tagline || ''}</small>
          <ul className="plan-features">{(c.features || []).map((f) => <li key={f}>{f}</li>)}</ul>
          <small className="card-hint">{Object.entries(c.quotas)
            .map(([k, v]) => `${quotaLabel(k)}: ${v ?? '∞'}`).join(' · ')}</small>
          <small className="card-hint">Meta message charges separate, at actuals.</small>
          {data?.plan === c.plan
            ? <button disabled={!!orderBusy} onClick={() => setPlanTarget({ plan: c.plan, label: c.label, pricePaise: c.pricePaise, renew: true })}>
                Renew / pay this package</button>
            : isOwner
              ? <button disabled={!!orderBusy}
                  aria-disabled={(data?.changeRequests || []).some((r) => r.status === 'pending')}
                  onClick={() => {
                    if ((data?.changeRequests || []).some((r) => r.status === 'pending')) {
                      toast.error('A plan change request is already pending Akspira approval — cancel it above or wait for the decision.', { title: 'Please check' });
                      return;
                    }
                    setPlanTarget({ plan: c.plan, label: c.label, pricePaise: c.pricePaise, renew: false });
                  }}>
                  {`Request ${humanStatus(c.plan)}`}</button>
              : <p className="muted">Only the workspace owner can request a plan change.</p>}
        </div>
      ))}
    </div>
    </div>}
    {tab === 'invoices' && <div role="tabpanel" id="billing-panel-invoices" aria-labelledby="billing-tab-invoices">
    <h3>Invoices / orders</h3>
    {loading && !data && <SkeletonRows />}
    {(data?.orders || []).length > 0 && (
    <DataTable caption="Invoices" columns={['Invoice', 'Type', 'Amount', 'Status', 'Date', 'Payment reference', 'Actions']}>
    {orders.map((o) => (
      <tr key={o.id}>
        <td data-label="Invoice"><strong>{o.invoiceNumber}</strong></td>
        <td data-label="Type">{o.kind === 'wallet_topup' ? 'Wallet top-up' : `Package${o.plan ? ` — ${humanStatus(o.plan)}` : ''}`}</td>
        <td data-label="Amount" className="cell-amount">{rs(o.amountPaise)}</td>
        <td data-label="Status"><Pill tone={statusTone(o.status)}>{humanStatus(o.status)}</Pill></td>
        <td data-label="Date" className="cell-nowrap">{fmtIst(o.createdAt)}</td>
        <td data-label="Payment reference">{o.reference ? `Ref: ${o.reference}` : <span className="muted">No payment reference yet</span>}</td>
        <td data-label="Actions">{isAdmin && o.status === 'pending'
          ? <span className="table-actions"><button className="mini btn-with-icon" onClick={() => {
              setReference(o.reference || ''); setReferenceError('');
              setPendingOrder({ id: o.id, invoiceNumber: o.invoiceNumber, amountPaise: o.amountPaise,
                label: o.kind === 'wallet_topup' ? 'Wallet top-up' : `Package${o.plan ? ` — ${humanStatus(o.plan)}` : ''}` });
            }}>{o.reference ? 'Update reference' : 'Submit reference'}</button></span>
          : <span className="muted">—</span>}</td>
      </tr>
    ))}
    </DataTable>)}
    <Pagination total={ordersAll.length} {...ordersPg} sizes={[10, 25, 50]} label="invoices" />
    {!loading && data && data.orders.length === 0 && (
      <EmptyState title="No invoices yet">
        When you choose a package or top up the wallet, the invoice appears
        here with its payment status.
      </EmptyState>)}
    </div>}
    {topupOpen && (
      <Modal guardUnsaved icon={CreditCard} size="sm" title={`Wallet top-up${projectName ? ` — ${projectName}` : ''}`}
        description="Creates an invoice for this amount. Pay by UPI/bank, submit the reference, and Akspira credits this project's wallet after verifying receipt. Meta message charges debit the wallet at actuals."
        busy={orderBusy === 'topup'} onClose={() => setTopupOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault();
          if (!projectId) { toast.error('Select or create a project first — each project has its own wallet.', { title: 'Please check' }); return; }
          if (!topupValid) { validationToast('Enter a top-up amount of at least ₹1.', 'topup-amount'); return; }
          void order({ kind: 'wallet_topup', projectId, amountPaise: Math.round(Number(topupRs) * 100) },
            `Wallet top-up${projectName ? ` (${projectName})` : ''}`, 'topup'); }}>
          <label htmlFor="topup-amount">Top-up amount (₹)</label>
          <input id="topup-amount" placeholder="e.g. 500" inputMode="decimal" value={topupRs}
            aria-invalid={!!topupRs && !topupValid} disabled={orderBusy === 'topup' || !projectId}
            onChange={(e) => setTopupRs(e.target.value)} />
          {!projectId && <p className="muted">Select a project first — each project has its own wallet.</p>}
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={orderBusy === 'topup'}
              onClick={() => setTopupOpen(false)}>Cancel</button>
            <button type="submit" disabled={!!orderBusy} aria-disabled={!topupValid || !projectId}>
              {orderBusy === 'topup' ? 'Creating invoice…' : 'Create top-up invoice'}</button>
          </div>
        </form>
      </Modal>)}
    {planTarget && (
      <Modal icon={Receipt} size="sm"
        title={planTarget.renew ? `Renew — ${planTarget.label}` : `Request plan change — ${planTarget.label}`}
        description={planTarget.renew
          ? `₹${(planTarget.pricePaise / 100).toLocaleString('en-IN')}/month. Creates an invoice; pay by UPI/bank and submit the reference. Meta message charges stay separate, from the wallet.`
          : `₹${(planTarget.pricePaise / 100).toLocaleString('en-IN')}/month. Your request goes to Akspira for approval — your current plan continues until it is approved. Meta message charges stay separate.`}
        busy={!!orderBusy} onClose={() => setPlanTarget(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={!!orderBusy} onClick={() => setPlanTarget(null)}>Cancel</button>
          <button type="button" disabled={!!orderBusy} onClick={() => planTarget.renew
            ? void order({ kind: 'subscription', plan: planTarget.plan }, planTarget.label, `plan-${planTarget.plan}`)
            : void requestPlanChange(planTarget.plan)}>
            {orderBusy ? 'Working…' : planTarget.renew ? 'Create renewal invoice' : 'Send request to Akspira'}</button>
        </div>
      </Modal>)}
    {cancelTarget && (
      <Modal variant="warning" size="sm" title="Cancel plan change request?"
        description="The pending request is withdrawn and your current plan continues unchanged. You can request again anytime."
        busy={cancelBusy} onClose={() => setCancelTarget(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={cancelBusy} onClick={() => setCancelTarget(null)}>Keep request</button>
          <button type="button" disabled={cancelBusy} onClick={() => void cancelPlanChange(cancelTarget)}>
            {cancelBusy ? 'Cancelling…' : 'Cancel request'}</button>
        </div>
      </Modal>)}
    {pendingOrder && (
      <Modal guardUnsaved icon={CreditCard} title="Submit payment reference" busy={referenceBusy}
        description={`${pendingOrder.label} invoice ${pendingOrder.invoiceNumber}. Pay by UPI/bank, then enter the transaction reference. Activation happens after Akspira verifies receipt. You can also submit later from the invoice list — do not create a duplicate invoice.`}
        onClose={skipReference}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void submitReference(); }}>
          <p className="pay-first-line"><strong>Pay {rs(pendingOrder.amountPaise)}</strong>
            {data?.manualPaymentNote
              ? <> — {data.manualPaymentNote}</>
              : <> to Akspira by UPI/bank. If the UPI ID is not shown here, ask Akspira support before paying.</>}</p>
          <label htmlFor="payment-reference">UPI / bank transaction reference</label>
          <input id="payment-reference" autoComplete="off" inputMode="text"
            placeholder="e.g. UPI ref 412345678901" value={reference} disabled={referenceBusy}
            aria-invalid={!!referenceError}
            aria-describedby={referenceError ? 'payment-reference-error' : undefined}
            onChange={(e) => { setReference(e.target.value); setReferenceError(''); }} />
          <FieldError id="payment-reference-error" message={referenceError} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={referenceBusy} onClick={skipReference}>Submit later</button>
            <button type="submit" disabled={referenceBusy} aria-disabled={reference.trim().length < 4}>
              {referenceBusy ? 'Submitting…' : 'Submit reference'}
            </button>
          </div>
        </form>
      </Modal>
    )}
  </>);
}

function auditDetail(detail: string): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*/i;
  const rest = detail.replace(uuid, '').trim();
  if (rest) return humanStatus(rest);
  const m = detail.match(/^[0-9a-f]{8}/i);
  return m ? `Ref ${m[0]}…` : detail;
}
function AuditPage({ projectName }: { projectName?: string | null }) {
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [facets, setFacets] = useState<AuditFacets>({ actors: [], actions: [] });
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [applied, setApplied] = useState({ actor: '', action: '', from: '', to: '' });
  const [expandedId, setExpandedId] = useState('');

  async function load(offset = 0, filters = { actor, action, from, to }, limit = pageSize) {
    const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (filters.actor) q.set('actor', filters.actor);
    if (filters.action) q.set('action', filters.action);
    // Date inputs are IST calendar days for this audience: from = start of
    // that IST day, to = end of that IST day.
    if (filters.from) q.set('from', istDayStartIso(filters.from));
    if (filters.to) q.set('to', new Date(new Date(istDayStartIso(filters.to)).getTime() + 24 * 3600_000 - 1).toISOString());
    setLoading(true);
    try {
      const r = await api<{ total: number; entries: AuditEntry[] }>(`/audit?${q.toString()}`);
      setEntries(r.entries);
      setTotal(r.total);
      setMsg(`${r.total} ${r.total === 1 ? 'entry' : 'entries'}`);
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Audit log failed to load.'); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    void load();
    // Facets power the dropdowns; if they fail, free-text filters still work.
    api<AuditFacets>('/audit/facets').then(setFacets).catch(() => {});
  }, []); // eslint-disable-line
  const hasFilters = !!(actor || action || from || to);
  const dateInvalid = !!from && !!to && from > to;
  function clearFilters() {
    setActor(''); setAction(''); setFrom(''); setTo(''); setPage(1);
    setApplied({ actor: '', action: '', from: '', to: '' });
    void load(0, { actor: '', action: '', from: '', to: '' });
  }
  const auditPages = Math.max(1, Math.ceil(total / pageSize));
  return (<><PageHead route="audit" projectName={projectName} />
    <ErrorBanner message={error} onRetry={() => void load()} />
    <form className="audit-toolbar" onSubmit={(e) => { e.preventDefault();
      if (dateInvalid) { validationToast('To date must be on or after the From date.', 'audit-to'); return; }
      const f = { actor, action, from, to }; setApplied(f); setPage(1); void load(0, f);
    }}>
      <div className="field"><label htmlFor="audit-person">Person</label>
        <select id="audit-person" value={actor} onChange={(e) => setActor(e.target.value)}>
          <option value="">Everyone</option>
          {facets.actors.map((a) => <option key={a} value={a}>{a}</option>)}
          {actor && !facets.actors.includes(actor) && <option value={actor}>{actor}</option>}
        </select></div>
      <div className="field"><label htmlFor="audit-action">Action</label>
        <select id="audit-action" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">All actions</option>
          {facets.actions.map((a) => <option key={a} value={a}>{humanStatus(a)}</option>)}
          {action && !facets.actions.includes(action) && <option value={action}>{humanStatus(action)}</option>}
        </select></div>
      <div className="field"><label htmlFor="audit-from">From date (IST)</label>
        <input id="audit-from" type="date" value={from}
        onChange={(e) => setFrom(e.target.value)} /></div>
      <div className="field"><label htmlFor="audit-to">To date (IST)</label>
        <input id="audit-to" type="date" value={to}
        onChange={(e) => setTo(e.target.value)} /></div>
      <button type="submit" className="audit-filter-btn" disabled={loading} aria-disabled={dateInvalid}>{loading ? 'Loading…' : 'Filter'}</button>
      {hasFilters && <button type="button" className="ghost audit-filter-btn" onClick={clearFilters} disabled={loading}>Clear</button>}
    </form>
    {msg && !loading && <p className="toolbar-count audit-count" role="status">{msg}</p>}
    {loading && entries.length === 0 && <SkeletonRows />}
    {entries.length > 0 && (
    <DataTable caption="Audit log" className="audit-table" columns={['When', 'Person', 'Action', 'Detail']}>
    {entries.map((e) => <tr key={e.id}>
      <td data-label="When" className="cell-nowrap">{fmtWhen(e.createdAt)}</td>
      <td data-label="Person" className="cell-wrap" title={e.actor}>{e.actor}</td>
      <td data-label="Action" title={humanStatus(e.action)}>{humanStatus(e.action)}</td>
      <td data-label="Detail" className="cell-detail">
        <button type="button" className="audit-detail-btn" aria-expanded={expandedId === e.id}
          onClick={() => setExpandedId(expandedId === e.id ? '' : e.id)}>
          <span className={expandedId === e.id ? 'cell-expanded' : 'cell-truncate'}>{expandedId === e.id ? e.detail : auditDetail(e.detail)}</span>
        </button></td></tr>)}
    </DataTable>)}
    <Pagination total={total} page={page} size={pageSize} pages={auditPages}
      start={total === 0 ? 0 : (page - 1) * pageSize} end={Math.min(total, page * pageSize)}
      sizes={[10, 25, 50, 100]} label="entries"
      setPage={(n) => { setPage(n); void load((n - 1) * pageSize, applied); }}
      setSize={(n) => { setPageSize(n); setPage(1); void load(0, applied, n); }} />
    {!loading && entries.length === 0 && (
      <EmptyState title="No audit entries match"
        action={hasFilters ? <button className="ghost mini" onClick={clearFilters}>Clear filters</button> : undefined}>
        Try clearing the filters — actions like invites, campaigns, saved replies and
        billing changes are recorded here.
      </EmptyState>)}
  </>);
}

function BookingsPage({ projectId, projectName, isAdmin }: { projectId: string | null; projectName?: string | null; isAdmin: boolean }) {
  const [rows, setRows] = useState<Booking[]>([]);
  const [filter, setFilter] = useState<'confirmed' | 'cancelled' | 'completed' | 'all'>('confirmed');
  const [search, setSearch] = useState('');
  const [, setMsg] = useMsgToast();
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [rescheduling, setRescheduling] = useState<Booking | null>(null);
  const [newWhen, setNewWhen] = useState('');
  const [rescheduleError, setRescheduleError] = useErrorToast();
  const [rescheduleBusy, setRescheduleBusy] = useState(false);
  const [cancelling, setCancelling] = useState<Booking | null>(null);
  const [completing, setCompleting] = useState<Booking | null>(null);
  const [completeBusy, setCompleteBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useErrorToast();
  const [form, setForm] = useState({ contactId: '', name: '', phone: '', consent: false, service: '', when: '' });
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
  useEffect(() => {
    if (!projectId) return;
    api<Contact[]>(`/contacts?projectId=${projectId}`).then(setContacts).catch(() => {});
    api<ProjectSettings>(`/projects/${projectId}/settings`).then(setSettings).catch(() => {});
    api<Template[]>('/templates').then((t) => setTemplates(t.filter((x) => x.projectId === projectId))).catch(() => {});
    if (isAdmin) api<WalletView>(`/wallet?projectId=${projectId}`).then(setWallet).catch(() => {});
  }, [projectId, isAdmin]);
  async function act(id: string, action: 'cancel' | 'complete') {
    try {
      await api(`/bookings/${id}/${action}`, { method: 'POST', body: {} });
      setMsg(action === 'cancel'
        ? 'Booking cancelled. The customer is NOT notified automatically — message them from Inbox if needed.'
        : 'Marked complete.');
      await load(); return true;
    } catch (e) { setMsg(e instanceof Error ? e.message : `${action} failed`); return false; }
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
    if (!newWhen || Number.isNaN(when.getTime())) { validationToast('Choose a valid date and time.', 'reschedule-when'); return; }
    if (when.getTime() <= Date.now()) { validationToast('Choose a future date and time.', 'reschedule-when'); return; }
    setRescheduleBusy(true); setRescheduleError('');
    try {
      await api(`/bookings/${rescheduling.id}/reschedule`,
        { method: 'POST', body: { appointmentAt: when.toISOString() } });
      setMsg('Booking rescheduled. Reminder follows the new time. The customer is NOT notified automatically — message them from Inbox if needed.');
      setRescheduling(null); await load();
    } catch (e) {
      setRescheduleError(e instanceof Error ? e.message : 'Reschedule failed. Pick another slot inside opening hours.');
    } finally { setRescheduleBusy(false); }
  }
  async function submitCreate() {
    const when = new Date(form.when);
    if (!form.service.trim()) { validationToast('Choose or type the service.', 'booking-service'); return; }
    if (!form.when || Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
      validationToast('Choose a future date and time inside opening hours.', 'booking-when'); return;
    }
    if (!form.contactId && form.phone.replace(/\D/g, '').length < 10) {
      validationToast('Pick an existing contact, or enter the customer mobile number.', 'booking-phone'); return;
    }
    if (!form.contactId && !form.consent) {
      toast.error('Tick consent — only add customers who agreed to WhatsApp messages.', { title: 'Please check' }); return;
    }
    setCreateBusy(true); setCreateError('');
    try {
      let contactId = form.contactId;
      if (!contactId) {
        const c = await api<Contact>('/contacts', { method: 'POST', body: {
          projectId, waId: form.phone.replace(/\D/g, ''),
          name: form.name.trim() || undefined, optInSource: 'manual-booking',
        } });
        contactId = c.id;
      }
      await api('/bookings', { method: 'POST', body: {
        projectId, contactId, customerName: form.name.trim() || undefined,
        serviceName: form.service.trim(), appointmentAt: when.toISOString(),
      } });
      setMsg('Booking created. Reminder/review jobs follow your Settings toggles and template approval (see readiness note above).');
      setCreating(false);
      setForm({ contactId: '', name: '', phone: '', consent: false, service: '', when: '' });
      await load();
    } catch (e) { setCreateError(e instanceof Error ? e.message : 'Could not create booking'); }
    finally { setCreateBusy(false); }
  }
  const phoneOf = (b: Booking) => contacts.find((c) => c.id === b.contactId)?.waId;
  const needle = search.trim().toLowerCase();
  const visible = rows.filter((b) => !needle
    || b.customerName.toLowerCase().includes(needle)
    || (b.serviceName || b.treatment).toLowerCase().includes(needle)
    || (phoneOf(b) || '').includes(needle.replace(/\D/g, '') || needle));
  const pg = usePagination(visible.length, 10, `${projectId}|${filter}|${search}`);
  const paged = visible.slice(pg.start, pg.end);
  const today = istToday(); const tomorrow = istAddDays(today, 1);
  const groups: Array<[string, Booking[]]> = filter === 'confirmed'
    ? [['Today (IST)', paged.filter((b) => istDateKey(b.appointmentAt) === today)],
       ['Tomorrow (IST)', paged.filter((b) => istDateKey(b.appointmentAt) === tomorrow)],
       ['Upcoming', paged.filter((b) => istDateKey(b.appointmentAt) > tomorrow)
         .sort((a, b) => a.appointmentAt.localeCompare(b.appointmentAt))],
       ['Past — still marked confirmed', paged.filter((b) => istDateKey(b.appointmentAt) < today)
         .sort((a, b) => b.appointmentAt.localeCompare(a.appointmentAt))]]
    : [['', [...paged].sort((a, b) => b.appointmentAt.localeCompare(a.appointmentAt))]];
  // Reminder readiness: a silent no-send is the failure mode to surface.
  const reminderTpl = templates.find((t) => t.purpose === 'reminder' || t.name === 'appointment_reminder');
  const reviewTpl = templates.find((t) => t.purpose === 'review' || t.name === 'review_request');
  const readiness: string[] = [];
  if (settings && !settings.remindersEnabled) readiness.push('Reminders are OFF in Settings — customers will not get the 2-hour reminder.');
  if (settings?.remindersEnabled && reminderTpl && reminderTpl.status !== 'approved')
    readiness.push(`Reminder template “${reminderTpl.name}” is ${humanStatus(reminderTpl.status)}, not Meta-approved — reminders will silently not send until approved.`);
  if (settings?.remindersEnabled && !reminderTpl)
    readiness.push('No reminder template found — provision the template pack in Templates and get it Meta-approved, else reminders will not send.');
  if (settings?.reviewEnabled && reviewTpl && reviewTpl.status !== 'approved')
    readiness.push(`Review template “${reviewTpl.name}” is ${humanStatus(reviewTpl.status)}, not Meta-approved — review requests will not send until approved.`);
  if (wallet && wallet.balancePaise <= 0)
    readiness.push('Wallet balance is ₹0 — reminder/review template messages cannot send until you top up in Billing.');
  if (settings && !settings.planAllowsBooking)
    readiness.push(`Package “${settings.package}” is reply-only — booking/reminders need Growth.`);
  if (settings?.bookingNeedsEnable)
    readiness.push('Your package includes booking, but Booking is OFF in Settings — turn it on there so customers can book.');
  const bookingRow = (b: Booking) => <tr key={b.id}>
    <td data-label="When" className="cell-nowrap"><strong>{fmtIst(b.appointmentAt)}</strong><small className="cell-sub">IST</small></td>
    <td data-label="Customer"><span className="cell-main"><Avatar name={b.customerName} size="sm" />
      <span><strong>{b.customerName}</strong>{phoneOf(b) && <small className="cell-sub">+{phoneOf(b)}</small>}</span></span></td>
    <td data-label="Service">{b.serviceName || b.treatment}</td>
    <td data-label="Status"><Pill tone={statusTone(b.status)}>{humanStatus(b.status)}</Pill></td>
    <td data-label="Actions">{b.status === 'confirmed'
      ? <span className="table-actions">
          <IconBtn icon="calendar" label={`Reschedule ${b.customerName || 'booking'}`} onClick={() => openReschedule(b)} />
          <IconBtn icon="check" label={`Mark ${b.customerName || 'booking'} complete`} onClick={() => setCompleting(b)} />
          <IconBtn icon="x" tone="danger" label={`Cancel booking for ${b.customerName || 'customer'}`} onClick={() => setCancelling(b)} />
        </span>
      : <span className="muted">—</span>}</td>
  </tr>;
  return (<><PageHead route="bookings" projectName={projectName} actions={
      <IconBtn icon="plus" tone="primary" label="Add booking" onClick={() => { setCreating(true); setCreateError(''); }} />} />
    <ErrorBanner message={error} onRetry={() => void load()} />
    {readiness.length > 0
      ? <div className="panel readiness"><strong>⚠ Reminder readiness — {readiness.length} issue{readiness.length === 1 ? '' : 's'}</strong>
          <ul>{readiness.map((r, i) => <li key={i}>{r}</li>)}</ul></div>
      : settings && <p className="muted">✓ Reminder readiness: reminders on, template approved{wallet ? `, wallet ${rs(wallet.balancePaise)}` : ''}.</p>}
    <div className="booking-toolbar">
      <div className="segmented booking-filter" role="group" aria-label="Booking status filter">
        {(['confirmed', 'cancelled', 'completed', 'all'] as const).map((f) => (
          <button key={f} type="button" aria-pressed={filter === f}
            className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>{humanStatus(f)}</button>
        ))}
      </div>
      <div className="field toolbar-search booking-search"><label htmlFor="bookings-search">Search bookings</label>
      <input id="bookings-search" type="search" placeholder="Customer, service or phone…"
        value={search} onChange={(e) => setSearch(e.target.value)} /></div>
      <span className="muted toolbar-count">{visible.length} booking{visible.length === 1 ? '' : 's'}</span>
      <span className="booking-toolbar-actions">
        <IconBtn icon="refresh" label="Refresh bookings" onClick={() => void load()} />
      </span>
    </div>
    {loading && rows.length === 0 && <SkeletonRows />}
    {groups.map(([label, list]) => list.length > 0 && (
      <div key={label || 'all'}>
        {label && <h3>{label} ({list.length})</h3>}
        <DataTable caption={label || 'Bookings'} columns={['When', 'Customer', 'Service', 'Status', 'Actions']}>
          {list.map(bookingRow)}
        </DataTable>
      </div>
    ))}
    <Pagination total={visible.length} {...pg} sizes={[5, 10, 20]} label="bookings" />
    {!loading && visible.length === 0 && (
      <EmptyState title={search ? 'No bookings match your search' : `No ${filter} bookings for this project`}
        action={search ? <button className="ghost mini" onClick={() => setSearch('')}>Clear search</button>
          : <IconBtn icon="plus" tone="primary" label="Add booking" onClick={() => { setCreating(true); setCreateError(''); }} />}>
        {filter === 'confirmed' && !search
          ? 'When a customer books on WhatsApp, the appointment appears here — or add a phone/walk-in booking yourself. Check booking is enabled in Settings and your opening hours are set.'
          : 'Bookings in this state will appear here.'}
      </EmptyState>)}
    {creating && (
      <Modal guardUnsaved size="lg" icon={Calendar} title="Add booking (phone / walk-in)" busy={createBusy}
        description="For customers who called or walked in. The slot is checked against opening hours and existing bookings."
        onClose={() => setCreating(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void submitCreate(); }}>
          <label htmlFor="booking-contact">Existing contact</label>
          <select id="booking-contact" value={form.contactId} disabled={createBusy}
            onChange={(e) => setForm({ ...form, contactId: e.target.value })}>
            <option value="">New customer (enter below)…</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.name || 'No name'} · +{c.waId}</option>)}
          </select>
          {!form.contactId && <>
            <label htmlFor="booking-name">Customer name</label>
            <input id="booking-name" value={form.name} disabled={createBusy} autoComplete="name"
              onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <label htmlFor="booking-phone">Mobile number</label>
            <input id="booking-phone" value={form.phone} disabled={createBusy} inputMode="tel" autoComplete="tel"
              placeholder="9876543211" onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <label><input type="checkbox" checked={form.consent} disabled={createBusy}
              onChange={(e) => setForm({ ...form, consent: e.target.checked })} />
              {' '}They agreed to WhatsApp messages from us</label>
          </>}
          <label htmlFor="booking-service">Service</label>
          {settings?.services.length
            ? <select id="booking-service" value={form.service} disabled={createBusy}
                onChange={(e) => setForm({ ...form, service: e.target.value })}>
                <option value="">Choose service…</option>
                {settings.services.map((s) => <option key={s.name} value={s.name}>
                  {s.name} — ₹{(s.pricePaise / 100).toLocaleString('en-IN')}</option>)}
              </select>
            : <input id="booking-service" value={form.service} disabled={createBusy}
                placeholder="Service name (add services in Settings)"
                onChange={(e) => setForm({ ...form, service: e.target.value })} />}
          <label htmlFor="booking-when">Date and time</label>
          <input id="booking-when" type="datetime-local" value={form.when} disabled={createBusy}
            onChange={(e) => setForm({ ...form, when: e.target.value })} />
          <FieldError id="booking-create-error" message={createError} />
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={createBusy} onClick={() => setCreating(false)}>Cancel</button>
            <button type="submit" disabled={createBusy}>{createBusy ? 'Creating…' : 'Create booking'}</button>
          </div>
        </form>
      </Modal>
    )}
    {cancelling && (
      <Modal variant="danger" size="sm" title="Cancel this booking?" busy={cancelBusy}
        description={`${cancelling.customerName} · ${cancelling.serviceName || cancelling.treatment} · ${fmtIst(cancelling.appointmentAt)} IST. The slot frees up for other customers. The customer is NOT notified automatically — message them from Inbox. This cannot be undone.`}
        onClose={() => setCancelling(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={cancelBusy}
            onClick={() => setCancelling(null)}>Keep booking</button>
          <button type="button" disabled={cancelBusy} onClick={async () => {
            setCancelBusy(true);
            try { if (await act(cancelling.id, 'cancel')) setCancelling(null); }
            finally { setCancelBusy(false); }
          }}>{cancelBusy ? 'Cancelling…' : 'Yes, cancel booking'}</button>
        </div>
      </Modal>
    )}
    {completing && (
      <Modal icon={CircleCheck} size="sm" title="Mark booking complete?"
        description={`${completing.customerName} · ${completing.serviceName || completing.treatment} · ${fmtIst(completing.appointmentAt)} IST. This closes the appointment and stops its reminders.`}
        busy={completeBusy} onClose={() => setCompleting(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={completeBusy}
            onClick={() => setCompleting(null)}>Cancel</button>
          <button type="button" disabled={completeBusy} onClick={async () => {
            setCompleteBusy(true);
            try { if (await act(completing.id, 'complete')) setCompleting(null); }
            finally { setCompleteBusy(false); }
          }}>{completeBusy ? 'Saving…' : 'Mark complete'}</button>
        </div>
      </Modal>)}
    {rescheduling && (
      <Modal guardUnsaved size="sm" icon={Calendar} title="Reschedule booking" busy={rescheduleBusy}
        description={`${rescheduling.customerName} · ${rescheduling.serviceName || rescheduling.treatment} · currently ${fmtIst(rescheduling.appointmentAt)} IST. Pick a new slot inside opening hours. The customer is NOT notified automatically — message them from Inbox.`}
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
            <button type="submit" disabled={rescheduleBusy} aria-disabled={!newWhen}>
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
  // Plain state (U2): the msg-toast hook + ErrorBanner double-toasted load errors.
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [packOpen, setPackOpen] = useState(false);
  const [packBusy, setPackBusy] = useState(false);
  useEffect(() => {
    api<ProjectSettings>(`/projects/${projectId}/settings`).then((st) => {
      setForm(st);
      setServicesText(st.services.map((x) => `${x.name} | ${x.pricePaise / 100}${x.durationMinutes ? ` | ${x.durationMinutes}` : ''}`).join('\n'));
    }).catch((e) => setMsg(e.message));
  }, [projectId]);
  if (!form) return msg
    ? <ErrorBanner message={msg} />
    : <div className="panel" role="status" aria-label="Loading business settings"><div className="skeleton"><span>&nbsp;</span></div></div>;
  const set = (patch: Partial<ProjectSettings>) => setForm({ ...form, ...patch });
  // Wave5 validation: catch malformed "Name | Price" lines before save
  // instead of silently storing ₹0 / NaN prices the flow would quote.
  const servicesError = (() => {
    const lines = servicesText.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 30) return 'Maximum 30 services — remove a few lines.';
    for (let i = 0; i < lines.length; i++) {
      const [name, price, duration] = lines[i].split('|').map((x) => x?.trim());
      if (!name) return `Line ${i + 1}: service name is missing (use "Name | Price ₹").`;
      if (price === undefined || price === '') return `Line ${i + 1} (${name}): add a price after "|" — use 0 for a free service.`;
      if (!(Number(price) >= 0)) return `Line ${i + 1} (${name}): price "${price}" is not a valid ₹ amount.`;
      if (duration !== undefined && duration !== ''
        && !(Number.isInteger(Number(duration)) && Number(duration) >= 5 && Number(duration) <= 480))
        return `Line ${i + 1} (${name}): duration "${duration}" must be whole minutes between 5 and 480 (or leave it out).`;
    }
    return '';
  })();
  const reviewLinkInvalid = !!form.reviewLink && !/^https:\/\//.test(form.reviewLink);
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const current = form;
  async function save() {
    if (saving) return;
    if (!current.businessName.trim()) { validationToast('Enter your business name — customers see it in the greeting.', 'settings-business'); return; }
    if (servicesError) { validationToast(servicesError, 'settings-services'); return; }
    if (reviewLinkInvalid) { validationToast('Google review link must start with https:// — or leave it blank.', 'settings-review'); return; }
    for (const h of current.hours) {
      if (h.closed) continue;
      if (!/^\d{2}:\d{2}$/.test(h.open) || !/^\d{2}:\d{2}$/.test(h.close) || h.open >= h.close) {
        validationToast(`${dayNames[h.day]}: closing time must be after opening time (or mark the day closed).`, `settings-open-${h.day}`);
        return;
      }
    }
    if (!current.hours.some((h) => !h.closed)) {
      toast.error('Every day is marked closed — open at least one day, or customers can never book.', { title: 'Please check' });
      return;
    }
    if (!(current.slotDurationMinutes >= 5 && current.slotDurationMinutes <= 480)) { validationToast('Slot minutes must be between 5 and 480.', 'settings-slot-mins'); return; }
    if (!(current.slotCapacity >= 1 && current.slotCapacity <= 100)) { validationToast('Capacity must be between 1 and 100 per slot.', 'settings-capacity'); return; }
    setSaving(true);
    try {
      const services = servicesText.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const [name, price, duration] = line.split('|').map((x) => x.trim());
        // Preserve durationMinutes: explicit third field wins, else carry
        // the existing service's duration (matched by name) — never drop it.
        const existing = current.services.find(
          (x) => x.name.trim().toLowerCase() === name.toLowerCase());
        const durationMinutes = duration ? Number(duration) : existing?.durationMinutes;
        return { name, pricePaise: Math.round(Number(price || 0) * 100),
          ...(durationMinutes ? { durationMinutes } : {}) };
      });
      const saved = await api<ProjectSettings>(`/projects/${projectId}/settings`, {
        method: 'PATCH',
        body: { ...form, services },
      });
      setForm(saved);
      setServicesText(saved.services.map((x) => `${x.name} | ${x.pricePaise / 100}${x.durationMinutes ? ` | ${x.durationMinutes}` : ''}`).join('\n'));
      setEditOpen(false);
      toast.success('Business settings saved. The WhatsApp flow uses these immediately.');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Save failed'); }
    finally { setSaving(false); }
  }
  async function provisionPack() {
    setPackBusy(true);
    try {
      const r = await api<{ created: string[]; note: string }>(
        `/projects/${projectId}/template-pack/provision`, { method: 'POST', body: {} });
      toast.success(r.created.length
        ? `Template pack created (pending): ${r.created.join(', ')}. ${r.note}`
        : `Template pack already exists. ${r.note}`);
      setPackOpen(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Provision failed'); }
    finally { setPackBusy(false); }
  }
  return (<><div className="panel settings-panel">
    <div className="settings-head"><strong>Business settings — WhatsApp flow</strong>
    <span className="muted">Package: {form.package}
      {form.planAllowsBooking ? ' (booking/reminders included)' : ' (reply only — booking/reminders need Growth)'}</span></div>
    <div className="facts-grid">
      <div className="fact"><span>Business</span><strong>{form.businessName || '—'}</strong></div>
      <div className="fact"><span>Chat language</span><strong>{humanStatus(form.language)}</strong></div>
      <div className="fact"><span>Services</span><strong>{form.services.length}</strong></div>
      <div className="fact"><span>Booking</span><strong>{form.planAllowsBooking ? (form.bookingEnabled ? 'On' : 'Off') : 'Not in package'}</strong></div>
      <div className="fact"><span>Reminders / review</span><strong>{form.remindersEnabled ? 'On' : 'Off'} / {form.reviewEnabled ? 'On' : 'Off'}</strong></div>
      <div className="fact"><span>Location</span><strong>{form.location || '—'}</strong></div>
    </div>
    {form.bookingNeedsEnable && !form.bookingEnabled && (
      <p className="error persistent-notice" role="alert">Your {form.package} package includes booking, reminders and reviews,
        but Booking is currently OFF — open Edit settings, tick Booking and Save so customers can book.</p>)}
    {isAdmin
      ? <div className="actions">
          <button type="button" className="btn-with-icon" onClick={() => setEditOpen(true)}>
            <Icon d={Pencil} size={14} />Edit business settings</button>
          <button type="button" className="ghost" onClick={() => setPackOpen(true)}>Add ready-made templates</button>
        </div>
      : <p className="muted">Only the workspace owner/admin can change these settings.</p>}
  </div>
  {packOpen && (
    <Modal icon={FileText} size="sm" title="Add ready-made templates?"
      description="Creates the standard pack (booking confirmation, reminder, review request, offer) as pending templates. Each still needs Meta approval before sending. Existing templates are not duplicated."
      busy={packBusy} onClose={() => setPackOpen(false)}>
      <div className="modal-actions">
        <button type="button" className="ghost" disabled={packBusy} onClick={() => setPackOpen(false)}>Cancel</button>
        <button type="button" disabled={packBusy} onClick={() => void provisionPack()}>
          {packBusy ? 'Adding…' : 'Add template pack'}</button>
      </div>
    </Modal>)}
  {editOpen && (
    <Modal guardUnsaved icon={Settings} size="lg" title="Edit business settings"
      description="These drive the WhatsApp flow immediately after saving — greeting, services, hours and booking options."
      busy={saving} onClose={() => setEditOpen(false)}>
    <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <div className="form-grid settings-form">
      <div className="field field-6"><label htmlFor="settings-business">Business name</label>
      <input id="settings-business" autoComplete="organization" placeholder="e.g. Sri Dental Care" value={form.businessName} disabled={!isAdmin}
        onChange={(e) => set({ businessName: e.target.value })} /></div>
      <div className="field field-3"><label htmlFor="settings-language">Chat language</label>
      <select id="settings-language" value={form.language} disabled={!isAdmin} onChange={(e) => set({ language: e.target.value as ProjectSettings['language'] })}>
        <option value="tanglish">Tanglish</option><option value="en">English</option><option value="ta">Tamil</option>
      </select></div>
      <div className="field field-3"><label htmlFor="settings-timezone">Timezone</label>
      <select id="settings-timezone" value={form.timezone} disabled={!isAdmin}
        onChange={(e) => set({ timezone: e.target.value })}>
        {['Asia/Kolkata','Asia/Colombo','Asia/Dubai','Asia/Singapore','UTC'].map((tz) =>
          <option key={tz} value={tz}>{tz}</option>)}
        {form.timezone && !['Asia/Kolkata','Asia/Colombo','Asia/Dubai','Asia/Singapore','UTC'].includes(form.timezone)
          && <option value={form.timezone}>{form.timezone}</option>}
      </select></div>
      <div className="field field-4"><label htmlFor="settings-keyword">Human-help keyword</label>
      <input id="settings-keyword" placeholder="e.g. human" value={form.humanHelpKeyword} disabled={!isAdmin}
        onChange={(e) => set({ humanHelpKeyword: e.target.value })} /></div>
      <div className="field field-8"><label htmlFor="settings-location">Location / address</label>
      <input id="settings-location" placeholder="Street, area, city" value={form.location} disabled={!isAdmin}
        onChange={(e) => set({ location: e.target.value })} /></div>
      <div className="field field-6"><label htmlFor="settings-greeting">Greeting (blank = auto welcome with business name)</label>
      <textarea id="settings-greeting" placeholder="Vanakkam! Eppadi help pannanum?" rows={2}
        value={form.greeting} disabled={!isAdmin} onChange={(e) => set({ greeting: e.target.value })} /></div>
      <div className="field field-6"><label htmlFor="settings-services">Services &amp; prices (one per line: Name | Price ₹ | minutes optional)</label>
      <textarea id="settings-services" placeholder={'Haircut | 300\nBeard Trim | 150'} rows={5}
        aria-invalid={!!servicesError}
        value={servicesText} disabled={!isAdmin} onChange={(e) => setServicesText(e.target.value)} /></div>
      <div className="field field-6"><label htmlFor="settings-timings">Timings text (blank = auto from hours)</label>
      <input id="settings-timings" placeholder="Open Mon–Sat 10 AM–8 PM" value={form.timingsText} disabled={!isAdmin}
        onChange={(e) => set({ timingsText: e.target.value })} /></div>
      <div className="field field-6"><label htmlFor="settings-review">Google review link</label>
      <input id="settings-review" placeholder="https://…" value={form.reviewLink || ''} disabled={!isAdmin} aria-invalid={reviewLinkInvalid}
        onChange={(e) => set({ reviewLink: e.target.value || null })} /></div>
    </div>
    <div className="settings-subhead"><strong>Opening hours</strong><span className="muted">Customers see these timings in the WhatsApp flow.</span></div>
    <div className="hours-grid">
      {form.hours.map((h) => (
        <div className="row hours-row" key={h.day}><span>{dayNames[h.day]}</span>
          <label><input type="checkbox" checked={!h.closed} disabled={!isAdmin}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, closed: !e.target.checked } : x) })} /> open</label>
          <label className="time-field"><span>Opens</span>
          <input type="time" id={`settings-open-${h.day}`} aria-label={`${dayNames[h.day]} opening time`} value={h.open} disabled={!isAdmin || h.closed}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, open: e.target.value } : x) })} /></label>
          <label className="time-field"><span>Closes</span>
          <input type="time" id={`settings-close-${h.day}`} aria-label={`${dayNames[h.day]} closing time`} value={h.close} disabled={!isAdmin || h.closed}
            onChange={(e) => set({ hours: form.hours.map((x) => x.day === h.day ? { ...x, close: e.target.value } : x) })} /></label>
        </div>
      ))}
    </div>
    {form.bookingNeedsEnable && !form.bookingEnabled && (
      <p className="error persistent-notice" role="alert">Your {form.package} package includes booking, reminders and reviews,
        but Booking is currently OFF — tick Booking below and Save so customers can book.</p>)}
    <div className="settings-subhead"><strong>Booking options</strong></div>
    <div className="composer settings-toggles">
      <label><input type="checkbox" checked={form.bookingEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ bookingEnabled: e.target.checked })} /> Booking</label>
      <label><input type="checkbox" checked={form.remindersEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ remindersEnabled: e.target.checked })} /> Reminders</label>
      <label><input type="checkbox" checked={form.reviewEnabled}
        disabled={!isAdmin || !form.planAllowsBooking}
        onChange={(e) => set({ reviewEnabled: e.target.checked })} /> Review request</label>
      <label>Slot mins <input id="settings-slot-mins" type="number" min={5} max={480} value={form.slotDurationMinutes} disabled={!isAdmin}
        onChange={(e) => set({ slotDurationMinutes: Number(e.target.value) })} /></label>
      <label>Capacity <input id="settings-capacity" type="number" min={1} max={100} value={form.slotCapacity} disabled={!isAdmin}
        onChange={(e) => set({ slotCapacity: Number(e.target.value) })} /></label>
    </div>
    <div className="modal-actions">
      <button type="button" className="ghost" disabled={saving} onClick={() => setEditOpen(false)}>Cancel</button>
      <button type="submit" disabled={saving || !isAdmin}>{saving ? 'Saving…' : 'Save business settings'}</button>
    </div>
    </form>
    </Modal>)}
  </>);
}


function TeamPanel({ isAdmin }: { isAdmin: boolean }) {
  const [users, setUsers] = useState<User[]>([]);
  const [invites, setInvites] = useState<UserInvite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'agent'>('agent');
  const [, setMsg] = useMsgToast();
  const [lastToken, setLastToken] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<UserInvite | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  async function load() {
    try {
      setUsers(await api<User[]>('/users'));
      if (isAdmin) setInvites(await api<UserInvite[]>('/users/invites'));
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Team load failed'); }
  }
  useEffect(() => { void load(); }, [isAdmin]); // eslint-disable-line
  async function invite() {
    if (inviteBusy) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      validationToast('Enter a valid teammate email address.', 'team-email'); return;
    }
    setInviteBusy(true);
    try {
      const r = await api<{ invite: UserInvite; inviteToken: string; note: string }>(
        '/users/invites', { method: 'POST', body: { email, role } });
      setLastToken(r.inviteToken);
      setInviteOpen(false);
      setMsg(r.note || `Invite created for ${r.invite.email}. Copy the invite link below — shown once, expires in 7 days.`);
      setEmail('');
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Invite failed'); }
    finally { setInviteBusy(false); }
  }
  async function revoke(id: string) {
    setRevokeBusy(true);
    try {
      await api(`/users/invites/${id}/revoke`, { method: 'POST', body: {} });
      setMsg('Invite revoked.');
      setRevokeTarget(null);
      await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Revoke failed'); }
    finally { setRevokeBusy(false); }
  }
  return (<div className="panel settings-panel">
    <div className="settings-head"><strong>Team</strong>
    <span className="muted">Invite staff as admin or agent. Agents work inbox/bookings; campaigns, exports and billing stay owner/admin.</span></div>
    {users.map((u) => (
      <div className="row team-row" key={u.id}><span>{u.email}</span><span>{humanStatus(u.role)}</span></div>
    ))}
    {isAdmin && <div className="team-actions">
      <IconBtn icon="plus" tone="primary" label="Invite teammate" onClick={() => setInviteOpen(true)} />
    </div>}
    {isAdmin && inviteOpen && (
      <Modal guardUnsaved icon={Users} title="Invite teammate" busy={inviteBusy}
        description="Agents work inbox/bookings; campaigns, exports and billing stay owner/admin. The invite link is shown once and expires in 7 days."
        onClose={() => setInviteOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void invite(); }}>
          <div className="form-grid team-invite">
      <div className="field field-6"><label htmlFor="team-email">Teammate email</label>
      <input id="team-email" placeholder="staff@business.in" type="email"
        value={email} onChange={(e) => setEmail(e.target.value)} /></div>
      <div className="field field-3"><label htmlFor="team-role">Teammate role</label>
      <select id="team-role" value={role}
        onChange={(e) => setRole(e.target.value as 'admin' | 'agent')}>
        <option value="agent">Agent</option>
        <option value="admin">Admin</option>
      </select></div>
              </div>
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={inviteBusy}
              onClick={() => setInviteOpen(false)}>Cancel</button>
            <button type="submit" disabled={inviteBusy} aria-disabled={!email.trim()}>
              {inviteBusy ? 'Inviting…' : 'Invite teammate'}</button>
          </div>
        </form>
      </Modal>)}
    {lastToken && <div className="muted"><p>Invite link (copy now, shown once):</p>
      <code>{`${window.location.origin}/#invite?token=${lastToken}`}</code>
      <div className="chip-row"><button type="button" className="ghost" onClick={() => {
        void navigator.clipboard?.writeText(`${window.location.origin}/#invite?token=${lastToken}`)
          .then(() => toast.success('Invite link copied.')).catch(() => toast.error('Could not copy — select the link and copy manually.'));
      }}>Copy invite link</button></div>
      <p>Teammate opens the link, uses the invited email, and sets a password.</p>
      <button type="button" className="ghost mini" onClick={() => setLastToken('')}>Done — hide invite link</button></div>}
    {revokeTarget && (
      <Modal variant="danger" size="sm" title={`Revoke invite — ${revokeTarget.email}?`}
        description="Their invite link stops working immediately. You can invite them again anytime."
        busy={revokeBusy} onClose={() => setRevokeTarget(null)}>
        <div className="modal-actions">
          <button type="button" className="ghost" disabled={revokeBusy} onClick={() => setRevokeTarget(null)}>Keep invite</button>
          <button type="button" disabled={revokeBusy} onClick={() => void revoke(revokeTarget.id)}>
            {revokeBusy ? 'Revoking…' : 'Revoke invite'}</button>
        </div>
      </Modal>)}
    {invites.map((i) => (
      <div className="row team-row invite-row" key={i.id}>
        <span>{i.email}</span><span>{humanStatus(i.role)}</span><span>{humanStatus(i.status)}</span>
        <span className="muted">expires {fmtDate(i.expiresAt)}</span>
        {isAdmin && i.status === 'pending' && (
          <span className="actions"><IconBtn icon="ban" tone="danger" label={`Revoke invite for ${i.email}`} onClick={() => setRevokeTarget(i)} /></span>
        )}
      </div>
    ))}
  </div>);
}

function SettingsPage({ project, isAdmin, go }: { project: Project | null; isAdmin: boolean; go: (r: Route) => void }) {
  const { data } = useData<{ user: { email: string; role: string }; tenant: { name: string; plan: string } }>('/me');
  // Onboarding status/completeness + connect are owner/admin only (403 agents).
  const { data: onboarding } = useData<OnboardingStatus>(
    isAdmin && project ? `/projects/${project.id}/onboarding/status` : null, [project?.id, isAdmin]);
  const { data: signup, error: signupError, reload: reloadSignup } =
    useData<SignupConfig>('/onboarding/config');
  const [state, dispatch] = useReducer(signupReducer, initialSignupState);
  const [pin, setPin] = useState('');
  const [connectOpen, setConnectOpen] = useState(false);
  const exchanging = useRef(false);

  // Meta sends WA_EMBEDDED_SIGNUP sessionInfo via postMessage during FB.login.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(String(ev.origin))) return;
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
        setPin(''); // PIN is one-time registration input — never keep it around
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
    if (pinInvalid) {
      validationToast('Enter exactly 6 digits for the number-registration PIN. Meta requires this PIN to register the number; we pass it to Meta and never store it.', 'connect-pin');
      return;
    }
    if (!signup?.configured || !signup.appId || !signup.configId) {
      dispatch({ type: 'failed', message: 'WhatsApp connection is not switched on yet — ask Akspira support to enable it.' });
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

  const [settingsTab, setSettingsTab] = useState<'business' | 'connection' | 'team'>('business');
  const busy = ['loading_sdk', 'awaiting_login', 'exchanging', 'polling'].includes(state.phase);
  const pinInvalid = pin.length > 0 && pin.length !== 6;
  return (<><PageHead route="settings" projectName={project?.name || null} />
    {/* Connection failures are visible toasts with a retry, never silent
        state. Toast-only: no duplicate inline error box. */}
    <ErrorBanner message={signupError} onRetry={reloadSignup} />
    <ErrorBanner message={state.phase === 'error' ? (state.error || 'WhatsApp connection failed. Please try again.') : ''}
      onRetry={() => void connect()} />
    <div className="tabs" role="tablist" aria-label="Settings sections" onKeyDown={tabListKeys}>
      {([['business', 'Business'], ['connection', 'WhatsApp connection'], ['team', 'Team']] as const).map(([v, label]) => (
        <button key={v} id={`settings-tab-${v}`} type="button" role="tab" aria-selected={settingsTab === v}
          aria-controls={`settings-panel-${v}`} tabIndex={settingsTab === v ? 0 : -1}
          className={settingsTab === v ? 'active' : ''} onClick={() => setSettingsTab(v)}>{label}</button>))}
    </div>
    {settingsTab === 'business' && <section id="settings-panel-business" role="tabpanel" aria-labelledby="settings-tab-business">
    <p className="muted settings-identity">{data?.tenant.name || '…'} · {data ? humanStatus(data.tenant.plan) : '…'} package ·
      signed in as {data ? `${data.user.email} (${humanStatus(data.user.role)})` : '…'}</p>
    {isAdmin && project && !project.metaConnected && (
      <div className="panel next-step">
        <strong>Next step: connect your WhatsApp number</strong>
        <p className="muted">{onboarding?.nextStep || 'Link your business number through Meta. Until then the app is in demo mode and no real customer messages go out.'}</p>
        <button type="button" onClick={() => setSettingsTab('connection')}>Connect WhatsApp</button>
      </div>
    )}
    {data?.user.role === 'owner' && project && <DemoSeedPanel compact project={project} />}
    {project && <BusinessSettingsForm projectId={project.id} isAdmin={isAdmin} />}
    </section>}
    {settingsTab === 'connection' && <section id="settings-panel-connection" role="tabpanel" aria-labelledby="settings-tab-connection">
    {isAdmin && <h3>WhatsApp connection — {project?.name || 'no project selected'}</h3>}
    {!isAdmin && <p className="muted">WhatsApp connection, team invites and billing are managed by your workspace owner/admin.</p>}
    {isAdmin && <div className="facts-grid">
      <div className="fact"><span>Connection status</span><strong>{humanStatus(state.phase === 'complete' ? 'complete' : onboarding?.onboardingStatus || project?.onboardingStatus || 'not_started')}</strong></div>
      <div className="fact"><span>Number</span><strong>{onboarding?.displayPhone || project?.displayPhone || '—'}</strong></div>
      <div className="fact"><span>Quality / limit</span><strong>{onboarding?.quality || project?.quality} / {onboarding?.messagingLimit ?? project?.messagingLimit} per day</strong></div>
      <div className="fact"><span>Meta connected</span><strong>{(onboarding?.metaConnected ?? project?.metaConnected) ? 'Yes' : 'No (demo mode)'}</strong></div>
      <div className="fact"><span>Catalogue ID</span><strong>{project?.catalogId || '—'}</strong></div>
    </div>}
    {isAdmin && <div className="panel settings-panel">
      <div className="settings-head"><strong>Connect WhatsApp</strong>
      <p className="muted">Opens Meta's secure connect window. You keep ownership of your number and data.
        Set a 6-digit PIN for number registration (never stored by Akspira).</p></div>
      <div className="actions">
        <button type="button" aria-disabled={!!signup && !signup.configured} onClick={() => {
          if (signup && !signup.configured) {
            toast.error('WhatsApp connection is not switched on yet — ask Akspira support to enable it before connecting a live number.', { title: 'Please check' });
            return;
          }
          setConnectOpen(true);
        }}>
          {state.phase === 'error' || state.phase === 'cancelled' ? 'Try connecting again' : 'Connect WhatsApp'}
        </button>
        {(state.phase === 'error' || state.phase === 'cancelled') &&
          <button type="button" className="ghost" onClick={() => dispatch({ type: 'reset' })}>Reset</button>}
      </div>
      {signup && !signup.configured && <p className="muted">WhatsApp connection is not switched on yet — ask Akspira to enable it before connecting a live number.</p>}
      {state.phase === 'complete' && <p className="muted">Connected. Send a test template message.</p>}
    </div>}
    {connectOpen && (
      <Modal guardUnsaved icon={MessageSquare} size="sm" title="Connect WhatsApp number"
        description="Meta's secure window opens next — sign in with your own Facebook account and pick your business number. Akspira never sees your password or OTP. The 6-digit PIN registers the number and is never stored."
        busy={busy} onClose={() => setConnectOpen(false)}>
        <form className="modal-form" noValidate onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <label htmlFor="connect-pin">6-digit PIN for number registration</label>
          <input id="connect-pin" type="password" placeholder="6 digits" inputMode="numeric"
            autoComplete="off" pattern="[0-9]*" maxLength={6} value={pin}
            aria-invalid={pinInvalid} disabled={busy}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
          {signup && !signup.configured && <p className="muted">WhatsApp connection is not switched on yet — ask Akspira to enable it before connecting a live number.</p>}
          <div className="modal-actions">
            <button type="button" className="ghost" disabled={busy} onClick={() => setConnectOpen(false)}>Cancel</button>
            <button type="submit" disabled={busy}>
              {busy ? `Connecting… (${humanStatus(state.phase)})` : 'Open Meta connect window'}</button>
          </div>
        </form>
      </Modal>)}
    {isAdmin && <p className="muted">{onboarding?.nextStep || 'Connect your WhatsApp number to start sending.'}
      {signup && !signup.configured ? ' WhatsApp connection is not switched on yet — ask Akspira support to enable it.' : ''}</p>}
    {isAdmin && onboarding?.completeness && (
      <div className="panel checklist">
        <strong>Setup checklist — {onboarding.completeness.requiredDone} of {onboarding.completeness.requiredTotal} required done
          {' '}({onboarding.completeness.percentComplete}%)</strong>
        <span className="muted"> {onboarding.completeness.readyToSend
          ? 'Ready to send ✓' : `Next: ${onboarding.completeness.nextStep}`}</span>
        <div className="progress" role="progressbar"
          aria-valuenow={onboarding.completeness.requiredDone} aria-valuemin={0}
          aria-valuemax={onboarding.completeness.requiredTotal} aria-label="Setup completeness">
          <span style={{ width: `${onboarding.completeness.percentComplete}%` }} /></div>
        <ol>
          {onboarding.completeness.steps.filter((step) => !step.done).map((step) => (
            <li key={step.key} className={step.done ? 'done' : ''}>
              <span className="check" aria-hidden="true">{step.done ? '✓' : '○'}</span>
              <span className="step-text"><strong>{step.label}
                {!step.required && <span className="muted"> (optional)</span>}</strong>
                <span className="muted">{step.done ? step.detail : (step.nextAction || step.detail)}</span></span>
            </li>
          ))}
        </ol>
        {onboarding.completeness.steps.every((step) => step.done)
          ? <p className="muted">✓ All setup steps done.</p>
          : <p className="muted">✓ {onboarding.completeness.steps.filter((step) => step.done).length} steps already done — only pending steps shown above.</p>}
        <div className="actions">
          <button className="ghost mini" onClick={() => go('dashboard')}>Dashboard checklist</button>
          <button className="ghost mini" onClick={() => go('contacts')}>Contacts</button>
          <button className="ghost mini" onClick={() => go('templates')}>Templates</button>
          <button className="ghost mini" onClick={() => go('billing')}>Wallet & billing</button>
        </div>
      </div>
    )}
    </section>}
    {settingsTab === 'team' && <section id="settings-panel-team" role="tabpanel" aria-labelledby="settings-tab-team">
    {isAdmin ? <TeamPanel isAdmin={isAdmin} /> : <p className="muted">Team invites are managed by your workspace owner/admin.</p>}
    </section>}
  </>);
}
