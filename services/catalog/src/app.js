import Fastify from 'fastify';
import { swaggerRoutes } from '@bookify/shared';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, text, uuid, array, listQuery, fail, found, actor, own, remote, healthRoute, errorResponse, correlation, silentLogger } from '@bookify/shared';

const price = { type: 'number', minimum: 0.01, maximum: 1000000, multipleOf: 0.01 };
const duration = { type: 'integer', minimum: 1, maximum: 1440 };
const imageUrl = { type: 'string', pattern: '^https?://', format: 'uri', maxLength: 2000, nullable: true };
const fields = { providerId: uuid, name: text, price, duration, imageUrl };
const serviceSchema = object({ id: uuid, ...fields, createdAt: { type: 'string' } });
const columns = 'id, provider_id AS "providerId", name, price::double precision AS price, duration, image_url AS "imageUrl", created_at AS "createdAt"';

export function createApp({ pool, config, logger = silentLogger('bookify-catalog') }) {
  const app = Fastify({ bodyLimit: 32768, ajv: { customOptions: { removeAdditional: false, coerceTypes: false, multipleOfPrecision: 8 } } });
  async function provider(id, user) {
    const result = await remote(config.providerUrl, `/providers/${id}`, config);
    if (!result || result.id !== id || !/^[0-9a-f-]{36}$/i.test(result.userId ?? '')) fail(503, 'Invalid provider service response');
    own(user, result.userId);
    return result;
  }
  async function existing(id, headers) {
    const user = await actor(headers, config, 'user');
    const service = found(await pool.query(`SELECT ${columns} FROM services WHERE id = $1`, [id]));
    await provider(service.providerId, user);
    return { user, service };
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'GET', path: '/services', access: 'public', summary: 'List services', query: listQuery({ providerId: uuid }), response: array(serviceSchema),
      async handler({ query }) {
        return (await pool.query(`SELECT ${columns} FROM services WHERE ($1::uuid IS NULL OR provider_id = $1) ORDER BY created_at, id LIMIT $2 OFFSET $3`, [query.providerId ?? null, query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/services/:id', access: 'public', summary: 'Get service', response: serviceSchema,
      async handler({ params }) { return found(await pool.query(`SELECT ${columns} FROM services WHERE id = $1`, [params.id])); } },
    { method: 'POST', path: '/services', access: 'user', summary: 'Create service for own provider profile', status: 201,
      body: object(fields, ['providerId', 'name', 'price', 'duration']), response: serviceSchema,
      async handler({ headers, body }) {
        await provider(body.providerId, await actor(headers, config, 'user'));
        return found(await pool.query(`INSERT INTO services (id, provider_id, name, price, duration, image_url) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
          [randomUUID(), body.providerId, body.name, body.price, body.duration, body.imageUrl ?? null]));
      } },
    { method: 'POST', path: '/services/:id/copies', access: 'user', summary: 'Copy own service with a new name', status: 201,
      body: object({ name: text }), response: serviceSchema,
      async handler({ headers, params, body }) {
        const { service } = await existing(params.id, headers);
        return found(await pool.query(`INSERT INTO services (id, provider_id, name, price, duration, image_url) VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
          [randomUUID(), service.providerId, body.name, service.price, service.duration, service.imageUrl]));
      } },
    { method: 'PUT', path: '/services/:id', access: 'user', summary: 'Replace own service details; omitted image is cleared',
      body: object(fields, ['providerId', 'name', 'price', 'duration']), response: serviceSchema,
      async handler({ headers, params, body }) {
        const { user, service } = await existing(params.id, headers);
        if (service.providerId !== body.providerId) await provider(body.providerId, user);
        return found(await pool.query(`UPDATE services SET provider_id=$1, name=$2, price=$3, duration=$4, image_url=$5 WHERE id=$6 RETURNING ${columns}`,
          [body.providerId, body.name, body.price, body.duration, body.imageUrl ?? null, params.id]));
      } },
    { method: 'PUT', path: '/services/:id/price', access: 'user', summary: 'Set own service price', body: object({ price }), response: serviceSchema,
      async handler({ headers, params, body }) {
        await existing(params.id, headers);
        return found(await pool.query(`UPDATE services SET price=$1 WHERE id=$2 RETURNING ${columns}`, [body.price, params.id]));
      } },
    { method: 'DELETE', path: '/services/:id', access: 'user', summary: 'Delete own service', status: 204,
      async handler({ headers, params }) { await existing(params.id, headers); found(await pool.query('DELETE FROM services WHERE id=$1 RETURNING id', [params.id])); } },
    { method: 'DELETE', path: '/services/:id/image', access: 'user', summary: 'Remove own service image URL', status: 204,
      async handler({ headers, params }) { await existing(params.id, headers); found(await pool.query('UPDATE services SET image_url=NULL WHERE id=$1 RETURNING id', [params.id])); } },
  ], logger);
  const document = openapi('Bookify Catalog Service', routes);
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
