import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const layer = css.slice(css.indexOf('Compact density 2026-12-29'));

test('compact scale: base 13, controls 36 desktop / 40 mobile, shell smaller', () => {
  assert.match(layer, /--control-h:36px/);
  assert.match(layer, /--sidebar-width:196px; --header-height:52px/);
  assert.match(layer, /body\{font-size:13px;line-height:1\.45\}/);
  assert.match(layer, /@media \(max-width:720px\)\{\s+:root\{--control-h:40px/);
  assert.match(layer, /\.card strong\{font-size:19px/);
  assert.match(layer, /aside nav button\{height:32px/);
  assert.match(app, /function Icon\(\{ d: Glyph, size = 16 \}/);
});

test('border collisions: one owner border, dividers inside', () => {
  // table wrapper owns border, last row has no divider
  assert.match(layer, /\.table-wrap\{border:1px solid var\(--line\)/);
  assert.match(layer, /\.data-table tbody tr:last-child td\{border-bottom:0\}/);
  // inside panel: no second outer border on table/rows/empty
  assert.match(layer, /\.panel \.table-wrap\{border:0/);
  assert.match(layer, /\.panel \.row\{border:0;border-bottom:1px solid var\(--line-soft\)/);
  assert.match(layer, /\.panel \.empty-state,\.panel \.empty-strip\{border:0/);
  // inbox panes single dividers, rows/bubbles borderless
  assert.match(layer, /\.inbox-master\{border-right:1px solid var\(--line\)\}/);
  assert.match(layer, /\.thread-row\{[^}]*border:0/);
  assert.match(layer, /\.msg-in,\.msg-out\{[^}]*border:0/);
  assert.match(layer, /\.customer-panel\{border-left:1px solid var\(--line\)/);
});

test('inbox/modals/forms shrunk, touch preserved on mobile', () => {
  assert.match(layer, /\.inbox-shell\{grid-template-columns:300px/);
  assert.match(layer, /\.thread-row \.avatar-lg\{width:36px;height:36px/);
  assert.match(layer, /\.modal-sheet\{width:min\(480px,100%\)/);
  assert.match(layer, /\.modal-actions button\{min-height:44px/);
  assert.match(layer, /\.composer-reply \.send-btn\{width:40px/);
  assert.match(layer, /input,select,textarea\{font-size:16px\}/);
});
