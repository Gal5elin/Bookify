import { readFile } from 'node:fs/promises';
import { newDb } from 'pg-mem';
import { createToken } from '@bookify/shared';

export const ids = {
  user: '11111111-1111-4111-8111-111111111111',
  other: '22222222-2222-4222-8222-222222222222',
  provider: '33333333-3333-4333-8333-333333333333',
  booking: '44444444-4444-4444-8444-444444444444',
  service: '55555555-5555-4555-8555-555555555555',
  slot: '66666666-6666-4666-8666-666666666666',
};
export const key = 'test-internal-key-at-least-24-characters';
export const jwtSecret = 'test-jwt-secret-at-least-32-characters-long';
export const token = createToken({ id: ids.user, name: 'Gal' }, ids.booking, { jwtSecret });
export const auth = { Authorization: `Bearer ${token}` };
export const internalAuth = { 'x-internal-key': key };
export async function database(service) {
  const db = newDb();
  db.public.none(await readFile(new URL(`../services/${service}/init.sql`, import.meta.url), 'utf8'));
  const { Pool } = db.adapters.createPg();
  return new Pool();
}
// Peer services are substituted with short canned responses in these tests.
export function configuration(overrides = {}) {
  return {
    internalKey: key, jwtSecret, userUrl: 'http://user:3001', providerUrl: 'http://provider:3004', bookingUrl: 'http://booking:3006',
    catalogUrl: 'http://catalog:3002', notificationUrl: 'http://notification:3003', availabilityUrl: 'http://availability:3005',
    fetch: async (url, options) => {
      if (url.pathname === '/users/me') {
        if (options.headers.authorization !== auth.Authorization) return Response.json({}, { status: 401 });
        return Response.json({ id: ids.user, name: 'Gal', email: 'gal@example.com' });
      }
      if (url.pathname === `/providers/${ids.provider}`) return Response.json({ id: ids.provider, userId: ids.user });
      if (url.pathname === '/providers') return Response.json([]);
      if (url.pathname === `/users/${ids.user}`) return Response.json({ id: ids.user, name: 'Gal', email: 'gal@example.com' });
      if (url.pathname === `/services/${ids.service}`) return Response.json({ id: ids.service, providerId: ids.provider, name: 'Striženje', price: 19.99, duration: 30 });
      if (url.pathname === '/services') return Response.json([]);
      if (url.pathname === `/bookings/${ids.booking}`) return Response.json({ id: ids.booking, userId: ids.user });
      return Response.json({}, { status: 404 });
    },
    ...overrides,
  };
}
