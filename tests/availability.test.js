import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../services/availability/src/app.js';
import { database, configuration, auth, internalAuth, ids } from './helpers.js';

async function setup(t, config = configuration()) {
  const pool = await database('availability');
  const app = createApp({ pool, config });
  t.after(async () => { await app.close(); await pool.end(); });
  const send = async (method, url, payload, headers = auth) => app.inject({ method, url, payload, headers });
  return { send, pool };
}
const later = hours => new Date(Date.now() + hours * 3600000).toISOString();
const slot = { serviceId: ids.service, startsAt: later(24) };

test('Availability lifecycle exercises all eight planned operations', async t => {
  const { send } = await setup(t);
  assert.equal((await send('GET', '/health')).statusCode, 200);
  const created = await send('POST', '/slots', slot);
  assert.equal(created.statusCode, 201, created.body);
  const item = created.json();
  assert.equal(item.providerId, ids.provider);
  assert.equal(new Date(item.endsAt) - new Date(item.startsAt), 30 * 60000);
  assert.equal((await send('GET', `/slots?providerId=${ids.provider}&status=free`)).json().length, 1);
  assert.equal((await send('GET', `/slots/${item.id}`)).statusCode, 200);
  const moved = await send('PUT', `/slots/${item.id}`, { startsAt: later(48) });
  assert.equal(moved.statusCode, 200, moved.body);
  assert.equal((await send('PUT', `/slots/${item.id}/status`, { status: 'blocked' })).json().status, 'blocked');
  assert.equal((await send('POST', `/slots/${item.id}/reserve`, { bookingId: ids.booking }, internalAuth)).statusCode, 409);
  await send('PUT', `/slots/${item.id}/status`, { status: 'free' });
  const reserved = await send('POST', `/slots/${item.id}/reserve`, { bookingId: ids.booking }, internalAuth);
  assert.equal(reserved.statusCode, 200, reserved.body);
  assert.equal(reserved.json().bookingId, ids.booking);
  assert.equal((await send('POST', `/slots/${item.id}/reserve`, { bookingId: ids.booking }, internalAuth)).statusCode, 200);
  assert.equal((await send('POST', `/slots/${item.id}/reserve`, { bookingId: ids.other }, internalAuth)).statusCode, 409);
  assert.equal((await send('PUT', `/slots/${item.id}`, { startsAt: later(72) })).statusCode, 409);
  assert.equal((await send('PUT', `/slots/${item.id}/status`, { status: 'blocked' })).statusCode, 409);
  assert.equal((await send('DELETE', `/slots/${item.id}`)).statusCode, 409);
  assert.equal((await send('DELETE', `/slots/${item.id}/reservation?bookingId=${ids.other}`, undefined, internalAuth)).statusCode, 409);
  assert.equal((await send('DELETE', `/slots/${item.id}/reservation?bookingId=${ids.booking}`, undefined, internalAuth)).statusCode, 204);
  const released = await send('POST', `/slots/${item.id}/release`, { bookingId: ids.booking }, internalAuth);
  assert.equal(released.json().status, 'free');
  assert.equal((await send('DELETE', `/slots/${item.id}`)).statusCode, 204);
  assert.equal((await send('GET', `/slots/${item.id}`)).statusCode, 404);
});

test('Availability validates time, overlap, ownership, internal access and unavailable peers', async t => {
  const { send, pool } = await setup(t);
  assert.equal((await send('POST', '/slots', slot, {})).statusCode, 401);
  assert.equal((await send('POST', '/slots', { ...slot, startsAt: later(-1) })).statusCode, 400);
  assert.equal((await send('POST', '/slots', { ...slot, startsAt: 'tomorrow' })).statusCode, 400);
  assert.equal((await send('POST', '/slots', { ...slot, serviceId: ids.other })).statusCode, 404);
  assert.equal((await send('GET', '/slots')).statusCode, 400);
  assert.equal((await send('POST', '/slots', slot)).statusCode, 201);
  assert.equal((await send('POST', '/slots', { ...slot, startsAt: new Date(Date.parse(slot.startsAt) + 10 * 60000).toISOString() })).statusCode, 409);
  const [item] = (await pool.query('SELECT id FROM slots')).rows;
  assert.equal((await send('POST', `/slots/${item.id}/reserve`, { bookingId: ids.booking })).statusCode, 401);
  const forbidden = await setup(t, configuration({ fetch: async url => url.pathname === '/users/me' ? Response.json({ id: ids.user })
    : url.pathname.startsWith('/services/') ? Response.json({ id: ids.service, providerId: ids.provider, duration: 30 }) : Response.json({ id: ids.provider, userId: ids.other }) }));
  assert.equal((await forbidden.send('POST', '/slots', slot)).statusCode, 403);
  const offline = await setup(t, configuration({ fetch: async () => { throw new Error('offline'); } }));
  assert.equal((await offline.send('POST', '/slots', slot)).statusCode, 503);
  assert.equal((await offline.pool.query('SELECT * FROM slots')).rows.length, 0);
});
