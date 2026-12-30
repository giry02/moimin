import { check } from './groups.mjs';
import { isTogetherPlaceFeedback, isTogetherPlaceMenu, readPlaceAssessment, savePlaceMenu, upsertPlaceFeedback, withdrawPlaceFeedback, withdrawPlaceMenu } from '../../src/together/businessAssessments.ts';
import { koreaDay, shiftDay } from '../../src/together/discovery.ts';
import { groupDistrictOptions, groupRegionOptions, groupRegionNeedsDistrict, parseGroupLocality } from '../../src/together/groupRegions.ts';
import { createOperatorSchema } from './operator-moderation.mjs';
import { visibleEntry, visibleGroup, visibleMedia } from './operator-visibility.mjs';

const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/u.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const categories = new Set(['ALL', 'LANDMARK', 'FOOD', 'CAFE', 'STAY', 'SHOP', 'LEISURE', 'CULTURE']);
const cuisines = new Set(['ALL', 'MEAT', 'PORK', 'BEEF', 'FISH', 'KOREAN', 'CHINESE', 'JAPANESE', 'WESTERN', 'CHICKEN', 'VEGETARIAN', 'OTHER']);
const historyDays = 365;

// Only preset administrative regions are persisted. Unknown free text, street
// addresses, dong names, coordinates and a user's full search are never accepted.
function coarseRegion(value) {
  if (value === '' || value === undefined) return '';
  check(typeof value === 'string' && value.length <= 80, 400, 'INVALID_PREFERENCE_REGION');
  const locality = parseGroupLocality(value);
  check(groupRegionOptions().includes(locality.region), 400, 'INVALID_PREFERENCE_REGION');
  if (!groupRegionNeedsDistrict(locality.region) || !locality.district) return locality.region;
  const district = groupDistrictOptions(locality.region).find(option => locality.district === option || locality.district === option.replace(/[시군구]$/u, ''));
  // The first recognized district can be preserved when the UI selected a
  // more detailed administrative locality. No unmatched text enters storage.
  return district ? `${locality.region} ${district}` : locality.region;
}

function scopeInput(value) {
  check(keys(value, ['groupId', 'activityId', 'placeId']) && id(value.groupId) && id(value.placeId)
    && (value.activityId === undefined || value.activityId === '' || id(value.activityId)), 400, 'INVALID_ASSESSMENT_SCOPE');
  return { groupId: value.groupId, placeId: value.placeId, ...(value.activityId ? { activityId: value.activityId } : {}) };
}

const activityPlaces = activity => [...new Set([activity.venuePlaceId, ...(activity.journey?.days ?? []).flatMap(day => (day.places ?? []).map(place => place.id))].filter(id))];
const verifiedBusiness = place => place?.source === 'KAKAO' && place.locationVerified === true
  && /^\d{1,30}$/u.test(place.providerId ?? '') && place.id === `kakao-${place.providerId}`;

/** Canonical, authenticated evidence. These tables store metadata only. Existing
 * local photo attachments are not uploaded or modified by this service. */
export function createVenueEvidence(db, groups, { now = Date.now, publicPlaces, placeProjection } = {}) {
  createOperatorSchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS venue_feedback(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      aid TEXT NOT NULL, place_id TEXT NOT NULL, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      updated TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(gid,aid,place_id,uid)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS venue_feedback_group ON venue_feedback(gid,aid,updated DESC);
    CREATE INDEX IF NOT EXISTS venue_feedback_author ON venue_feedback(uid,updated DESC);
    CREATE TABLE IF NOT EXISTS venue_public_ratings(
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, place_id TEXT NOT NULL,
      feedback_id TEXT NOT NULL REFERENCES venue_feedback(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, PRIMARY KEY(uid,place_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS venue_public_ratings_place ON venue_public_ratings(place_id);
    CREATE TABLE IF NOT EXISTS venue_menus(
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
      aid TEXT NOT NULL, place_id TEXT NOT NULL, uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      updated TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS venue_menus_group ON venue_menus(gid,aid,updated DESC);
    CREATE INDEX IF NOT EXISTS venue_menus_author ON venue_menus(uid,updated DESC);
    CREATE TABLE IF NOT EXISTS venue_preference_settings(
      uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS venue_saved_places(
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, place_id TEXT NOT NULL,
      updated TEXT NOT NULL, PRIMARY KEY(uid,place_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS venue_search_counts(
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL,
      region TEXT NOT NULL, category TEXT NOT NULL, cuisine TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY(uid,day,region,category,cuisine)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS venue_visits(
      uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, place_id TEXT NOT NULL, day TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('SELF_CONFIRMED','ARRIVAL')), gid TEXT NOT NULL, aid TEXT NOT NULL,
      PRIMARY KEY(uid,place_id,day,source,gid,aid)
    ) STRICT;
  `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const instant = () => new Date(now());
  function transaction(write) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function publicCatalog() {
    return (publicPlaces?.() ?? JSON.parse(one("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000")?.payload ?? '[]'))
      .filter(place => id(place?.id) && !place.personal && typeof place.name === 'string' && place.name.trim());
  }

  function catalog(uid, gid, base = publicCatalog()) {
    const linked = gid
      ? all(`SELECT p.payload FROM registered_business_places p JOIN registered_business_groups g ON p.id=g.place_id WHERE g.gid=?`, gid)
      : all(`SELECT p.payload FROM registered_business_places p WHERE p.id IN (
          SELECT place_id FROM registered_business_users WHERE uid=? UNION
          SELECT bg.place_id FROM registered_business_groups bg JOIN people m ON m.gid=bg.gid JOIN clubs c ON c.id=m.gid
          WHERE m.uid=? AND m.status='APPROVED' AND coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH')`, uid, uid);
    const places=[...base,...linked.map(row=>JSON.parse(row.payload))];
    return [...new Map((placeProjection?.(places) ?? places)
      .filter(place => id(place?.id) && !place.personal && typeof place.name === 'string' && place.name.trim()).map(place => [place.id, place])).values()];
  }

  function eligiblePublicIds(places, base = publicCatalog()) {
    const publicIds = new Set(base.map(place => place.id));
    return new Set(places.filter(place => publicIds.has(place.id) || verifiedBusiness(place)).map(place => place.id));
  }

  function room(uid, gid, aid) {
    check(id(gid) && (!aid || id(aid)) && groups.member(gid, uid), 403, 'VENUE_ROOM_ACCESS_DENIED');
    const stored = one('SELECT owner,profile FROM clubs WHERE id=?', gid);
    check(stored, 403, 'VENUE_ROOM_ACCESS_DENIED');
    const profile = JSON.parse(stored.profile);
    check(profile.temporaryRoom?.disposition !== 'TRASH' && (profile.spaceType !== 'ACTIVITY' || aid), 403, 'VENUE_ROOM_ACCESS_DENIED');
    const appointment = aid && one('SELECT payload FROM appointments WHERE gid=? AND id=?', gid, aid);
    check(!aid || appointment, 403, 'VENUE_ROOM_ACCESS_DENIED');
    const activity = appointment ? JSON.parse(appointment.payload) : undefined;
    return { group: { ...profile, id: gid, ownerId: stored.owner, memberIds: [uid] }, activity };
  }

  function assessmentState(uid, scope) {
    const { group, activity } = room(uid, scope.groupId, scope.activityId);
    const places = catalog(uid, scope.groupId);
    check(places.some(place => place.id === scope.placeId), 404, 'VENUE_PLACE_NOT_AVAILABLE');
    const scopedRows = (table, validator) => all(`SELECT v.payload FROM ${table} v JOIN people p ON p.gid=v.gid AND p.uid=v.uid
      WHERE v.gid=? AND v.aid=? AND v.place_id=? AND p.status='APPROVED' ORDER BY v.updated DESC`,
    scope.groupId, scope.activityId || '', scope.placeId).map(row => JSON.parse(row.payload)).filter(validator);
    return { places, state: { groups: [group], members: [{ id: uid }], activities: activity ? [activity] : [],
      placeFeedback: scopedRows('venue_feedback', isTogetherPlaceFeedback), placeMenus: scopedRows('venue_menus', isTogetherPlaceMenu) } };
  }

  function readAssessment(uid, value) {
    const scope = scopeInput(value);
    const { places, state } = assessmentState(uid, scope);
    const view = readPlaceAssessment(state, uid, scope, places, instant());
    const { group } = room(uid, scope.groupId, scope.activityId);
    const posts=all(`SELECT e.id,e.aid,e.payload,(SELECT count(*) FROM media m WHERE m.gid=e.gid AND m.ref='post:'||e.id AND ${visibleMedia('m')}) photoCount
      FROM entries e JOIN people p ON p.gid=e.gid AND p.uid=e.author AND p.status='APPROVED'
      WHERE e.gid=? AND e.kind='posts' AND json_extract(e.payload,'$.category')='REVIEW'
      AND coalesce(json_extract(e.payload,'$.deleted'),0)=0 AND ${visibleEntry('e')} ${scope.activityId?'AND e.aid=?':''}
      AND EXISTS(SELECT 1 FROM json_each(e.payload,'$.placeRatings') r WHERE json_extract(r.value,'$.placeId')=?)
      ORDER BY e.seq DESC LIMIT 30`,scope.groupId,...(scope.activityId?[scope.activityId]:[]),scope.placeId);
    const boardReviews=posts.flatMap(row=>{
      const post=JSON.parse(row.payload);
      const rating=post.placeRatings?.find(item=>item?.placeId===scope.placeId)?.rating;
      if(!Number.isInteger(rating)||rating<1||rating>5)return [];
      return [{id:row.id,activityId:row.aid||'',title:typeof post.title==='string'?post.title:'장소 후기',excerpt:typeof post.body==='string'?post.body.slice(0,180).replace(/[\ud800-\udbff]$/u,''):'',rating,photoCount:row.photoCount}];
    });
    return { ...view, boardReviews, ownPublicRating: Boolean(view.ownReview && activePublication(uid, scope.placeId, view.ownReview.id, view.ownReview.revision)),
      canPublishPublicRating: !group.sampleSourceId && !groups.publicHidden?.(scope.groupId) && eligiblePublicIds(places).has(scope.placeId) };
  }

  function activePublication(uid, placeId, feedbackId, revision) {
    return one(`SELECT 1 ${publicationSource} AND r.uid=? AND r.place_id=? AND r.feedback_id=? AND r.revision=?`, uid, placeId, feedbackId, revision);
  }

  const publicationSource = `FROM venue_public_ratings r
      JOIN venue_feedback v ON v.id=r.feedback_id AND v.uid=r.uid AND v.place_id=r.place_id
      JOIN people p ON p.gid=v.gid AND p.uid=v.uid AND p.status='APPROVED' JOIN clubs c ON c.id=v.gid
      WHERE coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH'
      AND json_extract(c.profile,'$.sampleSourceId') IS NULL AND ${visibleGroup('c.id')}
      AND (v.aid='' OR EXISTS(SELECT 1 FROM appointments a WHERE a.gid=v.gid AND a.id=v.aid AND json_extract(a.payload,'$.status')<>'CANCELLED'))
      AND json_extract(v.payload,'$.withdrawnAt') IS NULL AND json_extract(v.payload,'$.revision')=r.revision
      AND json_type(v.payload,'$.rating')='integer' AND json_extract(v.payload,'$.rating') BETWEEN 1 AND 5`;
  function publicRows(uid, accessible) {
    if (!accessible.size) return [];
    return all(`SELECT r.place_id AS placeId ${publicationSource} AND r.uid=?
      AND r.place_id IN (SELECT value FROM json_each(?))`, uid, JSON.stringify([...accessible]));
  }

  function writeAssessment(uid, body) {
    check(keys(body, ['action', 'scope', 'input', 'expectedRevision', 'menuId']), 400, 'INVALID_ASSESSMENT');
    const scope = scopeInput(body.scope);
    const { places, state } = assessmentState(uid, scope);
    const input = body.input;
    if (body.action === 'PUBLISH_PUBLIC_RATING' || body.action === 'WITHDRAW_PUBLIC_RATING') {
      if (body.action === 'WITHDRAW_PUBLIC_RATING') run('DELETE FROM venue_public_ratings WHERE uid=? AND place_id=?', uid, scope.placeId);
      else {
        check(!state.groups[0].sampleSourceId && !groups.publicHidden?.(scope.groupId) && eligiblePublicIds(places).has(scope.placeId), 403, 'VENUE_PUBLIC_RATING_UNAVAILABLE');
        const own = state.placeFeedback.find(row => row.authorId === uid && !row.withdrawnAt);
        check(own, 403, 'VENUE_ASSESSMENT_AUTHOR_ONLY');
        check(readPlaceAssessment(state, uid, scope, places, instant()).canReview, 403, 'VENUE_ROOM_READ_ONLY');
        check(own.revision === body.expectedRevision, 409, 'VENUE_ASSESSMENT_CONFLICT');
        run(`INSERT INTO venue_public_ratings VALUES(?,?,?,?) ON CONFLICT(uid,place_id) DO UPDATE SET feedback_id=excluded.feedback_id,revision=excluded.revision`,
          uid, scope.placeId, own.id, own.revision);
      }
      return readAssessment(uid, scope);
    }
    const feedback = body.action === 'SAVE_FEEDBACK' || body.action === 'WITHDRAW_FEEDBACK';
    const menu = body.action === 'SAVE_MENU' || body.action === 'WITHDRAW_MENU';
    check(feedback || menu, 400, 'INVALID_ASSESSMENT_ACTION');
    const own = readPlaceAssessment(state, uid, scope, places, instant());
    let recordId;
    const at = instant();
    if (body.action === 'SAVE_FEEDBACK' || body.action === 'SAVE_MENU') {
      const allowed = feedback ? ['rating','note','recommended','purposes','experienceTags','photos','expectedRevision']
        : ['id','name','priceText','note','sourceUrl','checkedOn','photos','expectedRevision'];
      check(keys(input, allowed), 400, 'INVALID_ASSESSMENT_INPUT');
      check(input.photos === undefined || Array.isArray(input.photos) && !input.photos.length, 400, 'VENUE_ASSESSMENT_PHOTOS_UNSUPPORTED');
      check(feedback ? own.canReview : own.canMenuEdit, 403, 'VENUE_ROOM_READ_ONLY');
      const current = feedback ? own.ownReview : input.id ? state.placeMenus.find(row => row.id === input.id && row.authorId === uid) : undefined;
      check(feedback || !input.id || current, 403, 'VENUE_ASSESSMENT_AUTHOR_ONLY');
      check(current ? input.expectedRevision === current.revision : input.expectedRevision === undefined || input.expectedRevision === 0, 409, 'VENUE_ASSESSMENT_CONFLICT');
      check(feedback || current || state.placeMenus.filter(row => row.authorId === uid && !row.withdrawnAt).length < 50, 409, 'VENUE_MENU_LIMIT');
      try {
        recordId = feedback ? upsertPlaceFeedback(state, uid, scope, input, places, at) : savePlaceMenu(state, uid, scope, input, places, at);
      } catch { check(false, 400, 'INVALID_ASSESSMENT_INPUT'); }
    } else {
      const current = feedback ? own.ownReview : state.placeMenus.find(row => row.id === body.menuId && row.authorId === uid);
      check(current && !current.withdrawnAt, 403, 'VENUE_ASSESSMENT_AUTHOR_ONLY');
      check(body.expectedRevision === current.revision, 409, 'VENUE_ASSESSMENT_CONFLICT');
      check(feedback || own.canMenuEdit, 403, 'VENUE_ROOM_READ_ONLY');
      recordId = current.id;
      if (feedback) withdrawPlaceFeedback(state, uid, scope, body.expectedRevision, at);
      else withdrawPlaceMenu(state, uid, scope, recordId, body.expectedRevision, at);
    }
    const table = feedback ? 'venue_feedback' : 'venue_menus';
    const record = (feedback ? state.placeFeedback : state.placeMenus).find(row => row.id === recordId);
    check((feedback ? isTogetherPlaceFeedback : isTogetherPlaceMenu)(record), 400, 'INVALID_ASSESSMENT_INPUT');
    run(`INSERT INTO ${table}(id,gid,aid,place_id,uid,updated,payload) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload`,
    record.id, scope.groupId, scope.activityId || '', scope.placeId, uid, record.updatedAt, JSON.stringify(record));
    return readAssessment(uid, scope);
  }

  function tracking(uid) { return Boolean(one('SELECT enabled FROM venue_preference_settings WHERE uid=?', uid)?.enabled); }
  function prune(uid, today) {
    const cutoff = shiftDay(today, -historyDays);
    run('DELETE FROM venue_search_counts WHERE uid=? AND day<?', uid, cutoff);
    run('DELETE FROM venue_visits WHERE uid=? AND day<?', uid, cutoff);
  }

  function readPreferences(uid, places) {
    const enabled = tracking(uid), today = koreaDay(instant());
    prune(uid, today);
    const base = places?.base ?? publicCatalog(), candidates = places?.candidates ?? catalog(uid, undefined, base);
    const available = new Set(candidates.map(place => place.id));
    const savedPlaceIds = all('SELECT place_id FROM venue_saved_places WHERE uid=? ORDER BY updated DESC,place_id', uid)
      .map(row => row.place_id).filter(place => available.has(place));
    const searches = enabled ? all('SELECT day,region,category,cuisine,count FROM venue_search_counts WHERE uid=? ORDER BY day DESC,region,category,cuisine LIMIT 3000', uid) : [];
    const visits = enabled ? all(`SELECT v.place_id AS placeId,v.day,v.source,v.gid,v.aid FROM venue_visits v WHERE v.uid=?
      AND (v.source='SELF_CONFIRMED' OR EXISTS(SELECT 1 FROM appointments a JOIN people p ON p.gid=a.gid AND p.uid=v.uid AND p.status='APPROVED'
        JOIN clubs c ON c.id=a.gid WHERE a.gid=v.gid AND a.id=v.aid AND json_extract(a.payload,'$.status')<>'CANCELLED'
        AND json_extract(a.payload,'$.venuePlaceId')=v.place_id AND json_extract(a.payload,'$.date')=v.day
        AND coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH' AND json_extract(c.profile,'$.sampleSourceId') IS NULL
        AND EXISTS(SELECT 1 FROM json_each(json_extract(a.payload,'$.arrivedIds')) WHERE value=v.uid)
        AND EXISTS(SELECT 1 FROM json_each(json_extract(a.payload,'$.participants')) WHERE key=v.uid AND value='JOINED')))
      ORDER BY v.day DESC LIMIT 2000`, uid)
      .filter(row => available.has(row.placeId))
      .map(({ placeId, day, source }) => ({ placeId, day, source })) : [];
    return { enabled, savedPlaceIds, searches, visits: [...new Map(visits.map(row => [JSON.stringify(row), row])).values()],
      publicRatingPlaceIds: publicRows(uid, eligiblePublicIds(candidates, base)).map(row => row.placeId) };
  }

  function clear(uid, includeSaves) {
    run('DELETE FROM venue_search_counts WHERE uid=?', uid);
    run('DELETE FROM venue_visits WHERE uid=?', uid);
    if (includeSaves) run('DELETE FROM venue_saved_places WHERE uid=?', uid);
  }

  function writePreference(uid, body) {
    const fields = { SET_TRACKING:['enabled'], SAVE:['placeId'], UNSAVE:['placeId'], SEARCH:['region','category','cuisine'],
      VISIT:['placeId','date'], UNVISIT:['placeId','date'], WITHDRAW_PUBLIC_RATING:['placeId'], CLEAR:[] };
    check(object(body) && Object.hasOwn(fields, body.action) && keys(body, ['action', ...fields[body.action]]), 400, 'INVALID_VENUE_PREFERENCE');
    const at = instant(), today = koreaDay(at);
    if (body.action === 'SET_TRACKING') {
      check(typeof body.enabled === 'boolean', 400, 'INVALID_VENUE_PREFERENCE');
      run(`INSERT INTO venue_preference_settings VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET enabled=excluded.enabled`, uid, Number(body.enabled));
      if (!body.enabled) clear(uid, false);
    } else if (body.action === 'CLEAR') clear(uid, true);
    else if (body.action === 'SEARCH') {
      const category = body.category ?? 'ALL', cuisine = body.cuisine ?? 'ALL', region = coarseRegion(body.region);
      check(categories.has(category) && cuisines.has(cuisine), 400, 'INVALID_VENUE_PREFERENCE');
      if (tracking(uid) && (region || category !== 'ALL' || cuisine !== 'ALL')) {
        // Limit writes from repeated retries or abusive requests without storing the request itself.
        const total = one('SELECT coalesce(sum(count),0) AS n FROM venue_search_counts WHERE uid=? AND day=?', uid, today)?.n ?? 0;
        if (total < 100) run(`INSERT INTO venue_search_counts VALUES(?,?,?,?,?,1) ON CONFLICT(uid,day,region,category,cuisine)
          DO UPDATE SET count=count+1`, uid, today, region, category, cuisine);
      }
    } else {
      check(id(body.placeId), 400, 'INVALID_VENUE_PREFERENCE');
      const day = body.date ?? today;
      if (body.action === 'VISIT' || body.action === 'UNVISIT') check(date(day) && day <= today && day >= shiftDay(today, -historyDays), 400, 'INVALID_VENUE_VISIT_DATE');
      if (body.action === 'WITHDRAW_PUBLIC_RATING') run('DELETE FROM venue_public_ratings WHERE uid=? AND place_id=?', uid, body.placeId);
      else if (body.action === 'UNSAVE') run('DELETE FROM venue_saved_places WHERE uid=? AND place_id=?', uid, body.placeId);
      else if (body.action === 'UNVISIT') run("DELETE FROM venue_visits WHERE uid=? AND place_id=? AND day=? AND source='SELF_CONFIRMED'", uid, body.placeId, day);
      else {
        check(catalog(uid).some(place => place.id === body.placeId), 404, 'VENUE_PLACE_NOT_AVAILABLE');
        if (body.action === 'SAVE') {
          const existing = one('SELECT 1 FROM venue_saved_places WHERE uid=? AND place_id=?', uid, body.placeId);
          check(existing || one('SELECT count(*) AS n FROM venue_saved_places WHERE uid=?', uid).n < 1000, 409, 'VENUE_SAVED_LIMIT');
          run(`INSERT OR IGNORE INTO venue_saved_places VALUES(?,?,?)`, uid, body.placeId, at.toISOString());
        } else if (tracking(uid)) {
          const count = one('SELECT count(*) AS n FROM venue_visits WHERE uid=? AND day=?', uid, day).n;
          if (count < 100) run("INSERT OR IGNORE INTO venue_visits VALUES(?,?,?,'SELF_CONFIRMED','','')", uid, body.placeId, day);
        }
      }
    }
    return readPreferences(uid);
  }

  // Called after a successful existing arrival command. A planned stop is not
  // a visit, and an arrival is only attached to its designated meeting venue.
  function recordArrival(uid, groupId, activityId) {
    if (!tracking(uid) || !id(groupId) || !id(activityId) || !groups.member(groupId, uid)) return false;
    const { activity, group } = room(uid, groupId, activityId);
    if (group.sampleSourceId || !activity?.arrivedIds?.includes(uid) || activity.participants?.[uid] !== 'JOINED' || activity.status === 'CANCELLED'
      || activity.date !== koreaDay(instant()) || !catalog(uid, groupId).some(place => place.id === activity.venuePlaceId)) return false;
    const result = run("INSERT OR IGNORE INTO venue_visits VALUES(?,?,?,'ARRIVAL',?,?)", uid, activity.venuePlaceId, activity.date, groupId, activityId);
    return Boolean(result.changes);
  }

  function forRanking(uid, { groupId, activityId } = {}) {
    check(!activityId || groupId, 400, 'INVALID_VENUE_RANK_SCOPE');
    const gid = groupId || '', aid = activityId || '';
    const context = gid ? room(uid, gid, aid) : undefined;
    const group = context?.group;
    const currentActivity = context?.activity;
    let activityPeople;
    if (currentActivity && currentActivity.status !== 'CANCELLED' && !group.sampleSourceId) {
      const approved = new Set(all("SELECT uid FROM people WHERE gid=? AND status='APPROVED'", gid).map(row => row.uid));
      const joined = Object.entries(currentActivity.participants ?? {}).filter(([memberId, status]) => status === 'JOINED' && approved.has(memberId)).length;
      if (joined > 0) activityPeople = joined;
    }
    let groupRegion = '';
    if (group?.region) {
      try { groupRegion = coarseRegion(parseGroupLocality(group.region).district ? group.region : [group.region, group.discovery?.district].filter(Boolean).join(' ')); } catch { /* Existing free-text profile is not an approved region preset. */ }
    }
    const base = publicCatalog(), places = catalog(uid, gid, base), canonical = new Set(places.map(place => place.id));
    const at = instant(), today = koreaDay(at), cutoff = shiftDay(today, -historyDays);
    const allowedActivities = gid ? all('SELECT payload FROM appointments WHERE gid=? ORDER BY rowid DESC LIMIT 1000', gid)
      .map(row => JSON.parse(row.payload)).filter(activity => activity.status !== 'CANCELLED') : [];
    const validEvidence = row => canonical.has(row.placeId) && !row.withdrawnAt && Number.isFinite(Date.parse(row.updatedAt))
      && row.updatedAt.slice(0, 10) >= cutoff && Date.parse(row.updatedAt) <= at.getTime();
    // Bound each source first, then authorize the records in one set-oriented
    // query. This replaces member/group/activity lookups for each retrieved row.
    function scopedRows(sourceSql, args, authorColumn, legacy = false) {
      const exactActivity = gid && aid ? `AND (s.aid='' OR s.aid=? OR json_extract(a.payload,'$.status')='COMPLETED'
        OR (json_extract(a.payload,'$.date')<>'' AND json_extract(a.payload,'$.date')<=?))` : '';
      return all(`SELECT s.* FROM (${sourceSql}) s
        JOIN people p ON p.gid=s.gid AND p.uid=s.${authorColumn} AND p.status='APPROVED'
        JOIN clubs c ON c.id=s.gid LEFT JOIN appointments a ON a.gid=s.gid AND a.id=s.aid
        WHERE coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH'
        ${!gid || legacy ? "AND json_extract(c.profile,'$.sampleSourceId') IS NULL" : ''}
        AND (s.aid='' OR (a.id IS NOT NULL AND json_extract(a.payload,'$.status')<>'CANCELLED')) ${exactActivity}`,
      ...args, ...(exactActivity ? [aid, today] : []));
    }
    const evidenceRows = (table, validator) => {
      return scopedRows(`SELECT gid,aid,place_id,uid,payload FROM ${table} WHERE ${gid ? 'gid' : 'uid'}=? AND updated>=? ORDER BY updated DESC LIMIT 2000`,
        [gid || uid, cutoff], 'uid').flatMap(stored => {
        const row = JSON.parse(stored.payload);
        return validator(row) && row.authorId === stored.uid && row.groupId === stored.gid && (row.activityId || '') === stored.aid
          && row.placeId === stored.place_id && validEvidence(row) ? [row] : [];
      });
    };
    const reviews = evidenceRows('venue_feedback', isTogetherPlaceFeedback).map(({ note, photos, ...record }) => record);
    const menus = evidenceRows('venue_menus', isTogetherPlaceMenu).map(({ note, photos, sourceUrl, ...record }) => record);
    const posts = group?.sampleSourceId ? [] : scopedRows(`SELECT e.id,e.gid,e.aid,e.author,e.payload FROM entries e
      WHERE e.${gid ? 'gid' : 'author'}=? AND e.kind='posts' AND ${visibleEntry('e')}
      ORDER BY e.seq DESC LIMIT 2000`, [gid || uid], 'author', true);
    const postRatings = [];
    for (const source of posts) {
      const post = JSON.parse(source.payload);
      if (!source.author || post.deleted || post.category !== 'REVIEW' || typeof post.createdAt !== 'string' || !Array.isArray(post.placeRatings)) continue;
      for (const rating of post.placeRatings.slice(0, 8)) {
        if (!object(rating)) continue;
        const row = { id: source.id, authorId: source.author, groupId: source.gid, ...(source.aid ? { activityId: source.aid } : {}),
          placeId: rating.placeId, rating: rating.rating, createdAt: post.createdAt, updatedAt: post.createdAt };
        if (Number.isInteger(row.rating) && row.rating >= 1 && row.rating <= 5 && validEvidence(row)) postRatings.push(row);
      }
    }
    const completedAppointments = (group?.sampleSourceId ? [] : allowedActivities).filter(activity => activity.status === 'COMPLETED' && date(activity.date) && (activity.endDate || activity.date) >= cutoff
      && (activity.endDate || activity.date) <= today).map(activity => ({ id: activity.id,
      placeIds: activityPlaces(activity).filter(placeId => canonical.has(placeId)), completedAt: activity.endDate || activity.date,
      participantCount: Object.values(activity.participants ?? {}).filter(status => status === 'JOINED').length }));
    // Registered business metadata stays in its original author/group-scoped
    // catalog; independent access to the same verified ID is required to see a
    // numeric public aggregate for it.
    const publiclyListed = eligiblePublicIds(places, base);
    const publicRatings = publiclyListed.size ? all(`SELECT r.place_id AS placeId,round(avg(json_extract(v.payload,'$.rating')),1) AS average,count(*) AS count
      ${publicationSource} AND r.place_id IN (SELECT value FROM json_each(?)) GROUP BY r.place_id HAVING count(*)>=3`, JSON.stringify([...publiclyListed])) : [];
    if (gid) room(uid, gid, aid);
    return { places, reviews, menus, postRatings, completedAppointments, publicRatings, ...(gid ? { groupRegion, ...(activityPeople ? { activityPeople } : {}) } : { preferences: readPreferences(uid, { base, candidates: places }) }) };
  }

  return { readAssessment, writeAssessment: (uid, body) => transaction(() => writeAssessment(uid, body)),
    readPreferences, writePreference: (uid, body) => transaction(() => writePreference(uid, body)), recordArrival, forRanking };
}
