import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startTestApp, futureDateTime } from './helpers.ts';

/**
 * Karuna 2026-12-31 night: simulator "not working" on live.
 * Root cause was production disabling /flows/simulate entirely.
 * Production now dry-runs: replies work, nothing is sent or written.
 */
test('simulator: production dry-run replies with zero writes/sends', async () => {
  const app = await startTestApp();
  try {
    app.ctx.config.nodeEnv = 'production';
    const token = await app.login();
    const contact = app.seeded.contact;
    const before = {
      messages: app.ctx.store.messages.size,
      bookings: app.ctx.store.bookings.size,
      conversations: app.ctx.store.conversations.size,
      audit: app.ctx.store.audit.length,
      optedIn: contact.optedIn,
      flowStep: contact.flowState.step,
      lastInboundAt: contact.lastInboundAt,
    };
    const hi = await app.call('POST', '/flows/simulate',
      { contactId: contact.id, text: 'hi' }, token);
    assert.equal(hi.status, 200);
    assert.ok(hi.json.replies.length >= 1, 'menu reply returned');
    assert.ok(hi.json.simulation, 'ephemeral state returned');

    // Multi-step booking through echoed state only.
    let state = hi.json.simulation;
    const book = await app.call('POST', '/flows/simulate',
      { contactId: contact.id, text: 'Book Appointment', state }, token);
    assert.equal(book.status, 200);
    state = book.json.simulation;
    if (state.flowState.step === 'awaiting_name') {
      const name = await app.call('POST', '/flows/simulate',
        { contactId: contact.id, text: 'Karuna Test', state }, token);
      state = name.json.simulation;
      assert.equal(state.flowState.step, 'awaiting_service');
      const svc = await app.call('POST', '/flows/simulate',
        { contactId: contact.id, text: '1', state }, token);
      state = svc.json.simulation;
      assert.equal(state.flowState.step, 'awaiting_datetime');
      const when = futureDateTime(4).slice(0, 16).replace('T', ' ');
      const done = await app.call('POST', '/flows/simulate',
        { contactId: contact.id, text: when, state }, token);
      assert.equal(done.status, 200);
      assert.ok(done.json.replies[0].body.length > 0);
    }

    // STOP in simulator must not opt the real contact out.
    const stop = await app.call('POST', '/flows/simulate',
      { contactId: contact.id, text: 'STOP', state }, token);
    assert.equal(stop.json.optedOut, true);
    assert.equal(stop.json.simulation.optedIn, false);

    assert.equal(app.ctx.store.messages.size, before.messages, 'no messages written');
    assert.equal(app.ctx.store.bookings.size, before.bookings, 'no booking written');
    assert.equal(app.ctx.store.conversations.size, before.conversations, 'no conversation created');
    assert.equal(app.ctx.store.audit.length, before.audit, 'no audit rows');
    assert.equal(contact.optedIn, before.optedIn, 'real opt-in untouched');
    assert.equal(contact.flowState.step, before.flowStep, 'real flow state untouched');
    assert.equal(contact.lastInboundAt, before.lastInboundAt, '24h window untouched');
  } finally { app.close(); }
});

test('simulator: invalid state/text/contact are clean 400/404, never 500', async () => {
  const app = await startTestApp();
  try {
    app.ctx.config.nodeEnv = 'production';
    const token = await app.login();
    const id = app.seeded.contact.id;
    assert.equal((await app.call('POST', '/flows/simulate',
      { contactId: id, text: '' }, token)).status, 400);
    assert.equal((await app.call('POST', '/flows/simulate',
      { contactId: id, text: 42 }, token)).status, 400);
    assert.equal((await app.call('POST', '/flows/simulate',
      { contactId: id, text: 'hi', state: { flowState: { step: 'hack', data: {} } } },
      token)).status, 400);
    assert.equal((await app.call('POST', '/flows/simulate',
      { contactId: id, text: 'hi', state: { optedIn: 'yes' } }, token)).status, 400);
    assert.equal((await app.call('POST', '/flows/simulate',
      { contactId: 'nope', text: 'hi' }, token)).status, 404);
  } finally { app.close(); }
});

test('ui guards: audit widths, header tooltips below, flexible dropdowns', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  // Audit: Detail widest column, two-line wrap.
  assert.match(css, /\.audit-table th:nth-child\(4\)[^{]*\{width:45%/);
  assert.match(css, /\.audit-table \.cell-truncate\{[^}]*-webkit-line-clamp:2/);
  // Header tooltips open below the button, high z-index, edge-aligned.
  assert.match(css, /\.topbar \[data-tooltip\]::after[^{]*\{[^}]*top:calc\(100% \+ 8px\)/);
  assert.match(css, /\[data-tooltip\]::after\{[^}]*z-index:300/);
  assert.match(css, /\.topbar-actions \[data-tooltip\]::after[^{]*\{[^}]*right:0/);
  // Header icon buttons carry custom tooltip, not native title only.
  assert.match(app, /data-tooltip="New project"/);
  assert.match(app, /data-tooltip="Inbox"/);
  assert.match(app, /data-tooltip="Help"/);
  assert.doesNotMatch(app, /aria-label=\{label\} title=\{label\}/);
  // Dropdowns flexible, not fixed narrow.
  assert.match(css, /\.toolbar select\{flex:1 1 190px[^}]*max-width:340px/);
  assert.match(css, /\.topbar-project select\{width:auto;min-width:150px;max-width:min\(320px,38vw\)/);
  assert.match(css, /\.field select[^{]*\{width:100%/);
  // Simulator client echoes dry-run state.
  assert.match(app, /state: simState/);
  assert.doesNotMatch(app, /Simulator failed\. It is disabled in production/);
});
