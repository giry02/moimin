/**
 * Only the Supabase entry points use this guard. The standalone server obtains
 * the actor from its own database before invoking either routing adapter.
 */
export type RouteAuthSettings = {
  projectUrl: string;
  publicKey: string;
  fetcher?: typeof fetch;
  now?: () => number;
};

type Handler = (request: Request) => Promise<Response>;
const minute = 60000, day = 86400000;

export function memberRoute(handler: Handler, origins: ReadonlySet<string>, {
  projectUrl, publicKey, fetcher = fetch, now = Date.now,
}: RouteAuthSettings): Handler {
  const usage = new Map<string, { minute: number; daily: number; recent: number }>();
  let currentDay = -1;
  return async request => {
    const origin = request.headers.get('Origin');
    // Both inner handlers check allowed origins, OPTIONS and method before reading
    // coordinates. Only an allowed preflight may pass without a member session.
    if (request.method !== 'POST' || !origin || !origins.has(origin)) return handler(request);
    const headers = new Headers({
      'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin',
    });
    const refuse = (status: number, error: string) => Response.json({ error }, { status, headers });
    const authorization = request.headers.get('Authorization');
    if (!authorization || authorization.length > 8192 || !/^Bearer [a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+$/i.test(authorization)) {
      return refuse(401, 'LOGIN_REQUIRED');
    }
    let uid: string;
    try {
      const project = new URL(projectUrl);
      if (project.protocol !== 'https:' || project.username || project.password || !publicKey || publicKey.startsWith('sb_secret_')) {
        return refuse(503, 'AUTH_NOT_CONFIGURED');
      }
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(4000)]);
      const authHeaders = { Authorization: authorization, apikey: publicKey, Accept: 'application/json' };
      const user = await fetcher(new URL('/auth/v1/user', project), {
        headers: authHeaders, signal, redirect: 'error', cache: 'no-store',
      });
      if (!user.ok) {
        await user.body?.cancel();
        return user.status === 401 || user.status === 403 ? refuse(401, 'LOGIN_REQUIRED') : refuse(503, 'AUTH_UNAVAILABLE');
      }
      const identity = await user.json();
      if (identity?.is_anonymous !== false || typeof identity.id !== 'string'
        || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(identity.id)) return refuse(403, 'MEMBER_REQUIRED');
      uid = identity.id;
      const enrolled = await fetcher(new URL('/rest/v1/rpc/moimin_account_is_enrolled', project), {
        method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: '{}', signal, redirect: 'error', cache: 'no-store',
      });
      if (!enrolled.ok) {
        await enrolled.body?.cancel();
        return refuse(503, 'AUTH_UNAVAILABLE');
      }
      if (await enrolled.json() !== true) return refuse(403, 'MEMBER_REQUIRED');
    } catch { return refuse(503, 'AUTH_UNAVAILABLE'); }

    // A per-user ceiling complements the existing shared provider budget. These
    // counters are isolate-local. Do not use them as an account-wide billing cap.
    const instant = now();
    const today = Math.floor(instant / day), slot = Math.floor(instant / minute);
    if (today !== currentDay) { usage.clear(); currentDay = today; }
    if (usage.size >= 5000 && !usage.has(uid)) return refuse(429, 'ROUTE_RATE_LIMITED');
    const counter = usage.get(uid) ?? { minute: slot, daily: 0, recent: 0 };
    if (slot !== counter.minute) { counter.minute = slot; counter.recent = 0; }
    if (counter.daily >= 60 || counter.recent >= 8) {
      const window = counter.daily >= 60 ? day : minute;
      headers.set('Retry-After', String(Math.ceil((window - instant % window) / 1000)));
      return refuse(429, 'ROUTE_RATE_LIMITED');
    }
    counter.recent++;
    counter.daily++;
    usage.set(uid, counter);
    return handler(request);
  };
}
