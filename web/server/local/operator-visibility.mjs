// These expressions are composed only with fixed SQL column names and aliases.
// Filtering before LIMIT keeps a hidden item from consuming a pagination slot.
const active = "oa.restored_at IS NULL AND (oa.expires_at IS NULL OR oa.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

export function visibleGroup(gid) {
  return `NOT EXISTS (SELECT 1 FROM operator_actions oa WHERE oa.kind='HIDE_GROUP' AND oa.target_id=${gid} AND ${active})`;
}

export function visibleContent(gid, kind, id) {
  return `NOT EXISTS (SELECT 1 FROM operator_actions oa WHERE oa.kind='HIDE_CONTENT' AND oa.group_id=${gid} AND oa.target_type=${kind} AND oa.target_id=${id} AND ${active})`;
}

export function visibleEntry(entry) {
  return visibleContent(`${entry}.gid`, `CASE ${entry}.kind WHEN 'messages' THEN 'MESSAGE' WHEN 'posts' THEN 'POST' WHEN 'album' THEN 'MEDIA' END`, `${entry}.id`);
}

export function visibleMessageAttachment(entry) {
  return visibleContent(`${entry}.gid`, "'MEDIA'", `substr(json_extract(${entry}.payload,'$.attachment.url'),12)`);
}

export function visibleMedia(media) {
  return `${visibleContent(`${media}.gid`, "'MEDIA'", `${media}.id`)}
    AND (substr(${media}.ref,1,5)<>'post:' OR ${visibleContent(`${media}.gid`, "'POST'", `substr(${media}.ref,6)`)})
    AND (substr(${media}.ref,1,8)<>'message:' OR ${visibleContent(`${media}.gid`, "'MESSAGE'", `substr(${media}.ref,9)`)})`;
}

export function accountRestriction(db, uid, now = Date.now) {
  if (!uid) return null;
  const row = db.prepare(`SELECT oa.expires_at AS expiresAt FROM operator_actions oa
    WHERE oa.kind='RESTRICT_ACCOUNT' AND oa.target_id=? AND oa.restored_at IS NULL
      AND (oa.expires_at IS NULL OR oa.expires_at > ?) LIMIT 1`).get(uid,new Date(now()).toISOString());
  return row ? { expiresAt: row.expiresAt } : null;
}
