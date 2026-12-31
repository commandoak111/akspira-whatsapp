import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

// Karuna: screens showing multiple data crowded in one screen — summary
// first, details behind tabs/modals, no duplicate data.
test('dashboard: 4 primary KPIs, secondary strip, combined attention, done-steps modal', () => {
  assert.match(app, /className="panel stat-strip" aria-label="More numbers"/);
  assert.match(app, /<AttentionPanel alerts=\{data\?\.billingAlerts/);
  assert.match(app, /title=\{`Done steps/);
  assert.match(app, /<DemoSeedPanel compact/);
  assert.doesNotMatch(app, /billingAlerts \|\| \[\]\)\.map/);
});

test('reports: Overview/Daily/Failed tabs, no stacked daily+retry on overview', () => {
  assert.match(app, /reportTab === 'overview'/);
  assert.match(app, /reportTab === 'daily'/);
  assert.match(app, /reportTab === 'failed'/);
  assert.match(app, /aria-label="Report sections"/);
  assert.doesNotMatch(app, /hint="Retry below"/);
});

test('billing: usage in overview panel, how-payment modal, combined alerts', () => {
  assert.match(app, /className="panel usage-panel"/);
  assert.match(app, /title="How payment works"/);
  assert.match(app, /<AttentionPanel alerts=\{data\?\.alerts/);
  assert.doesNotMatch(app, /className="panel billing-how"/);
});

test('settings/flows: deduped identity, pending-only checklist, attention first', () => {
  assert.match(app, /settings-identity/);
  assert.match(app, /steps\.filter\(\(step\) => !step\.done\)\.map/);
  assert.match(app, /\[\.\.\.checks\]\.sort\(\(a, b\) => Number\(a\.ok\) - Number\(b\.ok\)\)/);
});

test('density css present', () => {
  for (const cls of ['.compact-row', '.stat-strip', '.attention-row', '.usage-panel'])
    assert.ok(css.includes(cls), cls);
});
