import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const layer = css.slice(css.indexOf('Inbox rebuild 2026-12-29'));

test('inbox is full-height 3-pane, no wasted page header', () => {
  assert.doesNotMatch(app, /<PageHead route="inbox"/);
  assert.match(layer, /\.page:has\(\.inbox-page\)\{padding:0\}/);
  assert.match(layer, /\.inbox-shell\.details-open\{grid-template-columns:340px minmax\(0,1fr\) 272px\}/);
  assert.match(app, /className="customer-panel"/);
  assert.match(app, /Show customer details/);
});

test('compact list: search pill, exception-only meta, unread badge', () => {
  assert.match(app, /className="inbox-search"/);
  assert.match(app, /meta-tag meta-danger">STOP/);
  assert.doesNotMatch(app, /<Pill tone=\{c\.botPaused/);
  assert.match(layer, /\.unread-badge\{/);
  assert.match(layer, /\.avatar-t0\{/);
});

test('thread: date dividers, ticks, composer zone with emoji/template', () => {
  assert.match(app, /className="day-divider"/);
  assert.match(app, /msg-ticks/);
  assert.match(app, /className="composer-zone"/);
  assert.match(app, /aria-label="Insert emoji"/);
  assert.match(app, /aria-label="Send approved template"/);
  assert.match(app, /Enter to send/);
  assert.match(layer, /\.composer-zone\{position:sticky;bottom:0/);
  assert.match(layer, /\.send-btn\{[^}]*border-radius:50%/);
});

test('keyboard: slash focuses search, arrows move in list', () => {
  assert.match(app, /e\.key === '\/'/);
  assert.match(app, /ArrowDown/);
});
