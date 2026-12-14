import Koa from 'koa';
import { swaggerRoutes } from '@bookify/shared';
import Router from '@koa/router';
import { bodyParser } from '@koa/bodyparser';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, text, uuid, boolean, array, listQuery, fail, found, actor, own, remote, healthRoute, errorResponse, correlation, silentLogger } from '@bookify/shared';

const notificationSchema = object({ id: uuid, userId: uuid, bookingId: uuid, message: { ...text, maxLength: 2000 }, read: boolean, createdAt: { type: 'string' } });
const settingsSchema = object({ userId: uuid, enabled: boolean });
const columns = 'id, user_id AS "userId", booking_id AS "bookingId", message, is_read AS "read", created_at AS "createdAt"';

export function createApp({ pool, config, logger = silentLogger('bookify-notification') }) {
  const app = new Koa();
  const router = new Router();
  app.use(async (ctx, next) => {
    try { await next(); }
    catch (error) { const result = errorResponse(error); ctx.status = result.status; ctx.body = result.body; }
  });
  app.use(bodyParser({ jsonLimit: '32kb', enableTypes: ['json'] }));
  async function notification(id, headers) {
    const user = await actor(headers, config);
    const result = found(await pool.query(`SELECT ${columns} FROM notifications WHERE id=$1`, [id]));
    own(user, result.userId);
    return result;
  }
  const readHandler = async ({ headers, params, body }) => {
    await notification(params.id, headers);
    return found(await pool.query(`UPDATE notifications SET is_read=$1 WHERE id=$2 RETURNING ${columns}`, [body.read, params.id]));
  };
  const routes = prepare([
    healthRoute(pool),
    { method: 'GET', path: '/notifications', summary: 'List own notifications (or internal lookup)',
      query: { ...listQuery({ userId: uuid }), required: ['userId'] }, response: array(notificationSchema),
      async handler({ headers, query }) {
        own(await actor(headers, config), query.userId);
        return (await pool.query(`SELECT ${columns} FROM notifications WHERE user_id=$1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`, [query.userId, query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/notifications/:id', summary: 'Get own notification (or internal lookup)', response: notificationSchema,
      async handler({ headers, params }) { return notification(params.id, headers); } },
    { method: 'POST', path: '/notifications', access: 'internal', summary: 'Create booking notification (internal only)', status: 201,
      body: object({ userId: uuid, bookingId: uuid, message: { ...text, maxLength: 2000 } }), response: notificationSchema,
      async handler({ headers, body }) {
        await actor(headers, config, 'internal');
        const booking = await remote(config.bookingUrl, `/bookings/${body.bookingId}`, config);
        if (!booking || booking.id !== body.bookingId || !booking.userId) fail(503, 'Invalid booking service response');
        if (booking.userId !== body.userId) fail(400, 'Booking does not belong to user');
        const settings = await pool.query('SELECT enabled FROM notification_settings WHERE user_id=$1', [body.userId]);
        if (settings.rows[0]?.enabled === false) fail(409, 'Notifications disabled by user');
        return found(await pool.query(`INSERT INTO notifications (id,user_id,booking_id,message) VALUES ($1,$2,$3,$4) RETURNING ${columns}`, [randomUUID(), body.userId, body.bookingId, body.message]));
      } },
    { method: 'POST', path: '/notification-settings', access: 'user', summary: 'Create own notification settings', status: 201,
      body: object({ userId: uuid, enabled: boolean }), response: settingsSchema,
      async handler({ headers, body }) {
        own(await actor(headers, config, 'user'), body.userId);
        return found(await pool.query('INSERT INTO notification_settings (user_id,enabled) VALUES ($1,$2) RETURNING user_id AS "userId", enabled', [body.userId, body.enabled]));
      } },
    { method: 'PUT', path: '/notifications/:id/read', summary: 'Set notification read state', body: object({ read: boolean }), response: notificationSchema, handler: readHandler },
    { method: 'PATCH', path: '/notifications/:id/read', summary: 'Set notification read state (original API)', body: object({ read: boolean }), response: notificationSchema, handler: readHandler },
    { method: 'PUT', path: '/notification-settings/:userId', access: 'user', summary: 'Update existing own notification settings',
      body: object({ enabled: boolean }), response: settingsSchema,
      async handler({ headers, params, body }) {
        own(await actor(headers, config, 'user'), params.userId);
        return found(await pool.query('UPDATE notification_settings SET enabled=$1 WHERE user_id=$2 RETURNING user_id AS "userId", enabled', [body.enabled, params.userId]));
      } },
    { method: 'DELETE', path: '/notifications/:id', summary: 'Delete own notification (or internal deletion)', status: 204,
      async handler({ headers, params }) { await notification(params.id, headers); found(await pool.query('DELETE FROM notifications WHERE id=$1 RETURNING id', [params.id])); } },
    { method: 'DELETE', path: '/notification-settings/:userId', access: 'user', summary: 'Delete own settings; notifications enabled by default', status: 204,
      async handler({ headers, params }) {
        own(await actor(headers, config, 'user'), params.userId);
        found(await pool.query('DELETE FROM notification_settings WHERE user_id=$1 RETURNING user_id', [params.userId]));
      } },
  ], logger);
  const document = openapi('Bookify Notification Service', routes);
  router.get('/openapi.json', ctx => { ctx.body = document; });
  for (const asset of swaggerRoutes) router.get(asset.path, ctx => { ctx.type = asset.type; ctx.body = asset.body; });
  for (const route of routes) router[route.method.toLowerCase()](route.path, async ctx => {
    const correlationId = correlation(ctx.headers);
    ctx.set('x-correlation-id', correlationId);
    const result = await route.run({ body: ctx.request.body, params: ctx.params, query: { ...ctx.query }, headers: ctx.headers, correlationId, url: ctx.originalUrl });
    ctx.status = route.status ?? 200;
    if (route.status !== 204) ctx.body = result;
  });
  app.use(router.routes());
  app.use(ctx => { ctx.status = 404; ctx.body = { error: 'Route not found' }; });
  return app;
}
