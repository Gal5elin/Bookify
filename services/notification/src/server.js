import { createApp } from './app.js';
import { configFromEnv, createPool, createLogger, shutdown } from '@bookify/shared';
const config = configFromEnv(3003);
const pool = createPool(config);
const logger = createLogger('bookify-notification', { url: config.rabbitUrl });
logger.connect();
const app = createApp({ pool, config, logger });
const server = app.listen(config.port, '0.0.0.0', () => console.log(`Notification Service listening on ${config.port}`));
shutdown(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())), pool, logger);
