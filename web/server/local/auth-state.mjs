// Short-lived credentials and rate limits must survive a server instance restart.
const encode = value => JSON.stringify(value);
const decode = value => JSON.parse(value, (_, item) => item?.type === 'Buffer' && Array.isArray(item.data) ? Buffer.from(item.data) : item);

export function createAuthState(db, now) {
  db.exec(`CREATE TABLE IF NOT EXISTS auth_challenges(
    scope TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL,
    expires_at INTEGER NOT NULL, subject TEXT, PRIMARY KEY(scope,key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS auth_challenges_expiry ON auth_challenges(expires_at);
  CREATE INDEX IF NOT EXISTS auth_challenges_subject ON auth_challenges(scope,subject);
  CREATE TABLE IF NOT EXISTS auth_rate_limits(
    key TEXT PRIMARY KEY, remaining INTEGER NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS auth_rate_limits_expiry ON auth_rate_limits(expires_at)`);
  const select = db.prepare('SELECT payload FROM auth_challenges WHERE scope=? AND key=? AND expires_at>?');
  const put = db.prepare(`INSERT INTO auth_challenges(scope,key,payload,expires_at,subject) VALUES(?,?,?,?,?)
    ON CONFLICT(scope,key) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at,subject=excluded.subject`);
  const replace = db.prepare('UPDATE auth_challenges SET payload=?,expires_at=? WHERE scope=? AND key=? AND payload=? AND expires_at>?');
  const remove = db.prepare('DELETE FROM auth_challenges WHERE scope=? AND key=?');
  const removeCurrent = db.prepare('DELETE FROM auth_challenges WHERE scope=? AND key=? AND payload=? AND expires_at>?');
  const removeSubject = db.prepare('DELETE FROM auth_challenges WHERE scope=? AND subject=?');
  const count = db.prepare('SELECT COUNT(*) AS total FROM auth_challenges WHERE scope=? AND expires_at>?');
  const expire = db.prepare('DELETE FROM auth_challenges WHERE expires_at<=?');
  const expireRates = db.prepare('DELETE FROM auth_rate_limits WHERE expires_at<=?');
  const take = db.prepare(`INSERT INTO auth_rate_limits(key,remaining,expires_at)
    SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM auth_rate_limits WHERE key=?) OR (SELECT COUNT(*) FROM auth_rate_limits WHERE expires_at>?)<5000
    ON CONFLICT(key) DO UPDATE SET
      remaining=CASE WHEN auth_rate_limits.expires_at<=? THEN excluded.remaining ELSE auth_rate_limits.remaining-1 END,
      expires_at=CASE WHEN auth_rate_limits.expires_at<=? THEN excluded.expires_at ELSE auth_rate_limits.expires_at END
    WHERE auth_rate_limits.expires_at<=? OR auth_rate_limits.remaining>0`);
  return {
    store(scope) {
      return {
        get(key) {
          if (typeof key !== 'string') return;
          const row = select.get(scope,key,now());
          return row && decode(row.payload);
        },
        set(key,value,subject=null) { put.run(scope,key,encode(value),value.until,subject); },
        replace(key,previous,next) { return replace.run(encode(next),next.until,scope,key,encode(previous),now()).changes===1; },
        delete(key,previous) {
          if (typeof key !== 'string') return false;
          return (previous===undefined ? remove.run(scope,key) : removeCurrent.run(scope,key,encode(previous),now())).changes===1;
        },
        deleteSubject(subject) { removeSubject.run(scope,subject); },
        count() { return count.get(scope,now()).total; },
      };
    },
    take(key,limit,duration) {
      const time=now();
      return take.run(key,limit-1,time+duration,key,time,time,time,time).changes===1;
    },
    expire() { const time=now(); expire.run(time); expireRates.run(time); },
  };
}
