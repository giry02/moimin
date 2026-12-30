import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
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
import { createOperatorReports } from './operator-reports.mjs';
import { createOperatorModeration, createOperatorSchema } from './operator-moderation.mjs';
import { createOperatorSupport } from './operator-support.mjs';
import { createOperatorMfa } from './operator-mfa.mjs';
import { createOperatorWorkbench } from './operator-workbench.mjs';
import { createOperatorCommerce } from './operator-commerce.mjs';
import { createOperatorPlaces } from './operator-place-controls.mjs';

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
const operatorDirectories=new Map([['members','member'],['groups','group'],['operators','role'],['audit',null]]);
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
  let workbench;
  function metric(channel,outcome) {
    try { workbench?.record(channel,outcome); }
    catch(error) { options.onError?.(error); }
  }
  const auth=createAuth(db,{...options.auth,origin,onMetric:metric, ...(cloud ? {cloud:true,defer:options.defer,peer:peerAddress} : {}),onDelete:uid=>{
    const affected=groups.onDelete(uid);
    if(cloud)for(const {gid} of affected)runtime.record({groupId:gid,kind:'account-deleted'});
    return affected;
  }});
  const mediaDirectory = resolve(options.mediaDirectory || process.env.MOIMIN_MEDIA_DIR || resolve(directory, 'objects'));
  createOperatorSchema(db);
  const groupOptions={now:options.now,...(cloud ? {storage:options.mediaStorage,onChange:change=>{if(change.kind!=='mark-read')runtime.record(change);}} : {})};
  const groups=createGroups(db,mediaDirectory,groupOptions);
  const operatorOptions={
    operatorIds:Object.hasOwn(options,'operatorIds') ? options.operatorIds : process.env.MOIMIN_OPERATOR_IDS,
    now:options.now,
  };
  const moderation=createOperatorModeration(db,{
    ...operatorOptions,
    onAction: cloud ? action => {
      const {change,recipient}=operatorChange(action);
      runtime.record(change,recipient);
      supportChanged(support.outcomeRecipients(action));
    } : undefined,
  });
  const operatorReports=createOperatorReports(db,{...operatorOptions,moderation});
  const mfa=createOperatorMfa(db,{...options.operatorMfa,
    key:options.operatorMfa?.key ?? process.env.MOIMIN_OPERATOR_MFA_KEY,
    required:options.operatorMfa?.required ?? process.env.MOIMIN_OPERATOR_MFA_REQUIRED==='1',
    now:options.now,moderation});
  const support=createOperatorSupport(db,{moderation,now:options.now});
  const businessCatalog=createBusinessCatalog(db);
  groupOptions.businessCatalog=businessCatalog;
  const notifications=createLocalNotifications(db,{onError:options.onError, cloud, ...options.notifications,
    operatorRole:moderation.roleFor,onMetric:metric});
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
  const placeControls=createOperatorPlaces(db,{moderation,now:options.now});
  groupOptions.placeProjection=placeControls.projectList;
  const commerce=createOperatorCommerce(db,{moderation,now:options.now,placeVisible:placeControls.visible});
  workbench=createOperatorWorkbench(db,{moderation,now:options.now,isMember:groups.member,configured:()=>({
    ai:roomKnowledge.modelAvailable||Boolean(ai),map:Boolean(providers.apiKey),business:Boolean(providers.apiKey),
    webPush:Boolean(notifications.config().publicKey),androidPush:Boolean(notifications.config().android),
    emailSignup:auth.readiness().emailSignupAvailable,emailDelivery:auth.readiness().emailDeliveryConfigured,
  })});
  const publicPlaces = db.prepare("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000");
  const bookmarks = createPlaceBookmarks(db, publicPlaces, businessCatalog, placeControls.projectList);
  const venueEvidence = createVenueEvidence(db, groups, {now:options.now,placeProjection:placeControls.projectList,
    publicPlaces:()=>placeControls.projectList(JSON.parse(publicPlaces.get()?.payload??'[]'))});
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
  // Serialize DB work on each function instance.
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
  function visibleChange(s,change,recipient='') {
    if (recipient) {
      if (recipient!==s.uid) return;
    } else if (change.groupId) {
      const {groupId,kind}=change;
      const allowed=groups.member(groupId,s.uid);
      if(kind==='moderation') {
        if(s.groupId && s.groupId!==groupId) return;
        return allowed ? change : s.groupId===groupId ? {kind:'refresh'} : undefined;
      }
      if(!allowed && !changes.has(kind)) return;
      if(s.groupId && s.groupId!==groupId) return;
      if(s.activityId && !changes.has(kind) && kind!=='avatar' && change.activityId!==s.activityId) return;
      // Removed members must invalidate private data, while unrelated accounts never receive private IDs.
      if(!allowed && !s.groupId && !s.activityId && !['publish','unpublish','account-deleted','approve','decline','block','close-temporary'].includes(kind)) return;
      if(!allowed && !groups.wasRelevant(groupId,s.uid) && s.groupId!==groupId && !['publish','unpublish','account-deleted'].includes(kind)) return;
      if(!allowed) change={kind:'refresh'};
    }
    return change;
  }
  const changeFrame=change=>'data: '+JSON.stringify(change)+'\n\n';
  function sendChange(s,change,recipient='') {
    if (!change) { s.res.write(': alive\n\n'); return; }
    const visible=visibleChange(s,change,recipient);
    if(visible && !s.res.write(changeFrame(visible))) { s.res.end(); streams.delete(s); }
  }
  function broadcast(change,recipient='') {
    for(const s of streams) {
      if(auth.actor(s.req)?.id!==s.uid) {
        s.res.end('data: {"kind":"signed-out"}\n\n'); streams.delete(s); continue;
      }
      sendChange(s,change,recipient);
    }
  }
  function operatorChange(action) {
    if(action.kind==='RESTRICT_ACCOUNT') return {change:{kind:'account-restriction'},recipient:action.targetId};
    if(action.kind==='HIDE_GROUP') return {change:{kind:'refresh'},recipient:''};
    return {change:{kind:'moderation',groupId:action.groupId},recipient:''};
  }
  function supportChanged(recipients) {
    const change={kind:'support-updated'};
    for(const uid of recipients) {
      if(!uid)continue;
      if(cloud)runtime.record(change,uid);else broadcast(change,uid);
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
  function sendCloudEventPage(s, native) {
    const preamble='retry: 12000\n: connected\n\n';
    // The distributed Android APK refreshes on connect and backs off on a quiet EOF.
    // An artificial data frame would reset its retry delay on every request.
    if (native) { s.res.end(preamble); return; }
    const raw=s.req.headers['last-event-id'];
    const cursor=typeof raw==='string' && /^\d{1,16}$/.test(raw) ? Number(raw) : NaN;
    const result=Number.isSafeInteger(cursor) ? runtime.read(cursor)
      : {cursor:runtime.cursor(),missed:raw!==undefined,events:[]};
    const frames=result.missed ? [changeFrame({kind:'refresh'})] : [];
    for(const {change,recipient} of result.events) {
      const visible=visibleChange(s,change,recipient);
      if(visible) frames.push(changeFrame(visible));
    }
    s.res.end(preamble+frames.join('')+`id: ${result.cursor}\nevent: checkpoint\ndata: {}\n\n`);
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
  function requireWritable(uid) {
    if (uid) check(!groups.restriction(uid),403,'ACCOUNT_RESTRICTED');
  }
  async function serveOperator(req,res,url,expected,post) {
    const operator=operatorReports.authorize(req,expected,auth.actor);
    consume('operator:'+operator.id,90); consume('operator-ip:'+peerAddress(req),180);
    const [, , , section, id, verb, ...rest]=url.pathname.split('/');
    check(section && !rest.length,404,'OPERATOR_NOT_FOUND');
    if(section!=='security')mfa.assertAccess(req,operator);
    const params=url.searchParams;
    const readOnly = () => check(!post,405,'OPERATOR_METHOD_NOT_ALLOWED');
    const mutation = async () => {
      check(post,405,'OPERATOR_METHOD_NOT_ALLOWED');
      check(!url.search,400,'INVALID_OPERATOR_FILTER');
      consume('operator-write:'+operator.id,24);
      const input=await bodyOf(req,8192);
      const current=operatorReports.authorize(req,expected,auth.actor);
      check(current.id===operator.id,401,'ACCOUNT_CHANGED');
      if(section!=='security')mfa.assertAccess(req,current);
      return {input,current};
    };
    let result;
    if(section==='security' && id && !verb) {
      if(id==='status') { readOnly(); check(!url.search,400,'INVALID_OPERATOR_FILTER'); result=mfa.status(req,operator); }
      else {
        const {input,current}=await mutation();
        consume('operator-security:'+current.id,8);
        if(id==='setup'||id==='disable') {
          check(Object.keys(input).sort().join(',')===(id==='setup'?'password':'code,password'),400,'INVALID_OPERATOR_MFA');
          const verified=await auth.verifyOperatorPassword(req,input.password);
          check(verified.id===current.id,401,'ACCOUNT_CHANGED');
          const active=operatorReports.authorize(req,expected,auth.actor);
          result=id==='setup'?mfa.setup(req,active):mfa.disable(req,active,{code:input.code});
        } else if(id==='confirm'||id==='verify')result=mfa[id](req,current,input);
        else check(false,404,'OPERATOR_NOT_FOUND');
      }
    } else if(section==='session' && !id) {
      readOnly(); check(!url.search,400,'INVALID_OPERATOR_FILTER');
      result=moderation.session(operator);
    } else if(section==='overview' && !id) {
      readOnly(); check(!url.search,400,'INVALID_OPERATOR_FILTER');
      const staff=operator.role!=='SUPPORT';
      result={...moderation.session(operator),counts:{
        members:Number(db.prepare('SELECT count(*) AS n FROM users').get().n),
        groups:Number(db.prepare('SELECT count(*) AS n FROM clubs').get().n),
        openReports:staff ? Number(db.prepare("SELECT count(*) AS n FROM reports WHERE status='OPEN'").get().n) : null,
        activeActions:staff ? Number(db.prepare(`SELECT count(*) AS n FROM operator_actions
          WHERE restored_at IS NULL AND (expires_at IS NULL OR expires_at>?)`).get(new Date((options.now ?? Date.now)()).toISOString()).n) : null,
        openSupport:support.openCount(operator),
      }, signup:auth.readiness()};
    } else if(section==='workbench' && id && !verb) {
      readOnly();
      const method=new Map([['reports','reportGroups'],['report-cases','reportCases'],['diagnostics','diagnostics'],['settlement','settlement']]).get(id);
      check(method,404,'OPERATOR_NOT_FOUND'); result=workbench[method](params,operator);
    } else if((section==='places'||section==='public-reviews') && !verb) {
      const review=section==='public-reviews';
      if(!id) { readOnly(); result=review?placeControls.reviews(params,operator):placeControls.list(params,operator); }
      else if(!post) {
        check(!url.search,400,'INVALID_OPERATOR_FILTER');
        result=review?placeControls.review(id,operator):placeControls.detail(id,operator);
      } else {
        const {input,current}=await mutation();
        result=review?placeControls.changeReview(id,input,current):placeControls.change(id,input,current);
        if(cloud)runtime.record({kind:'refresh'});else broadcast({kind:'refresh'});
      }
    } else if(section==='commerce' && !verb) {
      moderation.assertRole(operator,'OWNER');
      if(!post)result=id?commerce.detail(id,operator):commerce.list(params,operator);
      else {
        const {input,current}=await mutation(); moderation.assertRole(current,'OWNER');
        result=id?commerce.change(id,input,current):commerce.create(input,current);
      }
    } else if(section==='support' && !verb) {
      if(!id) { readOnly(); result=support.list(params,operator); }
      else if(!post) { check(!url.search,400,'INVALID_SUPPORT_FILTER'); result=support.detail(id,operator); }
      else {
        const {input,current}=await mutation();
        result=support.respond(id,input,current);
        supportChanged([result.ticket.requester.id]);
      }
    } else if(section==='reports' && !verb) {
      if(!id) { readOnly(); result=operatorReports.list(params,operator); }
      else if(id==='alerts') { readOnly(); check(!url.search,400,'INVALID_REPORT_FILTER'); result=operatorReports.alerts(operator); }
      else if(!post) { check(!url.search,400,'INVALID_REPORT_FILTER'); result=operatorReports.detail(id,operator); }
      else {
        const {input,current}=await mutation();
        result=operatorReports.decide(id,input,current);
        supportChanged([db.prepare('SELECT reporter FROM reports WHERE id=?').get(id)?.reporter]);
      }
    } else if(section==='reports' && id && verb==='assign') {
      const {input,current}=await mutation();
      result=operatorReports.assign(id,input,current);
    } else if(operatorDirectories.has(section) && !verb) {
      const detail=operatorDirectories.get(section);
      if(!id) { readOnly(); result=moderation[section==='operators' ? 'roles' : section](params,operator); }
      else if(section==='operators') {
        const {input,current}=await mutation();
        result=moderation.role(id,input,current);
      } else {
        check(detail,404,'OPERATOR_NOT_FOUND');
        readOnly(); check(!url.search,400,'INVALID_OPERATOR_FILTER');
        result=moderation[detail](id,operator);
      }
    } else if(section==='actions' && (!id || verb==='restore')) {
      const {input,current}=await mutation();
      result=id ? moderation.restore(id,input,current) : moderation.apply(input,current);
      if(!cloud) {
        const {change,recipient}=operatorChange(result.action);
        broadcast(change,recipient);
        supportChanged(support.outcomeRecipients(result.action));
      }
    } else check(false,404,'OPERATOR_NOT_FOUND');
    res.end(JSON.stringify(result));
  }
  async function serveSupport(req,res,url,uid,peer,post) {
    check(uid,401,'ACCOUNT_CHANGED');
    consume('support:'+uid,45); consume('support-ip:'+peer,100);
    const ledger=/^\/api\/support\/([a-f0-9-]{36})\/(settlement-scope|settlement-scopes)$/i.exec(url.pathname);
    if(ledger) {
      check(!url.search && post===(ledger[2]==='settlement-scope'),405,'SUPPORT_METHOD_NOT_ALLOWED');
      let result;
      if(post) {
        const input=await bodyOf(req,4096);
        check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
        result=workbench.linkSettlement(uid,ledger[1],input);
      } else result=workbench.settlementScopes(uid,ledger[1]);
      res.end(JSON.stringify(result));return;
    }
    const outcome=url.pathname==='/api/support/outcome-read';
    const match=/^\/api\/support(?:\/([a-f0-9-]{36})(\/read)?)?$/i.exec(url.pathname);
    check(outcome || match,404,'SUPPORT_NOT_FOUND');
    const id=match?.[1];
    const read=match?.[2] || outcome;
    let result;
    if(!post) {
      check(!read,405,'SUPPORT_METHOD_NOT_ALLOWED');
      if(id) {
        check(!url.search,400,'INVALID_SUPPORT_FILTER');
        result=support.userDetail(uid,id);
      } else result=support.userOverview(uid,url.searchParams);
    } else {
      check(!url.search,400,'INVALID_SUPPORT_FILTER');
      check(!id || read,405,'SUPPORT_METHOD_NOT_ALLOWED');
      const input=await bodyOf(req,16384);
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      if(outcome) result=support.markOutcomeRead(uid,input);
      else if(read) {
        check(!Object.keys(input).length,400,'INVALID_SUPPORT_REQUEST');
        result=support.markRead(uid,id);
      } else {
        consume('support-create:'+uid,8);
        result=support.create(uid,input);
      }
    }
    res.end(JSON.stringify(result));
  }
  async function serveCommerce(req,res,url,user,peer,post,expected) {
    const uid=user?.id||'';
    consume('commerce:'+(uid||peer),65);consume('commerce-ip:'+peer,130);
    const root=url.pathname==='/api/commerce';
    const mine=url.pathname==='/api/commerce/mine';
    const entry=/^\/api\/commerce\/([a-f0-9-]{36})\/(track|reserve|cancel)$/i.exec(url.pathname);
    check(root||mine||entry,404,'COMMERCE_NOT_FOUND');
    const visitor=/(?:^|;\s*)moimin_public_visit=([A-Za-z0-9_-]{24})(?=;|$)/.exec(req.headers.cookie||'')?.[1];
    let result;
    if(!post) {
      check(root||mine,405,'COMMERCE_METHOD_NOT_ALLOWED');
      if(root&&!uid&&!visitor)res.setHeader('Set-Cookie','moimin_public_visit='+randomBytes(18).toString('base64url')+
        '; Path=/api/commerce; Max-Age=86400; HttpOnly; SameSite=Strict'+(expected.startsWith('https:')?'; Secure':''));
      if(mine)check(uid,401,'ACCOUNT_CHANGED');
      result=mine?commerce.mine(url.searchParams,uid):commerce.publicList(url.searchParams,uid);
    } else {
      check(!url.search&&!mine,405,'COMMERCE_METHOD_NOT_ALLOWED');
      const input=await bodyOf(req,12288);
      check((auth.actor(req)?.id||'')===uid,401,'ACCOUNT_CHANGED');
      if(entry?.[2]==='track')result=commerce.track(entry[1],input,uid,visitor);
      else {
        check(uid,401,'ACCOUNT_CHANGED'); consume('commerce-write:'+uid,12);
        if(entry?.[2]!=='cancel')requireWritable(uid);
        result=root?commerce.create(input,user):entry[2]==='cancel'?commerce.cancel(entry[1],input,uid):commerce.reserve(entry[1],input,uid);
      }
    }
    res.end(JSON.stringify(result));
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
    if(path.startsWith('/api/admin/')) return serveOperator(req,res,url,expected,post);
    if(!cloud) await refreshExpiredRooms();
    const user=auth.actor(req);
    const uid=user?.id || '';
    const peer=peerAddress(req);
    const actor=req.headers['x-moimin-actor'];
    if(actor!==undefined) check(actor===uid,401,'ACCOUNT_CHANGED');
    if(cloud && uid) await maintain();
    if(path==='/api/commerce' || path.startsWith('/api/commerce/'))return serveCommerce(req,res,url,user,peer,post,expected);
    if(path==='/api/support' || path.startsWith('/api/support/')) return serveSupport(req,res,url,uid,peer,post);
    if(path==='/api/visit-guide' && !post) { consume('public-guide:'+peer,30);res.end(JSON.stringify(groups.publicGuide(url.searchParams.get('token'))));return; }
    if(path==='/api/account/restriction' && !post) {
      check(uid,401,'ACCOUNT_CHANGED'); consume('account-restriction:'+uid,30);
      res.end(JSON.stringify({restriction:groups.restriction(uid)})); return;
    }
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
      const base=JSON.parse(publicPlaces.get()?.payload ?? '[]');
      const places = new Map(base.map(place=>[place.id,place]));
      for(const place of businessCatalog.forUser(uid)) places.set(place.id,place);
      res.end(JSON.stringify(placeControls.projectList([...places.values()])));
      return;
    }
    if(path==='/api/catalog/place-controls' && !post) {
      consume('public-place-controls:'+peer,60);
      res.end(JSON.stringify({hiddenIds:placeControls.hiddenIds()}));return;
    }
    if (path === '/api/push/config' && !post) {
      consume('push-config:' + peer, 60);
      res.end(JSON.stringify(notifications.config()));
      return;
    }
    check(uid || path==='/api/rpc/moimin_group_feed',401,'ACCOUNT_CHANGED');
    const channel=path.startsWith('/api/routes/')||path==='/api/place-directions'?'MAP'
      : ['/api/planning-ai','/api/chat-ai','/api/room-knowledge','/api/rag/places/recommend'].includes(path)?'AI'
      : path==='/api/business/search'?'BUSINESS':null;
    if(channel)res.once('finish',()=>metric(channel,res.statusCode===429||res.statusCode===503?'BLOCKED':res.statusCode>=400?'FAILED':'SUCCESS'));
    if(path==='/api/album/video' && post) {
      requireWritable(uid);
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
      requireWritable(uid);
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
        requireWritable(uid);
        result=bookmarks.write(uid,input);
      } else result=bookmarks.read(uid);
      res.end(JSON.stringify(result)); return;
    }
    if(path==='/api/events' && !post) {
      if(cloud) { consume('events:'+uid,20); consume('events-ip:'+peer,60); }
      check(url.searchParams.get('actorId')===uid,403);
      if(!cloud) check(streams.size<512 && [...streams].filter(s=>s.uid===uid).length<12,429);
      const s={req,res,uid,groupId:url.searchParams.get('groupId'),activityId:url.searchParams.get('activityId')};
      if (s.activityId) {
        const group=groups.activityGroup(s.activityId);
        if(group) { check(groups.member(group,uid) && (!s.groupId || s.groupId===group),403); s.groupId=group; }
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'});
      if(cloud) { sendCloudEventPage(s,native); return; }
      res.write('retry: 3000\n: connected\n\n');
      streams.add(s);
      res.once('close',()=>streams.delete(s));
      return;
    }
    if(path==='/api/rag/preferences') {
      consume('rag-preference:'+uid,60); consume('rag-preference-ip:'+peer,120);
      let result;
      if(post) {
        const input=await bodyOf(req,4096);
        check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
        requireWritable(uid);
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
        requireWritable(uid);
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
      result.results=result.results.filter(place=>placeControls.visible('kakao-'+place.providerId))
        .map(place=>({...place,selectionToken:businessSelection.issue(uid,place)}));
      res.end(JSON.stringify(result)); return;
    }
    if(path==='/api/business/register') {
      consume('business-register:'+uid,30); consume('business-register-ip:'+peer,90);
      const input=normalizeBusinessRegistration(await bodyOf(req,8192));
      check(auth.actor(req)?.id===uid,401,'ACCOUNT_CHANGED');
      requireWritable(uid);
      const selected=businessSelection.verify(uid,input.selectionToken);
      check(placeControls.visible(selected.id),409,'CATALOG_PLACE_UNAVAILABLE');
      db.exec('BEGIN IMMEDIATE');
      let place;
      try {
        place=businessCatalog.register(uid,selected,input.groupId);
        if(cloud && input.groupId) runtime.record({groupId:input.groupId,kind:'business-place'});
        db.exec('COMMIT');
      } catch(error) { db.exec('ROLLBACK'); throw error; }
      refreshVectors(()=>[venuePlaceDocument(place)].filter(Boolean));
      if(input.groupId && !cloud) broadcast({groupId:input.groupId,kind:'business-place'});
      res.end(JSON.stringify({place:placeControls.projectPlace(place)})); return;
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
      const result=notifications.request(name,data,uid,auth.androidSessionDigest(req));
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
      if(data.p_action!=='mark-read') requireWritable(uid);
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
