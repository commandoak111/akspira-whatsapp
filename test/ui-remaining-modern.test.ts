import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

test('mobile nav is 4 primary tabs + More sheet, not sideways all-route scroll', () => {
  assert.match(app, /\['dashboard', 'inbox', 'bookings', 'contacts'\]/);
  assert.match(app, /className="mobile-bottom"/);
  assert.match(app, /className="more-sheet"/);
  assert.match(app, />More</);
  assert.doesNotMatch(css, /aside nav\{position:fixed[^}]*overflow-x:auto/);
  assert.match(css, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
});

test('inbox is master/detail with mobile back and desktop first-chat open', () => {
  assert.match(app, /className=\{`inbox-shell /);
  assert.match(app, /className="inbox-master"/);
  assert.match(app, /thread-detail-head/);
  assert.match(app, /backToList/);
  assert.match(app, /autoOpenedRef/);
  assert.match(css, /\.inbox-page\.has-thread \.inbox-master\{display:none\}/);
});

test('billing has balance hero and Overview/Packages/Wallet/Invoices tabs', () => {
  assert.match(app, /className="billing-hero"/);
  assert.match(app, /Wallet balance/);
  for (const tab of ['overview', 'packages', 'wallet', 'invoices']) {
    assert.match(app, new RegExp(`'${tab}'`));
  }
  assert.match(app, /role="tablist"/);
});

test('list screens use true data tables with labelled mobile cells', () => {
  for (const caption of ['Contacts', 'Campaigns', 'Products', 'Wallet ledger', 'Invoices', 'Audit log']) {
    assert.match(app, new RegExp(`caption="${caption}"`), caption);
  }
  assert.match(app, /caption=\{label \|\| 'Bookings'\}/);
  assert.match(app, /<th key=\{c\} scope="col">/);
  assert.ok((app.match(/data-label=/g) || []).length >= 40);
  assert.match(css, /content:attr\(data-label\)/);
});

test('placeholder forms carry visible labels, not sr-only labels', () => {
  assert.doesNotMatch(app, /className="sr-only" htmlFor=/);
  for (const label of ['Search conversations', 'Search contacts', 'Search bookings',
    'Campaign name', 'Template name', 'Business name', 'Teammate email',
    'Top-up amount', 'Customer name', 'Product name']) {
    assert.ok(app.includes(label), label);
  }
});

test('dead stylesheet layers stay removed', () => {
  for (const dead of ['.project-switcher', '.side-muted', '.panel-head', '.row-main']) {
    assert.ok(!css.includes(dead), dead);
  }
});

test('row actions are meaningful icons with hover tooltip + aria-label', () => {
  assert.match(app, /function IconBtn/);
  assert.match(app, /data-tooltip=\{busy \? 'Working…' : label\}/);
  assert.match(app, /aria-label=\{label\} data-tooltip=/); // no native title: double tooltip
  for (const icon of ['edit', 'trash', 'pause', 'play', 'send', 'eye', 'calendar', 'check', 'refresh']) {
    assert.match(app, new RegExp(`icon="${icon}"|icon=\\{[^}]*'${icon}'`), icon);
  }
  assert.match(css, /\[data-tooltip\]:hover::after/);
  assert.match(app, /className="booking-toolbar"/);
  assert.match(css, /\.booking-filter\{display:grid/);
});
