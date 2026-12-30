import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeVercelRequestUrl } from '../../api/moimin-handler.mjs';

test('Vercel forwards API paths using one reserved parameter and keeps application filters intact', () => {
  const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.rewrites[0], {
    source: '/api/:__moimin_route*',
    destination: '/api/moimin-handler?__moimin_route=:__moimin_route*',
  });
  assert.equal(normalizeVercelRequestUrl('/api/admin/security/status?__moimin_route=admin%2Fsecurity%2Fstatus'),
    '/api/admin/security/status');
  assert.equal(normalizeVercelRequestUrl('/api/moimin-handler?__moimin_route=admin%2Fcommerce&kind=TOUR&kind=AD&path=extra&__moimin_route=admin%2Fcommerce'),
    '/api/admin/commerce?kind=TOUR&kind=AD&path=extra');
  assert.equal(normalizeVercelRequestUrl('/api/moimin-handler?__moimin_route=account%2Foauth%2Fkakao%2Fcallback&code=one&state=two'),
    '/api/account/oauth/kakao/callback?code=one&state=two');
  assert.equal(normalizeVercelRequestUrl('/healthz?__moimin_route=healthz'), '/api/healthz');
  assert.equal(normalizeVercelRequestUrl('/api/moimin-handler?__moimin_route=healthz&__moimin_route=admin%2Fsecurity%2Fstatus'), null);
  assert.equal(normalizeVercelRequestUrl('/api/moimin-handler?__moimin_route=..%2Fhealthz'), null);
});
