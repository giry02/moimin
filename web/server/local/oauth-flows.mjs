import { createHash, randomBytes } from 'node:crypto';
import { validateReturnTo } from '../../src/socialAccountService.ts';
import { createOAuthProviders } from './oauth-providers.mjs';

const life = 600000;
const flowCookie = 'moimin_oauth';
const resultCookie = 'moimin_oauth_result';
const opaque = /^[a-zA-Z0-9_-]{43}$/;
const codePattern = /^[!-~]{1,2048}$/;
const newKey = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const failure = (status, code) => Object.assign(new Error(code), { status, code });
const callbackPath = /^\/api\/account\/oauth\/(kakao|naver|google|apple)\/callback$/;
const startPath = /^\/api\/account\/oauth\/(kakao|naver|google|apple)\/start$/;
export const canLinkProvider = name => ['KAKAO','NAVER','GOOGLE'].includes(name);
const browserCookie = (req, name) => (req.headers.cookie ?? '').split(';').map(item => item.trim())
  .find(item => item.startsWith(name + '='))?.slice(name.length + 1);
const lookupKey = value => typeof value === 'string' && opaque.test(value) ? digest(value) : undefined;

async function appleForm(req) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || '')) throw failure(400, 'oauth-form-invalid');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 16384) throw failure(413, 'oauth-form-too-large');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks, bytes).toString('utf8'));
}

export function createOAuthFlows({ origin, now, settings, state, setCookie, signIn, findIdentity, insertIdentity, acceptsSignup, nativeRequest, linkActor, linkIdentity }) {
  const providers = createOAuthProviders({ ...settings, now });
  const secure = /^https:\/\//.test(origin ?? '') || settings?.allowHttp === true;
  const methods = secure ? providers.methods : [];
  const flows = state.store('oauth-flow');
  const exchangeStates = state.store('oauth-exchange');
  let activeCallbacks = 0;

  function remove(flow) {
    if (!flows.delete(flow.binding, flow)) return false;
    exchangeStates.delete(flow.stateKey);
    return true;
  }
  function expire() {
    state.expire();
  }
  function start(req, res, name, body, linkTarget) {
    if (!methods.includes(name)) throw failure(503, 'oauth-provider-disabled');
    if (body.intent === 'link') {
      if (!canLinkProvider(name) || !linkTarget) throw failure(400, 'oauth-link-provider');
    } else if (body.intent !== 'login' && body.intent !== 'signup') throw failure(400, 'oauth-intent-invalid');
    if (flows.count() >= 1000) throw failure(429, 'busy');
    let returnTo;
    try { returnTo = validateReturnTo(body.returnTo); }
    catch { throw failure(400, 'oauth-return-invalid'); }
    // The installed web application always starts on its own origin and route.
    if (new URL(returnTo, origin).origin !== origin) throw failure(400, 'oauth-return-invalid');
    const native = nativeRequest(req);
    const binding = newKey();
    const state = newKey();
    const flow = { provider: name, binding: digest(binding), stateKey: digest(state), native, returnTo,
      nonce: newKey(), verifier: newKey(), redirectUri: origin + '/api/account/oauth/' + name.toLowerCase() + '/callback',
      status: 'PENDING', until: now() + life, ...(linkTarget ? { linkTarget } : {}) };
    flows.set(flow.binding, flow, linkTarget?.userId);
    exchangeStates.set(flow.stateKey, { binding: flow.binding, until: flow.until }, linkTarget?.userId);
    if (!native) {
      const previous = flows.get(lookupKey(browserCookie(req, flowCookie)));
      if (previous && !previous.native) remove(previous);
      setCookie(req, res, binding, flowCookie, life / 1000);
      setCookie(req, res, '', resultCookie);
    }
    return { authorizeUrl: providers.authorize(name, { ...flow, state }), ...(native ? { challenge: binding } : {}) };
  }
  async function callback(req, res, url) {
    const provider = callbackPath.exec(url.pathname)?.[1].toUpperCase();
    const apple = provider === 'APPLE';
    if (!methods.includes(provider) || req.method !== (apple ? 'POST' : 'GET')) throw failure(404, 'oauth-callback-unavailable');
    expire();
    const form = apple ? await appleForm(req) : url.searchParams;
    const states = form.getAll('state');
    const exchange = states.length === 1 && exchangeStates.get(lookupKey(states[0]));
    const flow = exchange && flows.get(exchange.binding);
    if (!flow || flow.provider !== provider || flow.until <= now()) throw failure(400, 'oauth-state-invalid');
    // Consume callback state before exchanging any code; this also prevents overlapping requests.
    if (!exchangeStates.delete(flow.stateKey, exchange)) throw failure(400, 'oauth-state-invalid');
    const result = { ...flow };
    const codes = form.getAll('code');
    if (!form.has('error') && codes.length === 1 && codePattern.test(codes[0]) && activeCallbacks < 12) {
      activeCallbacks++;
      try {
        result.profile = await providers.exchange(provider, { ...flow, state: states[0] }, codes[0]);
        result.status = 'READY';
      } catch { result.status = 'FAILED'; }
      finally { activeCallbacks--; }
    } else result.status = 'FAILED';
    const receipt = flow.native ? undefined : newKey();
    if (receipt) result.receipt = digest(receipt);
    if (!flows.replace(flow.binding, flow, result)) throw failure(400, 'oauth-state-expired');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (flow.native) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>스팟인모임 계정</title><main><h1>스팟인모임 계정</h1><p>앱에서 로그인 결과를 확인해 주세요.</p><a href="moimin-auth://return">스팟인모임으로 돌아가기</a></main></html>');
      return;
    }
    setCookie(req, res, receipt, resultCookie, life / 1000);
    res.writeHead(303, { Location: flow.returnTo });
    res.end();
  }
  function findFlow(req, challenge) {
    const native = nativeRequest(req);
    const flow = flows.get(lookupKey(native ? challenge : browserCookie(req, flowCookie)));
    if (!flow || flow.native !== native || flow.until <= now()) return;
    if (!native && (!flow.receipt || flow.receipt !== lookupKey(browserCookie(req, resultCookie)))) return;
    return flow;
  }
  function clear(req, res, flow) {
    if (!remove(flow)) return false;
    if (!flow.native) {
      setCookie(req, res, '', flowCookie);
      setCookie(req, res, '', resultCookie);
    }
    return true;
  }
  function session(req, res, challenge) {
    const flow = findFlow(req, challenge);
    if (!flow) return;
    if (flow.linkTarget) {
      try { const current = linkActor(req);
        if (current.userId !== flow.linkTarget.userId || current.sessionDigest !== flow.linkTarget.sessionDigest) throw failure(403, 'oauth-link-binding');
      } catch(error) { if(flow.native) throw error; clear(req,res,flow);return {state:'LINK_FAILED'}; }
    }
    if (flow.status === 'PENDING' || flow.status === 'ENROLLING') return;
    if (flow.status === 'FAILED') {
      clear(req, res, flow);
      return flow.linkTarget&&!flow.native?{state:'LINK_FAILED'}:{ state: 'GUEST', authError: 'OAUTH_FAILED' };
    }
    if (flow.linkTarget) {
      try {
        if (flow.profile?.provider !== flow.provider) throw failure(403, 'oauth-link-binding');
        linkIdentity(req, flow.profile, flow.linkTarget, () => {
          if (!clear(req, res, flow)) throw failure(400, 'oauth-state-expired');
        });
      } catch (error) {
        if (error?.status === 409) clear(req, res, flow);
        if (!flow.native && error?.status===409) return {state:'LINK_FAILED'};
        throw error;
      }
      return { state: 'LINKED', provider: flow.provider };
    }
    const user = findIdentity(flow.profile);
    if (!user) {
      if (!acceptsSignup()) {
        clear(req, res, flow);
        return { state: 'GUEST', authError: 'OAUTH_SIGNUP_UNAVAILABLE' };
      }
      return { state: 'PENDING_SIGNUP', provider: flow.provider };
    }
    if (!clear(req, res, flow)) throw failure(400, 'oauth-state-expired');
    return { state: 'SIGNED_IN', ...(flow.native ? signIn(req, res, user) : { user: signIn(req, res, user) }) };
  }
  function enroll(req, res, body, consent) {
    const flow = findFlow(req, body.challenge);
    if (!flow || flow.linkTarget || flow.status !== 'READY' || !acceptsSignup()) throw failure(403, 'oauth-enrollment-invalid');
    if (body.expectedProvider !== undefined && body.expectedProvider !== flow.provider) throw failure(400, 'oauth-provider-mismatch');
    const claimed = { ...flow, status: 'ENROLLING' };
    if (!flows.replace(flow.binding, flow, claimed)) throw failure(403, 'oauth-enrollment-invalid');
    try {
      const user = findIdentity(flow.profile) ?? insertIdentity(flow.profile, consent);
      if (!clear(req, res, claimed)) throw failure(400, 'oauth-state-expired');
      return signIn(req, res, user);
    } catch (error) {
      flows.replace(flow.binding, claimed, flow);
      throw error;
    }
  }
  function cancel(req, res) {
    const flow = flows.get(lookupKey(browserCookie(req, flowCookie)));
    if (flow && !flow.native) clear(req, res, flow);
  }
  function clearLinks(userId) {
    exchangeStates.deleteSubject(userId);
    flows.deleteSubject(userId);
  }
  return { methods, startPath, start, callbackPath, callback, session, enroll, expire, cancel, clearLinks };
}
