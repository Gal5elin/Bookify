import test from 'node:test';
import assert from 'node:assert/strict';
import SwaggerParser from '@apidevtools/swagger-parser';
import request from 'supertest';
import { createApp as userApp } from '../services/user/src/app.js';
import { createApp as catalogApp } from '../services/catalog/src/app.js';
import { createApp as notificationApp } from '../services/notification/src/app.js';
import { createApp as providerApp } from '../services/provider/src/app.js';
import { createApp as availabilityApp } from '../services/availability/src/app.js';
import { createApp as bookingApp } from '../services/booking/src/app.js';
import { database, configuration } from './helpers.js';

for (const [name, create] of [['user', userApp], ['catalog', catalogApp], ['notification', notificationApp],
  ['provider', providerApp], ['availability', availabilityApp], ['booking', bookingApp]]) {
  test(`${name}: valid OpenAPI and minimum two operations for every required method`, async t => {
    const pool = await database(name);
    t.after(() => pool.end());
    const app = create({ pool, config: configuration() });
    let doc;
    if (['catalog', 'availability'].includes(name)) {
      t.after(() => app.close());
      doc = (await app.inject({ method: 'GET', url: '/openapi.json' })).json();
    } else doc = (await request(['notification', 'booking'].includes(name) ? app.callback() : app).get('/openapi.json').expect(200)).body;
    await SwaggerParser.validate(structuredClone(doc));
    for (const method of ['get', 'post', 'put', 'delete']) {
      const count = Object.entries(doc.paths).filter(([path, value]) => !['/health', '/openapi.json'].includes(path) && value[method]).length;
      assert.ok(count >= 2, `${name}: ${method} count is ${count}`);
    }
  });
}
