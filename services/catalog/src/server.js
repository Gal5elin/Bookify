import { createApp } from './app.js';
import { configFromEnv, createPool, shutdown } from '@bookify/shared';
const config = configFromEnv(3002);
const pool = createPool(config);
const app = createApp({ pool, config });
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`Catalog Service listening on ${config.port}`);
shutdown(() => app.close(), pool);
