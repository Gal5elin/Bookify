import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../services/user/src/app.js';
import { database, configuration, internalAuth, ids } from './helpers.js';

async function setup(t, config = configuration()) {
  const pool = await database('user');
  t.after(() => pool.end());
  return { api: request(createApp({ pool, config })), pool };
}
const credentials = { name: 'Gal', email: 'Gal@example.com', password: 'password123' };

test('User lifecycle: register, login, read, update, password change, logout, delete', async t => {
  const { api, pool } = await setup(t);
  await api.get('/health').expect(200);
  const { body: user } = await api.post('/users/register').send(credentials).expect(201);
  assert.equal(user.email, 'gal@example.com');
  assert.equal(user.password_hash, undefined);
  const stored = (await pool.query('SELECT password_hash FROM users')).rows[0];
  assert.notEqual(stored.password_hash, credentials.password);
  await api.post('/users/register').send(credentials).expect(409);
  await api.post('/users/login').send({ email: credentials.email, password: 'incorrect' }).expect(401);
  const login = async password => (await api.post('/users/login').send({ email: credentials.email, password }).expect(200)).body;
  const session = await login(credentials.password);
  let headers = { Authorization: `Bearer ${session.token}` };
  assert.notEqual((await pool.query('SELECT token_hash FROM sessions')).rows[0].token_hash, session.token);
  await api.get('/users').expect(401);
  const users = await api.get('/users?limit=1').set(internalAuth).expect(200);
  assert.equal(users.body.length, 1);
  await api.get('/users/me').set(headers).expect(200);
  await api.get(`/users/${user.id}`).set(headers).expect(200);
  await api.get(`/users/${ids.other}`).set(headers).expect(403);
  await api.put(`/users/${user.id}`).set(headers).send({ name: 'Gal updated', email: user.email }).expect(200);
  await api.put(`/users/${user.id}/password`).set(headers).send({ currentPassword: 'wrongpass', newPassword: 'newpassword123' }).expect(403);
  await api.put(`/users/${user.id}/password`).set(headers).send({ currentPassword: credentials.password, newPassword: 'newpassword123' }).expect(200);
  await api.get('/users/me').set(headers).expect(401);
  const next = await login('newpassword123');
  headers = { Authorization: `Bearer ${next.token}` };
  await api.delete(`/users/${user.id}/sessions/${next.sessionId}`).set(headers).expect(204);
  await api.get('/users/me').set(headers).expect(401);
  const last = await login('newpassword123');
  await api.delete(`/users/${user.id}`).set({ Authorization: `Bearer ${last.token}` }).expect(204);
  assert.equal((await pool.query('SELECT * FROM sessions')).rows.length, 0);
});

test('User validation and failed Provider lookup do not delete accounts', async t => {
  let providerResponse = Response.json([{ id: ids.provider }]);
  const { api, pool } = await setup(t, configuration({ fetch: async () => providerResponse.clone() }));
  await api.post('/users/register').send({ ...credentials, password: 'short' }).expect(400);
  await api.post('/users/register').send({ ...credentials, admin: true }).expect(400);
  const { body: user } = await api.post('/users/register').send(credentials).expect(201);
  const { body: login } = await api.post('/users/login').send(credentials).expect(400); // Login rejects unrelated fields.
  assert.ok(login.error);
  const session = (await api.post('/users/login').send({ email: credentials.email, password: credentials.password }).expect(200)).body;
  const headers = { Authorization: `Bearer ${session.token}` };
  await api.delete(`/users/${user.id}`).set(headers).expect(409);
  providerResponse = Response.json({}, { status: 500 });
  await api.delete(`/users/${user.id}`).set(headers).expect(503);
  assert.equal((await pool.query('SELECT * FROM users')).rows.length, 1);
  await api.get('/users/not-an-id').set(internalAuth).expect(400);
  await api.get('/users?limit=101').set(internalAuth).expect(400);
  await api.post('/users/register').set('Content-Type', 'application/json').send('{').expect(400);
});
