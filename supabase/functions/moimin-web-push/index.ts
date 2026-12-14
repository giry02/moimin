const encoder = new TextEncoder();
const maxBatch = 32;

interface Job {
  subscription_id: string;
  room_id: string;
  endpoint: string;
  event_id: string;
  lease: string;
}
type Outcome = 'delivered' | 'expired' | 'retry' | 'discard';

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function unbase64url(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), char => char.charCodeAt(0));
}

export function allowedPushEndpoint(raw: string): URL | undefined {
  if (!raw.startsWith('https://') || raw.length > 2048 || /[\s#\\]/.test(raw)) return;
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return;
  const host = url.hostname, path = url.pathname;
  if (host === 'fcm.googleapis.com' && /^\/(?:fcm\/send|wp)\/[A-Za-z0-9_:\-.~%]+$/.test(path) && !url.search) return url;
  if (host === 'updates.push.services.mozilla.com' && /^\/wpush\/v[12]\/[A-Za-z0-9_\-.~%]+$/.test(path) && !url.search) return url;
  if (/^(?:[a-z0-9-]+\.)?webpush\.push\.apple\.com$/.test(host) && /^\/[A-Za-z0-9_\-./~%]+$/.test(path) && !url.search) return url;
  if (/^[a-z0-9-]+\.notify\.windows\.com$/.test(host) && path === '/w/' && url.searchParams.has('token')) return url;
}

export async function validateDispatch(headers: Headers, secret: string, now = Date.now()) {
  const timestamp = headers.get('x-moimin-time') ?? '';
  const signature = headers.get('x-moimin-signature') ?? '';
  if (!/^\d{10}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature) || secret.length < 32
    || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 120) return false;
  const bytes = Uint8Array.from(signature.match(/.{2}/g) ?? [], chunk => parseInt(chunk, 16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode('moimin-web-push:' + timestamp));
}

export async function vapidSigner(jwk: JsonWebKey, subject: string) {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || ![jwk.x, jwk.y, jwk.d].every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value))
    || !/^(https:\/\/|mailto:)/.test(subject)) throw new Error('Web Push configuration is invalid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const coordinates = new Uint8Array(65);
  coordinates.set([4]); coordinates.set(unbase64url(jwk.x!), 1); coordinates.set(unbase64url(jwk.y!), 33);
  const publicKey = base64url(coordinates);
  const header = base64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const byOrigin = new Map<string, Promise<string>>();
  return (origin: string) => {
    const cached = byOrigin.get(origin);
    if (cached) return cached;
    const authorization = (async () => {
      const payload = base64url(encoder.encode(JSON.stringify({ aud: origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: subject })));
      const unsigned = `${header}.${payload}`;
      const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned)));
      return `vapid t=${unsigned}.${base64url(signature)}, k=${publicKey}`;
    })();
    byOrigin.set(origin, authorization);
    return authorization;
  };
}

export async function deliverPush(endpoint: string, authorize: (origin: string) => Promise<string>, fetcher = fetch): Promise<Outcome> {
  const url = allowedPushEndpoint(endpoint);
  if (!url) return 'discard';
  try {
    // RFC 8030 permits empty, user-visible Web Push. The worker displays a fixed message.
    // Reject redirects and allow only known push service origins, never internal addresses.
    const response = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6500),
      headers: { Authorization: await authorize(url.origin), TTL: '120', Urgency: 'normal', Topic: 'moimin-inbox' },
      body: '' });
    await response.body?.cancel();
    if (response.ok) return 'delivered';
    if (response.status === 404 || response.status === 410) return 'expired';
    if (response.status === 429 || response.status >= 500 || response.status === 401 || response.status === 403) return 'retry';
    return 'discard';
  } catch { return 'retry'; }
}

function databaseRpc(url: string, key: string) {
  return async (name: string, body: Record<string, string>) => {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) { await response.body?.cancel(); throw new Error('Push queue request failed'); }
    return name === 'moimin_push_claim' ? await response.json() as Job[] : await response.body?.cancel();
  };
}

async function handle(request: Request) {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const secret = Deno.env.get('MOIMIN_WEB_PUSH_DISPATCH_SECRET') ?? '';
  if (!await validateDispatch(request.headers, secret)) return new Response(null, { status: 401 });
  try {
    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!url || !key) throw new Error('Push API settings unavailable');
    const authorize = await vapidSigner(JSON.parse(Deno.env.get('MOIMIN_WEB_PUSH_VAPID_JWK') ?? '{}'),
      Deno.env.get('MOIMIN_WEB_PUSH_SUBJECT') ?? 'https://giry02.github.io/moimin/');
    const rpc = databaseRpc(url, key);
    const jobs = await rpc('moimin_push_claim', {});
    if (!Array.isArray(jobs) || jobs.length > maxBatch) throw new Error('Unexpected push job count');
    const statuses = await Promise.all(jobs.map(async job => {
      const outcome = await deliverPush(job.endpoint, authorize);
      await rpc('moimin_push_finish', { p_subscription_id: job.subscription_id, p_room_id: job.room_id,
        p_event_id: job.event_id, p_lease: job.lease, p_outcome: outcome });
      return outcome;
    }));
    return Response.json({ delivered: statuses.filter(value => value === 'delivered').length, processed: statuses.length });
  } catch {
    // Do not log endpoints, tokens, or device details. Stalled jobs become eligible again.
    return new Response(null, { status: 503 });
  }
}

if (import.meta.main) Deno.serve(handle);
