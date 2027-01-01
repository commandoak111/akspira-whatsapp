import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const indexHtml = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const manifest = readFileSync(new URL('../web/public/manifest.webmanifest', import.meta.url), 'utf8');

test('WA-U1 payment modal shows amount + payee note first', () => {
  assert.match(app, /amountPaise: number/);
  assert.match(app, /Pay \{rs\(pendingOrder\.amountPaise\)\}/);
  assert.match(app, /data\?\.manualPaymentNote/);
  assert.match(app, /amountPaise: o\.amountPaise/);
});

test('WA-U2 business settings does not double-toast', () => {
  const form = app.slice(app.indexOf('function BusinessSettingsForm'), app.indexOf('function TeamPanel'));
  assert.doesNotMatch(form, /useMsgToast/);
  assert.match(form, /const \[msg, setMsg\] = useState\(''\)/);
});

test('WA-U3 FieldError is sr-only text for aria-describedby', () => {
  assert.match(app, /className="sr-only">\{message\}/);
  assert.match(app, /Documented inline exceptions/);
});

test('WA-U4 inbox template cost/balance note in both send modals', () => {
  assert.match(app, /function TemplateCostNote/);
  assert.equal((app.match(/<TemplateCostNote/g) || []).length, 2);
  assert.match(app, /\/wallet\?projectId=\$\{projectId\}`\)\.then\(setInboxWallet\)/);
});

test('WA-U5 silent disabled primaries explain via aria-disabled', () => {
  for (const pat of [
    /aria-disabled=\{!ncOk\}/,
    /aria-disabled=\{!tplParamsOk \|\| !conv\.contactOptedIn\}/,
    /aria-disabled=\{!form\.name\.trim\(\) \|\| !form\.templateId \|\| !paramsOk\}/,
    /aria-disabled=\{reference\.trim\(\)\.length < 4\}/,
    /aria-disabled=\{!topupValid \|\| !projectId\}/,
    /aria-disabled=\{dateInvalid\}/,
  ]) assert.match(app, pat);
  assert.match(css, /button\[aria-disabled="true"\]\{opacity:\.55/);
});

test('WA-U6 portal tooltip replaces clipped CSS tooltips', () => {
  assert.match(app, /function TooltipLayer/);
  assert.match(app, /className="portal-tooltip" role="tooltip"/);
  assert.match(css, /\[data-tooltip\]::after\{content:none!important/);
  assert.match(css, /\.portal-tooltip\{position:fixed/);
});

test('WA-U7/U9/U17 density tokens, touch targets, wide page, borderless mobile pagination', () => {
  const layer = css.slice(css.indexOf('UI audit fix layer 2027-01-01'));
  assert.match(layer, /--touch-min:40px/);
  assert.match(layer, /--touch-min:44px/);
  assert.match(layer, /max-width:1440px/);
  assert.match(layer, /button:hover:not\(:disabled\),\.card:hover\{transform:none\}/);
  assert.match(layer, /\.pagination\{border:0;background:transparent/);
});

test('WA-U8 scroll only near bottom/own send, new pill, global badge guard', () => {
  assert.match(app, /nearBottomRef/);
  assert.match(app, /new-below-pill/);
  assert.match(app, /filter === 'all'\) \{\s*\n\s*onUnread/);
  assert.match(app, /pane\.scrollTop = chat\.offsetTop \+ chat\.scrollHeight/);
});

test('WA-U10 en-IN grouping, IST fmtDate, campaign date column', () => {
  assert.match(app, /toLocaleString\('en-IN', \{ minimumFractionDigits: 2/);
  assert.match(app, /const fmtDate = /);
  assert.match(app, /timeZone: 'Asia\/Kolkata', day: 'numeric', month: 'short', year: 'numeric'/);
  assert.match(app, /columns=\{\['Campaign', 'Status', 'Audience & cost', 'Created', 'Actions'\]\}/);
  assert.doesNotMatch(app, /trialEndsAt\.slice\(0, 10\)/);
  assert.doesNotMatch(app, /expiresAt\.slice\(0, 10\)/);
});

test('WA-U11 discard guards on form modals, snapshot compare, no import remount', () => {
  assert.match(app, /snapshotRef/);
  assert.match(app, /type === 'search'/);
  assert.doesNotMatch(app, /key=\{report \? 'imported' : 'import'\}/);
  for (const title of ['title="Saved replies"', 'title={`Test-send', 'title="Custom report period"', 'title="Connect WhatsApp number"']) {
    const i = app.indexOf(title);
    assert.ok(app.slice(Math.max(0, i - 120), i).includes('guardUnsaved'), title);
  }
});

test('WA-U12 auth focus/aria, single h1, no env/webhook client copy', () => {
  assert.match(app, /invalidField === 'auth-email'/);
  assert.match(app, /auth-brand-title/);
  assert.doesNotMatch(app, /<h1>Reply, booking/);
  assert.doesNotMatch(app, /META_APP_ID \/ config id env/);
  assert.doesNotMatch(app, /Webhook: \$\{signup\.webhookUrl\}/);
  const auth = app.slice(app.indexOf('function AuthScreen'), app.indexOf('function useAutoRefresh'));
  assert.doesNotMatch(auth, /PLATFORM_OWNER_CLAIM_CODE/);
});

test('WA-U13 theme-color indigo and PWA icons generated', () => {
  assert.match(indexHtml, /theme-color" content="#4F46E5"/);
  assert.match(manifest, /"theme_color": "#4F46E5"/);
  assert.ok(existsSync(new URL('../web/public/apple-touch-icon.png', import.meta.url)));
  assert.ok(existsSync(new URL('../web/public/icon-512.png', import.meta.url)));
});

test('WA-U14 durationMinutes preserved and hours validated', () => {
  assert.match(app, /existing\?\.durationMinutes/);
  assert.match(app, /closing time must be after opening time/);
});

test('WA-U15/U18/U19/U20/U21/U22 safe P2 batch', () => {
  assert.match(app, /\{isAdmin && <button className="ghost btn-with-icon" onClick=\{\(\) => setSyncOpen\(true\)\}/);
  assert.match(app, /function tabListKeys/);
  assert.match(app, /role="tabpanel" id="billing-panel-wallet"/);
  assert.doesNotMatch(app, /role="listitem" aria-current/);
  assert.match(app, /Shift\+Enter for new line/);
  assert.match(app, /disabled=\{disabled \|\| busy\}/);
  assert.match(app, /Log out of Akspira WhatsApp\?/);
  assert.match(app, /ncSeq/);
  assert.match(app, /Showing the first 50 contacts/);
  assert.match(app, /const \[applied, setApplied\]/);
  assert.match(app, /audit-detail-btn/);
  assert.doesNotMatch(app, /\{false &&/);
  assert.match(app, /opted-in of \{n\}/);
  assert.match(app, /while \(taken\.has\(name\)\)/);
  assert.match(app, /Done — hide invite link/);
});
