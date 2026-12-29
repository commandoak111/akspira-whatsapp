import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../web/src/App.tsx', import.meta.url), 'utf8');

test('toast-only: no inline error boxes or field-error text', () => {
  assert.doesNotMatch(app, /className="field-error"/);
  assert.doesNotMatch(app, /\{error && <p className="error"/);
  assert.doesNotMatch(app, /\{notice &&/);
  assert.match(app, /Toast-only \(Karuna\): no duplicate inline error box/);
});

test('owner claim copy is Oracle, never Render', () => {
  assert.doesNotMatch(app, /from Render|Render Environment|remove PLATFORM_OWNER_CLAIM_CODE from Render/);
  assert.match(app, /PLATFORM_OWNER_CLAIM_CODE from the server \.env \(Oracle VM\)/);
});

test('layman P1 UI guards', () => {
  assert.doesNotMatch(app, /Priya,9876543211/); // CSV sample person not prefilled
  assert.match(app, /disabled=\{!conv\.contactOptedIn \|\| !conv\.windowOpen \|\| busy\}/);
  assert.match(app, /No templates match your search/);
  assert.match(app, /No campaigns match your search/);
  assert.match(app, /No products match your search/);
  assert.match(app, /Copy invite link/);
});
