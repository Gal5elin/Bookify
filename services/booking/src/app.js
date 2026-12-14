import Koa from 'koa';
import { swaggerRoutes } from '@bookify/shared';
import Router from '@koa/router';
import { bodyParser } from '@koa/bodyparser';
import { randomUUID } from 'node:crypto';
import { prepare, openapi, object, uuid, array, listQuery, fail, found, actor, own, remote, healthRoute, errorResponse, correlation, silentLogger, log } from '@bookify/shared';

const note = { type: 'string', minLength: 1, maxLength: 2000 };
const bookingSchema = object({
  id: uuid, userId: uuid, serviceId: uuid, slotId: uuid,
  status: { type: 'string', enum: ['pending', 'confirmed', 'failed', 'cancelled'] }, note: { ...note, nullable: true },
  notificationStatus: { type: 'string', enum: ['pending', 'sent', 'failed', 'disabled'] }, createdAt: { type: 'string' },
});
const notificationSchema = object({ id: uuid, userId: uuid, bookingId: uuid, message: { type: 'string' }, read: { type: 'boolean' }, createdAt: { type: 'string' } });
const columns = 'id, user_id AS "userId", service_id AS "serviceId", slot_id AS "slotId", status, note, notification_status AS "notificationStatus", created_at AS "createdAt"';
const messages = { confirmed: 'Rezervacija je potrjena.', cancelled: 'Rezervacija je odpovedana.' };

export function createApp({ pool, config, logger = silentLogger('bookify-booking') }) {
  const app = new Koa();
  const router = new Router();
  app.use(async (ctx, next) => {
    try { await next(); }
    catch (error) { const result = errorResponse(error); ctx.status = result.status; ctx.body = result.body; }
  });
  app.use(bodyParser({ jsonLimit: '32kb', enableTypes: ['json'] }));
  const update = async (id, set, values = []) =>
    found(await pool.query(`UPDATE bookings SET ${set} WHERE id = $${values.length + 1} RETURNING ${columns}`, [...values, id]));
  async function booking(id, headers, access = 'either') {
    const user = await actor(headers, config, access);
    const result = found(await pool.query(`SELECT ${columns} FROM bookings WHERE id = $1`, [id]));
    own(user, result.userId);
    return result;
  }
  const slotPath = item => `/slots/${item.slotId}`;
  async function reserve(item) {
    try {
      await remote(config.availabilityUrl, `${slotPath(item)}/reserve`, config, {}, { method: 'POST', body: { bookingId: item.id } });
    } catch (error) {
      if (error.status === 409) { log.warn(`Termin ${item.slotId} je že zaseden; rezervacija ${item.id} ni uspela`); await update(item.id, "status = 'failed'"); throw error; }
      // The request may have reached Availability; check the slot before reporting failure.
      let slot;
      try { slot = await remote(config.availabilityUrl, slotPath(item), config); } catch { throw error; }
      if (slot?.bookingId !== item.id) throw error;
    }
    log.info(`Rezervacija ${item.id} je potrjena za termin ${item.slotId}`);
    return update(item.id, "status = 'confirmed'");
  }
  // Booking stays valid when Notification is unavailable; the outcome is stored for a manual retry.
  async function notify(item, strict = false) {
    try {
      const result = await remote(config.notificationUrl, '/notifications', config, {}, { method: 'POST', body: { userId: item.userId, bookingId: item.id, message: messages[item.status] } });
      await update(item.id, "notification_status = 'sent'");
      return result;
    } catch (error) {
      log.warn(`Obvestila za rezervacijo ${item.id} ni bilo mogoče poslati (${error.status ?? 'neznana napaka'})`);
      await update(item.id, 'notification_status = $1', [error.status === 409 ? 'disabled' : 'failed']);
      if (strict) throw error;
    }
  }
  async function cancel({ headers, params }) {
    const item = await booking(params.id, headers);
    if (item.status === 'cancelled') return item;
    try {
      await remote(config.availabilityUrl, `${slotPath(item)}/release`, config, {}, { method: 'POST', body: { bookingId: item.id } });
    } catch (error) {
      // 409: the slot belongs to another booking; 404: the slot no longer exists. Neither is held by this booking.
      if (![404, 409].includes(error.status)) throw error;
    }
    const cancelled = await update(item.id, "status = 'cancelled'");
    log.info(`Rezervacija ${item.id} je odpovedana`);
    if (item.status === 'confirmed') await notify(cancelled);
    return found(await pool.query(`SELECT ${columns} FROM bookings WHERE id = $1`, [item.id]));
  }
  const routes = prepare([
    healthRoute(pool),
    { method: 'GET', path: '/bookings', summary: 'List own bookings (or internal lookup)',
      query: { ...listQuery({ userId: uuid }), required: ['userId'] }, response: array(bookingSchema),
      async handler({ headers, query }) {
        own(await actor(headers, config), query.userId);
        return (await pool.query(`SELECT ${columns} FROM bookings WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`, [query.userId, query.limit, query.offset])).rows;
      } },
    { method: 'GET', path: '/bookings/:id', summary: 'Get own booking (or internal lookup); never sends a notification', response: bookingSchema,
      async handler({ headers, params }) { return booking(params.id, headers); } },
    { method: 'POST', path: '/bookings', access: 'user', summary: 'Book a free slot; reserves it and notifies the user', status: 201,
      body: object({ slotId: uuid, note }, ['slotId']), response: bookingSchema,
      async handler({ headers, body }) {
        const user = await actor(headers, config, 'user');
        const slot = await remote(config.availabilityUrl, `/slots/${body.slotId}`, config);
        if (!slot || slot.id !== body.slotId || !/^[0-9a-f-]{36}$/i.test(slot.serviceId ?? '')) fail(503, 'Invalid availability service response');
        if (slot.status !== 'free') fail(409, 'Slot is not available');
        const service = await remote(config.catalogUrl, `/services/${slot.serviceId}`, config);
        if (!service || service.id !== slot.serviceId) fail(503, 'Invalid catalog service response');
        const item = found(await pool.query(`INSERT INTO bookings (id, user_id, service_id, slot_id, note) VALUES ($1,$2,$3,$4,$5) RETURNING ${columns}`,
          [randomUUID(), user.id, service.id, slot.id, body.note ?? null]));
        await notify(await reserve(item));
        return found(await pool.query(`SELECT ${columns} FROM bookings WHERE id = $1`, [item.id]));
      } },
    { method: 'POST', path: '/bookings/:id/notifications', summary: 'Send or resend notification for own booking', status: 201,
      response: notificationSchema,
      async handler({ headers, params }) {
        const item = await booking(params.id, headers);
        if (!messages[item.status]) fail(409, 'Only confirmed or cancelled bookings have notifications');
        return notify(item, true);
      } },
    { method: 'PUT', path: '/bookings/:id/note', access: 'user', summary: 'Set note on own booking', body: object({ note }), response: bookingSchema,
      async handler({ headers, params, body }) { await booking(params.id, headers, 'user'); return update(params.id, 'note = $1', [body.note]); } },
    { method: 'PUT', path: '/bookings/:id/status', summary: 'Confirm (retry reservation) or cancel own booking',
      body: object({ status: { type: 'string', enum: ['confirmed', 'cancelled'] } }), response: bookingSchema,
      async handler({ headers, params, body }) {
        if (body.status === 'cancelled') return cancel({ headers, params });
        const item = await booking(params.id, headers);
        if (item.status === 'confirmed') return item;
        if (item.status === 'cancelled') fail(409, 'Cancelled booking cannot be confirmed');
        await notify(await reserve(item));
        return found(await pool.query(`SELECT ${columns} FROM bookings WHERE id = $1`, [item.id]));
      } },
    { method: 'PATCH', path: '/bookings/:id/cancel', summary: 'Cancel own booking (original API)', response: bookingSchema, handler: cancel },
    { method: 'DELETE', path: '/bookings/:id', access: 'user', summary: 'Delete own cancelled or failed booking', status: 204,
      async handler({ headers, params }) {
        await booking(params.id, headers, 'user');
        const result = await pool.query("DELETE FROM bookings WHERE id = $1 AND status IN ('cancelled', 'failed') RETURNING id", [params.id]);
        if (!result.rows[0]) fail(409, 'Cancel the booking before deleting it');
      } },
    { method: 'DELETE', path: '/bookings/:id/note', access: 'user', summary: 'Remove note from own booking', status: 204,
      async handler({ headers, params }) { await booking(params.id, headers, 'user'); await update(params.id, 'note = NULL'); } },
  ], logger);
  const document = openapi('Bookify Booking Service', routes);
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
