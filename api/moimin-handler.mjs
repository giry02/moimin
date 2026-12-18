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

export default async function handler(req,res) {
  try {
    // Vercel rewrites all API paths to this one Node function. Restore the
    // original path when the platform exposes the destination rather than the source.
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/healthz')url.pathname='/api/healthz';
    if(url.pathname==='/api/moimin-handler' || url.pathname==='/api/moimin-handler.mjs') {
      const routes=url.searchParams.getAll('__moimin_route');
      if(routes.length!==1 || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(routes[0]) || routes[0].length>300) {
        res.statusCode=404; res.end(); return;
      }
      url.pathname='/api/'+routes[0];
    }
    url.searchParams.delete('__moimin_route');
    req.url=url.pathname+url.search;
    api ??= createApi();
    await api.handle(req,res);
  } catch(error) {
    onError(error);
    if(res.headersSent){res.end();return;}
    res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'});
    res.end('{"code":"SERVICE_UNAVAILABLE"}');
  }
}