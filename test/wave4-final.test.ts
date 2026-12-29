/**
 * Wave4 final fixes (Wave3 QA lows BUG-QA1/QA2/QA3):
 * - catalogId cross-tenant uniqueness 409 (validate-before-mutate) +
 *   migration 010 DB unique index
 * - Starter -> Growth upgrade auto-enables booking/reminder/review
 *   defaults; deliberate off survives same-plan renewal / Growth->Premium;
 *   completeness + settings flag prompt when booking is off on Growth
 * - Cloudflare Pages _headers (CSP must allow Facebook embedded signup),
 *   real Venue PNG icons + manifest, legal markdown mirrors live pages,
 *   .env.example / README v0.6.0 env coverage
 * Mock only: no live sends, no network, no secrets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startTestApp, futureDateTime } from './helpers.ts';

const read = (rel: string) => readFile(new URL(rel, import.meta.url), 'utf8');

async function registerWithProject(
  app: Awaited<ReturnType<typeof startTestApp>>, email: string, name: string,
) {
  const reg = await app.call('POST', '/auth/register',
    { tenantName: name, email, password: 'long-enough' });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  const proj = await app.call('POST', '/projects', { name }, reg.json.token);
  assert.equal(proj.status, 201, JSON.stringify(proj.json));
  return { token: reg.json.token as string, tenantId: reg.json.tenant.id as string, projectId: proj.json.id as string };
}

async function approvePlan(
  app: Awaited<ReturnType<typeof startTestApp>>, token: string, plan: string, reference: string,
) {
  const order = await app.call('POST', '/billing/orders', { kind: 'subscription', plan }, token);
  assert.equal(order.status, 201, JSON.stringify(order.json));
  assert.equal((await app.call('POST', `/billing/orders/${order.json.id}/reference`,
    { reference }, token)).status, 200);
  const admin = await app.login(); // seeded platform admin (local test only)
  const approved = await app.call('POST', `/billing/orders/${order.json.id}/approve`, {}, admin);
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  assert.equal(approved.json.status, 'paid');
}

test('wave4 BUG-QA1: catalogId duplicate claim across tenants is 409, no mutation', async () => {
  const app = await startTestApp();
  try {
    const a = await registerWithProject(app, 'cat-a@test.in', 'Catalog A');
    const b = await registerWithProject(app, 'cat-b@test.in', 'Catalog B');

    const claim = await app.call('POST', `/projects/${a.projectId}/catalog`,
      { catalogId: '777666555444' }, a.token);
    assert.equal(claim.status, 200, JSON.stringify(claim.json));
    assert.equal(claim.json.catalogId, '777666555444');

    // Same project re-setting its own id is fine (not a duplicate).
    assert.equal((await app.call('POST', `/projects/${a.projectId}/catalog`,
      { catalogId: '777666555444' }, a.token)).status, 200);

    // Other tenant, same catalogId: 409 and B's project stays unlinked.
    const dupe = await app.call('POST', `/projects/${b.projectId}/catalog`,
      { catalogId: '777666555444' }, b.token);
    assert.equal(dupe.status, 409, JSON.stringify(dupe.json));
    assert.match(dupe.json.message, /catalogId is already connected to another workspace/);
    const bProjects = await app.call('GET', '/projects', undefined, b.token);
    assert.equal(bProjects.json[0].catalogId ?? null, null, 'validate-before-mutate: B untouched');

    // Format still validated; a different id works; clearing frees the id.
    assert.equal((await app.call('POST', `/projects/${b.projectId}/catalog`,
      { catalogId: '../evil' }, b.token)).status, 400);
    assert.equal((await app.call('POST', `/projects/${b.projectId}/catalog`,
      { catalogId: '111222333444' }, b.token)).status, 200);
    assert.equal((await app.call('POST', `/projects/${a.projectId}/catalog`,
      { catalogId: null }, a.token)).status, 200);
    assert.equal((await app.call('POST', `/projects/${b.projectId}/catalog`,
      { catalogId: '777666555444' }, b.token)).status, 200, 'cleared id can be claimed');
  } finally { app.close(); }
});

test('wave4 migration 010: catalog unique index + legacy dedupe', async () => {
  const sql = await read('../db/migrations/010_wave4_catalog_unique.sql');
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS projects_catalog_id_unique/);
  assert.match(sql, /WHERE catalog_id IS NOT NULL AND catalog_id <> ''/);
  assert.match(sql, /UPDATE projects p\s+SET catalog_id = NULL/); // earliest keeps id
});

test('wave4 BUG-QA2: Starter->Growth auto-enables booking defaults; deliberate off respected', async () => {
  const app = await startTestApp();
  try {
    const biz = await registerWithProject(app, 'upgrade@test.in', 'Upgrade Clinic');
    const settings = () => app.call('GET', `/projects/${biz.projectId}/settings`, undefined, biz.token);

    // Starter: forced off, no prompt flag, no completeness booking step.
    let st = await settings();
    assert.equal(st.json.package, 'starter');
    assert.deepEqual(
      [st.json.bookingEnabled, st.json.remindersEnabled, st.json.reviewEnabled],
      [false, false, false]);
    assert.equal(st.json.bookingNeedsEnable, false);
    let comp = await app.call('GET', `/projects/${biz.projectId}/onboarding/completeness`, undefined, biz.token);
    assert.ok(!comp.json.steps.some((x: any) => x.key === 'booking_enabled'));

    // Paid upgrade via approved subscription order: defaults switch on.
    await approvePlan(app, biz.token, 'growth', 'UPI-UPGRADE-1');
    st = await settings();
    assert.equal(st.json.package, 'growth');
    assert.equal(st.json.planAllowsBooking, true);
    assert.deepEqual(
      [st.json.bookingEnabled, st.json.remindersEnabled, st.json.reviewEnabled],
      [true, true, true], 'paid booking feature must not look broken after upgrade');
    assert.equal(st.json.bookingNeedsEnable, false);
    comp = await app.call('GET', `/projects/${biz.projectId}/onboarding/completeness`, undefined, biz.token);
    const step = comp.json.steps.find((x: any) => x.key === 'booking_enabled');
    assert.ok(step && step.done && step.required === false, JSON.stringify(comp.json.steps));

    // Booking API works immediately (no manual toggle needed).
    const contact = await app.call('POST', '/contacts',
      { projectId: biz.projectId, waId: '919000033333', name: 'Meena' }, biz.token);
    assert.equal(contact.status, 201, JSON.stringify(contact.json));
    const booking = await app.call('POST', '/bookings', {
      projectId: biz.projectId, contactId: contact.json.id,
      serviceName: 'Consult', appointmentAt: futureDateTime(3),
    }, biz.token);
    assert.equal(booking.status, 201, JSON.stringify(booking.json));

    // Deliberate off -> prompt surfaces (settings flag + completeness step),
    // and same-plan renewal does NOT override the owner's choice.
    const off = await app.call('PATCH', `/projects/${biz.projectId}/settings`,
      { bookingEnabled: false }, biz.token);
    assert.equal(off.json.bookingEnabled, false);
    assert.equal(off.json.bookingNeedsEnable, true);
    comp = await app.call('GET', `/projects/${biz.projectId}/onboarding/completeness`, undefined, biz.token);
    const offStep = comp.json.steps.find((x: any) => x.key === 'booking_enabled');
    assert.ok(offStep && !offStep.done && /Settings: turn on Booking/.test(offStep.nextAction));
    await approvePlan(app, biz.token, 'growth', 'UPI-RENEW-1');
    st = await settings();
    assert.equal(st.json.bookingEnabled, false, 'renewal respects deliberate off');
    assert.equal(st.json.remindersEnabled, true, 'other toggles untouched by renewal');

    // Growth -> Premium also respects deliberate off.
    await approvePlan(app, biz.token, 'premium', 'UPI-PREMIUM-1');
    assert.equal((await settings()).json.bookingEnabled, false);

    // Downgrade to Starter forces toggles off; re-upgrade re-applies defaults.
    app.ctx.billing.assignPlan(biz.tenantId, 'starter', 'test');
    st = await settings();
    assert.deepEqual(
      [st.json.bookingEnabled, st.json.remindersEnabled, st.json.reviewEnabled],
      [false, false, false]);
    app.ctx.billing.assignPlan(biz.tenantId, 'growth', 'test');
    st = await settings();
    assert.deepEqual(
      [st.json.bookingEnabled, st.json.remindersEnabled, st.json.reviewEnabled],
      [true, true, true]);
  } finally { app.close(); }
});

test('wave4 BUG-QA3: Pages _headers CSP/frame/HSTS/referrer/permissions, FB signup allowed', async () => {
  const headers = await read('../web/public/_headers');
  assert.match(headers, /^\/\*$/m);
  const csp = headers.match(/Content-Security-Policy: (.+)/)?.[1] || '';
  // Embedded signup SDK must keep working.
  assert.match(csp, /script-src 'self' https:\/\/connect\.facebook\.net/);
  assert.match(csp, /frame-src https:\/\/www\.facebook\.com https:\/\/web\.facebook\.com https:\/\/staticxx\.facebook\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/129\.203\.25\.100\.sslip\.io https:\/\/akspira-whatsapp-api\.onrender\.com https:\/\/api\.akspira\.in https:\/\/graph\.facebook\.com/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /Strict-Transport-Security: max-age=31536000; includeSubDomains/);
  assert.match(headers, /Referrer-Policy: strict-origin-when-cross-origin/);
  assert.match(headers, /Permissions-Policy: camera=\(\), microphone=\(\), geolocation=\(\)/);
  // FB.login popup needs opener access; COEP would block FB iframes.
  assert.match(headers, /Cross-Origin-Opener-Policy: same-origin-allow-popups/);
  assert.doesNotMatch(headers, /Cross-Origin-Embedder-Policy/);
  assert.match(headers, /\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/);
});

test('wave4 icons + manifest: real Venue PNGs, linked from index/legal pages', async () => {
  const png = async (rel: string) => {
    const buf = await readFile(new URL(rel, import.meta.url));
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${rel} PNG magic`);
    return buf;
  };
  const touch = await png('../web/public/apple-touch-icon.png');
  const venue = await png('../assets/venue-icon/apple-touch-icon.png');
  assert.ok(touch.equals(venue), 'web apple-touch-icon is the Venue icon, byte for byte');
  assert.equal(touch.readUInt32BE(16), 180); assert.equal(touch.readUInt32BE(20), 180);
  const icon512 = await png('../web/public/icon-512.png');
  assert.equal(icon512.readUInt32BE(16), 512); assert.equal(icon512.readUInt32BE(20), 512);

  const manifest = JSON.parse(await read('../web/public/manifest.webmanifest'));
  assert.equal(manifest.name, 'Akspira WhatsApp');
  assert.deepEqual(manifest.icons.map((i: any) => i.src),
    ['/apple-touch-icon.png', '/icon-512.png', '/favicon.svg']);
  for (const page of ['../web/index.html', '../web/public/privacy.html',
    '../web/public/terms.html', '../web/public/data-deletion.html']) {
    const html = await read(page);
    assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'), page);
    assert.ok(html.includes('rel="apple-touch-icon" href="/apple-touch-icon.png"'), page);
  }
});

test('wave4 legal markdown mirrors live pages; env/README v0.6.0 coverage', async () => {
  for (const [md, html] of [
    ['../docs/privacy-policy.md', '../web/public/privacy.html'],
    ['../docs/terms.md', '../web/public/terms.html'],
  ] as const) {
    const doc = await read(md); const live = await read(html);
    assert.doesNotMatch(doc, /DRAFT|OWNER TO CONFIRM|placeholder/i, md);
    assert.match(doc, /Effective date: 28 December 2026/);
    assert.match(doc, /\+91 91235 40915/);
    assert.match(live, /Effective date: 28 December 2026/);
  }
  const env = await read('../.env.example');
  for (const key of [
    'TRUST_PROXY=1', 'META_PLATFORM_PHONE_NUMBER_ID=', 'META_PLATFORM_WABA_ID=',
    'META_RATE_MARKETING_MILLI_PAISE=86310', 'META_RATE_UTILITY_MILLI_PAISE=11500',
    'META_RATE_AUTHENTICATION_MILLI_PAISE=11500', 'META_RATE_SERVICE_MILLI_PAISE=11500',
    'META_GST_RATE_PERCENT=18', 'META_FREE_SERVICE_PER_MONTH=1000',
    'META_RATES_VERIFIED=false', 'RATE_LIMIT_PER_MINUTE=3000',
    'AUTH_RATE_LIMIT_PER_MINUTE=120', 'MEDIA_MAX_BODY_BYTES=',
    'IDEMPOTENCY_TTL_HOURS=', 'IDEMPOTENCY_MAX_RECORDS=',
  ]) assert.ok(env.includes(key), `.env.example missing ${key}`);

  const readme = await read('../README.md');
  assert.match(readme, /\(v0\.6\.0, pilot hardening\)/);
  for (const key of ['TRUST_PROXY', 'META_PLATFORM_PHONE_NUMBER_ID', 'META_GST_RATE_PERCENT',
    'META_FREE_SERVICE_PER_MONTH', 'RATE_LIMIT_PER_MINUTE', 'AUTH_RATE_LIMIT_PER_MINUTE',
    'META_RATE_<CAT>_MILLI_PAISE']) {
    assert.ok(readme.includes(key), `README missing ${key}`);
  }
  assert.doesNotMatch(readme, /DRAFT FOR OWNER REVIEW/);
});
