import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const modalLines = app.split('\n').filter((l) => l.includes('<Modal'));

test('discard guard is opt-in, default off', () => {
  assert.match(app, /guardUnsaved = false/);
  assert.match(app, /if \(guardUnsaved && dirtyRef\.current\)/);
  assert.match(app, /if \(!guardUnsaved \|\| !snapshotRef\.current\) return false;/); // WA-U11 snapshot compare
});

test('only unsaved-work form modals guard closing', () => {
  const guarded = modalLines.filter((l) => l.includes('guardUnsaved'));
  assert.equal(guarded.length, 24); // WA-U11: +decision/saved-replies/assign/test-send/custom-report/connect/simulator guards
  for (const t of ['New project', 'Add contact', 'Import contacts (CSV)',
    'New template', 'New campaign', 'Add product', 'Wallet top-up',
    'Add booking (phone / walk-in)', 'Edit business settings', 'Invite teammate']) {
    assert.ok(guarded.some((l) => l.includes(t)), t);
  }
});

test('simulator/preview/view/export/confirm/info modals never alert on close', () => {
  for (const t of ['Preview —', 'Export contacts (CSV)',
    'Export report (CSV)', 'Needs attention', 'Done steps',
    'How payment works', 'Help — getting around',
    'Retry this message?', 'Start from a preset']) {
    const line = modalLines.find((l) => l.includes(t));
    assert.ok(line, t);
    assert.ok(!line!.includes('guardUnsaved'), `${t} must not guard`);
  }
});
