import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthenticatedDayRoute } from '../../supabase/functions/moimin-day-route/index.ts';
import { createAuthenticatedPlaceDirections } from '../../supabase/functions/moimin-place-directions/index.ts';

const projectUrl = 'https://project.supabase.co';
const origin = 'https://giry02.github.io';
const first = { lat: 35.157, lng: 129.142 };
const last = { lat: 35.161, lng: 129.17 };
const bearer = 'Bearer fixture.session.signature';
const identity = { id: '53408955-803e-42c9-87a0-b5a288774cbe', is_anonymous: false };

for (const [name, factory, body] of [
  ['day', createAuthenticatedDayRoute, { stops: [{ id: 'from', ...first }, { id: 'to', ...last }] }],
  ['directions', createAuthenticatedPlaceDirections, { mode: 'walking', origin: first, destination: last }],
]) {
  const request = (authorization = bearer, extra = {}) => new Request(projectUrl, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Authorization: authorization, ...extra },
    body: JSON.stringify(body),
  });
  test(name + ' Edge guard rejects guests, unverified sessions, anonymous users and incomplete enrollment before provider use', async () => {
    let mode = 'invalid', authCalls = 0, providerCalls = 0;
    const handle = factory({ apiKey: 'server-only', fetcher: async () => { providerCalls++; return Response.json({}); } }, {
      projectUrl, publicKey: 'project-public',
      fetcher: async (url, init) => {
        authCalls++;
        assert.equal(url.origin, projectUrl);
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers.Authorization, bearer);
        assert.equal(init.headers.apikey, 'project-public');
        if (url.pathname === '/auth/v1/user') {
          if (mode === 'invalid') return new Response('internal-detail', { status: 401 });
          if (mode === 'down') throw new Error('internal-detail');
          return Response.json({ ...identity, is_anonymous: mode === 'anonymous' });
        }
        assert.equal(url.pathname, '/rest/v1/rpc/moimin_account_is_enrolled');
        assert.equal(init.body, '{}');
        return Response.json(false);
      },
    });
    const preflight = await handle(new Request(projectUrl, { method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } }));
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /Authorization/);
    assert.equal((await handle(request(''))).status, 401);
    assert.equal((await handle(request('Bearer invalid'))).status, 401);
    assert.equal((await handle(request(bearer, { Origin: 'https://anywhere.example' }))).status, 403);
    assert.equal(authCalls, 0);
    for (const [state, status] of [['invalid', 401], ['anonymous', 403], ['unenrolled', 403], ['down', 503]]) {
      mode = state;
      const response = await handle(request());
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
      assert.ok(!(await response.text()).includes('internal-detail'));
    }
    assert.equal(authCalls, 5);
    assert.equal(providerCalls, 0);
  });
  test(name + ' Edge guard enforces a per-member allowance, including across renewed access tokens', async () => {
    let calls = 0;
    let uid = identity.id;
    const handle = factory({ apiKey: 'server-only', fetcher: async (_url, init) => {
      calls++;
      assert.equal(new Headers(init.headers).get('Authorization'), 'KakaoAK server-only');
      return Response.json({}); // Deliberately malformed provider payload.
    } }, { projectUrl, publicKey: 'project-public', now: () => 0,
      fetcher: async url => Response.json(url.pathname === '/auth/v1/user' ? { ...identity, id: uid } : true) });
    for (let i = 0; i < 8; i++) assert.equal((await handle(request())).status, 502);
    const limited = await handle(request('Bearer another.session.signature'));
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('Retry-After'), '60');
    assert.equal(calls, 8);
    uid = '1d3fe48c-b62c-4fc4-8f72-fe7806fe94ec';
    assert.equal((await handle(request())).status, 502);
    assert.equal(calls, 9);
  });
}
