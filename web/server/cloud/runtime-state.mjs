import { createHash } from 'node:crypto';
import { check } from '../local/groups.mjs';

const minute = 60_000;
const lifetime = 60 * minute;
const batch = 64;

/** Shared counters and a small change journal; never store messages, tokens or raw client IPs. */
export function createCloudRuntimeState(db, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_request_windows(
      id TEXT PRIMARY KEY, until_ms INTEGER NOT NULL, count INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS cloud_request_expiration ON cloud_request_windows(until_ms);
    CREATE TABLE IF NOT EXISTS cloud_change_journal(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, created_ms INTEGER NOT NULL,
      recipient TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS cloud_changes_expiration ON cloud_change_journal(created_ms);
    CREATE TABLE IF NOT EXISTS cloud_runtime_flags(
      id TEXT PRIMARY KEY, until_ms INTEGER NOT NULL
    ) STRICT;
  `);
  const increment = db.prepare(`
    INSERT INTO cloud_request_windows VALUES(?,?,1)
    ON CONFLICT(id) DO UPDATE SET
      count=CASE WHEN cloud_request_windows.until_ms<=? THEN 1 ELSE cloud_request_windows.count+1 END,
      until_ms=CASE WHEN cloud_request_windows.until_ms<=? THEN excluded.until_ms ELSE cloud_request_windows.until_ms END
    WHERE cloud_request_windows.until_ms<=? OR cloud_request_windows.count<?
  `);
  const add = db.prepare('INSERT INTO cloud_change_journal(created_ms,recipient,payload) VALUES(?,?,?)');
  const head = db.prepare("SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='cloud_change_journal'),0) AS seq");
  const page = db.prepare('SELECT seq,recipient,payload FROM cloud_change_journal WHERE seq>? ORDER BY seq LIMIT ?');
  const takeLease = db.prepare(`INSERT INTO cloud_runtime_flags VALUES(?,?)
    ON CONFLICT(id) DO UPDATE SET until_ms=excluded.until_ms WHERE cloud_runtime_flags.until_ms<=?`);
  const pruneRates = db.prepare('DELETE FROM cloud_request_windows WHERE id IN (SELECT id FROM cloud_request_windows WHERE until_ms<=? ORDER BY until_ms LIMIT 500)');
  const pruneChanges = db.prepare('DELETE FROM cloud_change_journal WHERE seq IN (SELECT seq FROM cloud_change_journal WHERE created_ms<? ORDER BY created_ms LIMIT 500)');
  const headSequence = () => Number(head.get().seq);
  return {
    consume(key, limit) {
      const at = now();
      const id = createHash('sha256').update(key).digest('hex');
      check(increment.run(id, at+minute, at, at, at, limit).changes===1,429,'RATE_LIMITED');
    },
    record(change, recipient = '') {
      const payload = JSON.stringify(change);
      if (typeof change?.kind !== 'string' || payload.length > 2048) throw new Error('Invalid cloud event');
      add.run(now(), recipient, payload);
    },
    cursor: headSequence,
    read(cursor) {
      const rows = page.all(cursor, batch+1);
      if (rows.length > batch || (rows.length && Number(rows[0].seq)>cursor+1)) {
        // Bound catch-up after missed or pruned records. An unscoped refresh contains no private IDs.
        return {cursor:headSequence(), missed:true, events:[]};
      }
      const latest = rows.length ? Number(rows.at(-1).seq) : headSequence();
      return {
        cursor:latest,
        missed:!rows.length && latest!==cursor,
        events:rows.map(row=>({ recipient:row.recipient, change:JSON.parse(row.payload) })),
      };
    },
    acquireMaintenance() {
      const at = now();
      if (takeLease.run('maintenance',at+30_000,at).changes!==1) return false;
      pruneRates.run(at);
      pruneChanges.run(at-lifetime);
      return true;
    },
    acquireReconciliation() {
      const at=now();
      return takeLease.run('media-reconcile',at+24*60*minute,at).changes===1;
    },
  };
}
