import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import amqp from 'amqplib';

export const logExchange = 'bookify.logs';
export const logQueue = 'bookify.logs.queue';
export const levels = ['INFO', 'WARN', 'ERROR'];
const context = new AsyncLocalStorage();
const correlationPattern = /^[A-Za-z0-9._-]{1,100}$/;

// Reuse a well-formed incoming ID so one request can be followed across services.
export function correlation(headers = {}) {
  const value = headers['x-correlation-id'];
  return typeof value === 'string' && correlationPattern.test(value) ? value : randomUUID();
}
export const currentRequest = () => context.getStore();
export const withRequest = (store, fn) => context.run(store, fn);

const pad = (value, size = 2) => String(value).padStart(size, '0');
function stamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())},${pad(date.getMilliseconds(), 3)}`;
}
// <timestamp> <level> <URL> Correlation: <id> [<application>] - <message>
export function formatLog(entry) {
  return `${stamp(new Date(entry.timestamp))} ${entry.level} ${entry.url ?? '-'} Correlation: ${entry.correlationId ?? '-'} [${entry.service}] - ${entry.message}`;
}

async function topology(channel) {
  await channel.assertExchange(logExchange, 'topic', { durable: true });
  await channel.assertQueue(logQueue, { durable: true });
  await channel.bindQueue(logQueue, logExchange, 'log.#');
}

// Each service writes its own log lines to stdout and publishes them to RabbitMQ.
// Logging never fails a request: entries wait in a bounded buffer while the broker is unreachable.
export function createLogger(service, { url, stdout = true, bufferLimit = 1000, retryMs = 2000 } = {}) {
  let channel, connecting, closed = false, retry;
  const buffer = [];
  function publish(entry) {
    const body = Buffer.from(JSON.stringify(entry));
    channel.publish(logExchange, `log.${service}.${entry.level.toLowerCase()}`, body, {
      persistent: true, contentType: 'application/json', appId: service,
      correlationId: entry.correlationId, timestamp: Math.floor(Date.parse(entry.timestamp) / 1000),
    });
  }
  function flush() {
    while (channel && buffer.length) publish(buffer.shift());
  }
  function reconnect() {
    channel = undefined;
    if (!closed && !retry) retry = setTimeout(() => { retry = undefined; connect(); }, retryMs).unref();
  }
  function connect() {
    if (!url || closed || channel || connecting) return connecting;
    connecting = (async () => {
      try {
        const connection = await amqp.connect(url);
        connection.on('error', () => {});
        connection.on('close', reconnect);
        const next = await connection.createChannel();
        next.on('error', () => {});
        await topology(next);
        channel = next;
        flush();
      } catch (error) {
        if (stdout) console.error(`[${service}] RabbitMQ unavailable: ${error.message}`);
        reconnect();
      } finally { connecting = undefined; }
    })();
    return connecting;
  }
  function write(level, message, extra = {}) {
    const request = currentRequest();
    const entry = {
      id: randomUUID(), timestamp: new Date().toISOString(), level, url: extra.url ?? request?.url ?? null,
      correlationId: extra.correlationId ?? request?.correlationId ?? null, service, message,
    };
    if (stdout) (level === 'ERROR' ? console.error : console.log)(formatLog(entry));
    if (!url) return entry;
    if (channel) {
      try { publish(entry); return entry; } catch { reconnect(); }
    }
    if (buffer.length >= bufferLimit) buffer.shift();
    buffer.push(entry);
    connect();
    return entry;
  }
  return {
    service, connect,
    info: (message, extra) => write('INFO', message, extra),
    warn: (message, extra) => write('WARN', message, extra),
    error: (message, extra) => write('ERROR', message, extra),
    async close() {
      closed = true;
      clearTimeout(retry);
      const current = channel;
      channel = undefined;
      if (current) await current.connection.close().catch(() => {});
    },
  };
}
export const silentLogger = (service = 'test') => createLogger(service, { stdout: false });

// Logs written inside a request go to that request's logger and carry its correlation ID.
export const log = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (message, extra) => currentRequest()?.logger[level](message, extra)]));

// Moves every message currently in the logging queue to `store`; messages are acknowledged only after they are stored.
export async function drainLogs(url, store, { limit = 100000 } = {}) {
  const connection = await amqp.connect(url);
  try {
    const channel = await connection.createChannel();
    await topology(channel);
    const entries = [], messages = [];
    let rejected = 0;
    for (let message; entries.length + rejected < limit && (message = await channel.get(logQueue, { noAck: false }));) {
      try {
        const entry = JSON.parse(message.content.toString());
        if (!levels.includes(entry.level) || typeof entry.service !== 'string' || typeof entry.message !== 'string' || Number.isNaN(Date.parse(entry.timestamp))) throw new Error('Invalid log entry');
        entries.push(entry);
        messages.push(message);
      } catch {
        channel.nack(message, false, false);
        rejected++;
      }
    }
    try { await store(entries); } catch (error) { channel.nackAll(true); throw error; }
    for (const message of messages) channel.ack(message);
    await channel.close();
    return { imported: entries.length, rejected };
  } finally { await connection.close().catch(() => {}); }
}
