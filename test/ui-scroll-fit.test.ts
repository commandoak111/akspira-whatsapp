import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const rawLayer = css.slice(css.indexOf('Scroll + window-fit repair'));
const layer = rawLayer.slice(rawLayer.indexOf('*/') + 2).replace(/\/\*[\s\S]*?\*\//g, '');

test('fixed shell with one main scroller, document never scrolls', () => {
  assert.match(layer, /html,body,#root\{height:100%\}/);
  assert.match(layer, /body\{overflow:hidden/);
  assert.match(layer, /\.shell\{height:100vh;height:100dvh;min-height:0;overflow:hidden\}/);
  assert.match(layer, /\.main-wrap\{[^}]*overflow-y:auto;overflow-x:hidden/);
  assert.match(app, /className="main-wrap" id="main-wrap"/);
  assert.doesNotMatch(app, /window\.scrollTo/);
});

test('inbox fits window exactly, no calc/min-height taller than viewport', () => {
  assert.match(layer, /\.main-wrap:has\(\.inbox-page\)\{overflow:hidden/);
  assert.match(layer, /\.inbox-shell\{height:auto;min-height:0/);
  assert.doesNotMatch(layer, /calc\(100dvh - (196|238)px\)/);
  assert.doesNotMatch(layer, /min-height:(540|480)px/);
});

test('inbox panes scroll with sticky tools/head/composer (wheel anywhere works)', () => {
  assert.match(layer, /\.inbox-master\{[^}]*overflow-y:auto/);
  assert.match(layer, /\.inbox-tools\{position:sticky;top:0/);
  assert.match(layer, /\.thread-list\{flex:none;[^}]*overflow:visible/);
  assert.match(layer, /\.thread-pane\{[^}]*overflow-y:auto/);
  assert.match(layer, /\.thread-detail-head\{position:sticky;top:0/);
  assert.match(layer, /\.composer-reply\{position:sticky;bottom:10px/);
  assert.match(app, /pane\.scrollTop = chat\.offsetTop \+ chat\.scrollHeight/);
});

test('no vertical scroll traps in tables, strips, modal sheet', () => {
  assert.match(layer, /\.table-wrap,table,\.tabs,\.chip-row,\.actions,\.segmented\{\s*overscroll-behavior-x:contain;overscroll-behavior-y:auto/);
  assert.match(layer, /\.modal-sheet\{display:block;overflow-y:auto/);
  assert.match(layer, /\.modal-head\{position:sticky;top:0/);
  assert.match(layer, /\.cmd-menu,\.user-menu\{max-height:min\(62dvh,440px\);overflow-y:auto/);
});

test('tables card-fit before sideways scroll, chips wrap on phones', () => {
  assert.match(layer, /@media \(max-width:900px\)\{\s*\.table-wrap\{border:0/);
  assert.match(layer, /\.chip-row\{flex-wrap:wrap;overflow:visible/);
});
