import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createAuth } from '../server/local/auth.mjs';

const profile = { email: 'reset-user@example.test', password: 'previous test password', displayName: '재설정 검수' };
const replacement = 'replacement test password';
const requestPath = 'email/password-reset';
const confirmPath = requestPath + '/confirm';

async function fixture(t, options = {}) {
  let clock = Date.now();
  const deliveries = [];
  const db = new DatabaseSync(':memory:');
  const auth = createAuth(db, { now: () => clock, secure: true, sendCode: async message => { deliveries.push(message); }, ...options });
  const revocations = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    await auth.handle(req, res, req.url, body ? JSON.parse(body) : undefined);
    if (res.localsAccountSessionsRevokedUserId) revocations.push(res.localsAccountSessionsRevokedUserId);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, body, { cookie, token, native = false, from = origin } = {}) {
    const headers = native ? { 'X-Moimin-Client': 'android' } : { Origin: from, 'X-Requested-With': 'Spotlog' };
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = 'Bearer ' + token;
    const response = await fetch(origin + '/api/account/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const setCookie = response.headers.get('set-cookie') ?? '';
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, body: await response.json(), cookie: setCookie.split(';')[0], setCookie };
  }
  return { auth, db, deliveries, revocations, call, advance: ms => { clock += ms; } };
}

test('recovery mail is independent of signup policy, hides unregistered accounts, and revokes browser and native sessions', async t => {
  const { auth, call, db, deliveries, revocations } = await fixture(t);
  const user = await auth.provision(profile);
  assert.equal((await call('policies')).body.status, 'DRAFT');
  assert.deepEqual((await call(requestPath + '/status')).body, { available: true });

  const browser = await call('email/sign-in', profile);
  const device = { native: true, token: (await call('email/sign-in', profile, { native: true })).body.token };
  const previousSalt = db.prepare('SELECT salt FROM users WHERE id=?').get(user.id).salt;
  const requested = await call(requestPath, { email: profile.email.toUpperCase() });
  const missing = await call(requestPath, { email: 'unknown@example.test' });
  assert.equal(requested.status, 200);
  assert.equal(missing.status, requested.status);
  assert.deepEqual(missing.body, requested.body);
  for (const reply of [requested, missing]) assert.match(reply.setCookie, /^moimin_password_reset=[\w-]{43}; Path=\/api; HttpOnly; SameSite=Strict; Max-Age=600; Secure$/);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].email, profile.email);
  assert.equal(deliveries[0].purpose, 'password-reset');

  const confirm = { email: profile.email, code: deliveries[0].code, password: replacement };
  assert.equal((await call(confirmPath, confirm, { from: 'https://outside.example' })).status, 403);
  const otherBrowser = await call(confirmPath, confirm, missing);
  const unknownAccount = await call(confirmPath, { ...confirm, email: 'unknown@example.test' }, missing);
  assert.equal(otherBrowser.status, 400);
  assert.deepEqual(unknownAccount.body, otherBrowser.body);
  assert.equal((await call(confirmPath, confirm)).status, 400);

  const result = await call(confirmPath, confirm, requested);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.match(result.setCookie, /^moimin_password_reset=;.*Max-Age=0/);
  assert.deepEqual(revocations, [user.id]);
  assert.notDeepEqual(db.prepare('SELECT salt FROM users WHERE id=?').get(user.id).salt, previousSalt);
  assert.equal(db.prepare('SELECT count(*) AS count FROM sessions').get().count, 0);
  for (const previous of [browser, device]) assert.equal((await call('social/session', undefined, previous)).body.state, 'GUEST');
  assert.equal((await call('email/sign-in', profile)).status, 401);
  assert.equal((await call('email/sign-in', { ...profile, password: replacement })).body.id, user.id);
  assert.equal((await call(confirmPath, confirm, requested)).status, 400);
});

test('recovery enforces expiry, bounded attempts, same-browser resend invalidation and address rate limits', async t => {
  const { auth, call, deliveries, advance } = await fixture(t);
  await auth.provision(profile);
  const { email } = profile;
  const initial = await call(requestPath, { email });
  const repeated = await call(requestPath, { email }, initial);
  const verify = (challenge, code) => call(confirmPath, { email, code, password: replacement }, challenge);
  assert.equal((await verify(initial, deliveries[0].code)).status, 400);
  const wrong = deliveries[1].code === '000000' ? '999999' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await verify(repeated, wrong)).status, 400);
  assert.equal((await verify(repeated, deliveries[1].code)).status, 400);
  const expiring = await call(requestPath, { email });
  assert.equal(expiring.status, 200);
  assert.equal((await call(requestPath, { email })).status, 429);
  advance(600001);
  assert.equal((await verify(expiring, deliveries[2].code)).status, 400);
  assert.equal((await call(requestPath, { email })).status, 200);
});

test('simultaneous valid resets accept only one password and revoke all recovery challenges for that account', async t => {
  const { auth, call, deliveries } = await fixture(t);
  await auth.provision(profile);
  const { email } = profile;
  const one = await call(requestPath, { email }, { native: true });
  const two = await call(requestPath, { email }, { native: true });
  assert.match(one.body.challenge, /^[\w-]{43}$/);
  assert.notEqual(one.body.challenge, two.body.challenge);
  assert.equal(one.cookie, '');
  const confirmations = ['first replacement','second replacement'].map((password, index) => ({
    email, password, code: deliveries[index].code, challenge: [one, two][index].body.challenge,
  }));
  const attempts = await Promise.all(confirmations.map(body => call(confirmPath, body, { native: true })));
  const winner = attempts.findIndex(attempt => attempt.status === 200);
  assert.notEqual(winner, -1);
  assert.equal(attempts[1 - winner].status, 400);
  assert.equal((await call('email/sign-in', { email, password: confirmations[winner].password })).status, 200);
  for (const body of confirmations) assert.equal((await call(confirmPath, body, { native: true })).status, 400);
});

test('a self-hosted instance without mail reports recovery unavailable and leaves existing login usable', async t => {
  const { auth, call } = await fixture(t, { sendCode: false });
  await auth.provision(profile);
  assert.deepEqual((await call(requestPath + '/status')).body, { available: false });
  assert.equal((await call(requestPath, { email: profile.email })).status, 503);
  assert.equal((await call(confirmPath, { email: profile.email, code: '123456', password: replacement })).status, 503);
  assert.equal((await call('email/sign-in', profile)).status, 200);
});

test('mail failures keep responses generic and never lock or replace an existing password', async t => {
  const attempts = [];
  const { auth, call } = await fixture(t, { sendCode: async request => { attempts.push(request); throw new Error('test mail failure'); } });
  await auth.provision(profile);
  const { email } = profile;
  const requested = await call(requestPath, { email });
  assert.deepEqual(requested.body, { ok: true });
  assert.equal(attempts.length, 1);
  assert.equal((await call(confirmPath, { email, code: attempts[0].code, password: replacement }, requested)).status, 400);
  assert.equal((await call('email/sign-in', profile)).status, 200);
});
