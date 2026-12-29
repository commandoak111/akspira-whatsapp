import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
test('sidebar brand, scrollbar and bottom account block', () => {
  assert.match(app, /brand-mark/); assert.match(app, /side-foot-actions/);
  assert.match(app, /Akspira WhatsApp · v0\.6\.0/);
  assert.match(css, /aside nav\{[^}]*scrollbar-gutter:stable/);
  assert.match(css, /aside nav::-webkit-scrollbar\{width:5px\}/);
  assert.match(css, /\.side-foot\{flex:none/);
});
test('root route is root-only in UI', () => {
  assert.match(app, /r !== 'root' \|\| isRoot/);
  assert.match(app, /effectiveRoute === 'root' && isRoot/);
  assert.match(app, /\/platform\/status/); assert.match(app, /\/platform\/tenants/);
});
