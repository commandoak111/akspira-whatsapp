import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Oracle 2026-12-29: .env had CORS_ORIGINS/SEED_DEMO/PLATFORM_ADMIN_EMAILS but
// docker-compose.yml never passed them to api/worker, so the production boot
// guard refused to start. Every env var the code reads must be passed through
// BOTH compose files (shared &app-env anchor = api + worker).
const configSrc = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
const codeVars = new Set<string>([
  ...[...configSrc.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]),
  // loadRates() reads these by string name (milli-paise canonical)
  'META_RATE_MARKETING_MILLI_PAISE', 'META_RATE_UTILITY_MILLI_PAISE',
  'META_RATE_AUTHENTICATION_MILLI_PAISE', 'META_RATE_SERVICE_MILLI_PAISE',
  // read outside config.ts: logger.ts / main.ts / worker.ts
  'LOG_LEVEL', 'SEED_DEMO',
]);

for (const file of ['docker-compose.yml', 'docker-compose.staging.yml']) {
  test(`${file} passes every code-read env var to api+worker`, () => {
    const compose = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.match(compose, /&app-env/, 'shared app-env anchor');
    assert.match(compose, /environment: \*app-env/, 'worker reuses the anchor');
    const missing = [...codeVars].filter((v) => !new RegExp(`^\\s+${v}:`, 'm').test(compose));
    assert.deepEqual(missing, [], `missing env pass-through: ${missing.join(', ')}`);
  });
}

test('docker-compose.yml boot-guard vars default safely', () => {
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /SEED_DEMO: \$\{SEED_DEMO:-false\}/);
  assert.match(compose, /DEV_MODE: \$\{DEV_MODE:-false\}/);
  assert.match(compose, /CORS_ORIGINS: \$\{CORS_ORIGINS:-\}/);
  assert.match(compose, /PLATFORM_ADMIN_EMAILS: \$\{PLATFORM_ADMIN_EMAILS:-\}/);
  // legacy whole-paise rate vars must NOT be passed empty: present-but-empty
  // would override the milli-paise defaults with 0 in loadRates()
  assert.doesNotMatch(compose, /META_RATE_\w+_PAISE: \$\{META_RATE_\w+_PAISE:-\}/);
});
