import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Operator-only CLI. No HTTP route, personal identifiers or copies of user content.
export function reviewReports(db, action='list', id) {
  if (action==='list' && id===undefined) {
    return db.prepare(`SELECT id, created, gid, kind, target, reason
      FROM reports WHERE status='OPEN' ORDER BY created, id LIMIT 50`).all();
  }
  if (!['resolve','dismiss'].includes(action) || typeof id!=='string' || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new Error('Usage: npm run reports:local -- [list | resolve <id> | dismiss <id>]');
  }
  const status=action==='resolve' ? 'RESOLVED' : 'DISMISSED';
  const updated=db.prepare("UPDATE reports SET status=? WHERE id=? AND status='OPEN'").run(status,id);
  if (updated.changes!==1) throw new Error('신고 번호가 없거나 이미 처리했습니다.');
  return [{id,status}];
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const file=resolve(process.env.MOIMIN_DATA_DIR || '.local/moimin','moimin.sqlite');
  const db=new DatabaseSync(file);
  try { console.table(reviewReports(db,...process.argv.slice(2))); }
  finally { db.close(); }
}
