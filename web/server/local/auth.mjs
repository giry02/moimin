import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual, promisify } from 'node:util';
import { draftPolicies, signupConsentPayload } from '../../src/accountPolicies.ts';
import { validatePolicies, validEmail, validSignupPassword } from '../../src/socialAccountService.ts';
import { canLinkProvider, createOAuthFlows } from './oauth-flows.mjs';
import { createAuthState } from './auth-state.mjs';
import { createMailDelivery } from './mail-delivery.mjs';

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const sessionLife = 7 * 24 * 3600;
const cookieName = 'moimin_sid';
const challengeName = 'moimin_registration';
const resetCookieName = 'moimin_password_reset';
const resetLifeSeconds = 600;
const resetChallengePattern = /^[a-zA-Z0-9_-]{43}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const native = req => req.headers['x-moimin-client'] === 'android' && !req.headers.origin;
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const normalizeEmail = email => typeof email === 'string' ? email.trim().toLowerCase() : '';
const validAccountEmail = email => validEmail(email) && !email.endsWith('@identity.moimin.invalid');
const validName = name => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 40 && !/[\u0000-\u001f\u007f]/u.test(name);
const emailAccount = row => !row.email.endsWith('@identity.moimin.invalid');
const publicUser = row => ({ id: row.id, displayName: row.display_name,
  email: emailAccount(row) ? row.email : row.contact_email, provider: emailAccount(row) ? 'EMAIL' : row.provider });

function credential(req) {
  if (req.headers.authorization !== undefined) {
    return !req.headers.origin && /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization)?.[1];
  }
  if (native(req)) return;
  return /(?:^|;\s*)moimin_sid=([a-zA-Z0-9_-]{43})(?=;|$)/.exec(req.headers.cookie || '')?.[1];
}

function configuredPolicies() {
  const file = process.env.MOIMIN_POLICIES_FILE;
  const json = process.env.MOIMIN_POLICIES_JSON;
  if (file && json) throw new Error('Set only one policy bundle configuration.');
  if (file) return JSON.parse(readFileSync(file, 'utf8'));
  return json ? JSON.parse(json) : draftPolicies;
}

/** One instance per local API process. Opaque session tokens are returned only once.
 * Verification challenges expire after at most 10 minutes, including across server instances.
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
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS oauth_identities(
      provider TEXT NOT NULL CHECK(provider IN ('KAKAO','NAVER','GOOGLE','APPLE')),
      subject TEXT NOT NULL, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      contact_email TEXT, PRIMARY KEY(provider,subject)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS oauth_recent_auth(
      digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;`);
  const now = options.now || Date.now;
  const policy = validatePolicies(options.policies ?? configuredPolicies());
  const sendCode = options.sendCode ?? createMailDelivery();
  const accepting = policy.status === 'PUBLISHED' && typeof sendCode === 'function';
  const authState = createAuthState(db, now);
  const pending = authState.store('registration');
  const passwordResets = authState.store('password-reset');
  const getByEmail = db.prepare("SELECT u.* FROM users u WHERE u.email=? AND u.email NOT LIKE '%@identity.moimin.invalid'");
  const identity = db.prepare('SELECT u.*, o.provider, o.contact_email FROM oauth_identities o JOIN users u ON u.id=o.user_id WHERE o.provider=? AND o.subject=?');
  const identityByUser = db.prepare('SELECT provider FROM oauth_identities WHERE user_id=?');
  const addIdentity = db.prepare('INSERT INTO oauth_identities VALUES(?,?,?,?)');
  const recentOAuth = db.prepare('SELECT 1 FROM oauth_recent_auth WHERE digest=? AND expires_at>?');
  const updatePassword = db.prepare('UPDATE users SET password_hash=?,salt=? WHERE id=? AND password_hash=?');
  const revokeSessions = db.prepare('DELETE FROM sessions WHERE user_id=?');
  const find = db.prepare('SELECT u.*, o.provider, o.contact_email FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN oauth_identities o ON u.id=o.user_id WHERE s.digest=? AND s.expires_at>?');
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
  function nativeAccount(req) {
    const row = native(req) && getSession(req);
    if (!row || req.headers['x-moimin-actor'] !== row.id) throw failure(401, 'session');
    return row;
  }
  function linkAccount(req) {
    if (native(req)) return nativeAccount(req);
    const row=getSession(req);
    if (!row || req.headers.authorization!==undefined) throw failure(401,'session');
    return row;
  }
  function linkActor(req) {
    const row = linkAccount(req);
    if (!emailAccount(row)) throw failure(403, 'oauth-link-binding');
    return { userId: row.id, sessionDigest: hash(credential(req)) };
  }
  const consume = (key, count, duration) => {
    if (!authState.take(key, count, duration)) throw failure(429, 'slow-down');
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
  async function verifyOperatorPassword(req,password) {
    const starting=getSession(req);
    if(!starting||native(req)||!emailAccount(starting)||!await verify(starting,password))throw failure(403,'OPERATOR_PASSWORD_INVALID');
    const current=getSession(req);
    if(!current||current.id!==starting.id||!timingSafeEqual(current.password_hash,starting.password_hash))throw failure(401,'ACCOUNT_CHANGED');
    return publicUser(current);
  }
  async function prepare(input) {
    const email = normalizeEmail(input.email);
    if (!validAccountEmail(email) || typeof input.password !== 'string' || !validSignupPassword(input.password) || !validName(input.displayName)) throw failure(400, 'invalid-input');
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
    const secure = options.secure ?? (req.socket?.encrypted || options.origin?.startsWith('https:'));
    const cookie = name + '=' + token + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + (token ? lifetime : 0) + (secure ? '; Secure' : '');
    const existing = res.getHeader('Set-Cookie');
    const cookies = Array.isArray(existing) ? existing : existing === undefined ? [] : [String(existing)];
    res.setHeader('Set-Cookie', [...cookies, cookie]);
  }
  function signIn(req, res, user) {
    const previous = credential(req);
    if (previous) db.prepare('DELETE FROM sessions WHERE digest=?').run(hash(previous));
    const token = randomBytes(32).toString('base64url');
    const digest = hash(token);
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest, user.id, now() + sessionLife * 1000);
    if (user.provider !== 'EMAIL') db.prepare('INSERT INTO oauth_recent_auth VALUES(?,?)').run(digest, now() + 300000);
    setCookie(req, res, token);
    return native(req) ? { token, user } : user;
  }
  const oauth = createOAuthFlows({
    origin: options.origin, now, settings: options.oauth, state: authState, setCookie, signIn, nativeRequest: native,
    linkActor,
    linkIdentity: (req, profile, target, consumeFlow) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const current = linkActor(req);
        if (!isDeepStrictEqual(current, target) || !canLinkProvider(profile?.provider)) throw failure(403, 'oauth-link-binding');
        if (identityByUser.get(target.userId) || identity.get(profile.provider, profile.subject))
          throw failure(409, 'oauth-link-conflict');
        // Retain the member's original profile and email credentials. The verified subject is sufficient for linking.
        addIdentity.run(profile.provider, profile.subject, target.userId, null);
        consumeFlow();
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    acceptsSignup: () => policy.status === 'PUBLISHED',
    findIdentity: profile => {
      const row = identity.get(profile.provider, profile.subject);
      return row && publicUser(row);
    },
    insertIdentity: (profile, consent) => {
      const user = { id: randomUUID(), displayName: profile.displayName, email: profile.email, provider: profile.provider };
      db.exec('BEGIN IMMEDIATE');
      try {
        addUser.run(user.id, user.displayName, user.id + '@identity.moimin.invalid', randomBytes(64), randomBytes(16), JSON.stringify(consent), now());
        addIdentity.run(user.provider, profile.subject, user.id, user.email);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return user;
    },
  });
  async function send(data, consent, challenge) {
    if (pending.count() >= 1000) throw failure(429, 'busy');
    const code = String(randomInt(1000000)).padStart(6, '0');
    const entry = { data, consent, challenge, digest: hash(code), attempts: 5, until: now() + 600000 };
    pending.set(data.email, entry);
    try { await sendCode({ email: data.email, code }); options.onMetric?.('MAIL','SUCCESS'); }
    catch {
      pending.delete(data.email, entry);
      options.onMetric?.('MAIL','FAILED');
      throw failure(503, 'mail-error');
    }
  }
  const resetChallenge = (req, body) => native(req)
    ? body.challenge
    : /(?:^|;\s*)moimin_password_reset=([a-zA-Z0-9_-]{43})(?=;|$)/.exec(req.headers.cookie || '')?.[1];
  const challengeDigest = token => typeof token === 'string' && resetChallengePattern.test(token) ? hash(token) : '';
  const resetCodeDigest = (challenge, code) => hash(challenge + ':' + code);
  const invalidResetCode = () => failure(400, 'reset-code-invalid');
  function clearPasswordResets(userId) {
    passwordResets.deleteSubject(userId);
  }
  let activeResetDeliveries = 0;
  function beginPasswordReset(req, res, body, email, address) {
    consume('reset-send-ip:' + address, 12, 600000);
    consume('reset-send:' + hash(email), 3, 600000);
    const challenge = randomBytes(32).toString('base64url');
    const key = challengeDigest(challenge);
    const code = String(randomInt(1000000)).padStart(6, '0');
    const row = getByEmail.get(email);
    const previous = challengeDigest(resetChallenge(req, body));
    if (passwordResets.get(previous)?.email === email) passwordResets.delete(previous);
    if (row && passwordResets.count() < 1000 && activeResetDeliveries < 8) {
      const record = { userId: row.id, email, digest: resetCodeDigest(key, code), attempts: 5, until: now() + resetLifeSeconds * 1000 };
      passwordResets.set(key, record, row.id);
      activeResetDeliveries++;
      // Queuing delivery keeps the response independent of account existence and mail-provider latency.
      const delivery = Promise.resolve().then(() => sendCode({ email, code, purpose: 'password-reset' })).then(() => options.onMetric?.('MAIL','SUCCESS')).catch(() => {
        passwordResets.delete(key, record); options.onMetric?.('MAIL','FAILED');
      }).finally(() => { activeResetDeliveries--; });
      if (options.defer) options.defer(delivery);
    }
    setCookie(req, res, challenge, resetCookieName, resetLifeSeconds);
    return native(req) ? { ok: true, challenge } : { ok: true };
  }
  async function completePasswordReset(req, res, body, email) {
    if (typeof body.password !== 'string' || !validSignupPassword(body.password)) throw failure(400, 'invalid-input');
    const key = challengeDigest(resetChallenge(req, body));
    let record = passwordResets.get(key);
    if (!record || record.email !== email || record.until <= now() || record.attempts < 1 || record.confirming) throw invalidResetCode();
    consume('reset-check:' + hash(email), 12, 600000);
    const attempted = { ...record, attempts: record.attempts - 1 };
    if (!passwordResets.replace(key, record, attempted)) throw invalidResetCode();
    record = attempted;
    if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)
        || !timingSafeEqual(Buffer.from(record.digest, 'hex'), Buffer.from(resetCodeDigest(key, body.code), 'hex'))) throw invalidResetCode();
    const user = getByEmail.get(email);
    if (user?.id !== record.userId) throw invalidResetCode();
    const claimed = { ...record, confirming: true };
    if (!passwordResets.replace(key, record, claimed)) throw invalidResetCode();
    try {
      const salt = randomBytes(16);
      const passwordHash = await passwordKey(body.password, salt);
      if (!isDeepStrictEqual(passwordResets.get(key), claimed) || claimed.until <= now()) throw invalidResetCode();
      db.exec('BEGIN IMMEDIATE');
      try {
        if (updatePassword.run(passwordHash, salt, user.id, user.password_hash).changes !== 1) throw invalidResetCode();
        revokeSessions.run(user.id);
        oauth.clearLinks(user.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      clearPasswordResets(user.id);
      res.localsAccountSessionsRevokedUserId = user.id;
      setCookie(req, res, '', resetCookieName);
      return { ok: true };
    } finally { passwordResets.replace(key, claimed, { ...record, confirming: false }); }
  }
  let nextCleanup = 0;
  function expire() {
    if (nextCleanup > now()) return;
    nextCleanup = now() + 30000;
    cleanup.run(now());
    oauth.expire();
    authState.expire();
  }
  async function dispatch(req, res, path, body) {
    expire();
    if (req.method === 'GET') {
      if (path === '/api/account/social/session') {
        const resumed = !native(req) && oauth.session(req, res);
        if (resumed && !['LINKED','LINK_FAILED'].includes(resumed.state)) return resumed;
        const user = actor(req);
        return user ? { state: 'SIGNED_IN', user } : { state: 'GUEST' };
      }
      if (path === '/api/account/policies') return policy;
      if (path === '/api/account/signup-methods') return [
        ...(accepting ? ['EMAIL'] : []), ...(policy.status === 'PUBLISHED' ? oauth.methods : []),
      ];
      if (path === '/api/account/social/methods') return oauth.methods;
      if (path === '/api/account/email/password-reset/status') return { available: typeof sendCode === 'function' };
      throw failure(404, 'not-found');
    }
    if (req.method !== 'POST') throw failure(405, 'method');
    const origin = options.origin || (req.socket?.encrypted ? 'https://' : 'http://') + req.headers.host;
    if (!native(req) && (!req.headers.origin || req.headers.origin !== origin || req.headers['x-requested-with'] !== 'Spotlog')) throw failure(403, 'origin');
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '') || !body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, 'invalid-json');
    const email = normalizeEmail(body.email);
    const address = options.peer?.(req) || req.socket?.remoteAddress || 'local';
    consume('ip:' + address, 60, 60000);
    const provider = oauth.startPath.exec(path)?.[1].toUpperCase();
    if (provider) {
      consume('oauth-start:' + address, 8, 600000);
      if (body.intent === 'link') {
        if (!canLinkProvider(provider)) throw failure(400, 'oauth-link-provider');
        const row = linkAccount(req);
        const target = linkActor(req);
        consume('oauth-link:' + row.id, 5, 60000);
        if (!await verify(row, body.password)) throw failure(403, 'reauthentication');
        const current = linkAccount(req);
        if (current.id !== row.id || !isDeepStrictEqual(linkActor(req),target) || !timingSafeEqual(current.password_hash, row.password_hash)) throw failure(403, 'reauthentication');
        if (identityByUser.get(current.id)) throw failure(409, 'oauth-link-conflict');
        return oauth.start(req, res, provider, body, target);
      }
      return oauth.start(req, res, provider, body);
    }
    if (path === '/api/account/oauth/linked-methods') {
      const row = linkAccount(req);
      const linked = identityByUser.get(row.id);
      return { methods: linked ? [linked.provider] : [] };
    }
    if (path === '/api/account/oauth/native-status') {
      if (!native(req)) throw failure(403, 'oauth-native-only');
      return oauth.session(req, res, body.challenge) ?? { state: 'PENDING_AUTH' };
    }
    if (path === '/api/account/social/signup' || path === '/api/account/oauth/native-signup') {
      const android = path.endsWith('native-signup');
      if (android !== native(req) || policy.status !== 'PUBLISHED') throw failure(403, 'oauth-enrollment-invalid');
      const consent = android ? body.consent : body;
      const expected = signupConsentPayload(policy, { terms: true, collection: true, age: true, marketing: consent?.marketing?.accepted === true });
      if (!isDeepStrictEqual(consent, expected)) throw failure(412, 'invalid-consent');
      return oauth.enroll(req, res, body, expected);
    }
    if (path === '/api/account/email/sign-in') {
      consume('login:' + hash(email), 10, 60000);
      const row = getByEmail.get(email);
      if (!await verify(row, body.password)) throw failure(401, 'invalid-login');
      const current = getByEmail.get(email);
      if (current?.id !== row.id || !timingSafeEqual(current.password_hash, row.password_hash)) throw failure(401, 'invalid-login');
      return signIn(req, res, publicUser(row));
    }
    if (path === '/api/account/sign-out') {
      oauth.cancel(req, res);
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
      const reauthenticated = emailAccount(row)
        ? await verify(row, body.password)
        : Boolean(recentOAuth.get(hash(credential(req)), now()));
      if (!reauthenticated) throw failure(403, 'reauthentication');
      if (!options.onDelete) throw failure(503, 'cleanup-not-configured');
      db.exec('BEGIN IMMEDIATE');
      let cleanupResult;
      try {
        if (getSession(req)?.id !== row.id) throw failure(401, 'session');
        cleanupResult = options.onDelete(row.id);
        if (typeof cleanupResult?.then === 'function') throw failure(500, 'async-cleanup');
        oauth.clearLinks(row.id);
        db.prepare('DELETE FROM users WHERE id=?').run(row.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      pending.delete(row.email);
      clearPasswordResets(row.id);
      res.localsDeletedGroups = cleanupResult;
      setCookie(req, res);
      return { ok: true };
    }
    if (path === '/api/account/email/password-reset' || path === '/api/account/email/password-reset/confirm') {
      if (typeof sendCode !== 'function') throw failure(503, 'mail-not-configured');
      if (!validAccountEmail(email)) throw failure(400, 'invalid-input');
      return path.endsWith('/confirm') ? completePasswordReset(req, res, body, email) : beginPasswordReset(req, res, body, email, address);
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
    let record = pending.get(email);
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
      const attempted = { ...record, attempts: record.attempts - 1 };
      if (!pending.replace(email, record, attempted)) throw failure(410, 'code-expired');
      record = attempted;
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !timingSafeEqual(Buffer.from(record.digest), Buffer.from(hash(body.code)))) throw failure(400, 'code-invalid');
      if (!pending.delete(email, record)) throw failure(410, 'code-expired');
      return signIn(req, res, insert(record.data, record.consent));
    }
    throw failure(404, 'not-found');
  }
  async function handle(req, res, path, body) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const signup=path==='/api/account/email/verify';
    try {
      const result=await dispatch(req, res, path, body);
      if(signup)options.onMetric?.('SIGNUP','SUCCESS');
      res.end(JSON.stringify(result));
    }
    catch (error) {
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      if(signup || path==='/api/account/email/signup')options.onMetric?.('SIGNUP',status===429||status===503?'BLOCKED':'FAILED');
      res.statusCode = status;
      if (status === 429) res.setHeader('Retry-After', '60');
      res.end(JSON.stringify({ code: status < 500 && /^[a-z-]+$/.test(error.code) ? error.code : 'request-failed' }));
    }
  }
  function androidSessionDigest(req) {
    const token = native(req) && credential(req);
    return token ? hash(token) : null;
  }
  return { actor, handle, provision, prepareProvision, verifyOperatorPassword, androidSessionDigest, oauthCallback: oauth.callback,
    readiness: () => ({ policyPublished:policy.status==='PUBLISHED', emailDeliveryConfigured:typeof sendCode==='function', emailSignupAvailable:accepting }) };
}
