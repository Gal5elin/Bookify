import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../services/booking/src/app.js';
import { database, configuration, auth, internalAuth, ids } from './helpers.js';

// A small in-memory Availability and Notification are enough to follow the booking flow.
function peers(base = configuration()) {
  const state = { slot: { id: ids.slot, serviceId: ids.service, providerId: ids.provider, status: 'free', bookingId: null }, notify: 'up', sent: [] };
  const fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    const { slot } = state;
    if (url.pathname === `/slots/${ids.slot}`) return Response.json(slot);
    if (url.pathname === `/slots/${ids.slot}/reserve`) {
      if (slot.bookingId ? slot.bookingId !== body.bookingId : slot.status !== 'free') return Response.json({ error: 'Slot is not available' }, { status: 409 });
      Object.assign(slot, { status: 'reserved', bookingId: body.bookingId });
      return Response.json(slot);
    }
    if (url.pathname === `/slots/${ids.slot}/release`) {
      if (slot.status === 'reserved' && slot.bookingId !== body.bookingId) return Response.json({ error: 'Slot is reserved by another booking' }, { status: 409 });
      Object.assign(slot, { status: 'free', bookingId: null });
      return Response.json(slot);
    }
    if (url.pathname === '/notifications') {
      if (state.notify === 'offline') throw new Error('offline');
      if (state.notify === 'disabled') return Response.json({ error: 'Notifications disabled by user' }, { status: 409 });
      state.sent.push(body);
      return Response.json({ id: randomUUID(), ...body, read: false, createdAt: new Date().toISOString() }, { status: 201 });
    }
    return base.fetch(url, options);
  };
  return { state, config: { ...base, fetch } };
}
async function setup(t, { state, config } = peers()) {
  const pool = await database('booking');
  t.after(() => pool.end());
  return { api: request(createApp({ pool, config }).callback()), pool, state };
}

test('Booking lifecycle reserves the slot, notifies, and releases on cancellation', async t => {
  const { api, state } = await setup(t);
  await api.get('/health').expect(200);
  const { body: item } = await api.post('/bookings').set(auth).send({ slotId: ids.slot, note: 'Prosim kratko' }).expect(201);
  assert.equal(item.status, 'confirmed');
  assert.equal(item.notificationStatus, 'sent');
  assert.equal(state.slot.bookingId, item.id);
  assert.equal(state.sent.length, 1);
  const list = await api.get(`/bookings?userId=${ids.user}`).set(auth).expect(200);
  assert.equal(list.body.length, 1);
  await api.get(`/bookings/${item.id}`).set(internalAuth).expect(200);
  assert.equal(state.sent.length, 1, 'reading a booking must not send a notification');
  assert.equal((await api.put(`/bookings/${item.id}/note`).set(auth).send({ note: 'Nova opomba' }).expect(200)).body.note, 'Nova opomba');
  await api.delete(`/bookings/${item.id}/note`).set(auth).expect(204);
  assert.equal((await api.get(`/bookings/${item.id}`).set(auth).expect(200)).body.note, null);
  await api.post(`/bookings/${item.id}/notifications`).set(auth).expect(201);
  await api.delete(`/bookings/${item.id}`).set(auth).expect(409);
  await api.put(`/bookings/${item.id}/status`).set(auth).send({ status: 'confirmed' }).expect(200);
  const cancelled = await api.put(`/bookings/${item.id}/status`).set(auth).send({ status: 'cancelled' }).expect(200);
  assert.equal(cancelled.body.status, 'cancelled');
  assert.equal(state.slot.status, 'free');
  assert.equal(state.sent.at(-1).message, 'Rezervacija je odpovedana.');
  await api.patch(`/bookings/${item.id}/cancel`).set(auth).expect(200);
  assert.equal(state.sent.length, 3, 'repeated cancellation is safe and silent');
  await api.put(`/bookings/${item.id}/status`).set(auth).send({ status: 'confirmed' }).expect(409);
  await api.delete(`/bookings/${item.id}`).set(auth).expect(204);
  await api.get(`/bookings/${item.id}`).set(auth).expect(404);
});

test('Booking rejects double booking and keeps bookings when Notification is down', async t => {
  const { api, state, pool } = await setup(t);
  const { body: first } = await api.post('/bookings').set(auth).send({ slotId: ids.slot }).expect(201);
  await api.post('/bookings').set(auth).send({ slotId: ids.slot }).expect(409);
  // Simulate a concurrent request that saw the slot as free before it was reserved.
  state.slot.status = 'free';
  await api.post('/bookings').set(auth).send({ slotId: ids.slot }).expect(409);
  state.slot.status = 'reserved';
  const statuses = (await pool.query('SELECT status FROM bookings ORDER BY created_at')).rows.map(row => row.status);
  assert.deepEqual(statuses.sort(), ['confirmed', 'failed']);
  await api.patch(`/bookings/${first.id}/cancel`).set(auth).expect(200);
  state.notify = 'offline';
  const { body: second } = await api.post('/bookings').set(auth).send({ slotId: ids.slot }).expect(201);
  assert.equal(second.status, 'confirmed');
  assert.equal(second.notificationStatus, 'failed');
  await api.post(`/bookings/${second.id}/notifications`).set(auth).expect(503);
  state.notify = 'disabled';
  await api.post(`/bookings/${second.id}/notifications`).set(auth).expect(409);
  assert.equal((await api.get(`/bookings/${second.id}`).set(auth)).body.notificationStatus, 'disabled');
  state.notify = 'up';
  await api.post(`/bookings/${second.id}/notifications`).set(auth).expect(201);
});

test('Booking validates input, ownership and unavailable peers', async t => {
  const { api } = await setup(t);
  await api.post('/bookings').send({ slotId: ids.slot }).expect(401);
  await api.post('/bookings').set(internalAuth).send({ slotId: ids.slot }).expect(401);
  await api.post('/bookings').set(auth).send({ slotId: 'invalid' }).expect(400);
  await api.post('/bookings').set(auth).send({ slotId: ids.other }).expect(404);
  await api.get('/bookings').set(auth).expect(400);
  await api.get(`/bookings?userId=${ids.other}`).set(auth).expect(403);
  const offline = await setup(t, { config: configuration({ fetch: async () => { throw new Error('offline'); } }) });
  await offline.api.post('/bookings').set(auth).send({ slotId: ids.slot }).expect(503);
  assert.equal((await offline.pool.query('SELECT * FROM bookings')).rows.length, 0);
});
