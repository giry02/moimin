import { waitUntil } from '@vercel/functions';
import { createCloudDatabase } from '../web/server/cloud/database.mjs';
import { createVercelMediaStorage } from '../web/server/cloud/media.mjs';
import { createLocalApi } from '../web/server/local/server.mjs';

let api;
function onError(error) {
  const label=String(error?.code ?? error?.name ?? 'Error');
  console.error('Moimin cloud request failed', /^[a-zA-Z_0-9-]{1,60}$/.test(label) ? label : 'Error');
}

function createApi() {
  const origin=process.env.MOIMIN_ORIGIN;
  if (!origin?.startsWith('https://')) throw new Error('Set MOIMIN_ORIGIN to the canonical HTTPS deployment origin.');
  const mediaStorage=createVercelMediaStorage();
  const db=createCloudDatabase();
  try {
    return createLocalApi({cloud:true,db,mediaStorage,origin,onError,defer:waitUntil});
  } catch(error) {
    db.close();
    throw error;
  }
}

export function normalizeVercelRequestUrl(href) {
  const url = new URL(href, 'http://localhost');
  if (url.pathname === '/healthz') url.pathname = '/api/healthz';
  // Vercel can forward the wildcard capture as a query parameter even when it
  // also appears in the destination. Reserve the same name in both places.
  if (url.pathname === '/api/moimin-handler' || url.pathname === '/api/moimin-handler.mjs') {
    const routes = [...new Set(url.searchParams.getAll('__moimin_route'))];
    if (routes.length !== 1 || routes[0].length > 300 || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(routes[0])) return null;
    url.pathname = '/api/' + routes[0];
  }
  url.searchParams.delete('__moimin_route');
  return url.pathname + url.search;
}

export default async function handler(req,res) {
  try {
    const path = normalizeVercelRequestUrl(req.url);
    if (path === null) {
      res.statusCode=404; res.end(); return;
    }
    req.url=path;
    api ??= createApi();
    await api.handle(req,res);
  } catch(error) {
    onError(error);
    if(res.headersSent){res.end();return;}
    res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'});
    res.end('{"code":"SERVICE_UNAVAILABLE"}');
  }
}
