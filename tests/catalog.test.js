import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../services/catalog/src/app.js';
import { database, configuration, auth, ids } from './helpers.js';

async function setup(t, config = configuration()) {
  const pool = await database('catalog');
  const app = createApp({ pool, config });
  t.after(async () => { await app.close(); await pool.end(); });
  const send = async (method, url, payload, headers = auth) => app.inject({ method, url, payload, headers });
  return { send, pool };
}
const service = { providerId: ids.provider, name: 'Striženje', price: 19.99, duration: 30, imageUrl: 'https://example.com/image.jpg' };

test('Catalog lifecycle exercises all eight planned operations', async t => {
  const { send } = await setup(t);
  assert.equal((await send('GET', '/health')).statusCode, 200);
  const created = await send('POST', '/services', service);
  assert.equal(created.statusCode, 201, created.body);
  const item = created.json();
  assert.equal(item.price, 19.99);
  const list = await send('GET', `/services?providerId=${ids.provider}`);
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().length, 1);
  assert.equal((await send('GET', `/services/${item.id}`)).statusCode, 200);
  const copy = await send('POST', `/services/${item.id}/copies`, { name: 'Kopija' });
  assert.equal(copy.statusCode, 201, copy.body);
  assert.notEqual(copy.json().id, item.id);
  const update = await send('PUT', `/services/${item.id}`, { ...service, name: 'Novo ime' });
  assert.equal(update.statusCode, 200, update.body);
  const priced = await send('PUT', `/services/${item.id}/price`, { price: 22.50 });
  assert.equal(priced.statusCode, 200, priced.body);
  assert.equal(priced.json().price, 22.50);
  assert.equal((await send('DELETE', `/services/${item.id}/image`)).statusCode, 204);
  assert.equal((await send('GET', `/services/${item.id}`)).json().imageUrl, null);
  assert.equal((await send('DELETE', `/services/${item.id}`)).statusCode, 204);
  assert.equal((await send('GET', `/services/${item.id}`)).statusCode, 404);
});

test('Catalog validates data, ownership and unavailable peers', async t => {
  const { send, pool } = await setup(t);
  assert.equal((await send('POST', '/services', service, {})).statusCode, 401);
  assert.equal((await send('POST', '/services', { ...service, price: -1 })).statusCode, 400);
  assert.equal((await send('POST', '/services', { ...service, price: 1.234 })).statusCode, 400);
  assert.equal((await send('POST', '/services', { ...service, price: 1.23001 })).statusCode, 400);
  assert.equal((await send('POST', '/services', { ...service, duration: 0 })).statusCode, 400);
  assert.equal((await send('POST', '/services', { ...service, providerId: ids.other })).statusCode, 404);
  assert.equal((await send('GET', '/services?limit=abc')).statusCode, 400);
  assert.equal((await send('GET', '/services/no')).statusCode, 400);
  const forbidden = await setup(t, configuration({ fetch: async url => url.pathname === '/users/me' ? Response.json({ id: ids.user }) : Response.json({ id: ids.provider, userId: ids.other }) }));
  assert.equal((await forbidden.send('POST', '/services', service)).statusCode, 403);
  const offline = await setup(t, configuration({ fetch: async () => { throw new Error('offline'); } }));
  assert.equal((await offline.send('POST', '/services', service)).statusCode, 503);
  assert.equal((await pool.query('SELECT * FROM services')).rows.length, 0);
});
