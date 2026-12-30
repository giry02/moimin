import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createAuthState } from './auth-state.mjs';
import { requireOperator as require } from './operator-moderation.mjs';

const issuer = '스팟인모임 관리자';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const period = 30_000;
const setupLifetime = 5 * 60_000;
const operatorGrantLifetime = 8 * 60 * 60_000;
const rateWindow = 5 * 60_000;
const seedLength = 20;

function base32(secret) {
  let buffer = 0;
  let bits = 0;
  let value = '';
  for (const byte of secret) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      value += alphabet[(buffer >> bits) & 31];
    }
  }
  if (bits) value += alphabet[(buffer << (5 - bits)) & 31];
  return value;
}

// RFC 6238 TOTP, with the standard HOTP truncation, six digits and a 30-second step.
function otp(secret, counter) {
  const stamp = Buffer.alloc(8);
  stamp.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(stamp).digest();
  const value = hmac.readUInt32BE(hmac.at(-1) & 15) & 0x7fffffff;
  return Buffer.from(String(value % 1_000_000).padStart(6, '0'), 'ascii');
}

function readCode(input) {
  require(input && Object.keys(input).join(',') === 'code' && typeof input.code === 'string'
    && /^\d{6}$/.test(input.code), 400, 'OPERATOR_MFA_CODE_FORMAT');
  return Buffer.from(input.code, 'ascii');
}

function matchingStep(secret, code, at, lastStep = -1) {
  const current = Math.floor(at / period);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && step >= 0 && timingSafeEqual(otp(secret, step), code)) return step;
  }
  require(false, 403, 'OPERATOR_MFA_CODE_INVALID');
}

function decodeKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const key = Buffer.from(value, 'base64url');
  return key.length === 32 && key.toString('base64url') === value ? key : null;
}

function seedBinding(userId) {
  return Buffer.from('moimin-operator-totp-v1:' + userId, 'utf8');
}

function seal(key, userId, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(seedBinding(userId));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

function unseal(key, userId, value) {
  try {
    const sealed = Buffer.from(value);
    if (sealed.length !== 28 + seedLength) throw new Error('Malformed encrypted TOTP seed');
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAAD(seedBinding(userId));
    decipher.setAuthTag(sealed.subarray(12, 28));
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  } catch {
    require(false, 503, 'OPERATOR_MFA_NOT_CONFIGURED');
  }
}

export function createOperatorMfa(db, { key, required = false, now = Date.now, moderation } = {}) {
  const encryptionKey = decodeKey(key);
  const keyVersion = encryptionKey ? createHash('sha256').update(encryptionKey).digest('base64url').slice(0, 16) : '';
  const authState = createAuthState(db, now);
  db.exec(`CREATE TABLE IF NOT EXISTS operator_mfa(
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    encrypted_seed BLOB NOT NULL, last_step INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operator_mfa_setup(
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    role_signature TEXT NOT NULL, encrypted_seed BLOB NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS operator_mfa_grants(
    digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES operator_mfa(user_id) ON DELETE CASCADE,
    role_signature TEXT NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS operator_mfa_grants_user ON operator_mfa_grants(user_id);
  CREATE TRIGGER IF NOT EXISTS operator_mfa_role_changed AFTER UPDATE OF role,updated_at ON operator_roles BEGIN
    DELETE FROM operator_mfa_grants WHERE user_id=NEW.user_id;
    DELETE FROM operator_mfa_setup WHERE user_id=NEW.user_id;
  END;
  CREATE TRIGGER IF NOT EXISTS operator_mfa_role_removed AFTER DELETE ON operator_roles BEGIN
    DELETE FROM operator_mfa_grants WHERE user_id=OLD.user_id;
    DELETE FROM operator_mfa_setup WHERE user_id=OLD.user_id;
  END;`);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  function session(req, operator) {
    const role = moderation.assertRole(operator);
    const cookie = String(req.headers.cookie ?? '');
    const matches = cookie.split(';').map(value => value.trim()).filter(value => value.startsWith('moimin_sid='));
    const token = matches.length === 1 && /^moimin_sid=([a-zA-Z0-9_-]{43})$/.exec(matches[0])?.[1];
    require(token && req.headers.authorization === undefined && req.headers['x-moimin-client'] === undefined,
      401, 'OPERATOR_LOGIN_REQUIRED');
    const digest = createHash('sha256').update(token).digest('hex');
    const user = one('SELECT expires_at FROM sessions WHERE digest=? AND user_id=? AND expires_at>?', digest, operator.id, now());
    require(user, 401, 'OPERATOR_LOGIN_REQUIRED');
    const roleChangedAt = role === 'OWNER' ? '' : one('SELECT updated_at FROM operator_roles WHERE user_id=?', operator.id)?.updated_at ?? '';
    return { digest, roleSignature: [role, roleChangedAt, keyVersion].join(':'), expiresAt: user.expires_at };
  }

  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  function readStatus(operator, current) {
    const enabled = !!one('SELECT 1 FROM operator_mfa WHERE user_id=?', operator.id);
    const verified = enabled && !!encryptionKey && !!one(`SELECT 1 FROM operator_mfa_grants
      WHERE digest=? AND user_id=? AND role_signature=? AND expires_at>?`, current.digest, operator.id, current.roleSignature, now());
    return { configured: !!encryptionKey, required, enabled, verified };
  }

  function status(req, operator) {
    return readStatus(operator, session(req, operator));
  }

  function assertAccess(req, operator) {
    const access = status(req, operator);
    if (!access.enabled && !access.required) return;
    require(access.configured, 503, 'OPERATOR_MFA_NOT_CONFIGURED');
    require(access.enabled, 403, 'OPERATOR_MFA_SETUP_REQUIRED');
    require(access.verified, 403, 'OPERATOR_MFA_REQUIRED');
  }

  function grant(operator, current, at) {
    run(`INSERT INTO operator_mfa_grants(digest,user_id,role_signature,expires_at) VALUES(?,?,?,?)
      ON CONFLICT(digest) DO UPDATE SET role_signature=excluded.role_signature,expires_at=excluded.expires_at`,
    current.digest, operator.id, current.roleSignature, Math.min(current.expiresAt, at + operatorGrantLifetime));
  }

  function checkConfigured() {
    require(encryptionKey, 503, 'OPERATOR_MFA_NOT_CONFIGURED');
  }

  function throttle(operator, purpose, limit) {
    require(authState.take(`operator-mfa:${purpose}:${operator.id}`, limit, rateWindow), 429, 'OPERATOR_MFA_RETRY_LIMIT');
  }

  // The HTTP controller reauthenticates the existing password before setup or disable.
  function setup(req, operator) {
    checkConfigured();
    session(req, operator);
    throttle(operator, 'setup', 4);
    return transact(() => {
      const current = session(req, operator);
      require(!one('SELECT 1 FROM operator_mfa WHERE user_id=?', operator.id), 409, 'OPERATOR_MFA_ALREADY_ENABLED');
      const at = now();
      run('DELETE FROM operator_mfa_setup WHERE expires_at<=?', at);
      const expiresAt = Math.min(current.expiresAt, at + setupLifetime);
      const secret = randomBytes(seedLength);
      run(`INSERT INTO operator_mfa_setup(user_id,digest,role_signature,encrypted_seed,expires_at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest, role_signature=excluded.role_signature,
          encrypted_seed=excluded.encrypted_seed, expires_at=excluded.expires_at`,
      operator.id, current.digest, current.roleSignature, seal(encryptionKey, operator.id, secret), expiresAt);
      return { secret: base32(secret), issuer, account: operator.displayName || operator.id, expiresAt: new Date(expiresAt).toISOString() };
    });
  }

  function confirm(req, operator, input) {
    const code = readCode(input);
    checkConfigured();
    session(req, operator);
    throttle(operator, 'code', 5);
    return transact(() => {
      const current = session(req, operator);
      const at = now();
      const row = one(`SELECT encrypted_seed FROM operator_mfa_setup
        WHERE user_id=? AND digest=? AND role_signature=? AND expires_at>?`, operator.id, current.digest, current.roleSignature, at);
      require(row, 409, 'OPERATOR_MFA_SETUP_EXPIRED');
      const step = matchingStep(unseal(encryptionKey, operator.id, row.encrypted_seed), code, at);
      require(!one('SELECT 1 FROM operator_mfa WHERE user_id=?', operator.id), 409, 'OPERATOR_MFA_ALREADY_ENABLED');
      run('INSERT INTO operator_mfa(user_id,encrypted_seed,last_step) VALUES(?,?,?)', operator.id, row.encrypted_seed, step);
      run('DELETE FROM operator_mfa_setup WHERE user_id=?', operator.id);
      grant(operator, current, at);
      moderation.record(operator, 'MFA_ENABLED', 'OPERATOR', operator.id);
      return readStatus(operator, current);
    });
  }

  function verify(req, operator, input) {
    const code = readCode(input);
    checkConfigured();
    session(req, operator);
    throttle(operator, 'code', 5);
    return transact(() => {
      const current = session(req, operator);
      const at = now();
      const row = one('SELECT encrypted_seed,last_step FROM operator_mfa WHERE user_id=?', operator.id);
      require(row, 409, 'OPERATOR_MFA_NOT_ENABLED');
      const step = matchingStep(unseal(encryptionKey, operator.id, row.encrypted_seed), code, at, row.last_step);
      run('UPDATE operator_mfa SET last_step=? WHERE user_id=?', step, operator.id);
      grant(operator, current, at);
      moderation.record(operator, 'MFA_VERIFIED', 'OPERATOR', operator.id);
      return readStatus(operator, current);
    });
  }

  function disable(req, operator, input) {
    const code = readCode(input);
    checkConfigured();
    require(!required, 403, 'OPERATOR_MFA_DISABLE_FORBIDDEN');
    session(req, operator);
    throttle(operator, 'code', 5);
    return transact(() => {
      const current = session(req, operator);
      const row = one('SELECT encrypted_seed,last_step FROM operator_mfa WHERE user_id=?', operator.id);
      require(row, 409, 'OPERATOR_MFA_NOT_ENABLED');
      matchingStep(unseal(encryptionKey, operator.id, row.encrypted_seed), code, now(), row.last_step);
      run('DELETE FROM operator_mfa WHERE user_id=?', operator.id);
      moderation.record(operator, 'MFA_DISABLED', 'OPERATOR', operator.id);
      return readStatus(operator, current);
    });
  }

  return { assertAccess, status, setup, confirm, verify, disable };
}
