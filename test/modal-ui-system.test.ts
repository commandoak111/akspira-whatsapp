import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
test('modal system: header/body/sticky footer, variants, sizes', () => {
  for (const needle of ['modal-head', 'modal-body', 'modal-icon', 'modal-subtitle',
    'modal-variant-', 'alertdialog', 'aria-busy']) assert.ok(app.includes(needle), needle);
  assert.match(css, /\.modal-actions\{position:sticky/);
  assert.match(css, /\.modal-body\{[^}]*overflow-y:auto/);
  assert.match(css, /\.modal-variant-danger \.modal-actions/);
  // every modal caller goes through shared Modal (no native dialogs)
  assert.ok(!/\b(window\.)?(confirm|alert|prompt)\(/.test(app));
  assert.equal((app.match(/<Modal[\s>]/g) || []).length >= 14, true);
});
test('modal focus: mount-once effect, danger focuses safe action', () => {
  assert.match(app, /Mount-once: inline onClose/);
  assert.match(app, /variant === 'danger' \? safe/);
});
test('modern primitives: pills, page-head actions, auth split, settings tabs', () => {
  for (const needle of ['function Pill', 'page-head-actions', 'auth-brand', 'settingsTab',
    'discard-confirm', 'dashboard-checklist', 'pw-toggle']) assert.ok(app.includes(needle), needle);
  for (const needle of ['.pill-ok', '.data-table', '.toolbar', '.form-grid', '.thumb'])
    assert.ok(css.includes(needle), needle);
});
