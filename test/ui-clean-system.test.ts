import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const layer = css.slice(css.indexOf('Clean system 2026-12-29'));

test('one control height: 40px desktop, 44px mobile', () => {
  assert.match(layer, /--control-h:40px/);
  assert.match(layer, /@media \(max-width:720px\)\{:root\{--control-h:44px\}\}/);
  assert.match(layer, /input,select,textarea\{height:var\(--control-h\)/);
  assert.match(layer, /button\{min-height:var\(--control-h\)/);
  assert.match(layer, /\.icon-btn\{width:var\(--control-h\)/);
});

test('dropdowns: custom chevron, ellipsis, disabled state', () => {
  assert.match(layer, /select\{appearance:none/);
  assert.match(layer, /padding-right:36px/);
  assert.match(layer, /text-overflow:ellipsis/);
  assert.match(layer, /select:disabled\{background-image/);
  assert.match(layer, /\[aria-invalid="true"\]/);
});

test('form grid spans keep short fields short', () => {
  assert.match(layer, /\.form-grid\{grid-template-columns:repeat\(12/);
  assert.match(app, /field field-4"><label htmlFor="tpl-language"/);
  assert.match(app, /field field-2"><label htmlFor="product-price"/);
  assert.match(app, /field field-3"><label htmlFor="add-contact-phone"/);
});

test('list-first toolbars + head actions on clean screens', () => {
  assert.match(app, /id="tpl-search"/);
  assert.match(app, /id="products-search"/);
  assert.match(app, /Sync from Meta/);
  assert.match(app, /className="segmented" role="group" aria-label="Template status"/);
  assert.match(app, /preset-grid/);
  assert.match(app, /facts-grid/);
});

test('search is inbox pill everywhere, compact page head', () => {
  assert.match(layer, /input\[type="search"\]\{[^}]*border-radius:999px/);
  assert.match(layer, /\.page-head h2\{font-size:20px/);
  assert.match(layer, /\.panel\{padding:16px 18px/);
});
