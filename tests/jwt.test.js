import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { createToken, verifyToken, actor } from '@bookify/shared';
import { createApp as userApp } from '../services/user/src/app.js';
import { createApp as catalogApp } from '../services/catalog/src/app.js';
import { createApp as notificationApp } from '../services/notification/src/app.js';
import { createApp as providerApp } from '../services/provider/src/app.js';
import { createApp as availabilityApp } from '../services/availability/src/app.js';
import { createApp as bookingApp } from '../services/booking/src/app.js';
import { database, configuration, ids, jwtSecret } from './helpers.js';

// Sign deliberately malformed payloads to check required claims, not just signatures.
function signed(payload, secret = jwtSecret, alg = 'HS256') {
  const header = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = alg === 'none' ? '' : createHmac(alg === 'HS512' ? 'sha512' : 'sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}
const now = Math.floor(Date.now() / 1000);
const claims = { sub: ids.user, name: 'Gal', iat: now, exp: now + 86400, jti: ids.booking, iss: 'bookify-user', aud: 'bookify-services' };

test('JWT includes required claims, unique session ID and fixed issuer/audience', () => {
  const config = configuration();
  const token = createToken({ id: ids.user, name: 'Gal' }, ids.booking, config);
  assert.equal(token.split('.').length, 3);
  const payload = verifyToken(token, config);
  assert.equal(payload.sub, ids.user);
  assert.equal(payload.name, 'Gal');
  assert.equal(payload.jti, ids.booking);
  assert.equal(payload.iss, 'bookify-user');
  assert.equal(payload.aud, 'bookify-services');
  assert.equal(payload.exp - payload.iat, 86400);
});

test('JWT rejects tampering, wrong algorithms, missing claims and expired tokens before remote calls', async () => {
  const valid = signed(claims);
  const tampered = `${valid.split('.')[0]}.${Buffer.from(JSON.stringify({ ...claims, sub: ids.other })).toString('base64url')}.${valid.split('.')[2]}`;
  const invalid = [
    'not-a-token', 'a'.repeat(64), tampered,
    signed(claims, 'another-secret-at-least-32-characters'),
    signed(claims, jwtSecret, 'none'), signed(claims, jwtSecret, 'HS512'),
    signed({ ...claims, iss: 'other' }), signed({ ...claims, aud: 'other' }),
    signed({ ...claims, sub: 'invalid' }), signed({ ...claims, jti: 'invalid' }),
    signed({ ...claims, name: 123 }), signed({ ...claims, iat: now + 3600, exp: now + 7200 }),
    signed({ ...claims, exp: now + 86401 }),
  ];
  for (const field of ['sub', 'name', 'iat', 'exp', 'jti']) {
    const missing = { ...claims }; delete missing[field]; invalid.push(signed(missing));
  }
  let calls = 0;
  const config = configuration({ fetch: async () => { calls++; throw new Error('Must not call remote service'); } });
  for (const token of invalid) {
    await assert.rejects(() => actor({ authorization: `Bearer ${token}` }, config, 'user'), error => error.status === 401 && error.code === 'INVALID_TOKEN');
  }
  const expired = signed({ ...claims, iat: now - 7200, exp: now - 3600 });
  await assert.rejects(() => actor({ authorization: `Bearer ${expired}` }, config, 'user'), error => error.status === 401 && error.code === 'TOKEN_EXPIRED');
  assert.equal(calls, 0);
});

test('All three APIs reject expired and invalid JWTs with machine-readable 401 responses', async t => {
  const pools = await Promise.all(['user', 'catalog', 'notification'].map(database));
  const config = configuration();
  const user = request(userApp({ pool: pools[0], config }));
  const catalog = catalogApp({ pool: pools[1], config });
  const notification = request(notificationApp({ pool: pools[2], config }).callback());
  t.after(async () => { await catalog.close(); await Promise.all(pools.map(pool => pool.end())); });
  const check = async token => {
    const headers = { authorization: `Bearer ${token}` };
    const a = await user.get('/users/me').set(headers);
    const b = await catalog.inject({ method: 'PUT', url: `/services/${ids.provider}/price`, headers, payload: { price: 20 } });
    const c = await notification.get(`/notifications?userId=${ids.user}`).set(headers);
    return [{ status: a.status, body: a.body }, { status: b.statusCode, body: b.json() }, { status: c.status, body: c.body }];
  };
  for (const [token, code] of [[signed(claims, 'wrong-key'), 'INVALID_TOKEN'], [signed({ ...claims, iat: now - 7200, exp: now - 3600 }), 'TOKEN_EXPIRED']]) {
    for (const response of await check(token)) { assert.equal(response.status, 401); assert.equal(response.body.code, code); }
  }
});

test('JWT session revocation after logout and password change applies to all three services', async t => {
  const pools = await Promise.all(['user', 'catalog', 'notification'].map(database));
  const config = configuration();
  const user = request(userApp({ pool: pools[0], config }));
  const peerConfig = configuration({ fetch: async (url, options) => {
    assert.equal(url.pathname, '/users/me');
    const response = await user.get('/users/me').set('Authorization', options.headers.authorization);
    return Response.json(response.body, { status: response.status });
  } });
  const catalog = catalogApp({ pool: pools[1], config: peerConfig });
  const notification = request(notificationApp({ pool: pools[2], config: peerConfig }).callback());
  t.after(async () => { await catalog.close(); await Promise.all(pools.map(pool => pool.end())); });
  const details = { name: 'Gal', email: 'jwt@example.com', password: 'password123' };
  const { body: account } = await user.post('/users/register').send(details).expect(201);
  const login = async password => (await user.post('/users/login').send({ email: details.email, password }).expect(200)).body;
  const session = await login(details.password);
  const payload = verifyToken(session.token, config);
  assert.equal(payload.sub, account.id);
  assert.equal(payload.name, details.name);
  assert.equal(payload.jti, session.sessionId);
  const check = async (token, revoked) => {
    const headers = { authorization: `Bearer ${token}` };
    const a = await user.get('/users/me').set(headers);
    const b = await catalog.inject({ method: 'PUT', url: `/services/${ids.provider}/price`, headers, payload: { price: 20 } });
    const c = await notification.get(`/notifications?userId=${account.id}`).set(headers);
    assert.equal(a.status, revoked ? 401 : 200);
    assert.equal(b.statusCode, revoked ? 401 : 404); // Valid authentication; no catalog record exists.
    assert.equal(c.status, revoked ? 401 : 200);
    if (revoked) for (const body of [a.body, b.json(), c.body]) assert.equal(body.code, 'SESSION_REVOKED');
  };
  await check(session.token, false);
  await user.delete(`/users/${account.id}/sessions/${session.sessionId}`).set('Authorization', `Bearer ${session.token}`).expect(204);
  await check(session.token, true);
  const next = await login(details.password);
  await user.put(`/users/${account.id}/password`).set('Authorization', `Bearer ${next.token}`).send({ currentPassword: details.password, newPassword: 'newpassword123' }).expect(200);
  await check(next.token, true);
  const last = await login('newpassword123');
  assert.notEqual(last.token, next.token);
  await check(last.token, false);
});

test('Provider, Availability and Booking reject expired and invalid JWTs with machine-readable 401 responses', async t => {
  const pools = await Promise.all(['provider', 'availability', 'booking'].map(database));
  const config = configuration();
  const provider = request(providerApp({ pool: pools[0], config }));
  const availability = availabilityApp({ pool: pools[1], config });
  const booking = request(bookingApp({ pool: pools[2], config }).callback());
  t.after(async () => { await availability.close(); await Promise.all(pools.map(pool => pool.end())); });
  for (const [token, code] of [[signed(claims, 'wrong-key'), 'INVALID_TOKEN'], [signed({ ...claims, iat: now - 7200, exp: now - 3600 }), 'TOKEN_EXPIRED']]) {
    const headers = { authorization: `Bearer ${token}` };
    const a = await provider.post('/providers').set(headers).send({ userId: ids.user, name: 'Neo' });
    const b = await availability.inject({ method: 'POST', url: '/slots', headers, payload: { serviceId: ids.service, startsAt: new Date(Date.now() + 86400000).toISOString() } });
    const c = await booking.get(`/bookings?userId=${ids.user}`).set(headers);
    for (const [status, body] of [[a.status, a.body], [b.statusCode, b.json()], [c.status, c.body]]) { assert.equal(status, 401); assert.equal(body.code, code); }
  }
});
