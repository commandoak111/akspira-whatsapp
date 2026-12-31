import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const layer = css.slice(css.indexOf('Page audit 2026-12-29'));

test('global button height no longer clips cards/presets/chips', () => {
  assert.match(layer, /button\{height:auto;min-height:var\(--control-h\)\}/);
  assert.match(layer, /\.card-button\{height:auto;min-height:92px\}/);
  assert.match(layer, /\.preset-card\{height:auto/);
});

test('shared pagination on every long list, filters preserved in resetKey', () => {
  assert.match(app, /function usePagination/);
  assert.match(app, /function Pagination/);
  for (const label of ['contacts', 'templates', 'campaigns', 'products', 'bookings',
    'invoices', 'ledger entries', 'days', 'failed messages', 'entries']) {
    assert.match(app, new RegExp(`label="${label}"`), label);
  }
  assert.match(app, /usePagination\(rowsAll\.length, 10, `\$\{projectId\}\|\$\{search\}\|\$\{tagFilter\}`\)/);
  assert.match(app, /usePagination\(visible\.length, 10, `\$\{projectId\}\|\$\{filter\}\|\$\{search\}`\)/);
  // Audit is server-paginated, no append load-more
  assert.doesNotMatch(app, /Load more \(\{total - entries\.length\}/);
  assert.match(app, /setEntries\(r\.entries\)/);
  // Inbox load-more grows server limit, filters stay in query
  assert.match(app, /limit: String\(listLimit\)/);
  assert.match(app, /Load more/);
});

test('long pages shortened: icon + modal create (no collapsibles) + settings tabs', () => {
  assert.doesNotMatch(app, /<details|<summary|create-panel/);
  assert.match(app, /label="Add contact" onClick=\{\(\) => setAddOpen\(true\)\}/);
  assert.match(app, /label="New template" onClick=\{\(\) => setCreateOpen\(true\)\}/);
  assert.match(app, /settingsTab === 'business'/);
  assert.match(app, /settingsTab === 'connection'/);
  assert.match(app, /settingsTab === 'team'/);
  assert.doesNotMatch(app, /href="#settings-business"/);
});

test('compact page head + one spacing rhythm', () => {
  assert.doesNotMatch(app, /className="breadcrumb"/);
  assert.match(layer, /\.page-head\{display:flex/);
  assert.match(layer, /\.panel\{padding:14px 16px;margin-bottom:12px\}/);
  assert.match(layer, /\.pagination\{display:flex/);
});
