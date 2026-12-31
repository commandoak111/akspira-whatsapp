import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');

// Karuna: same screen, multiple operations — each operation gets its own
// button opening its own modal (header/footer, dirty guard), never an
// inline form/panel on the page. Lists/tables/filters stay visible.
test('every screen operation opens its own modal', () => {
  for (const title of [
    'Export contacts (CSV)', 'Sync templates from Meta?', 'Add ready-made templates?',
    'Booking simulator', 'Custom report period', 'Export report (CSV)',
    'Retry this message?', 'Mark booking complete?', 'Edit business settings',
    'Connect WhatsApp number',
  ]) assert.ok(app.includes(`title="${title}"`), title);
  for (const frag of [
    'Approve', 'plan change — ${decision.req.tenantName}',
    'Opt out — ${optTarget.contact.name', 'Submit to Meta — ${submitTarget.name}',
    'Preview — ${preview.template.name}', 'Test-send — ${testTarget.name}',
    'Sync catalogue to Meta?', 'Wallet top-up${projectName',
    'Request plan change — ${planTarget.label}', 'Cancel plan change request?',
    'Revoke invite — ${revokeTarget.email}?', 'Assign conversation — ${conv.contactName',
    'Pause bot — human handoff?', 'Close this conversation?',
  ]) assert.ok(app.includes(frag), frag);
});

test('no inline operation panels/forms remain on pages', () => {
  // Campaign preview, billing top-up, settings form, flow simulator and
  // report custom dates used to render inline; they are modals now.
  assert.doesNotMatch(app, /className="panel"><strong>Preview —/);
  assert.doesNotMatch(app, /className="topup-row"/);
  assert.doesNotMatch(app, /settings-savebar/);
  assert.doesNotMatch(app, /preset === 'custom' && <div className="toolbar">/);
  assert.doesNotMatch(app, /test-number-field/);
  // Direct-action buttons must not fire mutations without a modal.
  assert.doesNotMatch(app, /onClick=\{\(\) => decide\(r\.id/);
  assert.doesNotMatch(app, /onClick=\{\(\) => setOptIn\(c,/);
  assert.doesNotMatch(app, /onClick=\{\(\) => submit\(t\.id\)\}/);
  assert.doesNotMatch(app, /onClick=\{\(\) => act\(c\.id, 'pause'\)\}/);
  assert.doesNotMatch(app, /onClick=\{\(\) => retry\(m\.id\)\}/);
  assert.doesNotMatch(app, /onClick=\{\(\) => act\(b\.id, 'complete'\)\}/);
  assert.doesNotMatch(app, /onClick=\{\(\) => revoke\(i\.id\)\}/);
  assert.doesNotMatch(app, /onClick=\{\(\) => cancelPlanChange\(r\.id\)\}/);
});
