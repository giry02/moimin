import { createServer } from 'node:http';
import { createPlaceDirectionsHandler } from './placeDirectionsGateway.mjs';

function integerSetting(name, defaultValue, maximum) {
  const raw = process.env[name];
  const value = raw === undefined ? defaultValue : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}.`);
  }
  return value;
}

const apiKey = process.env.SPOTLOG_KAKAO_REST_API_KEY?.trim();
if (!apiKey) throw new Error('Set SPOTLOG_KAKAO_REST_API_KEY on the directions server.');

const port = integerSetting('SPOTLOG_DIRECTIONS_PORT', integerSetting('PORT', 8789, 65535), 65535);
const host = process.env.SPOTLOG_DIRECTIONS_HOST?.trim() || '127.0.0.1';
const allowedOrigins = (process.env.SPOTLOG_DIRECTIONS_ALLOWED_ORIGINS
  ?? 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5210,http://localhost:5210,http://127.0.0.1:5212,http://localhost:5212,http://127.0.0.1:5216,http://localhost:5216')
  .split(',').map(origin => origin.trim()).filter(Boolean);
if (!allowedOrigins.length) throw new Error('Set at least one exact SPOTLOG_DIRECTIONS_ALLOWED_ORIGINS origin.');

const handle = createPlaceDirectionsHandler({
  apiKey,
  allowedOrigins,
  perIpPerMinute: integerSetting('SPOTLOG_DIRECTIONS_IP_PER_MINUTE', 20, 10000),
  totalPerMinute: integerSetting('SPOTLOG_DIRECTIONS_TOTAL_PER_MINUTE', 100, 10000),
  totalPerDay: integerSetting('SPOTLOG_DIRECTIONS_TOTAL_PER_DAY', 1000, 100000),
});

const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000, keepAliveTimeout: 5_000 }, async (request, response) => {
  try {
    if (request.url === '/healthz' && request.method === 'GET') {
      response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' });
      response.end('{"status":"ok"}');
      return;
    }
    if (await handle(request, response)) return;
    response.writeHead(404, { 'Cache-Control': 'no-store' });
    response.end();
  } catch {
    if (!response.headersSent) response.writeHead(500, { 'Cache-Control': 'no-store' });
    response.end();
  }
});

server.listen(port, host, () => console.log(`Spotlog directions listening on ${host}:${port}`));
