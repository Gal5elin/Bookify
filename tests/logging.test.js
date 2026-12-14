import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import SwaggerParser from '@apidevtools/swagger-parser';
import request from 'supertest';
import { correlation, formatLog } from '@bookify/shared';
import { createApp as loggingApp } from '../services/logging/src/app.js';
import { createApp as bookingApp } from '../services/booking/src/app.js';
import { database, configuration, auth, internalAuth, ids } from './helpers.js';

function memoryLogger(service) {
  const entries = [];
  const write = level => message => entries.push({ level, message, service });
  return { entries, info: write('INFO'), warn: write('WARN'), error: write('ERROR') };
}
const entry = (overrides = {}) => ({ id: randomUUID(), timestamp: '2026-12-15T16:26:04.797Z', level: 'INFO', url: 'http://localhost:3006/bookings',
  correlationId: 'demo-123', service: 'bookify-booking', message: 'Klic storitve POST /bookings', ...overrides });

test('Log lines follow the agreed structure and unsafe correlation IDs are replaced', () => {
  const line = formatLog(entry());
  assert.match(line, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} INFO http:\/\/localhost:3006\/bookings Correlation: demo-123 \[bookify-booking\] - Klic storitve POST \/bookings$/);
  assert.equal(correlation({ 'x-correlation-id': 'abc-123' }), 'abc-123');
  assert.match(correlation({ 'x-correlation-id': 'bad id\nINFO forged' }), /^[0-9a-f-]{36}$/);
  assert.match(correlation({}), /^[0-9a-f-]{36}$/);
});

test('Services return, log and forward the correlation ID on calls to other services', async t => {
  const pool = await database('booking');
  t.after(() => pool.end());
  const forwarded = [];
  const base = configuration();
  const config = { ...base, fetch: async (url, options) => { forwarded.push(options.headers['x-correlation-id']); return base.fetch(url, options); } };
  const logger = memoryLogger('bookify-booking');
  const api = request(bookingApp({ pool, config, logger }).callback());
  const response = await api.post('/bookings').set(auth).set('x-correlation-id', 'trace-42').send({ slotId: ids.slot }).expect(404);
  assert.equal(response.headers['x-correlation-id'], 'trace-42');
  assert.ok(forwarded.length >= 2 && forwarded.every(id => id === 'trace-42'));
  assert.equal(logger.entries[0].message, 'Klic storitve POST /bookings');
  assert.ok(logger.entries.some(item => item.level === 'WARN' && item.message.includes('404')));
  const generated = await api.get('/health').expect(200);
  assert.match(generated.headers['x-correlation-id'], /^[0-9a-f-]{36}$/);
});

test('Logging service imports queued logs, lists them by date and deletes them', async t => {
  const pool = await database('logging');
  t.after(() => pool.end());
  const queue = [entry(), entry({ level: 'WARN', correlationId: 'other', message: 'Odgovor 409' }), entry({ timestamp: '2026-12-20T08:00:00.000Z', service: 'bookify-user' })];
  const drain = async store => { const taken = queue.splice(0); await store(taken); return { imported: taken.length, rejected: 0 }; };
  const app = loggingApp({ pool, config: configuration(), drain });
  const api = request(app);
  await api.post('/logs').expect(401);
  assert.deepEqual((await api.post('/logs').set(internalAuth).expect(200)).body, { imported: 3, rejected: 0 });
  assert.deepEqual((await api.post('/logs').set(internalAuth).expect(200)).body, { imported: 0, rejected: 0 });
  const day = await api.get('/logs/2026-12-15/2026-12-15').set(internalAuth).expect(200);
  assert.equal(day.body.length, 2);
  assert.match(day.body[0].line, /INFO http:\/\/localhost:3006\/bookings Correlation: demo-123 \[bookify-booking\] - Klic storitve POST \/bookings$/);
  assert.equal((await api.get('/logs/2026-12-01/2026-12-31').set(internalAuth).expect(200)).body.length, 3);
  assert.equal((await api.get('/logs/2026-12-15T16:00:00Z/2026-12-15T17:00:00Z?correlationId=demo-123').set(internalAuth).expect(200)).body.length, 1);
  assert.equal((await api.get('/logs/2026-12-01/2026-12-31?level=WARN').set(internalAuth).expect(200)).body[0].message, 'Odgovor 409');
  assert.equal((await api.get('/logs/2026-12-01/2026-12-31?service=bookify-user').set(internalAuth).expect(200)).body.length, 1);
  await api.get('/logs/2026-12-31/2026-12-01').set(internalAuth).expect(400);
  await api.get('/logs/yesterday/today').set(internalAuth).expect(400);
  await api.get('/logs/2026-12-01/2026-12-31').expect(401);
  assert.deepEqual((await api.delete('/logs').set(internalAuth).expect(200)).body, { deleted: 3 });
  assert.equal((await api.get('/logs/2026-12-01/2026-12-31').set(internalAuth).expect(200)).body.length, 0);
});

test('Logging service reports an unavailable broker and has a valid OpenAPI document', async t => {
  const pool = await database('logging');
  t.after(() => pool.end());
  const api = request(loggingApp({ pool, config: configuration(), drain: async () => { throw new Error('ECONNREFUSED'); } }));
  await api.post('/logs').set(internalAuth).expect(503);
  await SwaggerParser.validate((await api.get('/openapi.json').expect(200)).body);
});
