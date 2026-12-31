import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const layer = css.slice(css.indexOf('Clean system P1'));
test('billing overview does not duplicate hero facts', () => {
  const billing = app.slice(app.indexOf('function BillingPage'), app.indexOf('function AuditPage'));
  assert.doesNotMatch(billing, /Card label="Current package"/);
  assert.doesNotMatch(billing, /Card label="Wallet balance"/);
  assert.match(billing, /title="How payment works"/); // density UX: steps in modal, not inline panel
});
test('audit filter bar is one toolbar form', () => {
  assert.match(app, /className="audit-toolbar"/);
  assert.match(layer, /\.audit-toolbar\{display:grid/);
  assert.match(app, /cell-wrap/);
});
test('auth links slim + toast below topbar', () => {
  assert.match(layer, /\.auth-links\{flex-direction:row/);
  assert.match(layer, /\.toast-stack\{top:calc\(var\(--header-height,62px\) \+ 12px\)/);
});
test('timezone is a dropdown, product fields balanced', () => {
  assert.match(app, /<select id="settings-timezone"/);
  assert.match(app, /field field-6"><label htmlFor="product-desc"/);
});
