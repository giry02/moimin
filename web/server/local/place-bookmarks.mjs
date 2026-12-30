import { check } from './groups.mjs';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/u.test(value);
const maxBookmarks = 1000;

/** User-visible bookmarks are independent of the user's optional recommendation history. */
export function createPlaceBookmarks(db, publicPlaces, businessCatalog, project) {
  db.exec(`CREATE TABLE IF NOT EXISTS place_bookmarks(
    uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    place_id TEXT NOT NULL, PRIMARY KEY(uid,place_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS place_bookmark_migrations(
    uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
  ) STRICT;`);
  const rows = db.prepare('SELECT place_id FROM place_bookmarks WHERE uid=? ORDER BY place_id');
  const add = db.prepare('INSERT OR IGNORE INTO place_bookmarks VALUES(?,?)');
  const remove = db.prepare('DELETE FROM place_bookmarks WHERE uid=? AND place_id=?');
  const migrated = db.prepare('SELECT 1 FROM place_bookmark_migrations WHERE uid=?');
  const markMigrated = db.prepare('INSERT OR IGNORE INTO place_bookmark_migrations VALUES(?)');
  const catalog = uid => {
    const places=[...JSON.parse(publicPlaces.get()?.payload ?? '[]'),...businessCatalog.forUser(uid)];
    return new Set((project?.(places)??places).filter(place=>!place.personal&&validId(place.id)).map(place=>place.id));
  };

  function read(uid) {
    const allowed = catalog(uid);
    return { placeIds: rows.all(uid).map(row => row.place_id).filter(id => allowed.has(id)) };
  }

  function write(uid, input) {
    check(input && typeof input === 'object' && !Array.isArray(input),400,'INVALID_BOOKMARK');
    const migration = input.action === 'MIGRATE';
    check(Object.keys(input).every(key=>key==='action'||key===(migration?'placeIds':'placeId')) && (migration
      ? Array.isArray(input.placeIds) && input.placeIds.length <= maxBookmarks && input.placeIds.every(validId)
      : ['SAVE','UNSAVE'].includes(input.action) && validId(input.placeId)),400,'INVALID_BOOKMARK');
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = new Set(rows.all(uid).map(row=>row.place_id));
      if (migration && !migrated.get(uid)) {
        const allowed = catalog(uid);
        for (const placeId of new Set(input.placeIds)) {
          if (existing.size >= maxBookmarks) break;
          if (allowed.has(placeId) && !existing.has(placeId)) { add.run(uid,placeId); existing.add(placeId); }
        }
      } else if (!migration && input.action === 'SAVE') {
        check(catalog(uid).has(input.placeId),404,'PLACE_NOT_AVAILABLE');
        check(existing.has(input.placeId) || existing.size < maxBookmarks,409,'BOOKMARK_LIMIT');
        add.run(uid,input.placeId);
      } else if (input.action === 'UNSAVE') remove.run(uid,input.placeId);
      markMigrated.run(uid);
      const result = read(uid);
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { read, write };
}
