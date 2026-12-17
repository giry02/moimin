import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAuth } from './auth.mjs';
import { check, createGroups } from './groups.mjs';
import { seedPublicPlaces } from './catalog.mjs';
import { createAccountAi } from './ai.mjs';
import { createLocalNotifications } from './notifications.mjs';
import { createDayRouteHandler } from '../../../supabase/functions/moimin-day-route/index.ts';
import { createPlaceDirectionsHandler } from '../../../supabase/functions/moimin-place-directions/index.ts';

async function bodyOf(req, max) {
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type']||''),415);
  check(!Number(req.headers['content-length']) || Number(req.headers['content-length'])<=max,413);
  let size=0;
  const chunks=[];
  for await (const part of req) {
    size+=part.length;
    check(size<=max,413);
    chunks.push(part);
  }
  let body;
  try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { check(false); }
  check(body && typeof body==='object' && !Array.isArray(body));
  return body;
}
const commands=new Set(['moimin_group_command','moimin_workspace_command']);
const changes=new Set(['edit-group','publish','unpublish','join','withdraw','leave','block','unblock','approve','decline','transfer','accept-invite','account-deleted','create-standalone','close-temporary','restore-temporary','expire-temporary']);
const localOrigin=/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;
export function createLocalApi(options={}) {
  const directory=resolve(options.directory || process.env.MOIMIN_DATA_DIR || '.local/moimin');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const db=new DatabaseSync(resolve(directory,'moimin.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON');
  const origin=options.origin || process.env.MOIMIN_ORIGIN;
  if (origin && (new URL(origin).origin!==origin || !origin.startsWith('https://') && !localOrigin.test(origin))) throw new Error('Invalid MOIMIN_ORIGIN');
  const auth=createAuth(db,{...options.auth,origin,onDelete:uid=>groups.onDelete(uid)});
  const mediaDirectory = resolve(options.mediaDirectory || process.env.MOIMIN_MEDIA_DIR || resolve(directory, 'objects'));
  const groups=createGroups(db,mediaDirectory);
  const notifications=createLocalNotifications(db,{onError:options.onError,...options.notifications});
  db.exec(`CREATE TABLE IF NOT EXISTS route_daily(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sample_catalog(
    section TEXT PRIMARY KEY, payload TEXT NOT NULL
  ) STRICT`);
  seedPublicPlaces(db, options.publicCatalogFile ?? process.env.MOIMIN_PUBLIC_CATALOG_FILE);
  const publicPlaces = db.prepare("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000");
  const ai = createAccountAi(db, auth, groups, { origin, readPlaces: () => JSON.parse(publicPlaces.get()?.payload ?? '[]'), ...options.ai });
  // Atomically share the daily budget across modes, sessions and process restarts.
  const takeDaily=db.prepare(`INSERT INTO route_daily(uid,day,requests) VALUES(?,?,1)
    ON CONFLICT(uid) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN route_daily.day=excluded.day THEN route_daily.requests+1 ELSE 1 END
    WHERE route_daily.day<>excluded.day OR route_daily.requests<60`);
  const providers={apiKey:options.key ?? process.env.SPOTLOG_KAKAO_REST_API_KEY ?? '',fetcher:options.fetcher};
  const day=createDayRouteHandler(providers), directions=createPlaceDirectionsHandler(providers);
  const streams=new Set(), counters=new Map();
  function consume(key,limit) {
    const now=Date.now();
    const bucket=counters.get(key);
    if (!bucket || bucket.until<=now) counters.set(key,{until:now+60000,count:0});
    check(++counters.get(key).count<=limit,429,'RATE_LIMITED');
  }
  function broadcast(change) {
    for(const s of streams) {
      if(auth.actor(s.req)?.id!==s.uid) {
        s.res.end('data: {"kind":"signed-out"}\n\n'); streams.delete(s); continue;
      }
      if (!change) { s.res.write(': alive\n\n'); continue; }
      const {groupId,kind}=change;
      const allowed=groups.member(groupId,s.uid);
      if(!allowed && !changes.has(kind)) continue;
      if(s.groupId && s.groupId!==groupId) continue;
      if(s.activityId && !changes.has(kind) && kind!=='avatar' && change.activityId!==s.activityId) continue;
      // Removed members must invalidate private data. Never disclose private chat or group IDs to unrelated accounts.
      if(!allowed && !s.groupId && !s.activityId && !['publish','unpublish','account-deleted','approve','decline','block','close-temporary'].includes(kind)) continue;
      if(!allowed && !groups.wasRelevant(groupId,s.uid) && s.groupId!==groupId && !['publish','unpublish','account-deleted'].includes(kind)) continue;
      if(!s.res.write('data: '+JSON.stringify(allowed ? change : {kind:'refresh'})+'\n\n')) { s.res.end(); streams.delete(s); }
    }
  }
  function refreshExpiredRooms() {
    for (const change of groups.closeDueTemporary()) broadcast(change);
  }
  const heartbeat=setInterval(()=>{
    const now=Date.now();
    for(const [key,value] of counters) if(value.until<=now) counters.delete(key);
    try { refreshExpiredRooms(); } catch (error) { options.onError?.(error); }
    broadcast();
    groups.collect();
    notifications.kick();
  },25000);
  heartbeat.unref();
  async function serve(req,res) {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const url=new URL(req.url,'http://localhost');
    const path=url.pathname;
    if (/^\/api\/account\/oauth\/(?:kakao|naver|google|apple)\/callback$/.test(path)) return auth.oauthCallback(req,res,url);
    if (options.serveWeb && path!=='/api' && !path.startsWith('/api/')) {
      await options.serveWeb(req,res,url,db); return;
    }
    const post=req.method==='POST', native=req.headers['x-moimin-client']==='android' && !req.headers.origin;
    check(post || req.method==='GET',405);
    const expected=origin || 'http://'+req.headers.host;
    if (!native) {
      check(origin || localOrigin.test(expected),403);
      check(!req.headers.origin || req.headers.origin===expected,403);
      if (post) check(req.headers.origin===expected && req.headers['x-requested-with']==='Spotlog',403);
    }
    refreshExpiredRooms();
    const user=auth.actor(req);
    const uid=user?.id || '';
    const peer=req.socket.remoteAddress || 'local';
    const actor=req.headers['x-moimin-actor'];
    if(actor!==undefined) check(actor===uid,401,'ACCOUNT_CHANGED');
    if(path.startsWith('/api/account/')) {
      await auth.handle(req,res,path,post?await bodyOf(req,16384):undefined);
      if (res.localsAccountSessionsRevokedUserId) {
        notifications.revokeAccount(res.localsAccountSessionsRevokedUserId);
        broadcast();
      }
      if(post && res.statusCode===200 && uid && !auth.actor(req)) {
        groups.collect(); broadcast();
        for(const {gid} of res.localsDeletedGroups || []) broadcast({groupId:gid,kind:'account-deleted'});
      }
      return;
    }
    if(path.startsWith('/api/media/') && !post) {
      const {mime,data}=await groups.media(path.slice(11),uid);
      res.setHeader('Content-Type',mime); res.end(data); return;
    }
    if(path==='/api/catalog/places' && !post) {
      consume('public-places:'+peer,60);
      res.end(publicPlaces.get()?.payload ?? '[]');
      return;
    }
    if (path === '/api/push/config' && !post) {
      consume('push-config:' + peer, 60);
      res.end(JSON.stringify(notifications.config()));
      return;
    }
    check(uid || path==='/api/rpc/moimin_group_feed',401,'ACCOUNT_CHANGED');
    if(path==='/api/events' && !post) {
      check(url.searchParams.get('actorId')===uid,403);
      check(streams.size<512 && [...streams].filter(s=>s.uid===uid).length<12,429);
      const s={req,res,uid,groupId:url.searchParams.get('groupId'),activityId:url.searchParams.get('activityId')};
      if (s.activityId) {
        const group=groups.activityGroup(s.activityId);
        if(group) { check(groups.member(group,uid) && (!s.groupId || s.groupId===group),403); s.groupId=group; }
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'});
      res.write('retry: 3000\n: connected\n\n');
      streams.add(s); res.once('close',()=>streams.delete(s)); return;
    }
    check(post,405);
    if (path === '/api/planning-ai' || path === '/api/chat-ai') {
      check(ai && (path !== '/api/chat-ai' || ai.chatEnabled), 503, 'AI_NOT_CONFIGURED');
      consume('ai:' + uid, 6); consume('ai-ip:' + peer, 24);
      check(await ai.handle(req, res), 404);
      return;
    }
    if(path==='/api/routes/day'||path==='/api/routes/directions'||path==='/api/place-directions') {
      consume('route:'+uid,8); consume('route-ip:'+peer,24);
      const body=await bodyOf(req,8192);
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      const kstDay=Math.floor((Date.now()+9*3600000)/86400000);
      check(takeDaily.run(uid,kstDay).changes===1,429,'DAILY_ROUTE_LIMIT');
      // Reuse provider parsing and global concurrency/quotas behind the local session boundary.
      const input=new Request('http://127.0.0.1:5217'+path,{method:'POST',body:JSON.stringify(body),
        headers:{'Content-Type':'application/json',Origin:'http://127.0.0.1:5217'}});
      const result=await (path.endsWith('/day')?day:directions)(input);
      res.statusCode=result.status;
      if(result.headers.has('Retry-After')) res.setHeader('Retry-After',result.headers.get('Retry-After'));
      res.end(Buffer.from(await result.arrayBuffer())); return;
    }
    if(path==='/api/reports') {
      consume('report:'+uid,8);
      const data=await bodyOf(req,4096);
      check(auth.actor(req)?.id===uid,401);
      res.end(JSON.stringify(groups.report(uid,data))); return;
    }
    check(path.startsWith('/api/rpc/'),404);
    const name=path.slice(9), write=commands.has(name);
    consume((write?'write:':'read:')+(uid || peer),write?90:150);
    if(name==='moimin_history') consume('history:'+uid,30);
    const handlesNotification = notifications.handles(name);
    const data=await bodyOf(req,write?3100000:handlesNotification?65536:4096);
    check((auth.actor(req)?.id||'')===uid,401,'ACCOUNT_CHANGED');
    if (handlesNotification) {
      res.end(JSON.stringify(notifications.request(name, data, uid)));
      if (name === 'moimin_alert_mark_read') {
        for (const stream of streams) {
          if (stream.uid === uid && auth.actor(stream.req)?.id === uid) {
            if (!stream.res.write('data: {"kind":"alert-read"}\n\n')) {
              stream.res.end();
              streams.delete(stream);
            }
          }
        }
      }
      return;
    }
    if(write) {
      const change=groups.command(user,data);
      res.end('{"ok":true}');
      if (change.kind !== 'mark-read') broadcast(change);
      if (change.kind === 'send' || change.kind === 'post') notifications.kick();
    } else res.end(JSON.stringify(groups.read(name,data,uid)));
  }
  const server=createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    serve(req,res).catch(err=>{
      if(res.headersSent) { res.end(); return; }
      const status=Number.isInteger(err.status)?err.status:500;
      if(status===429) res.setHeader('Retry-After', err.code==='DAILY_ROUTE_LIMIT'
        ? String(Math.ceil((86400000-(Date.now()+9*3600000)%86400000)/1000)) : '60');
      if(status===500 && options.onError) options.onError(err);
      res.statusCode=status;
      res.end(JSON.stringify({code:status===500?'REQUEST_FAILED':err.code}));
    });
  });
  server.on('close',()=>{clearInterval(heartbeat);notifications.close();db.close();});
  function close() {
    for(const s of streams) s.res.end();
    return new Promise(done=>server.close(done));
  }
  return {server,db,auth,groups,close};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const api=createLocalApi();
  const port=Number(process.env.MOIMIN_PORT||8793);
  api.server.listen(port,'127.0.0.1',()=>console.log('Moimin API listening on 127.0.0.1:'+port));
  process.once('SIGINT',()=>void api.close());
  process.once('SIGTERM',()=>void api.close());
}
