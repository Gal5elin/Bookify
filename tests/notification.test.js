import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../services/notification/src/app.js';
import { database, configuration, auth, internalAuth, ids } from './helpers.js';

async function setup(t, config = configuration()) {
  const pool = await database('notification');
  t.after(() => pool.end());
  return { api: request(createApp({ pool, config }).callback()), pool };
}
const notification = { userId: ids.user, bookingId: ids.booking, message: 'Rezervacija potrjena' };

test('Notification lifecycle exercises settings, reads and deletion', async t => {
  const { api } = await setup(t);
  await api.get('/health').expect(200);
  const { body: item } = await api.post('/notifications').set(internalAuth).send(notification).expect(201);
  assert.equal(item.read, false);
  await api.post('/notification-settings').set(auth).send({ userId: ids.user, enabled: true }).expect(201);
  await api.post('/notification-settings').set(auth).send({ userId: ids.user, enabled: true }).expect(409);
  const list = await api.get(`/notifications?userId=${ids.user}`).set(auth).expect(200);
  assert.equal(list.body.length, 1);
  await api.get(`/notifications/${item.id}`).set(auth).expect(200);
  const read = await api.put(`/notifications/${item.id}/read`).set(auth).send({ read: true }).expect(200);
  assert.equal(read.body.read, true);
  await api.patch(`/notifications/${item.id}/read`).set(auth).send({ read: false }).expect(200);
  await api.put(`/notification-settings/${ids.user}`).set(auth).send({ enabled: false }).expect(200);
  await api.post('/notifications').set(internalAuth).send(notification).expect(409);
  await api.delete(`/notification-settings/${ids.user}`).set(auth).expect(204);
  await api.post('/notifications').set(internalAuth).send(notification).expect(201);
  await api.delete(`/notifications/${item.id}`).set(auth).expect(204);
  await api.get(`/notifications/${item.id}`).set(auth).expect(404);
});

test('Notification rejects unauthorized users, invalid references and unavailable Booking', async t => {
  const { api, pool } = await setup(t);
  await api.post('/notifications').set(auth).send(notification).expect(401);
  await api.post('/notifications').set(internalAuth).send({ ...notification, userId: ids.other }).expect(400);
  await api.post('/notifications').set(internalAuth).send({ ...notification, bookingId: ids.other }).expect(404);
  await api.get(`/notifications?userId=${ids.other}`).set(auth).expect(403);
  await api.get('/notifications').set(auth).expect(400);
  await api.post('/notification-settings').set(auth).send({ userId: ids.other, enabled: true }).expect(403);
  await api.put(`/notification-settings/${ids.user}`).set(auth).send({ enabled: true }).expect(404);
  await api.post('/notifications').set(internalAuth).send({ ...notification, userId: 'invalid' }).expect(400);
  const offline = await setup(t, configuration({ fetch: async () => { throw new Error('offline'); } }));
  await offline.api.post('/notifications').set(internalAuth).send(notification).expect(503);
  assert.equal((await pool.query('SELECT * FROM notifications')).rows.length, 0);
});
