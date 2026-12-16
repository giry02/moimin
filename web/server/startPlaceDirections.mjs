// Keep the old command usable without exposing an unauthenticated gateway.
import { createLocalApi } from './local/server.mjs';

const port = Number(process.env.MOIMIN_PORT || process.env.SPOTLOG_DIRECTIONS_PORT || 8793);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API port');
const api = createLocalApi();
api.server.listen(port, '127.0.0.1', () => console.log('Authenticated directions API on 127.0.0.1:' + port));
process.once('SIGINT', () => void api.close());
process.once('SIGTERM', () => void api.close());
