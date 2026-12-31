import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

test('no collapsible/details add panels anywhere in the app', () => {
  assert.doesNotMatch(app, /<details|<summary|create-panel|demo-details|template-send/);
  assert.doesNotMatch(css, /(^|[,\s>+~])details\b|(^|[,\s>+~])summary\s*\{|create-panel|template-send/);
});

test('every add/create opens a Venue-style modal from an icon button', () => {
  for (const label of ['Add contact', 'Import contacts (CSV)', 'New template',
    'New campaign', 'Add product', 'Add booking', 'Invite teammate',
    'Add / manage saved replies', 'Start from a preset', 'New conversation']) {
    assert.ok(app.includes(`label="${label}"`), label);
  }
  for (const title of ['Add contact', 'Import contacts (CSV)', 'New template',
    'New campaign', 'Add product', 'Invite teammate', 'Saved replies',
    'Send approved template', 'Start from a preset']) {
    assert.ok(app.includes(`title="${title}"`), title);
  }
  // Header + body + footer Cancel/Save on the create modals
  assert.match(app, /modal-head/);
  assert.ok((app.match(/className="modal-actions"/g) || []).length >= 20);
});

test('dirty modal cannot close accidentally: discard confirmation guards all paths', () => {
  assert.match(app, /Discard changes\?/);
  assert.match(app, /Keep editing/);
  assert.match(app, /onInputCapture=\{markDirty\} onChangeCapture=\{markDirty\}/);
  // backdrop, Escape, swipe, header close all route through attemptClose
  assert.ok((app.match(/attemptClose/g) || []).length >= 6);
  // footer Cancel (ghost) is intercepted while dirty
  assert.match(app, /closest\('\.modal-actions \.ghost'\)/);
  assert.match(css, /\.discard-overlay\{/);
  assert.match(css, /\.discard-confirm\{/);
});
