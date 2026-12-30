import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { operatorObjectId, operatorPreview, operatorUuid, requireOperator as require } from './operator-moderation.mjs';
import { accountRestriction, visibleGroup } from './operator-visibility.mjs';

const kinds = new Set(['GROUP_PROMO', 'VENDOR', 'TOUR', 'AD']);
const statuses = new Set(['PENDING', 'APPROVED', 'REJECTED', 'PAUSED']);
const pageSize = 25;
const day = 86_400_000;
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const placeKey = /^kakao-\d{1,30}$/u;
const order = ' ORDER BY l.created_at DESC,l.id DESC LIMIT ?';
const scopeGroup = `g.published=1 AND coalesce(json_extract(g.profile,'$.archived'),0)=0
  AND coalesce(json_extract(g.profile,'$.spaceType'),'GROUP')='GROUP' AND ${visibleGroup('g.id')}`;
const scopePlace = `EXISTS(SELECT 1 FROM registered_business_users v
  WHERE v.place_id=l.place_id AND v.uid=l.owner)`;
const eligibleSource = `l.owner IS NOT NULL AND (l.kind<>'GROUP_PROMO' OR EXISTS(SELECT 1 FROM clubs g WHERE g.id=l.group_id
  AND g.owner=l.owner AND ${scopeGroup})) AND (l.kind<>'VENDOR' OR ${scopePlace})`;
const listed = `l.status='APPROVED' AND l.starts_at<=? AND l.ends_at>? AND (${eligibleSource})`;
const rows = `SELECT l.*,(${eligibleSource}) AS source_eligible,
  (SELECT count(*) FROM commerce_bookings b WHERE b.listing_id=l.id AND b.cancelled_at IS NULL) AS bookings,
  (SELECT coalesce(sum(b.seats),0) FROM commerce_bookings b WHERE b.listing_id=l.id AND b.cancelled_at IS NULL) AS participants,
  (SELECT coalesce(sum(m.impressions),0) FROM commerce_metrics m WHERE m.listing_id=l.id) AS impressions,
  (SELECT coalesce(sum(m.clicks),0) FROM commerce_metrics m WHERE m.listing_id=l.id) AS clicks
  FROM commerce_listings l`;
const fields = (input, required, optional = []) => require(input && !Array.isArray(input) && typeof input === 'object'
  && required.every(key => Object.hasOwn(input,key)) && Object.keys(input).every(key => required.includes(key) || optional.includes(key)),
400, 'INVALID_COMMERCE_INPUT');

function cleanText(input, min, max) {
  require(typeof input === 'string' && input.length <= max && input.trim().length >= min && !invalidText.test(input),400,'INVALID_COMMERCE_INPUT');
  return input.trim();
}

function timeField(input) {
  require(typeof input === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(input)
    && Number.isFinite(Date.parse(input)) && new Date(input).toISOString() === input,400,'COMMERCE_INVALID_DATES');
  return input;
}

function schedule(input, now, departAt) {
  const startsAt = timeField(input.startsAt), endsAt = timeField(input.endsAt);
  const start = Date.parse(startsAt), end = Date.parse(endsAt);
  require(end > Math.max(start,now) && end - start <= 92*day && end <= now+366*day
    && (!departAt || end <= Date.parse(departAt)),400,'COMMERCE_INVALID_DATES');
  return { startsAt, endsAt };
}

function externalSite(input) {
  if (input === undefined || input === '') return null;
  const website = cleanText(input,1,420);
  let parsed;
  try { parsed = new URL(website); } catch { require(false,400,'COMMERCE_INVALID_SITE'); }
  require(parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.port
    && parsed.hostname.includes('.') && parsed.hostname !== 'localhost' && !parsed.hostname.endsWith('.local')
    && !/^[\d.]+$/u.test(parsed.hostname) && parsed.href.length <= 500,400,'COMMERCE_INVALID_SITE');
  return parsed.href;
}

function filters(params, allowed) {
  require([...params.keys()].every(key => allowed.includes(key)) && allowed.every(key => params.getAll(key).length <= 1),400,'INVALID_COMMERCE_FILTER');
}

function readCursor(params, scope) {
  const raw = params.get('cursor');
  if (!raw) return [null,null];
  require(raw.length <= 512 && /^[A-Za-z0-9_-]+$/u.test(raw),400,'INVALID_COMMERCE_CURSOR');
  let node;
  try { node = JSON.parse(Buffer.from(raw,'base64url')); } catch { require(false,400,'INVALID_COMMERCE_CURSOR'); }
  require(Array.isArray(node) && node.length === 3 && node[0] === scope && operatorUuid(node[2]),400,'INVALID_COMMERCE_CURSOR');
  return [timeField(node[1]),node[2]];
}

function page(results, scope, transform) {
  const visible = results.slice(0,pageSize);
  const last = visible.at(-1);
  return { items:visible.map(transform), nextCursor:results.length>pageSize
    ? Buffer.from(JSON.stringify([scope,last.created_at,last.id])).toString('base64url') : null };
}

function listingData(row, at, privileged = false) {
  const participants = Number(row.participants);
  const provisional = { id:row.id, kind:row.kind, status:row.status, title:row.title, description:row.description,
    region:row.region, groupId:row.group_id, placeId:row.place_id, partnerName:row.partner_name, website:row.website,
    startsAt:row.starts_at, endsAt:row.ends_at, departAt:row.depart_at, capacity:row.capacity,
    availableSeats:row.capacity===null ? null : Math.max(0,row.capacity-participants),
    createdAt:row.created_at, live:row.status==='APPROVED' && row.starts_at<=at && row.ends_at>at && !!row.source_eligible };
  return privileged ? { ...provisional, reviewNote:row.review_note, reviewedAt:row.reviewed_at,
    audience:{ impressions:Number(row.impressions), clicks:Number(row.clicks), bookings:Number(row.bookings), participants } } : provisional;
}

function bookingData(row) {
  return { id:row.id, listingId:row.listing_id, seats:Number(row.seats), status:row.cancelled_at?'CANCELLED':'CONFIRMED',
    createdAt:row.created_at, cancelledAt:row.cancelled_at };
}

export function createOperatorCommerce(db, { moderation, now = Date.now, metricsSecret, placeVisible = () => true } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS commerce_listings(
    id TEXT PRIMARY KEY, owner TEXT REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK(kind IN ('GROUP_PROMO','VENDOR','TOUR','AD')),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','PAUSED')),
    title TEXT NOT NULL, description TEXT NOT NULL, region TEXT NOT NULL,
    group_id TEXT, place_id TEXT, partner_name TEXT, website TEXT,
    starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, depart_at TEXT, capacity INTEGER,
    created_at TEXT NOT NULL, review_note TEXT, reviewed_at TEXT,
    CHECK((kind='GROUP_PROMO')=(group_id IS NOT NULL)), CHECK((kind='VENDOR')=(place_id IS NOT NULL)),
    CHECK((kind='TOUR')=(depart_at IS NOT NULL)), CHECK((kind='TOUR')=(capacity IS NOT NULL)),
    CHECK(capacity IS NULL OR capacity BETWEEN 1 AND 200), CHECK(ends_at>starts_at), CHECK(depart_at IS NULL OR depart_at>=ends_at)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS commerce_listings_queue ON commerce_listings(status,created_at DESC,id DESC);
  CREATE INDEX IF NOT EXISTS commerce_listings_owner ON commerce_listings(owner,created_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS commerce_submissions(
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_key TEXT NOT NULL,
    listing_id TEXT NOT NULL REFERENCES commerce_listings ON DELETE CASCADE, fingerprint TEXT NOT NULL,
    PRIMARY KEY(uid,request_key)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS commerce_bookings(
    id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES commerce_listings ON DELETE CASCADE,
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id TEXT NOT NULL,
    seats INTEGER NOT NULL CHECK(seats BETWEEN 1 AND 8), created_at TEXT NOT NULL, cancelled_at TEXT,
    UNIQUE(uid,request_id)
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS commerce_booking_one ON commerce_bookings(listing_id,uid) WHERE cancelled_at IS NULL;
  CREATE INDEX IF NOT EXISTS commerce_booking_member ON commerce_bookings(uid,created_at DESC,id DESC);
  CREATE TABLE IF NOT EXISTS commerce_metrics(
    listing_id TEXT NOT NULL REFERENCES commerce_listings ON DELETE CASCADE,
    day TEXT NOT NULL, impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(listing_id,day)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS commerce_seen(
    day TEXT NOT NULL, listing_id TEXT NOT NULL REFERENCES commerce_listings ON DELETE CASCADE,
    event TEXT NOT NULL CHECK(event IN ('IMPRESSION','CLICK')), tag TEXT NOT NULL,
    PRIMARY KEY(day,listing_id,event,tag)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS commerce_metric_key(id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL) STRICT;`);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const time = () => new Date(now()).toISOString();
  if (!metricsSecret) {
    if (!one('SELECT 1 FROM commerce_metric_key WHERE id=1')) {
      run('INSERT OR IGNORE INTO commerce_metric_key(id,secret) VALUES(1,?)',randomBytes(32).toString('hex'));
    }
    metricsSecret = Buffer.from(one('SELECT secret FROM commerce_metric_key WHERE id=1').secret,'hex');
  }
  const sourceAllowed = row => Boolean(row.source_eligible && (row.kind!=='VENDOR' || placeVisible(row.place_id)));
  const project = (row,at,privileged = false) => listingData({...row,source_eligible:sourceAllowed(row)},at,privileged);

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }

  function canWrite(uid) {
    require(operatorObjectId(uid) && one('SELECT 1 FROM users WHERE id=?',uid),401,'ACCOUNT_CHANGED');
    require(!accountRestriction(db,uid,now),403,'ACCOUNT_RESTRICTED');
  }

  function find(id) {
    require(operatorUuid(id),400,'INVALID_COMMERCE_ID');
    const row = one(rows+' WHERE l.id=?',id);
    require(row,404,'COMMERCE_NOT_FOUND');
    return row;
  }

  function visible(id, at) {
    require(operatorUuid(id),400,'INVALID_COMMERCE_ID');
    const row = one(rows+` WHERE l.id=? AND ${listed}`,id,at,at);
    require(row && sourceAllowed(row),404,'COMMERCE_NOT_FOUND');
    return row;
  }

  function create(input, actor) {
    fields(input,['kind','title','description','region','startsAt','endsAt'],['groupId','placeId','partnerName','website','departAt','capacity','requestId']);
    const { kind } = input;
    require(kinds.has(kind),400,'INVALID_COMMERCE_INPUT');
    const groupId = input.groupId ?? null, placeId = input.placeId ?? null;
    const partnerName = input.partnerName===undefined || input.partnerName==='' ? null : cleanText(input.partnerName,1,80);
    const departAt = kind==='TOUR' ? timeField(input.departAt) : null;
    require(kind==='TOUR' || !Object.hasOwn(input,'departAt') && !Object.hasOwn(input,'capacity'),400,'INVALID_COMMERCE_INPUT');
    require(kind==='GROUP_PROMO' ? operatorObjectId(groupId) : groupId===null,400,'INVALID_COMMERCE_SOURCE');
    require(kind==='VENDOR' ? typeof placeId==='string' && placeKey.test(placeId) : placeId===null,400,'INVALID_COMMERCE_SOURCE');
    require(!['TOUR','AD'].includes(kind) || partnerName,400,'INVALID_COMMERCE_INPUT');
    const title = cleanText(input.title,2,100), description = cleanText(input.description,2,1200), region = cleanText(input.region,1,60);
    const website = externalSite(input.website);
    const requestId = input.requestId ?? null;
    require(requestId===null || operatorUuid(requestId),400,'INVALID_COMMERCE_INPUT');
    const capacity = kind==='TOUR' ? input.capacity : null;
    require(capacity===null || Number.isSafeInteger(capacity) && capacity>=1 && capacity<=200,
      400,'INVALID_COMMERCE_CAPACITY');
    require(kind!=='TOUR' || capacity!==null && Date.parse(departAt)<=now()+366*day,400,'COMMERCE_INVALID_DATES');
    const startsAt = timeField(input.startsAt), endsAt = timeField(input.endsAt);
    const fingerprint = requestId && createHash('sha256').update(JSON.stringify(
      [kind,title,description,region,groupId,placeId,partnerName,website,startsAt,endsAt,departAt,capacity])).digest('hex');
    const uid = actor?.id;
    return transaction(() => {
      canWrite(uid);
      const previous = requestId && one('SELECT * FROM commerce_submissions WHERE uid=? AND request_key=?',uid,requestId);
      if (previous) {
        require(previous.fingerprint===fingerprint,409,'COMMERCE_REQUEST_CHANGED');
        return { listing:project(find(previous.listing_id),time(),true) };
      }
      schedule({startsAt,endsAt},now(),departAt);
      if (groupId) require(one(`SELECT 1 FROM clubs g WHERE g.id=? AND g.owner=? AND ${scopeGroup}`,groupId,uid),403,'COMMERCE_SOURCE_UNAVAILABLE');
      if (placeId) require(placeVisible(placeId) && one('SELECT 1 FROM registered_business_users WHERE uid=? AND place_id=?',uid,placeId),403,'COMMERCE_SOURCE_UNAVAILABLE');
      const id = randomUUID(), at = time();
      run(`INSERT INTO commerce_listings(id,owner,kind,title,description,region,group_id,place_id,partner_name,website,
        starts_at,ends_at,depart_at,capacity,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,uid,kind,title,description,region,groupId,placeId,partnerName,website,startsAt,endsAt,departAt,capacity,at);
      if (requestId) run('INSERT INTO commerce_submissions VALUES(?,?,?,?)',uid,requestId,id,fingerprint);
      if (actor.role==='OWNER') moderation.assertRole(actor,'OWNER') && moderation.record(actor,'COMMERCE_SUBMITTED','COMMERCE',id,null,'',at);
      return { listing:project(find(id),at,true) };
    });
  }

  const seek = ' AND (? IS NULL OR l.created_at<? OR (l.created_at=? AND l.id<?))';

  function list(params, operator) {
    moderation.assertRole(operator,'OWNER');
    filters(params,['kind','status','cursor']);
    const kind = params.get('kind') || '', state = params.get('status') || '';
    require((!kind || kinds.has(kind)) && (!state || statuses.has(state)),400,'INVALID_COMMERCE_FILTER');
    const scope = `admin:${kind}:${state}`;
    const [a,b] = readCursor(params,scope);
    const results = all(rows+` WHERE (?='' OR l.kind=?) AND (?='' OR l.status=?)`+seek+order,
      kind,kind,state,state,a,a,a,b,pageSize+1);
    const at = time();
    return page(results,scope,row => ({ ...project(row,at,true), ownerId:row.owner }));
  }

  function detail(id, operator) {
    moderation.assertRole(operator,'OWNER');
    const row = find(id);
    const name = one('SELECT display_name FROM users WHERE id=?',row.owner)?.display_name;
    return { listing:{...project(row,time(),true), ownerId:row.owner, ownerName:operatorPreview(name,80)} };
  }

  function change(id, input, operator) {
    fields(input,['decision','note'],['startsAt','endsAt']);
    const note = cleanText(input.note,2,1000);
    const {decision} = input;
    require(['APPROVE','REJECT','PAUSE','SCHEDULE'].includes(decision)
      && (decision==='SCHEDULE' || (!Object.hasOwn(input,'startsAt') && !Object.hasOwn(input,'endsAt'))),400,'INVALID_COMMERCE_INPUT');
    return transaction(() => {
      moderation.assertRole(operator,'OWNER');
      const row = find(id), at = time();
      if (decision==='SCHEDULE') {
        require(row.status!=='REJECTED',409,'COMMERCE_STATE_CHANGED');
        const {startsAt,endsAt} = schedule(input,now(),row.depart_at);
        run('UPDATE commerce_listings SET starts_at=?,ends_at=?,reviewed_at=?,review_note=? WHERE id=?',startsAt,endsAt,at,note,id);
      } else {
        const valid = decision==='APPROVE' ? ['PENDING','PAUSED'].includes(row.status) : decision==='REJECT' ? row.status==='PENDING' : row.status==='APPROVED';
        require(valid,409,'COMMERCE_STATE_CHANGED');
        if (decision==='APPROVE') require(sourceAllowed(row) && row.ends_at>at,409,'COMMERCE_SOURCE_UNAVAILABLE');
        const next = decision==='APPROVE'?'APPROVED':decision==='REJECT'?'REJECTED':'PAUSED';
        run('UPDATE commerce_listings SET status=?,reviewed_at=?,review_note=? WHERE id=?',next,at,note,id);
      }
      moderation.record(operator,`COMMERCE_${decision}`,'COMMERCE',id,null,note,at);
      return detail(id,operator);
    });
  }

  function publicList(params, uid = '') {
    filters(params,['kind','cursor']);
    const kind = params.get('kind') || '';
    require(!kind || kinds.has(kind),400,'INVALID_COMMERCE_FILTER');
    const scope = `public:${kind}`;
    const [a,b] = readCursor(params,scope), at = time();
    const results = all(rows+` WHERE ${listed} AND (?='' OR l.kind=?)`+seek+order,at,at,kind,kind,a,a,a,b,pageSize+1);
    const paged = page(results,scope,row => {
      if (!sourceAllowed(row)) return null;
      const own = uid && row.kind==='TOUR' && one('SELECT * FROM commerce_bookings WHERE listing_id=? AND uid=? AND cancelled_at IS NULL',row.id,uid);
      return {...listingData(row,at), myBooking:own ? bookingData(own) : null};
    });
    return {...paged,items:paged.items.filter(Boolean)};
  }

  function mine(params, uid) {
    require(operatorObjectId(uid),401,'ACCOUNT_CHANGED');
    filters(params,['cursor']);
    const scope = `mine:${uid}`, at = time();
    const [a,b]=readCursor(params,scope);
    const result = page(all(rows+' WHERE l.owner=?'+seek+order,uid,a,a,a,b,pageSize+1),scope,row=>project(row,at,true));
    const bookings = all(`SELECT b.*,l.title,l.depart_at FROM commerce_bookings b JOIN commerce_listings l ON l.id=b.listing_id
      WHERE b.uid=? ORDER BY b.created_at DESC,b.id DESC LIMIT 50`,uid);
    return {...result,bookings:bookings.map(row=>({...bookingData(row),title:row.title,departAt:row.depart_at}))};
  }

  function track(id, input, uid, visitorKey) {
    fields(input,['event']);
    require(['IMPRESSION','CLICK'].includes(input.event),400,'INVALID_COMMERCE_INPUT');
    require(uid || (typeof visitorKey==='string' && visitorKey.length>=1 && visitorKey.length<=200),400,'COMMERCE_VISITOR_REQUIRED');
    return transaction(() => {
      visible(id,time());
      const kstDate = new Date(now()+9*3600000).toISOString().slice(0,10);
      const tag = createHmac('sha256',metricsSecret).update(JSON.stringify([kstDate,id,uid?'member':'guest',uid||visitorKey])).digest('hex');
      const inserted = run('INSERT OR IGNORE INTO commerce_seen VALUES(?,?,?,?)',kstDate,id,input.event,tag).changes===1;
      if (inserted) {
        const impressions = +(input.event==='IMPRESSION'), clicks = +(input.event==='CLICK');
        run(`INSERT INTO commerce_metrics(listing_id,day,impressions,clicks) VALUES(?,?,?,?)
          ON CONFLICT(listing_id,day) DO UPDATE SET impressions=impressions+excluded.impressions,clicks=clicks+excluded.clicks`,id,kstDate,impressions,clicks);
        const purge = new Date(now()-7*day).toISOString().slice(0,10);
        run('DELETE FROM commerce_seen WHERE rowid IN (SELECT rowid FROM commerce_seen WHERE day<? ORDER BY day LIMIT 1000)',purge);
      }
      return {ok:true,counted:inserted};
    });
  }

  function reserve(id, input, uid) {
    require(operatorUuid(id),400,'INVALID_COMMERCE_ID');
    fields(input,['seats','requestId']);
    require(Number.isSafeInteger(input.seats) && input.seats>=1 && input.seats<=8
      && operatorUuid(input.requestId),400,'INVALID_COMMERCE_BOOKING');
    return transaction(() => {
      canWrite(uid);
      const previous = one('SELECT * FROM commerce_bookings WHERE uid=? AND request_id=?',uid,input.requestId);
      const at = time();
      if (previous) {
        require(previous.listing_id===id && previous.seats===input.seats,409,'COMMERCE_REQUEST_CHANGED');
        return {booking:bookingData(previous),listing:project(find(id),at)};
      }
      const row = visible(id,at);
      require(row.kind==='TOUR',400,'COMMERCE_BOOKING_UNAVAILABLE');
      require(!one('SELECT 1 FROM commerce_bookings WHERE listing_id=? AND uid=? AND cancelled_at IS NULL',id,uid),409,'COMMERCE_ALREADY_BOOKED');
      require(row.depart_at>at && Number(row.participants)+input.seats<=row.capacity,409,'COMMERCE_CAPACITY_EXCEEDED');
      const key = randomUUID();
      run('INSERT INTO commerce_bookings(id,listing_id,uid,request_id,seats,created_at) VALUES(?,?,?,?,?,?)',key,id,uid,input.requestId,input.seats,at);
      return {booking:bookingData(one('SELECT * FROM commerce_bookings WHERE id=?',key)),listing:project(find(id),at)};
    });
  }

  function cancel(id, input, uid) {
    require(operatorUuid(id),400,'INVALID_COMMERCE_ID');
    require(operatorObjectId(uid),401,'ACCOUNT_CHANGED');
    fields(input,[]);
    return transaction(() => {
      const booking = one('SELECT * FROM commerce_bookings WHERE id=? AND uid=?',id,uid);
      require(booking,404,'COMMERCE_BOOKING_NOT_FOUND');
      const listing = find(booking.listing_id), at = time();
      if (booking.cancelled_at) return {booking:bookingData(booking)};
      require(listing.depart_at>at,409,'COMMERCE_BOOKING_UNAVAILABLE');
      run('UPDATE commerce_bookings SET cancelled_at=? WHERE id=? AND uid=?',at,id,uid);
      return {booking:bookingData(one('SELECT * FROM commerce_bookings WHERE id=?',id))};
    });
  }

  return { list, detail, create, change, publicList, mine, track, reserve, cancel };
}
