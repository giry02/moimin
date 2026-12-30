import { randomUUID } from 'node:crypto';
import { detectChatModeration } from './chat-moderation.mjs';
import { operatorPreview } from './operator-moderation.mjs';

const contextSize = 3;
const contextWindowMs = 30 * 60_000;
const recentWindowMs = 10 * 60_000;
const categoryLabels = {
  threat: '위협',
  'sexual-harassment': '성희롱',
  'personal-info': '개인정보 노출',
  'sexual-content': '성적인 대화',
  harassment: '욕설·괴롭힘',
};

export function createOperatorChatSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS operator_public_chat_entries(
    entry_seq INTEGER PRIMARY KEY REFERENCES entries(seq) ON DELETE CASCADE,
    gid TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    report_id TEXT UNIQUE REFERENCES reports(id) ON DELETE SET NULL,
    risk_level TEXT CHECK(risk_level IN ('URGENT','REVIEW')),
    categories TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_public_chat_room ON operator_public_chat_entries(gid,sent_at,entry_seq);
  CREATE INDEX IF NOT EXISTS operator_public_chat_flag_room ON operator_public_chat_entries(gid,risk_level,sent_at DESC)
    WHERE report_id IS NOT NULL;`);
}

export function recordPublicChat(db, groupId, entrySeq, item, authorId) {
  // Store only a scope marker and detection metadata. Chat text has one source of truth.
  const recentCutoff = new Date(Date.parse(item.createdAt) - recentWindowMs).toISOString();
  const recent = db.prepare(`SELECT e.author, json_extract(e.payload,'$.body') AS body
    FROM operator_public_chat_entries c JOIN entries e ON e.seq=c.entry_seq
    WHERE c.gid=? AND c.sent_at>=? AND c.entry_seq<? AND e.author IS NOT NULL
    ORDER BY c.sent_at DESC,c.entry_seq DESC LIMIT 12`).all(groupId, recentCutoff, entrySeq);
  const finding = detectChatModeration(item.body, recent.filter(row => row.author === authorId).reverse().map(row => row.body));
  let reportId = null;
  if (finding) {
    reportId = randomUUID();
    const reason = finding.categories.map(category => categoryLabels[category]).join(' · ') + ' 의심';
    db.prepare(`INSERT INTO reports(id,gid,kind,target,reason,created) VALUES(?,?,'MESSAGE',?,?,?)`)
      .run(reportId, groupId, item.id, reason, item.createdAt);
  }
  db.prepare(`INSERT INTO operator_public_chat_entries(entry_seq,gid,sent_at,report_id,risk_level,categories)
    VALUES(?,?,?,?,?,?)`).run(entrySeq, groupId, item.createdAt, reportId, finding?.riskLevel ?? null, JSON.stringify(finding?.categories ?? []));
}

export function publicChatPreview(value, max) {
  return operatorPreview(value, max).replace(/(?<!\d)01[016789][ -]?\d{3,4}[ -]?\d{4}(?!\d)/gu, '[전화번호 생략]');
}

export function readPublicChatContext(db, report) {
  const center = db.prepare(`SELECT entry_seq,sent_at FROM operator_public_chat_entries WHERE report_id=? AND gid=?`)
    .get(report.id, report.gid);
  if (!center || report.kind !== 'MESSAGE') return null;

  const projection = `SELECT e.id, e.author, c.sent_at, json_extract(e.payload,'$.body') AS body, p.nickname
    FROM operator_public_chat_entries c JOIN entries e ON e.seq=c.entry_seq AND e.gid=c.gid
    LEFT JOIN people p ON p.gid=e.gid AND p.uid=e.author WHERE c.gid=? AND e.kind='messages' AND e.aid=''`;
  const at = Date.parse(center.sent_at);
  const from = new Date(at - contextWindowMs).toISOString();
  const to = new Date(at + contextWindowMs).toISOString();
  const before = db.prepare(`${projection} AND e.author IS NOT NULL AND c.sent_at>=? AND (c.sent_at,c.entry_seq)<(?,?)
    ORDER BY c.sent_at DESC,c.entry_seq DESC LIMIT ?`).all(report.gid, from, center.sent_at, center.entry_seq, contextSize).reverse();
  const target = db.prepare(`${projection} AND c.entry_seq=? AND e.id=?`).get(report.gid, center.entry_seq, report.target);
  const after = db.prepare(`${projection} AND e.author IS NOT NULL AND c.sent_at<=? AND (c.sent_at,c.entry_seq)>(?,?)
    ORDER BY c.sent_at,c.entry_seq LIMIT ?`).all(report.gid, to, center.sent_at, center.entry_seq, contextSize);
  return {
    roomName: operatorPreview(report.group_name, 180),
    messages: [...before, ...(target ? [target] : []), ...after].map(entry => ({
      id: entry.id,
      authorName: entry.author ? operatorPreview(entry.nickname, 80) || '모임 참여자' : '보낸 사람 확인 불가',
      body: entry.author ? publicChatPreview(entry.body, 4000) : '삭제된 메시지',
      createdAt: entry.sent_at,
      isTarget: entry.id === report.target,
    })),
  };
}
