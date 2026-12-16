import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual, promisify } from 'node:util';
import { draftPolicies, signupConsentPayload } from '../../src/accountPolicies.ts';
import { validatePolicies, validEmail, validSignupPassword } from '../../src/socialAccountService.ts';

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const sessionLife = 7 * 24 * 3600;
const cookieName = 'moimin_sid';
const challengeName = 'moimin_registration';
const hash = value => createHash('sha256').update(value).digest('hex');
const native = req => req.headers['x-moimin-client'] === 'android' && !req.headers.origin;
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const normalizeEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
const validName = name => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 40 && !/[\u0000-\u001f\u007f]/u.test(name);
const publicUser = row => ({ id: row.id, displayName: row.display_name, email: row.email, provider: 'EMAIL' });

function credential(req) {
  if (req.headers.authorization !== undefined) {
    return !req.headers.origin && /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization)?.[1];
  }
  if (native(req)) return;
  return /(?:^|;\s*)moimin_sid=([a-zA-Z0-9_-]{43})(?=;|$)/.exec(req.headers.cookie || '')?.[1];
}

function configuredMailer() {
  const { MOIMIN_MAIL_URL: url, MOIMIN_MAIL_TOKEN: token } = process.env;
  if (!url || !token) return;
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password) throw new Error('invalid-mail-endpoint');
  return async ({ email, code }) => {
    const response = await fetch(target, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ email, code, purpose: 'signup', expiresInSeconds: 600 }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('email-delivery-failed');
  };
}

/** One instance per local API process. Opaque session tokens are returned only once.
 * Verification challenges live for at most 10 minutes and do not survive a restart.
 */
export function createAuth(db, options = {}) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash BLOB NOT NULL, salt BLOB NOT NULL, consent TEXT, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions(
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);`);
  const now = options.now || Date.now;
  const policyPath = process.env.MOIMIN_POLICIES_FILE;
  const policy = validatePolicies(options.policies ?? (policyPath ? JSON.parse(readFileSync(policyPath, 'utf8')) : draftPolicies));
  const sendCode = options.sendCode ?? configuredMailer();
  const accepting = policy.status === 'PUBLISHED' && typeof sendCode === 'function';
  const pending = new Map();
  const limits = new Map();
  const getByEmail = db.prepare('SELECT * FROM users WHERE email=?');
  const find = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires_at>?');
  const addUser = db.prepare('INSERT INTO users(id, display_name, email, password_hash, salt, consent, created_at) VALUES(?,?,?,?,?,?,?)');
  const cleanup = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const getSession = req => {
    const token = credential(req);
    return token ? find.get(hash(token), now()) : undefined;
  };
  const actor = req => {
    const row = getSession(req);
    return row ? publicUser(row) : null;
  };
  const consume = (key, count, duration) => {
    let bucket = limits.get(key);
    if (!bucket || bucket.until <= now()) {
      if (limits.size >= 5000) throw failure(429, 'busy');
      limits.set(key, bucket = { remaining: count, until: now() + duration });
    }
    if (--bucket.remaining < 0) throw failure(429, 'slow-down');
  };
  let hashing = 0;
  const passwordKey = async (password, salt) => {
    if (hashing >= 4) throw failure(429, 'busy');
    hashing++;
    try { return await derive(password, salt, 64, scryptOptions); } finally { hashing--; }
  };
  const verify = async (row, password) => {
    if (typeof password !== 'string' || !validSignupPassword(password)) return false;
    // Unknown email and wrong password take the same expensive path.
    const key = await passwordKey(password, row?.salt ?? randomBytes(16));
    return Boolean(row && timingSafeEqual(key, row.password_hash));
  };
  async function prepare(input) {
    const email = normalizeEmail(input.email);
    if (!validEmail(email) || typeof input.password !== 'string' || !validSignupPassword(input.password) || !validName(input.displayName)) throw failure(400, 'invalid-input');
    const salt = randomBytes(16);
    return { email, displayName: input.displayName.trim(), salt, key: await passwordKey(input.password, salt) };
  }
  function insert(data, consent = null) {
    if (getByEmail.get(data.email)) throw failure(409, 'conflict');
    const user = { id: randomUUID(), displayName: data.displayName, email: data.email, provider: 'EMAIL' };
    addUser.run(user.id, user.displayName, user.email, data.key, data.salt, consent && JSON.stringify(consent), now());
    return user;
  }
  const prepareProvision = async input => {
    const data = await prepare(input);
    return () => insert(data);
  };
  const provision = async input => (await prepareProvision(input))();
  function setCookie(req, res, token = '', name = cookieName, lifetime = sessionLife) {
    if (native(req)) return;
    const secure = options.secure ?? (req.socket.encrypted || options.origin?.startsWith('https:'));
    res.setHeader('Set-Cookie', name + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + (token ? lifetime : 0) + (secure ? '; Secure' : ''));
  }
  function signIn(req, res, user) {
    const previous = credential(req);
    if (previous) db.prepare('DELETE FROM sessions WHERE digest=?').run(hash(previous));
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(hash(token), user.id, now() + sessionLife * 1000);
    setCookie(req, res, token);
    return native(req) ? { token, user } : user;
  }
  async function send(data, consent, challenge) {
    if (pending.size >= 1000) throw failure(429, 'busy');
    const code = String(randomInt(1000000)).padStart(6, '0');
    const entry = { data, consent, challenge, digest: hash(code), attempts: 5, until: now() + 600000 };
    pending.set(data.email, entry);
    try { await sendCode({ email: data.email, code }); }
    catch {
      if (pending.get(data.email) === entry) pending.delete(data.email);
      throw failure(503, 'mail-error');
    }
  }
  let nextCleanup = 0;
  function expire() {
    if (nextCleanup > now()) return;
    nextCleanup = now() + 30000;
    cleanup.run(now());
    for (const map of [limits, pending]) for (const [key, item] of map) if (item.until <= now()) map.delete(key);
  }
  async function dispatch(req, res, path, body) {
    expire();
    if (req.method === 'GET') {
      if (path === '/api/account/social/session') {
        const user = actor(req);
        return user ? { state: 'SIGNED_IN', user } : { state: 'GUEST' };
      }
      if (path === '/api/account/policies') return policy;
      if (path === '/api/account/signup-methods') return accepting ? ['EMAIL'] : [];
      throw failure(404, 'not-found');
    }
    if (req.method !== 'POST') throw failure(405, 'method');
    const origin = options.origin || (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host;
    if (!native(req) && (!req.headers.origin || req.headers.origin !== origin || req.headers['x-requested-with'] !== 'Spotlog')) throw failure(403, 'origin');
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || !body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, 'invalid-json');
    const email = normalizeEmail(body.email);
    const address = req.socket.remoteAddress || 'local';
    consume('ip:' + address, 60, 60000);
    if (path === '/api/account/email/sign-in') {
      consume('login:' + hash(email), 10, 60000);
      const row = getByEmail.get(email);
      if (!await verify(row, body.password) || getByEmail.get(email)?.id !== row.id) throw failure(401, 'invalid-login');
      return signIn(req, res, publicUser(row));
    }
    if (path === '/api/account/sign-out') {
      const token = credential(req);
      if (token) db.prepare('DELETE FROM sessions WHERE digest=?').run(hash(token));
      setCookie(req, res);
      return { ok: true };
    }
    if (path === '/api/account/delete') {
      const row = getSession(req);
      if (!row) throw failure(401, 'session');
      if (body.confirmed !== true || (body.expectedUserId !== undefined && body.expectedUserId !== row.id)) throw failure(400, 'confirmation');
      consume('delete:' + row.id, 5, 60000);
      if (!await verify(row, body.password)) throw failure(403, 'reauthentication');
      if (!options.onDelete) throw failure(503, 'cleanup-not-configured');
      db.exec('BEGIN IMMEDIATE');
      let cleanupResult;
      try {
        if (getSession(req)?.id !== row.id) throw failure(401, 'session');
        cleanupResult = options.onDelete(row.id);
        if (typeof cleanupResult?.then === 'function') throw failure(500, 'async-cleanup');
        db.prepare('DELETE FROM users WHERE id=?').run(row.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      pending.delete(row.email);
      res.localsDeletedGroups = cleanupResult;
      setCookie(req, res);
      return { ok: true };
    }
    if (!accepting) throw failure(503, 'enrollment-disabled');
    if (path === '/api/account/email/signup') {
      const expected = signupConsentPayload(policy, { terms: true, collection: true, age: true, marketing: body.consent?.marketing?.accepted === true });
      if (!isDeepStrictEqual(body.consent, expected)) throw failure(412, 'invalid-consent');
      consume('send:' + hash(email), 3, 600000);
      const data = await prepare(body);
      const challenge = randomBytes(32).toString('base64url');
      if (!getByEmail.get(email)) await send(data, expected, hash(challenge));
      setCookie(req, res, challenge, challengeName, 600);
      return { state: 'VERIFICATION_REQUIRED', email: body.email.trim(), ...(native(req) ? { challenge } : {}) };
    }
    // A second browser cannot replace the password behind another person's code,
    // verify against that pending registration, or consume its retry allowance.
    const challenge = native(req) ? body.challenge : /(?:^|;\s*)moimin_registration=([a-zA-Z0-9_-]{43})(?=;|$)/.exec(req.headers.cookie || '')?.[1];
    const record = pending.get(email);
    const sameAttempt = record && record.until > now() && typeof challenge === 'string' && record.challenge === hash(challenge);
    if (path === '/api/account/email/verification/resend') {
      if (!sameAttempt) throw failure(410, 'code-expired');
      consume('send:' + hash(email), 3, 600000);
      await send(record.data, record.consent, record.challenge);
      setCookie(req, res, challenge, challengeName, 600);
      return { ok: true };
    }
    if (path === '/api/account/email/verify') {
      if (!sameAttempt || record.attempts < 1) throw failure(410, 'code-expired');
      record.attempts--;
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !timingSafeEqual(Buffer.from(record.digest), Buffer.from(hash(body.code)))) throw failure(400, 'code-invalid');
      pending.delete(email);
      return signIn(req, res, insert(record.data, record.consent));
    }
    throw failure(404, 'not-found');
  }
  async function handle(req, res, path, body) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    try { res.end(JSON.stringify(await dispatch(req, res, path, body))); }
    catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      res.statusCode = status;
      if (status === 429) res.setHeader('Retry-After', '60');
      res.end(JSON.stringify({ code: status < 500 && /^[a-z-]+$/.test(error.code) ? error.code : 'request-failed' }));
    }
  }
  return { actor, handle, provision, prepareProvision };
}
