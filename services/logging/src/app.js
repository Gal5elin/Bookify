import express from 'express';
import { swaggerRoutes } from '@bookify/shared';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, uuid, array, fail, actor, healthRoute, errorResponse, correlation, silentLogger, drainLogs, formatLog, levels } from '@bookify/shared';

const date = { type: 'string', anyOf: [{ format: 'date' }, { format: 'date-time' }], description: 'Date (YYYY-MM-DD, whole day) or ISO 8601 date-time' };
const level = { type: 'string', enum: levels };
const logSchema = object({
  id: uuid, timestamp: { type: 'string' }, level, url: { type: 'string', nullable: true }, correlationId: { type: 'string', nullable: true },
  service: { type: 'string' }, message: { type: 'string' }, line: { type: 'string' }, importedAt: { type: 'string' },
});
const columns = 'id, logged_at AS "timestamp", level, url, correlation_id AS "correlationId", service, message, imported_at AS "importedAt"';
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const clip = (value, size) => typeof value === 'string' ? value.slice(0, size) : null;
const iso = value => value instanceof Date ? value.toISOString() : new Date(value).toISOString();

export function createApp({ pool, config, logger = silentLogger('bookify-logging'), drain = store => drainLogs(config.rabbitUrl, store) }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  // A single transaction keeps the import all-or-nothing; queue messages are acknowledged only after it commits.
  async function store(entries) {
    if (!entries.length) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const entry of entries) {
        const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.id ?? '') ? entry.id : randomUUID();
        await client.query(`INSERT INTO logs (id, logged_at, level, url, correlation_id, service, message) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
          [id, entry.timestamp, entry.level, clip(entry.url, 2000), clip(entry.correlationId, 100), clip(entry.service, 100), entry.message]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'POST', path: '/logs', access: 'internal', summary: 'Import every log message from the RabbitMQ logging queue into the database',
      response: object({ imported: { type: 'integer' }, rejected: { type: 'integer' } }),
      async handler({ headers }) {
        await actor(headers, config, 'internal');
        try { return await drain(store); }
        catch (error) { if (error.status) throw error; fail(503, `Message broker unavailable: ${error.message}`); }
      } },
    { method: 'GET', path: '/logs/:from/:to', access: 'internal', summary: 'List imported logs between two dates (inclusive)',
      params: { from: date, to: date },
      query: object({ correlationId: { type: 'string', maxLength: 100 }, service: { type: 'string', maxLength: 100 }, level,
        limit: { type: 'integer', minimum: 1, maximum: 1000, default: 500 }, offset: { type: 'integer', minimum: 0, maximum: 1000000, default: 0 } }, []),
      response: array(logSchema),
      async handler({ headers, params, query }) {
        await actor(headers, config, 'internal');
        const from = new Date(params.from);
        const to = new Date(params.to);
        // A plain date as the upper bound includes that whole day.
        if (dateOnly.test(params.to)) to.setUTCDate(to.getUTCDate() + 1); else to.setTime(to.getTime() + 1);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) fail(400, 'Invalid date');
        if (from >= to) fail(400, 'from must not be after to');
        const filters = ['logged_at >= $1', 'logged_at < $2'], values = [from, to];
        for (const [name, column] of [['correlationId', 'correlation_id'], ['service', 'service'], ['level', 'level']]) {
          if (query[name] !== undefined) { values.push(query[name]); filters.push(`${column} = $${values.length}`); }
        }
        const result = await pool.query(`SELECT ${columns} FROM logs WHERE ${filters.join(' AND ')} ORDER BY logged_at, id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
          [...values, query.limit, query.offset]);
        return result.rows.map(row => {
          const entry = { ...row, timestamp: iso(row.timestamp), importedAt: iso(row.importedAt) };
          return { ...entry, line: formatLog(entry) };
        });
      } },
    { method: 'DELETE', path: '/logs', access: 'internal', summary: 'Delete all stored logs', response: object({ deleted: { type: 'integer' } }),
      async handler({ headers }) {
        await actor(headers, config, 'internal');
        return { deleted: (await pool.query('DELETE FROM logs')).rowCount };
      } },
  ], logger);
  const document = openapi('Bookify Logging Service', routes);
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
