import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

const endpoints = {
  KAKAO: { authorize: 'https://kauth.kakao.com/oauth/authorize', token: 'https://kauth.kakao.com/oauth/token',
    issuers: ['https://kauth.kakao.com'], jwks: 'https://kauth.kakao.com/.well-known/jwks.json', scope: 'openid', pkce: true },
  NAVER: { authorize: 'https://nid.naver.com/oauth2.0/authorize', token: 'https://nid.naver.com/oauth2.0/token',
    profile: 'https://openapi.naver.com/v1/nid/me' },
  GOOGLE: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    issuers: ['https://accounts.google.com', 'accounts.google.com'], jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    scope: 'openid email profile', pkce: true },
  APPLE: { authorize: 'https://appleid.apple.com/auth/authorize', token: 'https://appleid.apple.com/auth/token',
    issuers: ['https://appleid.apple.com'], jwks: 'https://appleid.apple.com/auth/keys', scope: 'email', formPost: true },
};

const invalidProvider = () => new Error('oauth-provider-response-invalid');
const credential = (value, max = 1024) => typeof value === 'string' && value.length > 0 && value.length <= max && /^[!-~]+$/.test(value);
const pack = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwtPart = value => JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
const identity = (value, max = 200) => typeof value === 'string' && value.trim() && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const visibleName = value => identity(value) ? value.trim().slice(0, 40) : '모이민 회원';
const email = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
const verifiedEmail = value => value === true || value === 'true';

function providerConfigs(env) {
  const configured = {};
  for (const [name, endpoint] of Object.entries(endpoints)) {
    const prefix = 'MOIMIN_OAUTH_' + name + '_';
    const clientId = env[prefix + 'CLIENT_ID'];
    const clientSecret = env[prefix + 'CLIENT_SECRET'];
    if (!credential(clientId, 300)) continue;
    if (name !== 'APPLE') {
      if (credential(clientSecret)) configured[name] = { ...endpoint, clientId, clientSecret };
      continue;
    }
    const teamId = env[prefix + 'TEAM_ID'], keyId = env[prefix + 'KEY_ID'];
    const keyFile = env[prefix + 'PRIVATE_KEY_FILE'], keyPem = env[prefix + 'PRIVATE_KEY_PEM'];
    if (!/^[A-Z0-9]{10}$/.test(teamId ?? '') || !/^[A-Z0-9]{10}$/.test(keyId ?? '') || !(keyFile || keyPem)) continue;
    if (keyFile && keyPem) throw new Error('ambiguous-apple-signing-key');
    const privateKey = createPrivateKey(keyPem || readFileSync(keyFile));
    if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error('invalid-apple-signing-key');
    configured[name] = { ...endpoint, clientId, teamId, keyId, privateKey };
  }
  return configured;
}

function appleSecret(config, now) {
  const current = Math.floor(now() / 1000);
  const header = pack({ alg: 'ES256', kid: config.keyId });
  const claims = pack({ iss: config.teamId, iat: current, exp: current + 300, aud: 'https://appleid.apple.com', sub: config.clientId });
  const message = header + '.' + claims;
  return message + '.' + sign('sha256', Buffer.from(message), { key: config.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}

async function boundedJson(fetcher, url, options = {}) {
  const response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 131072) {
    await response.body?.cancel();
    throw invalidProvider();
  }
  const reader = response.body.getReader();
  const bytes = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 131072) throw invalidProvider();
      bytes.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  const body = JSON.parse(Buffer.concat(bytes, total).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalidProvider();
  return body;
}

function validClaims(claims, config, nonce, now) {
  const second = Math.floor(now() / 1000);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  return config.issuers.includes(claims.iss) && audience.includes(config.clientId)
    && (!claims.azp && audience.length === 1 || claims.azp === config.clientId)
    && Number.isInteger(claims.exp) && claims.exp > second && Number.isInteger(claims.iat)
    && claims.iat <= second + 60 && claims.iat >= second - 900
    && (claims.nbf === undefined || Number.isInteger(claims.nbf) && claims.nbf <= second)
    && claims.nonce === nonce && identity(claims.sub);
}

export function createOAuthProviders({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  const configs = providerConfigs(env);
  const keys = new Map();
  async function fetchKeys(url) {
    const existing = keys.get(url);
    if (existing?.promise) return existing.promise;
    const entry = { keys: existing?.keys ?? [], at: now() };
    const promise = boundedJson(fetcher, url).then(value => {
      if (!Array.isArray(value.keys) || value.keys.length > 30) throw invalidProvider();
      entry.keys = value.keys;
      return entry;
    }).finally(() => { delete entry.promise; });
    entry.promise = promise;
    keys.set(url, entry);
    return promise;
  }
  async function readIdToken(raw, config, nonce) {
    if (typeof raw !== 'string' || raw.length > 16000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(raw)) throw invalidProvider();
    const [header, payload, signature] = raw.split('.');
    const hints = jwtPart(header);
    if (hints.alg !== 'RS256' || !credential(hints.kid, 200) || hints.crit !== undefined) throw invalidProvider();
    let entry = keys.get(config.jwks);
    if (!entry || now() - entry.at >= 300000 || !entry.keys.some(jwk => jwk?.kid === hints.kid) && now() - entry.at >= 30000) {
      entry = await fetchKeys(config.jwks);
    } else if (entry.promise) entry = await entry.promise;
    const selected = entry.keys.filter(jwk => jwk?.kid === hints.kid && jwk.kty === 'RSA'
      && (!jwk.alg || jwk.alg === 'RS256') && (!jwk.use || jwk.use === 'sig'));
    if (selected.length !== 1) throw invalidProvider();
    const key = createPublicKey({ key: selected[0], format: 'jwk' });
    if (!verify('RSA-SHA256', Buffer.from(header + '.' + payload), key, Buffer.from(signature, 'base64url'))) throw invalidProvider();
    const claims = jwtPart(payload);
    if (!validClaims(claims, config, nonce, now)) throw invalidProvider();
    return claims;
  }
  function authorize(name, flow) {
    const config = configs[name];
    const direct = new URL(config.authorize);
    const p = direct.searchParams;
    p.set('client_id', config.clientId);
    p.set('response_type', 'code');
    p.set('redirect_uri', flow.redirectUri);
    p.set('state', flow.state);
    if (config.scope) p.set('scope', config.scope);
    if (config.issuers) p.set('nonce', flow.nonce);
    if (config.formPost) p.set('response_mode', 'form_post');
    if (name === 'GOOGLE') p.set('prompt', 'select_account');
    if (config.pkce) {
      p.set('code_challenge_method', 'S256');
      p.set('code_challenge', createHash('sha256').update(flow.verifier).digest('base64url'));
    }
    return direct.href;
  }
  async function exchange(name, flow, code) {
    const config = configs[name];
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: config.clientId,
      client_secret: name === 'APPLE' ? appleSecret(config, now) : config.clientSecret });
    if (name === 'NAVER') body.set('state', flow.state);
    else body.set('redirect_uri', flow.redirectUri);
    if (config.pkce) body.set('code_verifier', flow.verifier);
    const tokens = await boundedJson(fetcher, config.token, {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    });
    if (name === 'NAVER') {
      if (!credential(tokens.access_token, 4096) || !/^bearer$/i.test(tokens.token_type)) throw invalidProvider();
      const profile = await boundedJson(fetcher, config.profile, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + tokens.access_token } });
      if (profile.resultcode !== '00' || !identity(profile.response?.id)) throw invalidProvider();
      return { provider: name, subject: profile.response.id, displayName: visibleName(profile.response.nickname || profile.response.name), email: null };
    }
    const claims = await readIdToken(tokens.id_token, config, flow.nonce);
    return { provider: name, subject: claims.sub, displayName: visibleName(claims.name || claims.nickname),
      email: verifiedEmail(claims.email_verified) ? email(claims.email) : null };
  }
  return { methods: Object.keys(configs), authorize, exchange };
}
