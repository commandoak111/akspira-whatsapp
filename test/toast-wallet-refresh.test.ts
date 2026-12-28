import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyToast, pushToast, toastDurationMs, TOAST_MAX_STACK } from '../web/src/toast.ts';

test('toast classify: success/error/warning/info from real app messages', () => {
  assert.equal(classifyToast('Contact saved.'), 'success');
  assert.equal(classifyToast('Imported 12 new contacts, skipped 0 duplicates'), 'success');
  assert.equal(classifyToast('Demo data loaded ✓'), 'success');
  assert.equal(classifyToast('Could not add contact'), 'error');
  assert.equal(classifyToast('This email is reserved for the Akspira platform owner.'), 'error');
  assert.equal(classifyToast('Import failed'), 'error');
  assert.equal(classifyToast('Preview ready — nothing imported yet. Check the numbers, then confirm.'), 'warning');
  assert.equal(classifyToast('Server unreachable — saved reply kept in this browser only.'), 'warning');
  assert.equal(classifyToast('Priya opted out — campaigns will skip them.'), 'warning');
  assert.equal(classifyToast('Saved reply added to your draft — edit pannittu Reply press pannunga. (Not sent yet.)'), 'warning');
  assert.equal(classifyToast('Copied “offer” into the form as offer_v2'), 'info');
});

test('toast stack dedupes identical and caps', () => {
  let stack: Array<{ kind: 'error'; message: string }> = [];
  for (let i = 0; i < 7; i++) stack = pushToast(stack, { kind: 'error', message: `e${i}` });
  assert.equal(stack.length, TOAST_MAX_STACK);
  stack = pushToast(stack, { kind: 'error', message: 'e6' });
  assert.equal(stack.filter((t) => t.message === 'e6').length, 1);
  assert.equal(stack[stack.length - 1].message, 'e6');
});

test('toast durations: errors linger, long text gets reading time, capped', () => {
  assert.ok(toastDurationMs('error', 'x') > toastDurationMs('success', 'x'));
  assert.ok(toastDurationMs('info', 'x'.repeat(400)) > toastDurationMs('info', 'x'));
  assert.ok(toastDurationMs('error', 'x'.repeat(5000)) <= 12000);
});

test('wallet refresh wiring: demo-seed, project change, billing notify header', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /WALLET_REFRESH_EVENT/);
  assert.match(app, /notifyWalletChanged\(\);\s*\n\s*onLoaded/); // demo-seed success
  assert.match(app, /refreshWallet\(projectId\)/); // project change
  assert.match(app, /refreshWallet\(created\.id\)/); // new project
  assert.match(app, /setExtraNonce/); // dashboard wallet card refresh after seed
  assert.match(app, /<ToastViewport \/>/);
  assert.match(app, /aria-live=\{t\.kind === 'error' \? 'assertive' : 'polite'\}/);
});
