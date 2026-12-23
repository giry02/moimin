import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAuth } from './auth.mjs';
import { check, createGroups } from './groups.mjs';
import { seedPublicPlaces } from './catalog.mjs';
import { createAccountAi } from './ai.mjs';
import { createRoomKnowledge, normalizeRoomKnowledgeRequest } from './room-knowledge.mjs';
import { createLocalNotifications } from './notifications.mjs';
import { createCloudRuntimeState } from '../cloud/runtime-state.mjs';
import { createDayRouteHandler } from '../../../supabase/functions/moimin-day-route/index.ts';
import { createPlaceDirectionsHandler } from '../../../supabase/functions/moimin-place-directions/index.ts';
import { createBusinessSearch, normalizeBusinessSearch } from './business-search.mjs';
import { createBusinessCatalog, createBusinessSelection, normalizeBusinessRegistration } from './business-catalog.mjs';
import { createVenueEvidence } from './venue-evidence.mjs';
import { createVenueKnowledge, venuePlaceDocument } from './venue-knowledge.mjs';
import { createVenueAnswer } from './venue-answer.mjs';
import { createSemanticKnowledge } from './semantic-knowledge.mjs';
import { createPersistentSemanticIndex } from './persistent-semantic-index.mjs';
import { createRagIndexSourceReader } from './rag-index-sources.mjs';
import { createPlaceBookmarks } from './place-bookmarks.mjs';
import { MAX_ALBUM_VIDEO_BYTES, albumVideoRange, decodeAlbumCaption, isAlbumMp4 } from './album-video.mjs';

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
const changes=new Set(['edit-group','publish','unpublish','join','withdraw','leave','block','unblock','approve','decline','transfer','set-role','accept-invite','account-deleted','create-standalone','close-temporary','restore-temporary','expire-temporary']);
const localOrigin=/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/;
export function createLocalApi(options={}) {
  const directory=resolve(options.directory || process.env.MOIMIN_DATA_DIR || '.local/moimin');
  const cloud = options.cloud === true;
  if (cloud && (!options.db || !options.mediaStorage)) throw new Error('Cloud mode requires durable database and media adapters');
  if (!cloud) mkdirSync(directory,{recursive:true,mode:0o700});
  const db=options.db ?? new DatabaseSync(resolve(directory,'moimin.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON');
  const origin=options.origin || process.env.MOIMIN_ORIGIN;
  if (origin && (new URL(origin).origin!==origin || !origin.startsWith('https://') && !localOrigin.test(origin))) throw new Error('Invalid MOIMIN_ORIGIN');
  const runtime = cloud ? createCloudRuntimeState(db, options.now) : null;
  const peerAddress=req=>{
    // Only trust Vercel ingress' protected forwarding header in cloud mode.
    const forwarded=cloud ? req.headers['x-vercel-forwarded-for'] : undefined;
    const address=typeof forwarded==='string' ? forwarded.split(',')[0].trim() : '';
    return isIP(address) ? address : req.socket.remoteAddress || 'local';
  };
  const auth=createAuth(db,{...options.auth,origin, ...(cloud ? {cloud:true,defer:options.defer,peer:peerAddress} : {}),onDelete:uid=>{
    const affected=groups.onDelete(uid);
    if(cloud)for(const {gid} of affected)runtime.record({groupId:gid,kind:'account-deleted'});
    return affected;
  }});
  const mediaDirectory = resolve(options.mediaDirectory || process.env.MOIMIN_MEDIA_DIR || resolve(directory, 'objects'));
  const groupOptions=cloud ? {storage:options.mediaStorage,onChange:change=>{if(change.kind!=='mark-read')runtime.record(change);}} : {};
  const groups=createGroups(db,mediaDirectory,groupOptions);
  const businessCatalog=createBusinessCatalog(db);
  groupOptions.businessCatalog=businessCatalog;
  const notifications=createLocalNotifications(db,{onError:options.onError, cloud, ...options.notifications});
  db.exec(`CREATE TABLE IF NOT EXISTS route_daily(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS business_search_daily(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS business_search_global_daily(
    id INTEGER PRIMARY KEY CHECK(id=1), day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_ai_daily(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_ai_global_daily(
    id INTEGER PRIMARY KEY CHECK(id=1), day INTEGER NOT NULL, requests INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sample_catalog(
    section TEXT PRIMARY KEY, payload TEXT NOT NULL
  ) STRICT`);
  seedPublicPlaces(db, options.publicCatalogFile ?? process.env.MOIMIN_PUBLIC_CATALOG_FILE);
  const publicPlaces = db.prepare("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000");
  const bookmarks = createPlaceBookmarks(db, publicPlaces, businessCatalog);
  const venueEvidence = createVenueEvidence(db, groups, { now: options.now });
  const embedding = options.semanticKnowledge ?? (process.env.MOIMIN_RAG_SEMANTIC_ENABLED === '1' ? createSemanticKnowledge({ onError: options.onError }) : undefined);
  const vectorIndex = options.vectorIndex ?? (embedding && options.persistentSemantic !== false
    ? createPersistentSemanticIndex(db, { semanticKnowledge: embedding, now: options.now, onError: options.onError }) : undefined);
  const semanticKnowledge = vectorIndex ?? embedding;
  const indexSources = vectorIndex ? createRagIndexSourceReader(db, { now: options.now }) : undefined;
  // Index committed source records. A recoverable embedding/index failure never
  // makes a successful chat/review write appear unsuccessful; reads repair it.
  function refreshVectors(collect) {
    if (!vectorIndex) return;
    try {
      const documents = collect();
      if (documents.length) vectorIndex.syncDocuments(documents);
    } catch (error) { options.onError?.(error); }
  }
  const venueKnowledge = createVenueKnowledge({ venueEvidence, now: options.now, semanticKnowledge,
    estimateBudget: (gid, aid, uid, params) => groups.read('moimin_settlement_estimate', {
      p_group_id: gid, p_activity_id: aid, p_people: params.people, p_lines: params.lines, p_reserve_percent: params.reservePercent,
    }, uid),
  });
  const ai = createAccountAi(db, auth, groups, { origin, readPlaces: () => JSON.parse(publicPlaces.get()?.payload ?? '[]'), ...options.ai, cloud });
  const roomKnowledge = createRoomKnowledge(db, groups, { now: options.now, generate: ai?.roomGenerate, timeoutMs: ai?.timeoutMs, venueKnowledge, semanticKnowledge });
  const venueAnswer = createVenueAnswer({ generate: ai?.roomGenerate, timeoutMs: ai?.timeoutMs });
  const takeRoomAiDaily=db.prepare(`INSERT INTO room_ai_daily(uid,day,requests) VALUES(?,?,1)
    ON CONFLICT(uid) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN room_ai_daily.day=excluded.day THEN room_ai_daily.requests+1 ELSE 1 END
    WHERE room_ai_daily.day<>excluded.day OR room_ai_daily.requests<30`);
  const takeRoomAiGlobal=db.prepare(`INSERT INTO room_ai_global_daily(id,day,requests) VALUES(1,?,1)
    ON CONFLICT(id) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN room_ai_global_daily.day=excluded.day THEN room_ai_global_daily.requests+1 ELSE 1 END
    WHERE room_ai_global_daily.day<>excluded.day OR room_ai_global_daily.requests<500`);
  // Atomically share the daily budget across modes, sessions and process restarts.
  const takeDaily=db.prepare(`INSERT INTO route_daily(uid,day,requests) VALUES(?,?,1)
    ON CONFLICT(uid) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN route_daily.day=excluded.day THEN route_daily.requests+1 ELSE 1 END
    WHERE route_daily.day<>excluded.day OR route_daily.requests<60`);
  const providers={apiKey:options.key ?? process.env.SPOTLOG_KAKAO_REST_API_KEY ?? '',fetcher:options.fetcher};
  const day=createDayRouteHandler(providers), directions=createPlaceDirectionsHandler(providers);
  const businessSearch=createBusinessSearch(providers);
  const businessSelection=createBusinessSelection(providers.apiKey, options.now ?? Date.now);
  const takeBusinessDaily=db.prepare(`INSERT INTO business_search_daily(uid,day,requests) VALUES(?,?,1)
    ON CONFLICT(uid) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN business_search_daily.day=excluded.day THEN business_search_daily.requests+1 ELSE 1 END
    WHERE business_search_daily.day<>excluded.day OR business_search_daily.requests<100`);
  const takeBusinessGlobal=db.prepare(`INSERT INTO business_search_global_daily(id,day,requests) VALUES(1,?,1)
    ON CONFLICT(id) DO UPDATE SET day=excluded.day,
      requests=CASE WHEN business_search_global_daily.day=excluded.day THEN business_search_global_daily.requests+1 ELSE 1 END
    WHERE business_search_global_daily.day<>excluded.day OR business_search_global_daily.requests<5000`);
  const streams=new Set(), counters=new Map();
  // Cloud photo commits and request handlers may await I/O while holding a transaction.
  // Serialize DB work on each function instance, releasing the gate between event-stream polls.
  let queue=Promise.resolve();
  const serial = task => {
    const result=queue.then(task);
    queue=result.catch(()=>{});
    return result;
  };
  function consume(key,limit) {
    if (runtime) return runtime.consume(key,limit);
    const now=Date.now();
    const bucket=counters.get(key);
    if (!bucket || bucket.until<=now) counters.set(key,{until:now+60000,count:0});
    check(++counters.get(key).count<=limit,429,'RATE_LIMITED');
  }
  function sendChange(s,change,recipient='') {
    if (!change) { s.res.write(': alive\n\n'); return; }
    if (recipient) {
      if (recipient!==s.uid) return;
    } else if (change.groupId) {
      const {groupId,kind}=change;
      const allowed=groups.member(groupId,s.uid);
      if(!allowed && !changes.has(kind)) return;
      if(s.groupId && s.groupId!==groupId) return;
      if(s.activityId && !changes.has(kind) && kind!=='avatar' && change.activityId!==s.activityId) return;
      // Removed members must invalidate private data, while unrelated accounts never receive private IDs.
      if(!allowed && !s.groupId && !s.activityId && !['publish','unpublish','account-deleted','approve','decline','block','close-temporary'].includes(kind)) return;
      if(!allowed && !groups.wasRelevant(groupId,s.uid) && s.groupId!==groupId && !['publish','unpublish','account-deleted'].includes(kind)) return;
      if(!allowed) change={kind:'refresh'};
    }
    if(!s.res.write('data: '+JSON.stringify(change)+'\n\n')) { s.res.end(); streams.delete(s); }
  }
  function broadcast(change) {
    for(const s of streams) {
      if(auth.actor(s.req)?.id!==s.uid) {
        s.res.end('data: {"kind":"signed-out"}\n\n'); streams.delete(s); continue;
      }
      sendChange(s,change);
    }
  }
  async function refreshExpiredRooms() {
    for (const change of await groups.closeDueTemporary()) if(!cloud) broadcast(change);
  }
  function deferTask(task) {
    const pending=serial(task).catch(error=>options.onError?.(error));
    if (options.defer) options.defer(pending);
    return pending;
  }
  function notify() {
    if (!cloud) { notifications.kick(); return; }
    return deferTask(()=>notifications.kick());
  }
  let nextMaintenanceCheck=0;
  async function maintain() {
    if (!cloud || Date.now()<nextMaintenanceCheck) return;
    nextMaintenanceCheck=Date.now()+30_000;
    if (!runtime.acquireMaintenance()) return;
    await refreshExpiredRooms();
    deferTask(async()=>{
      await groups.collect();
      if(runtime.acquireReconciliation()) await groups.reconcileOrphans().catch(error=>options.onError?.(error));
      await notifications.kick();
    });
  }
  const heartbeat=cloud ? null : setInterval(()=>{
    const now=Date.now();
    for(const [key,value] of counters) if(value.until<=now) counters.delete(key);
    refreshExpiredRooms().catch(options.onError);
    broadcast();
    groups.collect();
    notifications.kick();
  },25000);
  heartbeat?.unref();
  function cloudStream(s) {
    let cursor=runtime.cursor(), timer, ended=false;
    const deadline=Date.now()+50_000;
    let resolve;
    const done=new Promise(finish=>{resolve=finish;});
    const stop=()=>{
      if(ended)return;
      ended=true; clearTimeout(timer); streams.delete(s);
      if(!s.res.writableEnded)s.res.end();
      resolve();
    };
    s.res.once('close',stop);
    s.res.once('finish',stop);
    s.res.write('data: {"kind":"connected"}\n\n');
    async function poll() {
      try {
        await serial(async()=>{
          if(ended)return;
          if(auth.actor(s.req)?.id!==s.uid) {
            s.res.write('data: {"kind":"signed-out"}\n\n');
            stop(); return;
          }
          const result=runtime.read(cursor); cursor=result.cursor;
          if(result.missed)sendChange(s,{kind:'refresh'});
          for(const {change,recipient} of result.events) {
            if(ended)break;
            sendChange(s,change,recipient);
          }
          if(!ended)sendChange(s,null);
          // Expiry is demand-driven and guarded by a shared DB lease.
          await maintain();
        });
      }catch(error){options.onError?.(error);stop();}
      if(!ended) {
        if(Date.now()>=deadline)stop();
        else timer=setTimeout(poll,5000);
      }
    }
    timer=setTimeout(poll,5000);
    return done;
  }
  // Private grounding calls share the existing durable per-account/global limit.
  function reserveGroundedAnswer(uid) {
    const kstDay=Math.floor(((options.now ?? Date.now)()+9*3600000)/86400000);
    db.exec('BEGIN IMMEDIATE');
    try {
      const userAllowed=takeRoomAiDaily.run(uid,kstDay).changes===1;
      const globalAllowed=userAllowed && takeRoomAiGlobal.run(kstDay).changes===1;
      db.exec(globalAllowed?'COMMIT':'ROLLBACK');
      return globalAllowed;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  // Release the DB gate while the model runs and check the current authorization
  // and original evidence again before any answer crosses the network.
  function groundedContinuation(req,res,uid,initial,generate,refresh,changed) {
    return async () => {
      const disconnected=new AbortController();
      const cancel=()=>{if(!res.writableEnded)disconnected.abort();};
      res.once('close',cancel);
      try {
        if(res.destroyed) return;
        const result=await generate(disconnected.signal);
        const finalize=()=>{
          if(res.destroyed) return;
          check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
          const latest=refresh();
          const safe=JSON.stringify(latest)===JSON.stringify(initial) ? result : changed(latest);
          res.end(JSON.stringify(safe));
        };
        if(cloud) await serial(finalize); else finalize();
      } finally { res.off('close',cancel); }
    };
  }
  async function serve(req,res) {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    const url=new URL(req.url,'http://localhost');
    const path=url.pathname;
    if (/^\/api\/account\/oauth\/(?:kakao|naver|google|apple)\/callback$/.test(path)) return auth.oauthCallback(req,res,url);
    if (path==='/api/healthz' && req.method==='GET') {
      db.prepare('SELECT 1 FROM users LIMIT 1').get(); res.statusCode=204; res.end(); return;
    }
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
    if(!cloud) await refreshExpiredRooms();
    const user=auth.actor(req);
    const uid=user?.id || '';
    const peer=peerAddress(req);
    const actor=req.headers['x-moimin-actor'];
    if(actor!==undefined) check(actor===uid,401,'ACCOUNT_CHANGED');
    if(cloud && uid) await maintain();
    if(path==='/api/visit-guide' && !post) { consume('public-guide:'+peer,30);res.end(JSON.stringify(groups.publicGuide(url.searchParams.get('token'))));return; }
    if(path.startsWith('/api/account/')) {
      await auth.handle(req,res,path,post?await bodyOf(req,16384):undefined);
      if (res.localsAccountSessionsRevokedUserId) {
        notifications.revokeAccount(res.localsAccountSessionsRevokedUserId);
        broadcast();
      }
      if(post && res.statusCode===200 && uid && !auth.actor(req)) {
        if(cloud)deferTask(()=>groups.collect()); else {
          groups.collect(); broadcast();
          for(const {gid} of res.localsDeletedGroups || []) broadcast({groupId:gid,kind:'account-deleted'});
        }
      }
      return;
    }
    if(path.startsWith('/api/media/') && !post) {
      const {mime,data}=await groups.media(path.slice(11),uid);
      res.setHeader('Content-Type',mime);
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Cache-Control','private, no-store');
      if(mime==='application/pdf')res.setHeader('Content-Disposition','attachment');
      if(mime==='video/mp4') {
        res.setHeader('Accept-Ranges','bytes');
        const range=albumVideoRange(req.headers.range,data.length);
        if(range===false) {
          res.statusCode=416; res.setHeader('Content-Range',`bytes */${data.length}`); res.end(); return;
        }
        if(range) {
          const [start,end]=range;
          res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${data.length}`);
          res.setHeader('Content-Length',end-start+1);res.end(data.subarray(start,end+1));return;
        }
        res.setHeader('Content-Length',data.length);
      }
      res.end(data); return;
    }
    if(path==='/api/ai/status' && !post) {
      consume('ai-status:'+peer,60);
      res.end(JSON.stringify({planningConfigured:Boolean(ai),chatConfigured:Boolean(ai?.chatEnabled),
        roomAnswerConfigured:Boolean(roomKnowledge.modelAvailable),venueAnswerConfigured:Boolean(venueAnswer.modelAvailable),
        recordSearchAvailable:true})); return;
    }
    if(path==='/api/catalog/places' && !post) {
      consume('public-places:'+peer,60);
      const base=publicPlaces.get()?.payload ?? '[]';
      if(!uid) { res.end(base); return; }
      const places = new Map(JSON.parse(base).map(place=>[place.id,place]));
      for(const place of businessCatalog.forUser(uid)) places.set(place.id,place);
      res.end(JSON.stringify([...places.values()]));
      return;
    }
    if (path === '/api/push/config' && !post) {
      consume('push-config:' + peer, 60);
      res.end(JSON.stringify(notifications.config()));
      return;
    }
    check(uid || path==='/api/rpc/moimin_group_feed',401,'ACCOUNT_CHANGED');
    if(path==='/api/album/video' && post) {
      consume('write:'+uid,90);consume('album-video:'+uid,18);consume('album-video-ip:'+peer,36);
      check(/^video\/mp4(?:;|$)/i.test(req.headers['content-type']||''),415);
      check(!Number(req.headers['content-length']) || Number(req.headers['content-length'])<=MAX_ALBUM_VIDEO_BYTES,413);
      const groupId=url.searchParams.get('groupId'), activityId=url.searchParams.get('activityId')||'', uploadId=url.searchParams.get('uploadId');
      const caption=decodeAlbumCaption(req.headers['x-moimin-caption']);
      check(typeof groupId==='string' && caption!==null);
      check(groups.member(groupId,uid),403,'42501');
      const chunks=[];let size=0;
      for await(const part of req) {
        size+=part.length;check(size<=MAX_ALBUM_VIDEO_BYTES,413);chunks.push(part);
      }
      const bytes=Buffer.concat(chunks);
      check(isAlbumMp4(bytes));check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      const change=await groups.command(user,{p_group_id:groupId,p_action:'album-video',p_data:{activityId,uploadId,caption,bytes}});
      if(!cloud)broadcast(change);
      if(cloud)deferTask(()=>groups.collect());
      res.end('{"ok":true}');return;
    }
    if(path==='/api/places/bookmarks') {
      consume('place-bookmarks:'+uid,80); consume('place-bookmarks-ip:'+peer,240);
      let result;
      if(post) {
        const input=await bodyOf(req,200000);
        check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
        result=bookmarks.write(uid,input);
      } else result=bookmarks.read(uid);
      res.end(JSON.stringify(result)); return;
    }
    if(path==='/api/events' && !post) {
      if(cloud) { consume('events:'+uid,20); consume('events-ip:'+peer,60); }
      check(url.searchParams.get('actorId')===uid,403);
      check(streams.size<512 && [...streams].filter(s=>s.uid===uid).length<12,429);
      const s={req,res,uid,groupId:url.searchParams.get('groupId'),activityId:url.searchParams.get('activityId')};
      if (s.activityId) {
        const group=groups.activityGroup(s.activityId);
        if(group) { check(groups.member(group,uid) && (!s.groupId || s.groupId===group),403); s.groupId=group; }
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'});
      res.write('retry: 3000\n: connected\n\n');
      streams.add(s);
      if(cloud)res.localsCloudStreamDone=cloudStream(s);
      else res.once('close',()=>streams.delete(s));
      return;
    }
    if(path==='/api/rag/preferences') {
      consume('rag-preference:'+uid,60); consume('rag-preference-ip:'+peer,120);
      let result;
      if(post) {
        const input=await bodyOf(req,4096);
        check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
        result=venueEvidence.writePreference(uid,input);
      } else result=venueEvidence.readPreferences(uid);
      res.end(JSON.stringify(result)); return;
    }
    if(path==='/api/rag/assessment') {
      consume('rag-assessment:'+uid,30); consume('rag-assessment-ip:'+peer,90);
      let result;
      if(post) {
        const input=await bodyOf(req,16384);
        check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
        result=venueEvidence.writeAssessment(uid,input);
        refreshVectors(()=>indexSources.afterAssessment(uid,input,result));
      } else result=venueEvidence.readAssessment(uid,{groupId:url.searchParams.get('groupId'),activityId:url.searchParams.get('activityId') || '',placeId:url.searchParams.get('placeId')});
      res.end(JSON.stringify(result));return;
    }
    check(post,405);
    if(path==='/api/rag/places/recommend') {
      consume('rag-places:'+uid,12); consume('rag-places-ip:'+peer,36);
      const input=await bodyOf(req,16384);
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      check(input.mode===undefined || ['retrieve','answer'].includes(input.mode),400,'INVALID_VENUE_KNOWLEDGE_MODE');
      const ranked=venueKnowledge.recommend(uid,input);
      if(input.mode!=='answer' || !venueAnswer.modelAvailable || !venueAnswer.canAnswer(ranked)) {
        res.end(JSON.stringify(input.mode==='answer'?venueAnswer.fallback(ranked,!venueAnswer.modelAvailable?'MODEL_NOT_CONFIGURED':'INSUFFICIENT_EVIDENCE'):ranked)); return;
      }
      if(!reserveGroundedAnswer(uid)) {res.end(JSON.stringify(venueAnswer.fallback(ranked,'DAILY_AI_LIMIT')));return;}
      return groundedContinuation(req,res,uid,ranked,signal=>venueAnswer.answer(ranked,signal),
        ()=>venueKnowledge.recommend(uid,input),latest=>venueAnswer.fallback(latest,'SOURCE_CHANGED'));
    }
    if (path === '/api/room-knowledge') {
      consume('room-knowledge:'+uid,6); consume('room-knowledge-ip:'+peer,24);
      const input=normalizeRoomKnowledgeRequest(await bodyOf(req,4096));
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      const evidence=roomKnowledge.retrieve(uid,input);
      if(input.mode==='retrieve' || !roomKnowledge.modelAvailable || !evidence.length) {
        res.end(JSON.stringify(roomKnowledge.result(evidence,input.mode==='answer' && !roomKnowledge.modelAvailable ? 'MODEL_NOT_CONFIGURED' : undefined)));
        return;
      }
      if(!reserveGroundedAnswer(uid)) {res.end(JSON.stringify(roomKnowledge.result(evidence,'DAILY_AI_LIMIT')));return;}
      return groundedContinuation(req,res,uid,evidence,signal=>roomKnowledge.answer(input.question,evidence,signal),
        ()=>roomKnowledge.retrieve(uid,input),latest=>roomKnowledge.result(latest,'SOURCE_CHANGED'));
    }
    if (path === '/api/planning-ai' || path === '/api/chat-ai') {
      check(ai && (path !== '/api/chat-ai' || ai.chatEnabled), 503, 'AI_NOT_CONFIGURED');
      consume('ai:' + uid, 6); consume('ai-ip:' + peer, 24);
      if (ai.provider === 'cloudflare-workers-ai') check(reserveGroundedAnswer(uid), 429, 'DAILY_AI_LIMIT');
      check(await ai.handle(req, res), 404);
      return;
    }
    if(path==='/api/business/search') {
      const input=normalizeBusinessSearch(await bodyOf(req,2048));
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      check(typeof providers.apiKey==='string' && !!providers.apiKey.trim(),503,'BUSINESS_SEARCH_NOT_CONFIGURED');
      consume('business-search:'+uid,12); consume('business-search-ip:'+peer,36);
      const kstDay=Math.floor((Date.now()+9*3600000)/86400000);
      db.exec('BEGIN IMMEDIATE');
      try {
        check(takeBusinessDaily.run(uid,kstDay).changes===1,429,'DAILY_BUSINESS_LIMIT');
        check(takeBusinessGlobal.run(kstDay).changes===1,429,'DAILY_BUSINESS_LIMIT');
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      const result=await businessSearch(input);
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      result.results=result.results.map(place=>({...place,selectionToken:businessSelection.issue(uid,place)}));
      res.end(JSON.stringify(result)); return;
    }
    if(path==='/api/business/register') {
      consume('business-register:'+uid,30); consume('business-register-ip:'+peer,90);
      const input=normalizeBusinessRegistration(await bodyOf(req,8192));
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      const selected=businessSelection.verify(uid,input.selectionToken);
      db.exec('BEGIN IMMEDIATE');
      let place;
      try {
        place=businessCatalog.register(uid,selected,input.groupId);
        if(cloud && input.groupId) runtime.record({groupId:input.groupId,kind:'business-place'});
        db.exec('COMMIT');
      } catch(error) { db.exec('ROLLBACK'); throw error; }
      refreshVectors(()=>[venuePlaceDocument(place)].filter(Boolean));
      if(input.groupId && !cloud) broadcast({groupId:input.groupId,kind:'business-place'});
      res.end(JSON.stringify({place})); return;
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
      res.end(JSON.stringify(await groups.report(uid,data))); return;
    }
    check(path.startsWith('/api/rpc/'),404);
    const name=path.slice(9), write=commands.has(name);
    consume((write?'write:':'read:')+(uid || peer),write?90:150);
    if(name==='moimin_history') consume('history:'+uid,30);
    const handlesNotification = notifications.handles(name);
    const data=await bodyOf(req,write?3100000:handlesNotification?65536:4096);
    check((auth.actor(req)?.id||'')===uid,401,'ACCOUNT_CHANGED');
    if (handlesNotification) {
      const result=notifications.request(name,data,uid);
      const markedPushAlert=name==='moimin_android_push_open' && result.alertRead===true;
      if (name === 'moimin_alert_mark_read' || markedPushAlert) {
        try {
          if(cloud)runtime.record({kind:'alert-read'},uid);
          else for (const stream of streams) {
            if (stream.uid === uid && auth.actor(stream.req)?.id === uid) {
              if (!stream.res.write('data: {"kind":"alert-read"}\n\n')) {
                stream.res.end();
                streams.delete(stream);
              }
            }
          }
        } catch(error) {
          if(!markedPushAlert) throw error;
          options.onError?.(Object.assign(new Error('Moimin notification open read event failed.'),{code:'PUSH_OPEN_EVENT'}));
        }
      }
      if(markedPushAlert) delete result.alertRead;
      res.end(JSON.stringify(result));
      return;
    }
    if(write) {
      const change=await groups.command(user,data);
      refreshVectors(()=>indexSources.afterCommand(change,data.p_data));
      if (data.p_action === 'arrival') {
        // A confirmed arrival is optional recommendation evidence. A failure in
        // recording it must not roll back or misreport the successful arrival.
        try { venueEvidence.recordArrival(uid,data.p_group_id,data.p_data?.activityId); }
        catch (error) { options.onError?.(error); }
      }
      if (!cloud && change.kind !== 'mark-read') broadcast(change);
      if (change.kind === 'send' || change.kind === 'post') notify();
      if(cloud && change.kind!=='mark-read')deferTask(()=>groups.collect());
      res.end('{"ok":true}');
    } else res.end(JSON.stringify(groups.read(name,data,uid)));
  }
  async function handle(req,res) {
    try {
      const continuation=cloud ? await serial(()=>serve(req,res)) : await serve(req,res);
      if(typeof continuation==='function') await continuation();
      await res.localsCloudStreamDone;
    }catch(err){
      if(res.headersSent) { res.end(); return; }
      const status=Number.isInteger(err.status)?err.status:500;
      if(status===429) res.setHeader('Retry-After', ['DAILY_ROUTE_LIMIT','DAILY_BUSINESS_LIMIT','DAILY_AI_LIMIT'].includes(err.code)
        ? String(Math.ceil((86400000-(Date.now()+9*3600000)%86400000)/1000)) : '60');
      if(status===500 && options.onError) options.onError(err);
      res.statusCode=status;
      res.end(JSON.stringify({code:status===500?'REQUEST_FAILED':err.code}));
    }
  }
  const server=createServer({requestTimeout:15000,headersTimeout:10000},handle);
  let closed;
  server.on('close',()=>{
    if(heartbeat)clearInterval(heartbeat);
    notifications.close();
    closed=cloud?queue.then(()=>db.close()):Promise.resolve(db.close());
  });
  async function close() {
    for(const s of streams) s.res.end();
    await new Promise(done=>server.close(done));
    await closed;
  }
  return {server,db,auth,groups,close,handle,vectorIndex};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const api=createLocalApi();
  const port=Number(process.env.MOIMIN_PORT||8793);
  api.server.listen(port,'127.0.0.1',()=>console.log('Moimin API listening on 127.0.0.1:'+port));
  process.once('SIGINT',()=>void api.close());
  process.once('SIGTERM',()=>void api.close());
}
