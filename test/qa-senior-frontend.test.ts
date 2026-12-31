import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/** Senior frontend QA 2026-12-31: static guards for P0/P1 fixes in
 *  web/src/App.tsx + styles.css. Toast-only errors and the icon-only
 *  "+" new-conversation control are preserved throughout. */

const app = await readFile(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = await readFile(new URL('../web/src/styles.css', import.meta.url), 'utf8');

/** Slice a top-level function body region for scoped assertions. */
function region(startMarker: string, endMarker: string): string {
  const a = app.indexOf(startMarker);
  assert.notEqual(a, -1, `missing ${startMarker}`);
  const b = app.indexOf(endMarker, a + startMarker.length);
  assert.notEqual(b, -1, `missing ${endMarker} after ${startMarker}`);
  return app.slice(a, b);
}

test('inbox: auto-open/filter preview never marks read; explicit tap does', () => {
  assert.match(app, /void open\(visibleConvs\[0\]\.id, \{ markRead: false \}\)/);
  assert.match(app, /const markRead = opts\?\.markRead !== false/);
  assert.match(app, /if \(markRead && t\.conversation\.unreadCount > 0\)/);
  // Row tap is the explicit open (default markRead).
  assert.match(app, /onClick=\{\(\) => open\(c\.id\)\}/);
});

test('inbox: thread race guard — stale fetch cannot paint or mark read', () => {
  assert.match(app, /const threadSeq = useRef\(0\)/);
  assert.match(app, /const selectedRef = useRef<string \| null>\(null\)/);
  assert.match(app, /const seq = \+\+threadSeq\.current/);
  assert.match(app, /if \(!isCurrent\(\)\) return; \/\/ a newer tap won/);
  // Poll/refresh capture the seq instead of invalidating an open().
  assert.match(app, /const seq = threadSeq\.current; \/\/ capture, don't invalidate open\(\)/);
  assert.match(app, /threadSeq\.current \+= 1; selectedRef\.current = null/);
});

test('settings connection: error visible with retry, PIN masked', () => {
  assert.match(app, /<ErrorBanner message=\{signupError\} onRetry=\{reloadSignup\} \/>/);
  assert.match(app, /state\.phase === 'error' \? \(state\.error/);
  assert.match(app, /onRetry=\{\(\) => void connect\(\)\}/);
  assert.match(app, /Try connecting again/);
  assert.match(app, /id="connect-pin" type="password"/);
  assert.doesNotMatch(app, /id="connect-pin" placeholder/);
  // PIN cleared after exchange, invalid PIN explains + focuses.
  assert.match(app, /setPin\(''\); \/\/ PIN is one-time/);
  assert.match(app, /validationToast\('Enter exactly 6 digits[^']*', 'connect-pin'\)/);
});

test('validation: submit toasts and focuses field (templates/settings/products)', () => {
  assert.match(app, /function validationToast\(message: string, fieldId: string\)/);
  assert.match(app, /toast\.error\(message, \{ title: 'Please check' \}\)/);
  // Templates
  assert.match(app, /validationToast\(nameError, 'tpl-name'\)/);
  assert.match(app, /validationToast\(bodyError, 'tpl-body'\)/);
  assert.doesNotMatch(app, /onClick=\{create\} disabled=\{!canCreate\}/);
  // Settings (business + team)
  assert.match(app, /validationToast\(servicesError, 'settings-services'\)/);
  assert.match(app, /validationToast\('Google review link[^']*', 'settings-review'\)/);
  assert.match(app, /validationToast\('Enter a valid teammate email address\.', 'team-email'\)/);
  assert.doesNotMatch(app, /disabled=\{saving \|\| !!servicesError/);
  // Products (create + edit)
  assert.match(app, /validationToast\('Enter a SKU[^']*', 'product-sku'\)/);
  assert.match(app, /validationToast\('Enter a valid price[^']*', 'product-price'\)/);
  assert.match(app, /validationToast\('Enter the product name[^']*', 'edit-product-name'\)/);
  assert.doesNotMatch(app, /disabled=\{busy \|\| !form\.retailerId/);
  assert.doesNotMatch(app, /disabled=\{busy \|\| !editing\.name/);
});

test('toast dedupe: shell/billing/demo emit each error once', () => {
  const shell = region('async function loadShell()', 'useEffect(() => { if (token');
  assert.doesNotMatch(shell, /toast\.error\(m, \{ action/);
  assert.match(shell, /setShellError\(m\)/);
  assert.doesNotMatch(app, /setProjectError\(m\); toast\.error\(m\)/);
  const billing = region('function BillingPage', 'function auditDetail');
  assert.doesNotMatch(billing, /setError\(m\); toast\.error\(m\)/);
  const demo = region('function DemoSeedPanel', 'function DashboardPage');
  assert.doesNotMatch(demo, /toast\.success\(`Demo data loaded/);
  assert.doesNotMatch(demo, /toast\.error\(m, \{ title: 'Demo data failed'/);
  assert.match(demo, /<ErrorBanner message=\{err\} onRetry=\{\(\) => void run\(\)\} \/>/);
  // Toast-only preserved: no inline error boxes reintroduced.
  assert.doesNotMatch(app, /className="field-error"/);
  assert.match(app, /Toast-only \(Karuna\): no duplicate inline error box/);
});

test('table actions: winning-specificity horizontal nowrap rule', () => {
  assert.match(css, /\.data-table td\[data-label="Actions"\] \.table-actions,/);
  const tail = css.slice(css.indexOf('Senior frontend QA'));
  assert.match(tail, /flex-direction:row;flex-wrap:nowrap/);
  assert.match(tail, /white-space:nowrap/);
  assert.match(tail, /@media \(max-width:760px\)\{[^}]*\.table-actions\{flex-direction:row;flex-wrap:nowrap/);
});

test('create panels: disclosure chevron; empty states point the right way', () => {
  assert.match(css, /details\.create-panel>summary::after/);
  assert.match(css, /details\.create-panel\[open\]>summary::after,details\.panel\[open\]>summary::after\{\s*transform:rotate\(45deg\)\}/);
  // Create panels render below the list (order:8) — copy must say below.
  assert.match(css, /\.create-panel\{order:8\}/);
  assert.match(app, /Open “Add one contact” or “Import contacts \(CSV\)” below/);
  assert.match(app, /Open “New template” below/);
  assert.match(app, /Open “New campaign” below/);
  assert.match(app, /Open “Add product” below/);
  assert.doesNotMatch(app, /Add your first product above/);
  assert.doesNotMatch(app, /Add one above, import your customer list/);
});

test('skip link: focuses main without breaking hash routing', () => {
  assert.doesNotMatch(app, /<a className="skip-link" href="#main-content">/);
  assert.match(app, /className="skip-link" href=\{`#\/\$\{effectiveRoute\}`\}/);
  assert.match(app, /e\.preventDefault\(\); document\.getElementById\('main-content'\)\?\.focus\(\)/);
  // Non-route hashes never bounce to dashboard.
  assert.match(app, /const on = \(\) => \{ const next = read\(\); if \(next\) setRoute\(next\); \}/);
});

test('campaign/template: stale status refreshes via polling + focus', () => {
  assert.match(app, /function useAutoRefresh\(refresh: \(\) => void, intervalMs: number, active: boolean\)/);
  assert.match(app, /window\.addEventListener\('focus', run\)/);
  assert.match(app, /document\.addEventListener\('visibilitychange', onVisible\)/);
  assert.match(app, /useAutoRefresh\(reload, 20000, \(data \|\| \[\]\)\.some\(\(t\) => t\.status === 'pending'\)\)/);
  assert.match(app, /useAutoRefresh\(\(\) => \{ reload\(\); reloadTemplates\(\); \}, 10000,/);
  assert.match(app, /c\.status === 'sending' \|\| c\.status === 'scheduled'/);
});

test('contrast: badges and ticks meet AA (no low-contrast hex in final layer)', () => {
  const tail = css.slice(css.indexOf('Senior frontend QA')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(tail, /\.nav-badge\{background:#B91C1C;color:#fff/);
  assert.match(tail, /\.bell-badge\{background:#92400E;color:#fff/);
  assert.match(tail, /\.badge\.unread-badge\{background:#4338CA;color:#fff/);
  assert.match(tail, /\.preview-ticks\{color:#0369A1/);
  assert.match(tail, /\.msg-ticks\.read\{color:#0369A1\}/);
  assert.doesNotMatch(tail, /#53BDEB|#EF4444|#F59E0B/);
});

test('audit: truncated person/action cells carry title tooltips', () => {
  assert.match(app, /data-label="Person" className="cell-wrap" title=\{e\.actor\}/);
  assert.match(app, /data-label="Action" title=\{humanStatus\(e\.action\)\}/);
  assert.match(app, /data-label="Detail" className="cell-detail" title=\{e\.detail\}/);
});

test('preserved: icon-only + new conversation', () => {
  assert.match(app, /<IconBtn icon="plus" label="New conversation" tone="primary"/);
});
