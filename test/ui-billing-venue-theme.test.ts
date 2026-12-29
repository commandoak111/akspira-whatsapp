import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
test('Billing/Venue tokens applied', () => {
  for (const t of ['#0F172A','#1E3A8A','#6D28D9','#4F46E5','#F1F5F9','#F8FAFC','#E2E8F0','#CBD5E1',
    'linear-gradient(135deg,#1E3A8A,#6D28D9)','--header-height:58px','--sidebar-width:224px',
    "'Inter','Noto Sans Tamil'"]) assert.ok(css.includes(t), t);
  assert.ok(!css.includes('--brand:#B3402A'), 'brick identity removed');
  assert.match(css, /aside\{background:#0F172A/);
});
test('Lucide outline icons stroke 2 size 16', () => {
  assert.match(app, /strokeWidth=\{2\}/);
  assert.match(app, /from 'lucide-react'/);
  assert.match(app, /function Icon\(\{ d: Glyph, size = 16 \}/);
});
