import { createHmac, timingSafeEqual } from 'node:crypto';
import { check } from './groups.mjs';

const selectionLifetimeMs = 30 * 60 * 1000;
const placeIdPattern = /^kakao-\d{1,30}$/u;
const groupIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const kinds = { FD6: 'FOOD', CE7: 'CAFE', AD5: 'STAY', AT4: 'LANDMARK', CT1: 'LEISURE', PK6: 'SHOP', MT1: 'SHOP', CS2: 'SHOP' };
const regionNames = { 서울특별시:'서울',부산광역시:'부산',대구광역시:'대구',인천광역시:'인천',광주광역시:'광주',대전광역시:'대전',울산광역시:'울산',세종특별자치시:'세종',경기도:'경기',강원특별자치도:'강원',강원도:'강원',충청북도:'충북',충청남도:'충남',전북특별자치도:'전북',전라북도:'전북',전라남도:'전남',경상북도:'경북',경상남도:'경남',제주특별자치도:'제주' };

export function businessArea(address) {
  const [region = '', ...parts] = address.trim().split(/\s+/u);
  const localities = [];
  for (const part of parts.slice(0, 4)) {
    if (!/^[가-힣0-9·.]+(?:시|군|구|읍|면|동|리|가)$/u.test(part)) break;
    localities.push(part);
  }
  return [regionNames[region] || region, ...localities].filter(Boolean).join(' ').slice(0, 100);
}

function toPlace(result, verifiedAt) {
  const category = result.category || '';
  const area = result.area || businessArea(result.address);
  // Specific categories not returned by the keyword API fall back to their actual category text.
  const kind = kinds[result.categoryCode] || (/카페|커피/u.test(category) ? 'CAFE' : /음식점|식당/u.test(category) ? 'FOOD'
    : /숙박|호텔/u.test(category) ? 'STAY' : /문화|여가|스포츠/u.test(category) ? 'LEISURE'
    : /쇼핑|마트|편의점/u.test(category) ? 'SHOP' : 'LANDMARK');
  return { id: 'kakao-' + result.providerId, kind, name: result.name, area,
    address: result.address, lat: result.lat, lng: result.lng, image: '', description: category, note: '', duration: '',
    tags: [...new Set([...category.split('>'), ...area.split(/\s+/u)].map(value => value.trim().slice(0, 48)).filter(Boolean))].slice(0, 8),
    locationVerified: true, source: 'KAKAO', providerId: result.providerId, url: result.url, phone: result.phone, verifiedAt };
}

// The stateless selection token proves the result originated with Kakao and is bound to this account.
// No search history or unused provider results need to be stored. The REST credential stays on the server.
export function createBusinessSelection(apiKey, now = Date.now) {
  const signingKey = typeof apiKey === 'string' && apiKey.trim()
    ? createHmac('sha256', apiKey.trim()).update('moimin-kakao-selection-v1').digest() : null;
  function signature(value) { return createHmac('sha256', signingKey).update(value).digest(); }
  return {
    issue(uid, result) {
      check(signingKey, 503, 'BUSINESS_SEARCH_NOT_CONFIGURED');
      const issued = now();
      const payload = Buffer.from(JSON.stringify({ uid, expires: issued + selectionLifetimeMs, place: toPlace(result, new Date(issued).toISOString()) })).toString('base64url');
      return payload + '.' + signature(payload).toString('base64url');
    },
    verify(uid, token) {
      check(signingKey, 503, 'BUSINESS_SEARCH_NOT_CONFIGURED');
      check(typeof token === 'string' && token.length <= 6000 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(token), 400, 'INVALID_BUSINESS_SELECTION');
      const [payload, digest] = token.split('.');
      const actual = Buffer.from(digest, 'base64url');
      check(actual.length === 32 && timingSafeEqual(actual, signature(payload)), 400, 'INVALID_BUSINESS_SELECTION');
      let selected;
      try { selected = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { check(false, 400, 'INVALID_BUSINESS_SELECTION'); }
      check(selected.uid === uid, 403, 'BUSINESS_SELECTION_ACCOUNT_CHANGED');
      check(Number.isFinite(selected.expires) && selected.expires >= now(), 409, 'BUSINESS_SELECTION_EXPIRED');
      check(selected.place && placeIdPattern.test(selected.place.id), 400, 'INVALID_BUSINESS_SELECTION');
      return selected.place;
    },
  };
}

export function normalizeBusinessRegistration(body) {
  check(Object.keys(body).every(key => key === 'selectionToken' || key === 'groupId')
    && typeof body.selectionToken === 'string' && (body.groupId === undefined || typeof body.groupId === 'string' && groupIdPattern.test(body.groupId)),
    400, 'INVALID_BUSINESS_SELECTION');
  return body;
}

export function createBusinessCatalog(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS registered_business_places(
    id TEXT PRIMARY KEY, verified_at TEXT NOT NULL, payload TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS registered_business_users(
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    place_id TEXT NOT NULL REFERENCES registered_business_places(id) ON DELETE CASCADE,
    PRIMARY KEY(uid,place_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS registered_business_groups(
    gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
    place_id TEXT NOT NULL REFERENCES registered_business_places(id) ON DELETE CASCADE,
    PRIMARY KEY(gid,place_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS registered_business_users_place ON registered_business_users(place_id);
  CREATE INDEX IF NOT EXISTS registered_business_groups_place ON registered_business_groups(place_id);
  CREATE TRIGGER IF NOT EXISTS registered_business_user_gc AFTER DELETE ON registered_business_users BEGIN
    DELETE FROM registered_business_places WHERE id=old.place_id
      AND NOT EXISTS(SELECT 1 FROM registered_business_users WHERE place_id=old.place_id)
      AND NOT EXISTS(SELECT 1 FROM registered_business_groups WHERE place_id=old.place_id);
  END;
  CREATE TRIGGER IF NOT EXISTS registered_business_group_gc AFTER DELETE ON registered_business_groups BEGIN
    DELETE FROM registered_business_places WHERE id=old.place_id
      AND NOT EXISTS(SELECT 1 FROM registered_business_users WHERE place_id=old.place_id)
      AND NOT EXISTS(SELECT 1 FROM registered_business_groups WHERE place_id=old.place_id);
  END;`);
  const accessibleIds = `SELECT place_id FROM registered_business_users WHERE uid=?
    UNION SELECT bg.place_id FROM registered_business_groups bg JOIN people p ON p.gid=bg.gid
      WHERE p.uid=? AND p.status='APPROVED'`;
  const list = db.prepare(`SELECT payload FROM registered_business_places WHERE id IN (${accessibleIds}) ORDER BY verified_at DESC,id`);
  const accessible = db.prepare(`SELECT 1 FROM registered_business_places WHERE id=? AND id IN (${accessibleIds})`);
  const approvedGroup = db.prepare(`SELECT c.profile FROM clubs c JOIN people p ON p.gid=c.id
    WHERE c.id=? AND p.uid=? AND p.status='APPROVED'`);
  const linkedGroup = db.prepare('SELECT 1 FROM registered_business_groups WHERE gid=? AND place_id=?');
  const linkUser = db.prepare('INSERT OR IGNORE INTO registered_business_users VALUES(?,?)');
  const linkGroup = db.prepare('INSERT OR IGNORE INTO registered_business_groups VALUES(?,?)');
  const upsert = db.prepare(`INSERT INTO registered_business_places VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET
    verified_at=excluded.verified_at,payload=excluded.payload WHERE excluded.verified_at>=registered_business_places.verified_at`);
  const stored = db.prepare('SELECT payload FROM registered_business_places WHERE id=?');

  function share(uid, gid, placeId) {
    if (!placeIdPattern.test(placeId ?? '')) return;
    const membership = approvedGroup.get(gid, uid);
    check(membership && !JSON.parse(membership.profile).archived && accessible.get(placeId, uid, uid), 403, 'BUSINESS_PLACE_ACCESS_DENIED');
    if (linkedGroup.get(gid, placeId)) return;
    linkGroup.run(gid, placeId);
  }

  // Call register within a transaction. Registration may save a personal place and optionally share it with a group.
  function register(uid, place, gid) {
    upsert.run(place.id, place.verifiedAt, JSON.stringify(place));
    linkUser.run(uid, place.id);
    if (gid) share(uid, gid, place.id);
    return JSON.parse(stored.get(place.id).payload);
  }

  // Only data explicitly selected by a user is stored; future genuine search selections replace stale snapshots.
  return { register, share, forUser: uid => uid ? list.all(uid, uid).map(row => JSON.parse(row.payload)) : [] };
}
