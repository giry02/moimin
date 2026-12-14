import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import { allowedPushEndpoint, deliverPush, validateDispatch, vapidSigner } from '../../supabase/functions/moimin-web-push/index.ts';

const fcm = 'https://fcm.googleapis.com/fcm/send/opaqueDevice:Subscription-_';

test('push endpoint validation limits posting to external browser push services', () => {
  for (const valid of [fcm, 'https://updates.push.services.mozilla.com/wpush/v2/opaque',
    'https://webpush.push.apple.com/QPbm6bZdLH_8', 'https://wns2-db5p.notify.windows.com/w/?token=opaque']) {
    assert.ok(allowedPushEndpoint(valid));
  }
  for (const invalid of ['http://fcm.googleapis.com/fcm/send/opaque', 'https://fcm.googleapis.com.evil.example/fcm/send/opaque',
    'https://fcm.googleapis.com@127.0.0.1/fcm/send/opaque', 'https://fcm.googleapis.com:444/fcm/send/opaque',
    'https://fcm.googleapis.com/fcm/send/opaque?redirect=untrusted', 'https://updates.push.services.mozilla.com/?redirect=untrusted',
    'https://169.254.169.254/fcm/send/opaque', 'https://webpush.push.apple.com.evil.example/opaque',
    'https://fcm.googleapis.com/fcm/send/opaque#other', 'https://fcm.googleapis.com\\evil.example/fcm/send/opaque']) {
    assert.equal(allowedPushEndpoint(invalid), undefined);
  }
});

test('only a fresh HMAC from the scheduler authorizes the worker', async () => {
  const secret = 'isolated-test-dispatch-only-do-not-use';
  const at = Date.parse('2026-12-14T02:00:00Z');
  const timestamp = String(at / 1000);
  const signature = createHmac('sha256', secret).update(`moimin-web-push:${timestamp}`).digest('hex');
  const valid = new Headers({ 'x-moimin-time': timestamp, 'x-moimin-signature': signature });
  assert.equal(await validateDispatch(new Headers(), secret, at), false);
  assert.equal(await validateDispatch(valid, secret, at), true);
  assert.equal(await validateDispatch(valid, secret, at + 121000), false);
  assert.equal(await validateDispatch(valid, secret + 'other', at), false);
  valid.set('x-moimin-time', String(at / 1000 + 1));
  assert.equal(await validateDispatch(valid, secret, at), false);
});

test('VAPID JWT is signed for the exact subscribed origin and carries no user data', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const authorize = await vapidSigner(jwk, 'https://giry02.github.io/moimin/');
  const auth = await authorize('https://fcm.googleapis.com');
  const [, jwt, pub] = auth.match(/^vapid t=([A-Za-z0-9_.-]+), k=([A-Za-z0-9_-]+)$/);
  const [header, payload, sig] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://giry02.github.io/moimin/');
  assert.deepEqual(Object.keys(claims).sort(), ['aud', 'exp', 'sub']);
  assert.equal(verify('SHA256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), true);
  assert.deepEqual(Buffer.from(pub, 'base64url'), Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]));
});

test('delivery uses an empty payload, rejects redirects and removes only expired push endpoints', async () => {
  const attempts = [];
  const authorize = async origin => `signed only for ${origin}`;
  const retrieve = status => async (url, options) => { attempts.push({ url, options }); return new Response(null, { status }); };
  assert.equal(await deliverPush('https://localhost/secret', authorize, retrieve(201)), 'discard');
  assert.equal(attempts.length, 0);
  for (const [status, outcome] of [[201, 'delivered'], [410, 'expired'], [404, 'expired'], [429, 'retry'], [503, 'retry'], [400, 'discard']]) {
    assert.equal(await deliverPush(fcm, authorize, retrieve(status)), outcome);
  }
  assert.equal(attempts[0].options.body, '');
  assert.equal(attempts[0].options.redirect, 'error');
  assert.deepEqual(attempts[0].options.headers, { Authorization: 'signed only for https://fcm.googleapis.com', TTL: '120', Urgency: 'normal', Topic: 'moimin-inbox' });
});
