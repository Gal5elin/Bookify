import express from 'express';
import { swaggerRoutes } from '@bookify/shared';
import { randomUUID } from 'node:crypto';
import { createToken, verifyToken } from '@bookify/shared';
import { prepare, openapi, object, text, uuid, array, listQuery, fail, found, own, internal, bearer, tokenHash, hashPassword, checkPassword, remote, healthRoute, errorResponse, correlation, silentLogger } from '@bookify/shared';

const userSchema = object({ id: uuid, name: text, email: { type: 'string', format: 'email' }, createdAt: { type: 'string' } });
const email = { type: 'string', format: 'email', maxLength: 254 };
const password = { type: 'string', minLength: 8, maxLength: 128 };
const columns = 'id, name, email, created_at AS "createdAt"';

export function createApp({ pool, config, logger = silentLogger('bookify-user') }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  async function authenticate(headers, userOnly = false) {
    if (!userOnly && internal(headers, config.internalKey)) return { internal: true };
    const token = bearer(headers);
    const claims = verifyToken(token, config);
    const result = await pool.query(`SELECT u.id, u.name, u.email, u.created_at AS "createdAt", s.id AS "sessionId"
      FROM users u JOIN sessions s ON s.user_id = u.id WHERE s.token_hash = $1 AND s.expires_at > NOW() AND s.id = $2 AND u.id = $3`, [tokenHash(token), claims.jti, claims.sub]);
    if (!result.rows[0]) fail(401, 'Session revoked; log in again', 'SESSION_REVOKED');
    const { sessionId, ...user } = result.rows[0];
    return { ...user, sessionId };
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'POST', path: '/users/register', access: 'public', summary: 'Register user', status: 201,
      body: object({ name: text, email, password }), response: userSchema,
      async handler({ body }) {
        return found(await pool.query(`INSERT INTO users (id, name, email, password_hash) VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
          [randomUUID(), body.name, body.email.toLowerCase(), await hashPassword(body.password)]));
      } },
    { method: 'POST', path: '/users/login', access: 'public', summary: 'Log in and receive a JWT valid for 24 hours',
      body: object({ email, password }), response: object({ token: { type: 'string', description: 'HS256 JWT containing sub, name, iat, exp, jti, iss and aud' }, sessionId: uuid, user: userSchema }),
      async handler({ body }) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          // Serialize login with password changes so old credentials cannot create a new session afterwards.
          const result = await client.query('SELECT * FROM users WHERE email = $1 FOR UPDATE', [body.email.toLowerCase()]);
          const user = result.rows[0];
          if (!user || !(await checkPassword(body.password, user.password_hash))) fail(401, 'Invalid email or password');
          const sessionId = randomUUID();
          const token = createToken(user, sessionId, config);
          const claims = verifyToken(token, config);
          await client.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= NOW()', [user.id]);
          await client.query('INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ($1,$2,$3,$4)',
            [sessionId, user.id, tokenHash(token), new Date(claims.exp * 1000)]);
          await client.query('COMMIT');
          return { token, sessionId, user: { id: user.id, name: user.name, email: user.email, createdAt: user.created_at } };
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      } },
    { method: 'GET', path: '/users/me', access: 'user', summary: 'Current user', response: userSchema,
      async handler({ headers }) { const { sessionId, ...user } = await authenticate(headers, true); return user; } },
    { method: 'GET', path: '/users', access: 'internal', summary: 'List users (internal only)', query: listQuery(), response: array(userSchema),
      async handler({ headers, query }) {
        if (!internal(headers, config.internalKey)) fail(401, 'Internal key required');
        return (await pool.query(`SELECT ${columns} FROM users ORDER BY created_at, id LIMIT $1 OFFSET $2`, [query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/users/:id', summary: 'Get own user profile (or internal lookup)', response: userSchema,
      async handler({ headers, params }) { const user = await authenticate(headers); own(user, params.id); return found(await pool.query(`SELECT ${columns} FROM users WHERE id = $1`, [params.id])); } },
    { method: 'PUT', path: '/users/:id', access: 'user', summary: 'Update own profile', body: object({ name: text, email }), response: userSchema,
      async handler({ headers, params, body }) {
        own(await authenticate(headers, true), params.id);
        return found(await pool.query(`UPDATE users SET name = $1, email = $2 WHERE id = $3 RETURNING ${columns}`, [body.name, body.email.toLowerCase(), params.id]));
      } },
    { method: 'PUT', path: '/users/:id/password', access: 'user', summary: 'Change password and invalidate all sessions',
      body: object({ currentPassword: password, newPassword: password }), response: object({ message: { type: 'string' } }),
      async handler({ headers, params, body }) {
        own(await authenticate(headers, true), params.id);
        const hash = await hashPassword(body.newPassword);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const user = found(await client.query('SELECT password_hash FROM users WHERE id = $1 FOR UPDATE', [params.id]));
          if (!(await checkPassword(body.currentPassword, user.password_hash))) fail(403, 'Incorrect current password');
          await client.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, params.id]);
          await client.query('DELETE FROM sessions WHERE user_id = $1', [params.id]);
          await client.query('COMMIT');
          return { message: 'Password changed; log in again' };
        } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
      } },
    { method: 'DELETE', path: '/users/:id', access: 'user', summary: 'Delete own account if no provider profiles exist', status: 204,
      async handler({ headers, params }) {
        own(await authenticate(headers, true), params.id);
        const providers = await remote(config.providerUrl, `/providers?userId=${params.id}&limit=1`, config);
        if (!Array.isArray(providers)) fail(503, 'Invalid provider service response');
        if (providers.length) fail(409, 'Delete provider profiles first');
        found(await pool.query('DELETE FROM users WHERE id = $1 RETURNING id', [params.id]));
      } },
    { method: 'DELETE', path: '/users/:id/sessions/:sessionId', access: 'user', summary: 'Delete own session (logout)', status: 204,
      async handler({ headers, params }) {
        own(await authenticate(headers, true), params.id);
        found(await pool.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING id', [params.sessionId, params.id]));
      } },
  ], logger);
  const document = openapi('Bookify User Service', routes);
  app.get('/openapi.json', (req, res) => res.json(document));
  for (const asset of swaggerRoutes) app.get(asset.path, (req, res) => res.type(asset.type).send(asset.body));
  for (const route of routes) app[route.method.toLowerCase()](route.path, async (req, res) => {
    // Copy Express's query getter before AJV applies pagination defaults.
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
