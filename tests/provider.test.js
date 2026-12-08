import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../services/provider/src/app.js';
import { database, configuration, auth, internalAuth, ids } from './helpers.js';

async function setup(t, config = configuration()) {
  const pool = await database('provider');
  t.after(() => pool.end());
  return { api: request(createApp({ pool, config })), pool };
}
const provider = { userId: ids.user, name: 'Frizerstvo Neo', description: 'Moško in žensko striženje' };
const contact = { type: 'email', value: 'neo@example.com' };

test('Provider lifecycle exercises all eight planned operations', async t => {
  const { api } = await setup(t);
  await api.get('/health').expect(200);
  const { body: item } = await api.post('/providers').set(auth).send(provider).expect(201);
  assert.equal(item.userId, ids.user);
  const list = await api.get(`/providers?userId=${ids.user}&limit=1`).set(internalAuth).expect(200);
  assert.deepEqual(list.body.map(row => row.id), [item.id]);
  const { body: added } = await api.post(`/providers/${item.id}/contacts`).set(auth).send(contact).expect(201);
  const detail = await api.get(`/providers/${item.id}`).expect(200);
  assert.equal(detail.body.contacts.length, 1);
  await api.put(`/providers/${item.id}`).set(auth).send({ name: 'Novo ime' }).expect(200);
  const changed = await api.put(`/providers/${item.id}/contacts/${added.id}`).set(auth).send({ type: 'phone', value: '+38640123456' }).expect(200);
  assert.equal(changed.body.type, 'phone');
  await api.delete(`/providers/${item.id}/contacts/${added.id}`).set(auth).expect(204);
  await api.delete(`/providers/${item.id}/contacts/${added.id}`).set(auth).expect(404);
  await api.delete(`/providers/${item.id}`).set(auth).expect(204);
  await api.get(`/providers/${item.id}`).expect(404);
});

test('Provider checks User, ownership, Catalog services and unavailable peers', async t => {
  const { api, pool } = await setup(t);
  await api.post('/providers').send(provider).expect(401);
  await api.post('/providers').set(auth).send({ ...provider, userId: ids.other }).expect(403);
  await api.post('/providers').set(internalAuth).send({ ...provider, userId: ids.other }).expect(404);
  await api.post('/providers').set(auth).send({ ...provider, name: '' }).expect(400);
  await api.get('/providers/invalid').expect(400);
  const { body: item } = await api.post('/providers').set(internalAuth).send(provider).expect(201);
  await api.post(`/providers/${item.id}/contacts`).set(auth).send({ type: 'fax', value: '1' }).expect(400);
  await api.put(`/providers/${item.id}/contacts/${ids.other}`).set(auth).send(contact).expect(404);
  const busy = await setup(t, configuration({ fetch: async url => url.pathname === '/services' ? Response.json([{ id: ids.service }])
    : Response.json({ id: ids.user, name: 'Gal' }) }));
  const { body: owned } = await busy.api.post('/providers').set(auth).send(provider).expect(201);
  await busy.api.delete(`/providers/${owned.id}`).set(auth).expect(409);
  const offline = await setup(t, configuration({ fetch: async () => { throw new Error('offline'); } }));
  await offline.api.post('/providers').set(auth).send(provider).expect(503);
  assert.equal((await offline.pool.query('SELECT * FROM providers')).rows.length, 0);
  assert.equal((await pool.query('SELECT * FROM providers')).rows.length, 1);
});
