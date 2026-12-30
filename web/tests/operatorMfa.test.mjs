import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createOperatorMfa } from '../server/local/operator-mfa.mjs';
import { createOperatorModeration } from '../server/local/operator-moderation.mjs';

// Independent authenticator for a generated test seed and simulated clocks.
function authenticator(secret, now) {
  const bits = [...secret].map(value => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(value).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(value => Number.parseInt(value, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[19] % 16;
  return String((digest.readInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

test('operator MFA binds grants to the authenticated session and rejects reusing a time step', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE sessions(digest TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), expires_at INTEGER NOT NULL);`);
  const id = randomUUID();
  const actor = { id, displayName: '검수 운영자', role: 'OWNER' };
  let now = Date.UTC(2026, 11, 29);
  const moderation = createOperatorModeration(db, { operatorIds: [id], now: () => now });
  db.prepare('INSERT INTO users VALUES(?,?)').run(id, actor.displayName);
  function newRequest() {
    const token = randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest, id, now + 20 * 60 * 60_000);
    return { request: { headers: { cookie: 'moimin_sid=' + token } }, digest };
  }
  const a = newRequest(), b = newRequest();
  const key = randomBytes(32).toString('base64url');
  const required = createOperatorMfa(db, { key, required: true, now: () => now, moderation });
  const notConfigured = createOperatorMfa(db, { required: true, now: () => now, moderation });
  assert.throws(() => notConfigured.assertAccess(a.request, actor), { code: 'OPERATOR_MFA_NOT_CONFIGURED' });
  assert.throws(() => required.status({ headers: {} }, actor), { code: 'OPERATOR_LOGIN_REQUIRED' });
  assert.throws(() => required.assertAccess(a.request, actor), { code: 'OPERATOR_MFA_SETUP_REQUIRED' });
  const enrollment = required.setup(a.request, actor);
  assert.match(enrollment.secret, /^[A-Z2-7]{32}$/);
  assert.notEqual(Buffer.from(db.prepare('SELECT encrypted_seed FROM operator_mfa_setup').get().encrypted_seed).toString(), enrollment.secret);
  const code = authenticator(enrollment.secret, now);
  assert.throws(() => required.confirm(b.request, actor, { code }), { code: 'OPERATOR_MFA_SETUP_EXPIRED' });
  assert.equal(required.confirm(a.request, actor, { code }).verified, true);
  assert.doesNotThrow(() => required.assertAccess(a.request, actor));
  assert.throws(() => required.assertAccess(b.request, actor), { code: 'OPERATOR_MFA_REQUIRED' });
  assert.throws(() => required.verify(b.request, actor, { code }), { code: 'OPERATOR_MFA_CODE_INVALID' });
  now += 30_000;
  assert.equal(required.verify(b.request, actor, { code: authenticator(enrollment.secret, now) }).verified, true);
  const differentKey = createOperatorMfa(db, { key: randomBytes(32).toString('base64url'), now: () => now, moderation });
  assert.throws(() => differentKey.assertAccess(b.request, actor), { code: 'OPERATOR_MFA_REQUIRED' });
  assert.throws(() => required.disable(b.request, actor, { code }), { code: 'OPERATOR_MFA_DISABLE_FORBIDDEN' });
  db.prepare('DELETE FROM sessions WHERE digest=?').run(a.digest);
  assert.throws(() => required.assertAccess(a.request, actor), { code: 'OPERATOR_LOGIN_REQUIRED' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM operator_mfa_grants').get().n, 1);
  now += 8 * 60 * 60_000 + 1;
  assert.throws(() => required.assertAccess(b.request, actor), { code: 'OPERATOR_MFA_REQUIRED' });
  const optional = createOperatorMfa(db, { key, now: () => now, moderation });
  assert.equal(optional.disable(b.request, actor, { code: authenticator(enrollment.secret, now) }).enabled, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM operator_mfa_grants').get().n, 0);
  assert.deepEqual(db.prepare(`SELECT event FROM operator_audit WHERE entity_type='OPERATOR' ORDER BY seq`).all().map(row => row.event),
    ['MFA_ENABLED', 'MFA_VERIFIED', 'MFA_DISABLED']);
});
