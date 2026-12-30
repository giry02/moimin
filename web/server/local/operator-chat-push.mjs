const maxAttempts = 5;
const batchSize = 24;

/** Moderation pushes are separate from member inbox delivery. The queue is
 * written in the same transaction as the detected message and its report. */
export function createOperatorChatPush(db, { android, clock, operatorRole, closed, onError, onMetric }) {
  db.exec(`CREATE TABLE IF NOT EXISTS moimin_operator_push_devices(
    device TEXT PRIMARY KEY REFERENCES moimin_push_devices(id) ON DELETE CASCADE,
    installation TEXT NOT NULL,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX IF NOT EXISTS moimin_operator_push_session ON moimin_operator_push_devices(session_digest);
  CREATE TABLE IF NOT EXISTS moimin_operator_push_jobs(
    device TEXT NOT NULL REFERENCES moimin_operator_push_devices(device) ON DELETE CASCADE,
    report TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    ready INTEGER NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL,
    PRIMARY KEY(device,report)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS moimin_operator_push_due ON moimin_operator_push_jobs(ready);
  CREATE INDEX IF NOT EXISTS moimin_operator_push_report ON moimin_operator_push_jobs(report);
  CREATE TRIGGER IF NOT EXISTS moimin_enqueue_operator_chat_push AFTER INSERT ON operator_public_chat_entries
  WHEN NEW.report_id IS NOT NULL BEGIN
    INSERT OR IGNORE INTO moimin_operator_push_jobs(device,report,ready,expires,attempts)
    SELECT s.device,NEW.report_id,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER)+900000,0
    FROM moimin_operator_push_devices s JOIN sessions a ON a.digest=s.session_digest
    WHERE a.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER);
  END;
  CREATE TRIGGER IF NOT EXISTS moimin_remove_operator_chat_push AFTER DELETE ON operator_roles
  WHEN OLD.role='MODERATOR' BEGIN
    DELETE FROM moimin_operator_push_devices WHERE device IN(SELECT id FROM moimin_push_devices WHERE uid=OLD.user_id);
  END;
  CREATE TRIGGER IF NOT EXISTS moimin_update_operator_chat_push AFTER UPDATE OF role ON operator_roles
  WHEN OLD.role='MODERATOR' AND NEW.role<>'MODERATOR' BEGIN
    DELETE FROM moimin_operator_push_devices WHERE device IN(SELECT id FROM moimin_push_devices WHERE uid=OLD.user_id);
  END;`);

  const canReceive = uid => ['OWNER', 'MODERATOR'].includes(operatorRole(uid));
  const subscription = db.prepare(`SELECT 1 AS present FROM moimin_operator_push_devices s
    JOIN moimin_push_devices d ON d.id=s.device AND d.installation=s.installation
    JOIN sessions a ON a.digest=s.session_digest AND a.user_id=d.uid
    WHERE d.uid=? AND s.installation=? AND d.public_key=? AND a.digest=? AND a.expires_at>?`);
  const remove = db.prepare('DELETE FROM moimin_operator_push_devices WHERE device=?');
  const removeChanged = db.prepare('DELETE FROM moimin_operator_push_devices WHERE device=? AND (installation<>? OR session_digest<>?)');
  const removeMoved = db.prepare('DELETE FROM moimin_operator_push_devices WHERE device=? AND installation<>?');
  const enroll = db.prepare('INSERT OR IGNORE INTO moimin_operator_push_devices(device,installation,session_digest) VALUES(?,?,?)');
  const prune = db.prepare('DELETE FROM moimin_operator_push_jobs WHERE expires<=? OR attempts>=?');
  const ready = db.prepare('SELECT device,report FROM moimin_operator_push_jobs WHERE ready<=? AND expires>? ORDER BY ready,device,report LIMIT ?');
  const claim = db.prepare('UPDATE moimin_operator_push_jobs SET ready=? WHERE device=? AND report=? AND ready<=? AND expires>?');
  const current = db.prepare(`SELECT d.uid,d.endpoint,d.public_key FROM moimin_operator_push_jobs j
    JOIN moimin_operator_push_devices s ON s.device=j.device
    JOIN moimin_push_devices d ON d.id=s.device AND d.installation=s.installation AND d.provider='ANDROID'
    JOIN sessions a ON a.digest=s.session_digest AND a.user_id=d.uid AND a.expires_at>?
    JOIN reports r ON r.id=j.report AND r.status='OPEN'
    JOIN operator_public_chat_entries c ON c.report_id=r.id
    JOIN entries e ON e.seq=c.entry_seq AND e.author IS NOT NULL
    WHERE j.device=? AND j.report=? AND j.expires>?`);
  const discard = db.prepare('DELETE FROM moimin_operator_push_jobs WHERE device=? AND report=?');
  const retry = db.prepare('UPDATE moimin_operator_push_jobs SET ready=?+(15000 << attempts),attempts=attempts+1 WHERE device=? AND report=?');
  const expireDevice = db.prepare('DELETE FROM moimin_push_devices WHERE id=? AND endpoint=?');

  function configure(device, installation, value, sessionDigest) {
    if (value === false) remove.run(device);
    else if (value === true) {
      removeChanged.run(device,installation,sessionDigest);
      enroll.run(device,installation,sessionDigest);
    } else removeMoved.run(device,installation);
  }

  async function deliver(job) {
    const key = [job.device,job.report];
    const at = clock();
    let claimed = false;
    try {
      // Every cloud worker takes an atomic lease. A terminated worker leaves a
      // recoverable job, while a different report keeps its own destination.
      claimed = claim.run(at+60_000,...key,at,at).changes===1;
      if (!claimed) return;
      const eligibleDevice = () => {
        if (closed()) return undefined;
        const stamp = clock();
        const device = current.get(stamp,...key,stamp);
        return device?.public_key===android.project && canReceive(device.uid) ? device : undefined;
      };
      const device = eligibleDevice();
      if (!device) { if (!closed()) discard.run(...key); return; }
      const outcome = await android.send(device.endpoint,job.report,()=>eligibleDevice()?.endpoint===device.endpoint,'MOIMIN_OPERATOR_CHAT');
      if (closed()) return;
      onMetric?.('PUSH_ANDROID',({delivered:'SUCCESS',expired:'EXPIRED',retry:'RETRY',discard:'FAILED'})[outcome] || 'FAILED');
      if (outcome === 'expired') expireDevice.run(job.device,device.endpoint);
      else if (outcome === 'retry') retry.run(clock(),...key);
      else discard.run(...key);
    } catch {
      onError?.(Object.assign(new Error('Moimin operator notification delivery failed.'),{code:'OPERATOR_PUSH_DELIVERY'}));
      if (claimed && !closed()) {
        try { retry.run(clock(),...key); }
        catch { onError?.(Object.assign(new Error('Moimin operator notification retry failed.'),{code:'OPERATOR_PUSH_RETRY'})); }
      }
    }
  }

  async function drain() {
    const at=clock();
    prune.run(at,maxAttempts);
    if (!android) return;
    const jobs=ready.all(at,at,batchSize);
    for (let offset=0; !closed() && offset<jobs.length; offset+=8) {
      await Promise.all(jobs.slice(offset,offset+8).map(deliver));
    }
  }

  return { canReceive, configure, drain, enabled:(uid,installation,sessionDigest)=>
    !!subscription.get(uid,installation,android.project,sessionDigest,clock()) };
}
