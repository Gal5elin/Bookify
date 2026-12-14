import Fastify from 'fastify';
import { swaggerRoutes } from '@bookify/shared';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, uuid, array, listQuery, fail, found, actor, own, remote, healthRoute, errorResponse, correlation, silentLogger } from '@bookify/shared';

const time = { type: 'string', format: 'date-time' };
const status = { type: 'string', enum: ['free', 'blocked', 'reserved'] };
const slotSchema = object({ id: uuid, serviceId: uuid, providerId: uuid, startsAt: time, endsAt: time, status, bookingId: { ...uuid, nullable: true }, createdAt: { type: 'string' } });
const columns = 'id, service_id AS "serviceId", provider_id AS "providerId", starts_at AS "startsAt", ends_at AS "endsAt", status, booking_id AS "bookingId", created_at AS "createdAt"';

export function createApp({ pool, config, logger = silentLogger('bookify-availability') }) {
  const app = Fastify({ bodyLimit: 32768, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  async function service(id) {
    const result = await remote(config.catalogUrl, `/services/${id}`, config);
    if (!result || result.id !== id || !Number.isInteger(result.duration) || !/^[0-9a-f-]{36}$/i.test(result.providerId ?? '')) fail(503, 'Invalid catalog service response');
    return result;
  }
  async function provider(id, user) {
    const result = await remote(config.providerUrl, `/providers/${id}`, config);
    if (!result || result.id !== id || !/^[0-9a-f-]{36}$/i.test(result.userId ?? '')) fail(503, 'Invalid provider service response');
    own(user, result.userId);
  }
  async function existing(id, headers) {
    const user = await actor(headers, config, 'user');
    const slot = found(await pool.query(`SELECT ${columns} FROM slots WHERE id = $1`, [id]));
    await provider(slot.providerId, user);
    return slot;
  }
  // The slot length always follows the catalog service duration.
  async function period(providerId, startsAt, duration, exceptId = null) {
    const start = new Date(startsAt);
    if (start <= new Date()) fail(400, 'Slot must start in the future');
    const end = new Date(start.getTime() + duration * 60000);
    const overlap = await pool.query('SELECT id FROM slots WHERE provider_id = $1 AND starts_at < $3 AND ends_at > $2 AND ($4::uuid IS NULL OR id <> $4) LIMIT 1',
      [providerId, start.toISOString(), end.toISOString(), exceptId]);
    if (overlap.rows[0]) fail(409, 'Slot overlaps another provider slot');
    return [start.toISOString(), end.toISOString()];
  }
  function unreserved(result) {
    if (!result.rows[0]) fail(409, 'Reserved slot cannot be changed');
    return result.rows[0];
  }
  async function release({ params, body }) {
    const result = await pool.query(`UPDATE slots SET status = 'free', booking_id = NULL WHERE id = $1 AND booking_id = $2 RETURNING ${columns}`, [params.id, body.bookingId]);
    if (result.rows[0]) return result.rows[0];
    const slot = found(await pool.query(`SELECT ${columns} FROM slots WHERE id = $1`, [params.id]));
    // Releasing twice is safe; a reservation of another booking stays untouched.
    if (slot.status === 'reserved') fail(409, 'Slot is reserved by another booking');
    return slot;
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'GET', path: '/slots', access: 'public', summary: 'List provider slots', query: { ...listQuery({ providerId: uuid, status }), required: ['providerId'] }, response: array(slotSchema),
      async handler({ query }) {
        return (await pool.query(`SELECT ${columns} FROM slots WHERE provider_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY starts_at, id LIMIT $3 OFFSET $4`,
          [query.providerId, query.status ?? null, query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/slots/:id', access: 'public', summary: 'Get slot', response: slotSchema,
      async handler({ params }) { return found(await pool.query(`SELECT ${columns} FROM slots WHERE id = $1`, [params.id])); } },
    { method: 'POST', path: '/slots', access: 'user', summary: 'Create free slot for own catalog service; end follows service duration', status: 201,
      body: object({ serviceId: uuid, startsAt: time }), response: slotSchema,
      async handler({ headers, body }) {
        const user = await actor(headers, config, 'user');
        const item = await service(body.serviceId);
        await provider(item.providerId, user);
        const [start, end] = await period(item.providerId, body.startsAt, item.duration);
        return found(await pool.query(`INSERT INTO slots (id, service_id, provider_id, starts_at, ends_at) VALUES ($1,$2,$3,$4,$5) RETURNING ${columns}`,
          [randomUUID(), item.id, item.providerId, start, end]));
      } },
    { method: 'POST', path: '/slots/:id/reserve', access: 'internal', summary: 'Atomically reserve free slot for a booking (internal only)',
      body: object({ bookingId: uuid }), response: slotSchema,
      async handler({ headers, params, body }) {
        await actor(headers, config, 'internal');
        const result = await pool.query(`UPDATE slots SET status = 'reserved', booking_id = $1 WHERE id = $2 AND status = 'free' RETURNING ${columns}`, [body.bookingId, params.id]);
        if (result.rows[0]) return result.rows[0];
        const slot = found(await pool.query(`SELECT ${columns} FROM slots WHERE id = $1`, [params.id]));
        if (slot.bookingId === body.bookingId) return slot;
        fail(409, 'Slot is not available');
      } },
    { method: 'POST', path: '/slots/:id/release', access: 'internal', summary: 'Release slot reserved by a booking (internal only, original API)',
      body: object({ bookingId: uuid }), response: slotSchema,
      async handler(input) { await actor(input.headers, config, 'internal'); return release(input); } },
    { method: 'PUT', path: '/slots/:id', access: 'user', summary: 'Move own unreserved slot to a new start time',
      body: object({ startsAt: time }), response: slotSchema,
      async handler({ headers, params, body }) {
        const slot = await existing(params.id, headers);
        if (slot.status === 'reserved') fail(409, 'Reserved slot cannot be changed');
        const item = await service(slot.serviceId);
        const [start, end] = await period(slot.providerId, body.startsAt, item.duration, slot.id);
        return unreserved(await pool.query(`UPDATE slots SET starts_at = $1, ends_at = $2 WHERE id = $3 AND status <> 'reserved' RETURNING ${columns}`, [start, end, params.id]));
      } },
    { method: 'PUT', path: '/slots/:id/status', access: 'user', summary: 'Mark own unreserved slot as free or blocked',
      body: object({ status: { type: 'string', enum: ['free', 'blocked'] } }), response: slotSchema,
      async handler({ headers, params, body }) {
        await existing(params.id, headers);
        return unreserved(await pool.query(`UPDATE slots SET status = $1 WHERE id = $2 AND status <> 'reserved' RETURNING ${columns}`, [body.status, params.id]));
      } },
    { method: 'DELETE', path: '/slots/:id', access: 'user', summary: 'Delete own unreserved slot', status: 204,
      async handler({ headers, params }) {
        await existing(params.id, headers);
        unreserved(await pool.query("DELETE FROM slots WHERE id = $1 AND status <> 'reserved' RETURNING id", [params.id]));
      } },
    { method: 'DELETE', path: '/slots/:id/reservation', access: 'internal', summary: 'Release slot reserved by the given booking (internal only)', status: 204,
      query: object({ bookingId: uuid }),
      async handler({ headers, params, query }) { await actor(headers, config, 'internal'); await release({ params, body: query }); } },
  ], logger);
  const document = openapi('Bookify Availability Service', routes);
  app.get('/openapi.json', async () => document);
  for (const asset of swaggerRoutes) app.get(asset.path, (req, reply) => reply.type(asset.type).send(asset.body));
  for (const route of routes) {
    // Native Fastify validation uses the same body schemas as OpenAPI.
    app.route({ method: route.method, url: route.path, schema: route.body ? { body: route.body } : {}, async handler(req, reply) {
      const correlationId = correlation(req.headers);
      reply.header('x-correlation-id', correlationId);
      const result = await route.run({ body: req.body, params: req.params, query: { ...req.query }, headers: req.headers, correlationId, url: req.url });
      reply.code(route.status ?? 200);
      return route.status === 204 ? reply.send() : result;
    } });
  }
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: 'Route not found' }));
  app.setErrorHandler((error, req, reply) => { const result = errorResponse(error); reply.code(result.status).send(result.body); });
  return app;
}
