import express from 'express';
import { swaggerRoutes } from '@bookify/shared';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, text, uuid, array, listQuery, fail, found, actor, own, remote, healthRoute, errorResponse, correlation, silentLogger } from '@bookify/shared';

const description = { type: 'string', maxLength: 2000, nullable: true };
const fields = { name: text, description };
const contactType = { type: 'string', enum: ['email', 'phone', 'web'] };
const contactFields = { type: contactType, value: { type: 'string', minLength: 1, maxLength: 254 } };
const contactSchema = object({ id: uuid, providerId: uuid, ...contactFields });
const providerSchema = object({ id: uuid, userId: uuid, ...fields, createdAt: { type: 'string' } });
const detailSchema = object({ ...providerSchema.properties, contacts: array(contactSchema) });
const columns = 'id, user_id AS "userId", name, description, created_at AS "createdAt"';
const contactColumns = 'id, provider_id AS "providerId", type, value';

export function createApp({ pool, config, logger = silentLogger('bookify-provider') }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  async function existing(id, headers) {
    const user = await actor(headers, config, 'user');
    const provider = found(await pool.query(`SELECT ${columns} FROM providers WHERE id = $1`, [id]));
    own(user, provider.userId);
    return provider;
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'GET', path: '/providers', access: 'public', summary: 'List providers, optionally by owner', query: listQuery({ userId: uuid }), response: array(providerSchema),
      async handler({ query }) {
        return (await pool.query(`SELECT ${columns} FROM providers WHERE ($1::uuid IS NULL OR user_id = $1) ORDER BY created_at, id LIMIT $2 OFFSET $3`,
          [query.userId ?? null, query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/providers/:id', access: 'public', summary: 'Get provider profile with contacts', response: detailSchema,
      async handler({ params }) {
        const provider = found(await pool.query(`SELECT ${columns} FROM providers WHERE id = $1`, [params.id]));
        const contacts = await pool.query(`SELECT ${contactColumns} FROM provider_contacts WHERE provider_id = $1 ORDER BY type, id`, [params.id]);
        return { ...provider, contacts: contacts.rows };
      } },
    { method: 'POST', path: '/providers', summary: 'Create provider profile for an existing user', status: 201,
      body: object({ userId: uuid, ...fields }, ['userId', 'name']), response: providerSchema,
      async handler({ headers, body }) {
        const user = await actor(headers, config);
        own(user, body.userId);
        // A user token was already confirmed by /users/me; internal callers are checked against User explicitly.
        if (user.internal) await remote(config.userUrl, `/users/${body.userId}`, config);
        return found(await pool.query(`INSERT INTO providers (id, user_id, name, description) VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
          [randomUUID(), body.userId, body.name, body.description ?? null]));
      } },
    { method: 'POST', path: '/providers/:id/contacts', access: 'user', summary: 'Add contact to own provider profile', status: 201,
      body: object(contactFields), response: contactSchema,
      async handler({ headers, params, body }) {
        await existing(params.id, headers);
        return found(await pool.query(`INSERT INTO provider_contacts (id, provider_id, type, value) VALUES ($1,$2,$3,$4) RETURNING ${contactColumns}`,
          [randomUUID(), params.id, body.type, body.value]));
      } },
    { method: 'PUT', path: '/providers/:id', access: 'user', summary: 'Replace own provider profile; omitted description is cleared',
      body: object(fields, ['name']), response: providerSchema,
      async handler({ headers, params, body }) {
        await existing(params.id, headers);
        return found(await pool.query(`UPDATE providers SET name = $1, description = $2 WHERE id = $3 RETURNING ${columns}`,
          [body.name, body.description ?? null, params.id]));
      } },
    { method: 'PUT', path: '/providers/:id/contacts/:contactId', access: 'user', summary: 'Update contact of own provider profile',
      body: object(contactFields), response: contactSchema,
      async handler({ headers, params, body }) {
        await existing(params.id, headers);
        return found(await pool.query(`UPDATE provider_contacts SET type = $1, value = $2 WHERE id = $3 AND provider_id = $4 RETURNING ${contactColumns}`,
          [body.type, body.value, params.contactId, params.id]));
      } },
    { method: 'DELETE', path: '/providers/:id', access: 'user', summary: 'Delete own provider profile if it has no catalog services', status: 204,
      async handler({ headers, params }) {
        await existing(params.id, headers);
        const services = await remote(config.catalogUrl, `/services?providerId=${params.id}&limit=1`, config);
        if (!Array.isArray(services)) fail(503, 'Invalid catalog service response');
        if (services.length) fail(409, 'Delete catalog services first');
        found(await pool.query('DELETE FROM providers WHERE id = $1 RETURNING id', [params.id]));
      } },
    { method: 'DELETE', path: '/providers/:id/contacts/:contactId', access: 'user', summary: 'Delete contact of own provider profile', status: 204,
      async handler({ headers, params }) {
        await existing(params.id, headers);
        found(await pool.query('DELETE FROM provider_contacts WHERE id = $1 AND provider_id = $2 RETURNING id', [params.contactId, params.id]));
      } },
  ], logger);
  const document = openapi('Bookify Provider Service', routes);
  app.get('/openapi.json', (req, res) => res.json(document));
  for (const asset of swaggerRoutes) app.get(asset.path, (req, res) => res.type(asset.type).send(asset.body));
  for (const route of routes) app[route.method.toLowerCase()](route.path, async (req, res) => {
    const correlationId = correlation(req.headers);
    res.set('x-correlation-id', correlationId);
    const result = await route.run({ body: req.body, params: req.params, query: { ...req.query }, headers: req.headers, correlationId, url: req.originalUrl });
    res.status(route.status ?? 200);
    if (route.status === 204) res.end(); else res.json(result);
  });
  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
  app.use((error, req, res, next) => {
    const result = errorResponse(error); res.status(result.status).json(result.body);
  });
  return app;
}
