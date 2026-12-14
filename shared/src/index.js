import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { verifyToken } from './jwt.js';
export { createToken, verifyToken } from './jwt.js';
export { swaggerRoutes } from './swagger.js';
import { correlation, currentRequest, withRequest, silentLogger } from './logging.js';
export { createLogger, silentLogger, log, correlation, currentRequest, formatLog, drainLogs, logExchange, logQueue, levels } from './logging.js';

export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
export function fail(status, message, code) { throw new HttpError(status, message, code); }
export const uuid = { type: 'string', format: 'uuid' };
export const text = { type: 'string', minLength: 1, maxLength: 200 };
export const boolean = { type: 'boolean' };
export const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
export const listQuery = (extra = {}) => object({ ...extra, limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 }, offset: { type: 'integer', minimum: 0, maximum: 1000000, default: 0 } }, []);
export const array = (items) => ({ type: 'array', items });
export const errorSchema = object({ error: { type: 'string' }, code: { type: 'string', description: 'Authentication errors: AUTH_REQUIRED, INVALID_TOKEN, TOKEN_EXPIRED, SESSION_REVOKED' } }, ['error']);
const ajv = new Ajv({ allErrors: true, multipleOfPrecision: 8 });
addFormats(ajv);
const queryAjv = new Ajv({ coerceTypes: true, useDefaults: true, allErrors: true });
addFormats(queryAjv);

const paramSchema = (route, name) => route.params?.[name] ?? uuid;
// The same route definitions drive request validation and OpenAPI documentation.
// Every call runs with a correlation ID and is logged on arrival and completion.
export function prepare(routes, logger = silentLogger()) {
  return routes.map(route => {
    const params = [...route.path.matchAll(/:([A-Za-z]+)/g)].map(match => match[1]);
    const validators = {
      params: ajv.compile(object(Object.fromEntries(params.map(name => [name, paramSchema(route, name)])))),
      ...(route.body ? { body: ajv.compile(route.body) } : {}),
      query: queryAjv.compile(route.query ?? object({}, [])),
    };
    return { ...route, async run(input) {
      const correlationId = input.correlationId ?? correlation(input.headers);
      const url = `http://${input.headers?.host ?? 'localhost'}${input.url ?? route.path}`;
      return withRequest({ correlationId, url, logger }, async () => {
        const started = performance.now();
        const quiet = route.path === '/health';
        if (!quiet) logger.info(`Klic storitve ${route.method} ${route.path}`);
        try {
          for (const [part, validate] of Object.entries(validators)) {
            if (!validate(input[part])) fail(400, `${part}: ${ajv.errorsText(validate.errors)}`);
          }
          const result = await route.handler(input);
          if (!quiet) logger.info(`Odgovor ${route.status ?? 200} za ${route.method} ${route.path} (${Math.round(performance.now() - started)} ms)`);
          return result;
        } catch (error) {
          const { status, body } = classify(error);
          const message = `Odgovor ${status} za ${route.method} ${route.path}: ${status >= 500 ? error.message || body.error : body.error}`;
          status >= 500 ? logger.error(message) : logger.warn(message);
          throw error;
        }
      });
    } };
  });
}
export function openapi(title, routes) {
  const paths = {};
  for (const route of routes) {
    const path = route.path.replace(/:([A-Za-z]+)/g, '{$1}');
    const parameters = [...route.path.matchAll(/:([A-Za-z]+)/g)].map(match => ({ name: match[1], in: 'path', required: true, schema: paramSchema(route, match[1]) }));
    parameters.push({ name: 'x-correlation-id', in: 'header', required: false, description: 'Optional correlation ID; generated when missing and returned in the response', schema: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,100}$' } });
    for (const [name, schema] of Object.entries(route.query?.properties ?? {})) {
      parameters.push({ name, in: 'query', required: route.query.required.includes(name), schema });
    }
    const status = route.status ?? 200;
    const responses = { [status]: status === 204 ? { description: 'Deleted' } : { description: 'Success', content: { 'application/json': { schema: route.response } } } };
    for (const code of [400, 401, 403, 404, 409, 413, 415, 500, 503]) responses[code] = { description: `HTTP ${code}`, content: { 'application/json': { schema: errorSchema } } };
    (paths[path] ??= {})[route.method.toLowerCase()] = {
      summary: route.summary, parameters, responses,
      security: route.access === 'public' ? [] : route.access === 'internal' ? [{ internalKey: [] }] : route.access === 'user' ? [{ bearerAuth: [] }] : [{ bearerAuth: [] }, { internalKey: [] }],
      ...(route.body ? { requestBody: { required: true, content: { 'application/json': { schema: route.body } } } } : {}),
    };
  }
  paths['/openapi.json'] = { get: { summary: 'OpenAPI document', security: [], responses: { 200: { description: 'OpenAPI 3.0 document', content: { 'application/json': { schema: { type: 'object' } } } } } } };
  return { openapi: '3.0.3', info: { title, version: '1.0.0' }, paths, components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'JWT from POST /users/login. Paste the token without the Bearer prefix.' }, internalKey: { type: 'apiKey', in: 'header', name: 'x-internal-key' } } } };
}
function classify(error) {
  if (error.code === '23505') return { status: 409, body: { error: 'Record already exists' } };
  if (error.code === '23503') return { status: 409, body: { error: 'Record is still referenced' } };
  const status = error.status ?? error.statusCode;
  if (status >= 400 && status < 500) return { status, body: { error: error.message, ...(status === 401 && error.code ? { code: error.code } : {}) } };
  if (status === 503 || ['ECONNREFUSED', 'ECONNRESET', '57P01', '53300'].includes(error.code)) return { status: 503, body: { error: 'Service temporarily unavailable' } };
  return { status: 500, body: { error: 'Internal server error' } };
}
export function errorResponse(error) {
  const result = classify(error);
  if (result.status === 500) console.error(error);
  return result;
}
export function found(result) {
  if (!result.rows[0]) fail(404, 'Record not found');
  return result.rows[0];
}
export function own(actor, userId) {
  if (!actor.internal && actor.id !== userId) fail(403, 'Access denied');
}
export function internal(headers, key) {
  const value = headers['x-internal-key'];
  if (typeof value !== 'string' || typeof key !== 'string' || !key) return false;
  const left = Buffer.from(value), right = Buffer.from(key);
  return left.length === right.length && timingSafeEqual(left, right);
}
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
const scrypt = promisify(scryptCallback);
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}
export async function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const derived = await scrypt(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}
export function bearer(headers) {
  const match = /^Bearer (\S+)$/i.exec(headers.authorization ?? '');
  if (!match) fail(401, 'JWT bearer token required', 'AUTH_REQUIRED');
  return match[1];
}
export async function remote(base, path, config, headers = {}, { method = 'GET', body } = {}) {
  const request = currentRequest();
  const target = new URL(path, base);
  let response;
  try {
    request?.logger.info(`Klic storitve ${method} ${target.href}`);
    response = await (config.fetch ?? fetch)(target, {
      method, signal: AbortSignal.timeout(3000),
      headers: { 'x-internal-key': config.internalKey, ...(request ? { 'x-correlation-id': request.correlationId } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    request?.logger.error(`Storitev ${target.origin} ni dosegljiva: ${error.message}`);
    fail(503, 'Related service unavailable');
  }
  if (!response.ok) request?.logger.warn(`Storitev ${target.origin} je vrnila ${response.status} za ${method} ${target.pathname}`);
  if (response.status === 404) fail(404, 'Related record not found');
  if (response.status === 409) {
    let result;
    try { result = await response.json(); } catch { /* Use a generic message below. */ }
    fail(409, typeof result?.error === 'string' ? result.error : 'Related record conflict');
  }
  if (response.status === 401 && headers.authorization) {
    let body;
    try { body = await response.json(); } catch { /* Use a safe fallback below. */ }
    const codes = ['AUTH_REQUIRED', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'SESSION_REVOKED'];
    const code = codes.includes(body?.code) ? body.code : 'INVALID_TOKEN';
    fail(401, code === 'SESSION_REVOKED' ? 'Session revoked; log in again' : 'Invalid or expired JWT', code);
  }
  if (!response.ok) fail(503, 'Related service unavailable');
  try { return await response.json(); } catch { fail(503, 'Invalid related service response'); }
}
export async function actor(headers, config, access = 'either') {
  if (access !== 'user' && internal(headers, config.internalKey)) return { internal: true };
  if (access === 'internal') fail(401, 'Internal key required');
  const claims = verifyToken(bearer(headers), config);
  // Deliberately omit the internal key so /users/me authenticates the bearer token.
  const user = await remote(config.userUrl, '/users/me', config, { 'x-internal-key': '', authorization: headers.authorization });
  if (!user || user.id !== claims.sub) fail(503, 'Invalid user service response');
  return user;
}
export const healthRoute = pool => ({ method: 'GET', path: '/health', access: 'public', summary: 'Database health', response: object({ status: { type: 'string', enum: ['ok'] } }), async handler() {
  try { await pool.query('SELECT 1'); } catch { fail(503, 'Database unavailable'); }
  return { status: 'ok' };
} });
export function configFromEnv(port) {
  const { DATABASE_URL, INTERNAL_API_KEY, JWT_SECRET } = process.env;
  if (!DATABASE_URL || !INTERNAL_API_KEY || INTERNAL_API_KEY.length < 24) throw new Error('Set DATABASE_URL and INTERNAL_API_KEY (at least 24 characters)');
  if (!JWT_SECRET || Buffer.byteLength(JWT_SECRET) < 32) throw new Error('Set JWT_SECRET (at least 32 bytes)');
  return { databaseUrl: DATABASE_URL, internalKey: INTERNAL_API_KEY, jwtSecret: JWT_SECRET, port: Number(process.env.PORT ?? port), userUrl: process.env.USER_SERVICE_URL ?? 'http://user:3001', providerUrl: process.env.PROVIDER_SERVICE_URL ?? 'http://provider:3004', bookingUrl: process.env.BOOKING_SERVICE_URL ?? 'http://booking:3006',
    rabbitUrl: process.env.RABBITMQ_URL, catalogUrl: process.env.CATALOG_SERVICE_URL ?? 'http://catalog:3002', notificationUrl: process.env.NOTIFICATION_SERVICE_URL ?? 'http://notification:3003',
    availabilityUrl: process.env.AVAILABILITY_SERVICE_URL ?? 'http://availability:3005' };
}
export function createPool(config) {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
  pool.on('error', error => console.error('Idle database connection error:', error.message));
  return pool;
}
export function shutdown(close, pool, logger) {
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => process.exit(1), 10000).unref();
    try { await close(); await pool.end(); await logger?.close(); clearTimeout(timeout); process.exitCode = 0; }
    catch (error) { console.error(error); process.exitCode = 1; }
  });
}
