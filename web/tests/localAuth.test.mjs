import { listenLoopback } from './helpers/listen-loopback.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { createAuth } from '../server/local/auth.mjs';
import { createMailDelivery } from '../server/local/mail-delivery.mjs';
import { draftPolicies, signupConsentPayload } from '../src/accountPolicies.ts';
import { clearLocalAccountData } from '../src/localAccountService.ts';

const profile = { email: 'person@example.test', password: 'a test password 8765', displayName: '익명' };
const policy = {
  ...structuredClone(draftPolicies), status: 'PUBLISHED', operator: { name: 'Fixture', address: 'Test only', email: 'support@example.test' },
  documents: draftPolicies.documents.map(doc => ({ ...doc, version: 'fixture.v1' })),
};
const consent = signupConsentPayload(policy, { terms: true, age: true, collection: true, marketing: false });

test('transactional mail uses configured sender and sends only a code with the requested purpose', async () => {
  const sent = [];
  const mail = createMailDelivery({ MOIMIN_RESEND_API_KEY:'re_test_key',MOIMIN_MAIL_FROM:'모이민 <auth@example.test>' },async (url,request)=>{
    sent.push({url,request,body:JSON.parse(request.body)});return Response.json({id:'fixture'});
  });
  await mail({email:'person@example.test',code:'123456'});
  await mail({email:'person@example.test',code:'234567',purpose:'password-reset'});
  assert.equal(sent[0].url,'https://api.resend.com/emails');
  assert.equal(sent[0].request.redirect,'error');
  assert.deepEqual(sent[0].body.to,['person@example.test']);
  assert.match(sent[0].body.text,/123456/);
  assert.match(sent[1].body.subject,/비밀번호 재설정/);
  await assert.rejects(mail({email:'person@example.test',code:'abcdef'}),/invalid-mail-content/);
  assert.equal(createMailDelivery({MOIMIN_RESEND_API_KEY:'re_test_key'}),undefined);
});

test('Brevo transactional mail uses a verified sender, fixed destination API, and the signup or reset purpose', async () => {
  const sent = [];
  const settings = { MOIMIN_BREVO_API_KEY: 'fixture-api-key', MOIMIN_MAIL_FROM: 'auth@example.test' };
  const mail = createMailDelivery(settings, async (url, request) => {
    sent.push({ url, request, body: JSON.parse(request.body) });
    return Response.json({ messageId: 'fixture' }, { status: 201 });
  });
  await mail({ email: 'person@example.test', code: '123456' });
  await mail({ email: 'person@example.test', code: '234567', purpose: 'password-reset' });
  assert.equal(sent[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(sent[0].request.headers['api-key'], 'fixture-api-key');
  assert.equal(sent[0].request.redirect, 'error');
  assert.deepEqual(sent[0].body.sender, { name: '스팟인모임', email: 'auth@example.test' });
  assert.deepEqual(sent[0].body.to, [{ email: 'person@example.test' }]);
  assert.match(sent[0].body.textContent, /123456/);
  assert.match(sent[1].body.subject, /비밀번호 재설정/);
  await assert.rejects(mail({ email: 'person@example.test', code: '<html>' }), /invalid-mail-content/);
  assert.equal(createMailDelivery({ MOIMIN_BREVO_API_KEY: 'fixture-api-key' }), undefined);
  assert.throws(() => createMailDelivery({ ...settings, MOIMIN_RESEND_API_KEY: 're_test_key' }), /Select one mail provider/);
  assert.throws(() => createMailDelivery({ ...settings, MOIMIN_MAIL_FROM: 'Name <auth@example.test>' }), /invalid-mail-provider/);
  const failed = createMailDelivery(settings, async () => new Response(null, { status: 400 }));
  await assert.rejects(failed({ email: 'person@example.test', code: '123456' }), /email-delivery-failed/);
});

async function service(t, options = {}) {
  let clock = Date.now();
  const db = new DatabaseSync(':memory:');
  const auth = createAuth(db, { now: () => clock, ...options });
  const server = createServer(async (req, res) => {
    let buf = '';
    for await (const chunk of req) buf += chunk;
    await auth.handle(req, res, req.url, buf ? JSON.parse(buf) : undefined);
  });
  await listenLoopback(server);
  t.after(() => { server.close(); db.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, body, { token, cookie, native = false, from = origin } = {}) {
    const headers = native ? { 'X-Moimin-Client': 'android' } : { Origin: from, 'X-Requested-With': 'Spotlog' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(origin + '/api/account/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const setCookie = res.headers.get('set-cookie') ?? '';
    return { status: res.status, body: await res.json(), cookie: setCookie.split(';')[0], setCookie };
  }
  return { db, auth, call, advance: n => { clock += n; } };
}

test('cloud policy JSON configuration accepts the reviewed bundle and still requires mail', async t => {
  const names = ['MOIMIN_POLICIES_JSON', 'MOIMIN_POLICIES_FILE'];
  const previous = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (previous[i] === undefined) delete process.env[name];
    else process.env[name] = previous[i];
  }));
  delete process.env.MOIMIN_POLICIES_FILE;
  process.env.MOIMIN_POLICIES_JSON = JSON.stringify(policy);
  const withoutMail = await service(t, { sendCode: false });
  assert.deepEqual((await withoutMail.call('policies')).body, policy);
  assert.deepEqual((await withoutMail.call('signup-methods')).body, []);
  const withMail = await service(t, { sendCode: async () => {} });
  assert.deepEqual((await withMail.call('signup-methods')).body, ['EMAIL']);
  process.env.MOIMIN_POLICIES_JSON = JSON.stringify({ ...draftPolicies, status: 'PUBLISHED' });
  const invalid = new DatabaseSync(':memory:');
  t.after(() => invalid.close());
  assert.throws(() => createAuth(invalid), /invalid-policies|draft-policies|operator-not-ready/);
  process.env.MOIMIN_POLICIES_FILE = 'never-read';
  assert.throws(() => createAuth(invalid), /only one policy bundle/);
});

test('local login uses hashed credentials, expiring cookie sessions and no implicit account creation', async t => {
  const { auth, db, call, advance } = await service(t);
  assert.equal((await call('policies')).body.status, 'DRAFT');
  assert.deepEqual((await call('signup-methods')).body, []);
  assert.equal((await call('email/signup', { ...profile, consent })).status, 503);
  const user = await auth.provision(profile);
  const record = db.prepare('SELECT * FROM users').get();
  assert.equal(record.password_hash.length, 64);
  assert.equal(record.salt.length, 16);
  assert.ok(!JSON.stringify(record).includes(profile.password));
  assert.equal((await call('email/sign-in', profile, { from: 'https://outside.example' })).status, 403);
  assert.equal((await call('email/sign-in', { ...profile, password: 'no correct password' })).status, 401);
  const browser = await call('email/sign-in', profile);
  assert.deepEqual(browser.body, user);
  assert.match(browser.setCookie, /HttpOnly; SameSite=Strict/);
  assert.ok(!db.prepare('SELECT digest FROM sessions').get().digest.includes(browser.cookie.split('=')[1]));
  assert.deepEqual((await call('social/session', undefined, browser)).body, { state: 'SIGNED_IN', user });
  assert.equal((await call('sign-out', {}, browser)).status, 200);
  assert.equal((await call('social/session', undefined, browser)).body.state, 'GUEST');
  const second = await call('email/sign-in', profile);
  advance(7 * 24 * 3600 * 1000 + 1);
  assert.equal((await call('social/session', undefined, second)).body.state, 'GUEST');
  for (let i = 0; i < 10; i++) assert.equal((await call('email/sign-in', { ...profile, password: '' })).status, 401);
  assert.equal((await call('email/sign-in', profile)).status, 429);
});

test('web authentication preserves existing cookies with a serverless response without appendHeader or socket', async t => {
  const origin = 'https://moimin.example.test';
  const { auth } = await service(t, { origin });
  const user = await auth.provision(profile);
  function response(existing) {
    const headers = new Map([['set-cookie', existing]]);
    return {
      statusCode: 200,
      setHeader(name, value) { headers.set(name.toLowerCase(), value); },
      getHeader(name) { return headers.get(name.toLowerCase()); },
      end(value) { this.body = JSON.parse(value); },
    };
  }
  const request = { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-requested-with': 'Spotlog' } };
  const login = response('other=1; Path=/');
  await auth.handle(request, login, '/api/account/email/sign-in', profile);
  assert.equal(login.statusCode, 200);
  assert.deepEqual(login.body, user);
  const cookies = login.getHeader('Set-Cookie');
  assert.equal(cookies.length, 2);
  assert.equal(cookies[0], 'other=1; Path=/');
  assert.match(cookies[1], /^moimin_sid=[A-Za-z0-9_-]{43}; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  const cookie = cookies[1].split(';')[0];
  const session = response(undefined);
  await auth.handle({ method: 'GET', headers: { cookie } }, session, '/api/account/social/session');
  assert.deepEqual(session.body, { state: 'SIGNED_IN', user });
  const logout = response(['other=1; Path=/', 'third=1; Path=/']);
  await auth.handle({ ...request, headers: { ...request.headers, cookie } }, logout, '/api/account/sign-out', {});
  assert.equal(logout.statusCode, 200);
  const expired = logout.getHeader('Set-Cookie');
  assert.deepEqual(expired.slice(0, 2), ['other=1; Path=/', 'third=1; Path=/']);
  assert.match(expired.at(-1), /^moimin_sid=; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=0; Secure$/);
});

test('withdrawal reauthenticates the session, rolls back blocked owner cleanup, then invalidates every device atomically', async t => {
  let blocked = true;
  const { db, auth, call } = await service(t, { onDelete(id) {
    db.prepare('DELETE FROM private_records WHERE owner=?').run(id);
    if (blocked) throw Object.assign(new Error('owner'), { status: 409 });
  } });
  const user = await auth.provision(profile);
  db.exec('CREATE TABLE private_records(owner TEXT NOT NULL REFERENCES users(id))');
  db.prepare('INSERT INTO private_records VALUES (?)').run(user.id);
  const browser = await call('email/sign-in', profile);
  const phoneLogin = await call('email/sign-in', profile, { native: true });
  assert.equal(phoneLogin.setCookie, '');
  assert.deepEqual(phoneLogin.body.user, user);
  const phone = { native: true, token: phoneLogin.body.token };
  assert.equal((await call('social/session', undefined, phone)).body.state, 'SIGNED_IN');
  assert.equal((await call('social/session', undefined, { native: true, cookie: browser.cookie })).body.state, 'GUEST');
  const confirmation = { expectedUserId: user.id, confirmed: true, password: profile.password };
  assert.equal((await call('delete', confirmation)).status, 401);
  assert.equal((await call('delete', { ...confirmation, expectedUserId: 'someone-else' }, browser)).status, 400);
  assert.equal((await call('delete', { ...confirmation, confirmed: false }, browser)).status, 400);
  assert.equal((await call('delete', { ...confirmation, password: 'wrong credential' }, phone)).status, 403);
  assert.equal((await call('delete', confirmation, browser)).status, 409);
  assert.equal(db.prepare('SELECT owner FROM private_records').get().owner, user.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 2);
  blocked = false;
  assert.deepEqual((await call('delete', confirmation, phone)).body, { ok: true });
  for (const table of ['users', 'sessions', 'private_records']) assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0);
  for (const device of [browser, phone]) assert.equal((await call('social/session', undefined, device)).body.state, 'GUEST');
  assert.equal((await call('email/sign-in', profile)).status, 401);
});

test('signup requires current consent and delivery, limits OTP attempts, and records consent only after verification', async t => {
  const deliveries = [];
  const { call, db, advance } = await service(t, { policies: policy, sendCode: async input => { deliveries.push(input); } });
  assert.deepEqual((await call('signup-methods')).body, ['EMAIL']);
  assert.equal((await call('email/signup', { ...profile, consent: {} })).status, 412);
  const signup = await call('email/signup', { ...profile, consent });
  assert.deepEqual(signup.body, { state: 'VERIFICATION_REQUIRED', email: profile.email });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  assert.equal((await call('email/sign-in', profile)).status, 401);
  advance(600001);
  assert.equal((await call('email/verify', deliveries[0], signup)).status, 410);
  const retry = await call('email/signup', { ...profile, consent });
  assert.equal((await call('email/verify', deliveries[1])).status, 410);
  assert.equal((await call('email/verify', deliveries[1], signup)).status, 410);
  const wrong = deliveries[1].code === '000000' ? '999999' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await call('email/verify', { email: profile.email, code: wrong }, retry)).status, 400);
  assert.equal((await call('email/verify', deliveries[1], retry)).status, 410);
  await call('email/verification/resend', { email: profile.email }, retry);
  const verified = await call('email/verify', deliveries[2], retry);
  assert.equal(verified.body.displayName, profile.displayName);
  assert.equal((await call('email/verify', deliveries[2], retry)).status, 410);
  assert.deepEqual(JSON.parse(db.prepare('SELECT consent FROM users').get().consent), consent);
  assert.equal((await call('social/session', undefined, verified)).body.user.id, verified.body.id);
});

test('withdrawal removes only the current account browser data, settlements and issued guide projections', () => {
  const token = 'a'.repeat(64);
  const data = new Map([
    ['spotlog.together.local.v1:mine', JSON.stringify({ visitGuides: [{ publication: { token } }] })],
    ['spotlog.visit-guides.public.v1', JSON.stringify({ [token]: {}, other: {} })],
    ['spotlog.together.local.v1:another', '{}'],
    ['spotlog.settlement.v1:mine:GROUP::one', '{}'],
    ['spotlog.settlement.v1:mine2:GROUP::other', '{}'],
    ['spotlog.discovery-regions.v1:mine', '{}'],
    ['spotlog.groups.places.v1:guest-device', '{}'],
  ]);
  const storage = { getItem: k => data.get(k), setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k),
    key: i => [...data.keys()][i], get length() { return data.size; } };
  clearLocalAccountData(storage, 'mine');
  assert.deepEqual(JSON.parse(data.get('spotlog.visit-guides.public.v1')), { other: {} });
  assert.deepEqual([...data.keys()], ['spotlog.visit-guides.public.v1', 'spotlog.together.local.v1:another',
    'spotlog.settlement.v1:mine2:GROUP::other', 'spotlog.groups.places.v1:guest-device']);
});
