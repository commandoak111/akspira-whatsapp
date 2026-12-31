import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, futureDateTime } from './helpers.ts';

async function sim(app: Awaited<ReturnType<typeof startTestApp>>, token: string, contactId: string, text: string) {
  const r = await app.call('POST', '/flows/simulate', { contactId, text }, token);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

test('dental booking happy path: hi -> price -> book -> name -> treatment -> datetime -> confirm + jobs', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const id = app.seeded.contact.id;
    let r = await sim(app, token, id, 'hi');
    assert.match(r.replies[0].body, /welcome/);
    assert.deepEqual(r.replies[0].buttons, ['Price List', 'Book Appointment', 'Location & Timings']);
    r = await sim(app, token, id, 'Price List');
    assert.match(r.replies[0].body, /Cleaning.*Rs\.999/);
    r = await sim(app, token, id, 'Location & Timings');
    assert.match(r.replies[0].body, /Anna Nagar/);
    r = await sim(app, token, id, 'Book Appointment');
    assert.match(r.replies[0].body, /peru/);
    r = await sim(app, token, id, 'Karuna');
    assert.match(r.replies[0].body, /service/);
    r = await sim(app, token, id, '1');
    assert.match(r.replies[0].body, /Cleaning select/);
    r = await sim(app, token, id, futureDateTime(10));
    assert.match(r.replies[0].body, /Confirmed nga, Karuna/);
    assert.ok(r.booking?.id);
    const bookings = await app.call('GET', '/bookings', undefined, token);
    // Wave3 seed ships 7 mock bookings; this flow adds the 8th.
    assert.equal(bookings.json.length, 8);
    assert.ok(bookings.json.some((b: any) => b.customerName === 'Karuna' && b.treatment === 'Cleaning'));
    const jobs = await app.call('GET', '/jobs', undefined, token);
    const names = jobs.json.map((j: any) => j.name);
    assert.ok(names.includes('appointment.reminder'));
    assert.ok(names.includes('appointment.review-request'));
  } finally { app.close(); }
});

test('flow invalid service and past datetime reprompt, then succeed', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const id = app.seeded.contact.id;
    await sim(app, token, id, 'book');
    await sim(app, token, id, 'Anitha');
    let r = await sim(app, token, id, 'haircut');
    assert.match(r.replies[0].body, /Puriyala/);
    r = await sim(app, token, id, 'Root Canal');
    assert.match(r.replies[0].body, /Root Canal select/);
    r = await sim(app, token, id, '2020-01-01 10:30 AM');
    assert.match(r.replies[0].body, /past/);
    r = await sim(app, token, id, 'not a date');
    assert.match(r.replies[0].body, /puriyala/i);
    r = await sim(app, token, id, futureDateTime(5));
    assert.match(r.replies[0].body, /Confirmed/);
  } finally { app.close(); }
});

test('STOP opts out permanently, silence after, START opts back in', async () => {
  const app = await startTestApp();
  try {
    const token = await app.login();
    const id = app.seeded.contact.id;
    let r = await sim(app, token, id, 'STOP');
    assert.equal(r.optedOut, true);
    const contact = await app.call('GET', `/contacts/${id}`, undefined, token);
    assert.equal(contact.json.optedIn, false);
    r = await sim(app, token, id, 'hi');
    assert.deepEqual(r.replies, []);
    // Direct send must also be blocked
    const send = await app.call('POST', '/messages/send', { contactId: id, body: 'offer' }, token);
    assert.equal(send.status, 403);
    r = await sim(app, token, id, 'START');
    assert.match(r.replies[0].body, /welcome/);
    assert.equal((await app.call('GET', `/contacts/${id}`, undefined, token)).json.optedIn, true);
  } finally { app.close(); }
});
