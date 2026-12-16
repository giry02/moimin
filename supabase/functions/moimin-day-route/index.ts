import { memberRoute, type RouteAuthSettings } from '../_shared/routeMember.ts';

const browserOrigins = new Set([
  'https://giry02.github.io',
  'https://127.0.0.1:5216',
  'http://127.0.0.1:5216',
  'http://127.0.0.1:5217',
  'http://127.0.0.1:5218',
]);
const kakaoHost = 'https://apis-navi.kakaomobility.com';
const maxStops = 32;
const maxGetStops = 7;
const maxRequestBytes = 8_192;
const maxProviderBytes = 8 * 1024 * 1024;
const maxMapPoints = 20_000;
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

type Point = [lng: number, lat: number];
type Stop = { id: string; lat: number; lng: number };
type Leg = { fromId: string; toId: string; distanceKm: number; minutes: number };

class RouteFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;

  constructor(status: number, code: string, retryAfter?: number) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (value: unknown, lower: number, upper: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && lower <= value && value <= upper;
const koreanPosition = (lng: unknown, lat: unknown) => within(lng, 123, 133) && within(lat, 32, 40);
const samePosition = (left: Stop, right: Stop) => left.lat === right.lat && left.lng === right.lng;
const providerFailure = () => new RouteFailure(502, 'ROUTING_UNAVAILABLE');
const jsonMedia = (type: string | null) => type?.split(';', 1)[0].trim().toLowerCase() === 'application/json';

async function boundedJson(message: Request | Response, maximum: number, invalid: RouteFailure, oversized = invalid): Promise<unknown> {
  if (!message.body) throw invalid;
  if (Number(message.headers.get('Content-Length')) > maximum) {
    await message.body.cancel().catch(() => {});
    throw oversized;
  }
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) {
        await reader.cancel().catch(() => {});
        throw oversized;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); }
  catch { throw invalid; }
}

function readStops(input: unknown): Stop[] {
  const invalid = new RouteFailure(400, 'INVALID_STOPS');
  if (!record(input) || Object.keys(input).length !== 1 || !Array.isArray(input.stops) ||
    input.stops.length < 2 || input.stops.length > maxStops) throw invalid;

  const ids = new Set<string>();
  return input.stops.map(stop => {
    if (!record(stop) || Object.keys(stop).length !== 3 || typeof stop.id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(stop.id) || ids.has(stop.id) ||
      !within(stop.lat, 32, 40) || !within(stop.lng, 123, 133)) throw invalid;
    ids.add(stop.id);
    return { id: stop.id, lat: stop.lat, lng: stop.lng };
  });
}

function beelineKm(from: Stop, to: Stop): number {
  const rad = Math.PI / 180;
  const halfLat = (to.lat - from.lat) * rad / 2;
  const halfLng = (to.lng - from.lng) * rad / 2;
  const value = Math.sin(halfLat) ** 2 + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(halfLng) ** 2;
  return 12_742 * Math.asin(Math.sqrt(Math.min(1, value)));
}

function routeRequest(stops: Stop[], key: string, signal: AbortSignal): [URL, RequestInit] {
  const origin = stops[0], destination = stops[stops.length - 1], waypoints = stops.slice(1, -1);
  const headers = new Headers({ Authorization: `KakaoAK ${key}`, Accept: 'application/json' });
  const options = { priority: 'RECOMMEND', alternatives: false, road_details: false, summary: false };
  if (stops.length <= maxGetStops) {
    const csv = (stop: Stop) => `${stop.lng},${stop.lat}`;
    const url = new URL('/v1/directions', kakaoHost);
    url.search = new URLSearchParams({
      origin: csv(origin), destination: csv(destination),
      ...(waypoints.length ? { waypoints: waypoints.map(csv).join('|') } : {}),
      priority: options.priority, summary: 'false', alternatives: 'false', road_details: 'false',
    }).toString();
    return [url, { method: 'GET', redirect: 'error', signal, headers }];
  }
  headers.set('Content-Type', 'application/json');
  const xy = (stop: Stop) => ({ x: stop.lng, y: stop.lat });
  return [new URL('/v1/waypoints/directions', kakaoHost), {
    method: 'POST', redirect: 'error', signal, headers,
    body: JSON.stringify({ origin: xy(origin), destination: xy(destination), waypoints: waypoints.map(xy), ...options }),
  }];
}

function roadPoints(roads: unknown): Point[] {
  if (!Array.isArray(roads)) throw providerFailure();
  const points: Point[] = [];
  for (const road of roads) {
    if (!record(road) || !Array.isArray(road.vertexes) || road.vertexes.length % 2 !== 0) throw providerFailure();
    for (let index = 0; index < road.vertexes.length; index += 2) {
      const [lng, lat] = [road.vertexes[index], road.vertexes[index + 1]];
      if (!koreanPosition(lng, lat)) throw providerFailure();
      const last = points.at(-1);
      if (!last || last[0] !== lng || last[1] !== lat) points.push([lng, lat]);
    }
  }
  return points;
}

function routeResult(payload: unknown, stops: Stop[], sectionCount: number) {
  if (!record(payload) || !Array.isArray(payload.routes) || payload.routes.length !== 1 || !record(payload.routes[0])) throw providerFailure();
  const { result_code, sections } = payload.routes[0];
  if (typeof result_code !== 'number' || !Number.isInteger(result_code)) throw providerFailure();
  if (result_code !== 0) throw new RouteFailure(404, 'NO_ROAD_ROUTE');
  if (!Array.isArray(sections) || sections.length !== sectionCount) throw providerFailure();

  let nextSection = 0;
  let distanceMeters = 0;
  const geometry: Point[][] = [];
  const legs: Leg[] = stops.slice(1).map((to, index) => {
    const from = stops[index];
    const ids = { fromId: from.id, toId: to.id };
    if (samePosition(from, to)) return { ...ids, distanceKm: 0, minutes: 0 };
    const section = sections[nextSection++];
    if (!record(section) || !within(section.distance, 0, 1_500_000) || !within(section.duration, 0, 7 * 24 * 3600)) throw providerFailure();
    const points = roadPoints(section.roads);
    if (section.distance > 0 && points.length < 2) throw providerFailure();
    geometry.push(points);
    distanceMeters += section.distance;
    return { ...ids, distanceKm: section.distance / 1000, minutes: section.duration / 60 };
  });
  if (!(distanceMeters > 0) || distanceMeters >= 1_500_000) throw new RouteFailure(404, 'NO_ROAD_ROUTE');

  // Keep each section's endpoints when reducing long road shapes, including waypoint boundaries.
  const pointCount = geometry.reduce((sum, points) => sum + points.length, 0);
  const stride = Math.max(1, Math.ceil(pointCount / (maxMapPoints - 2 * geometry.length)));
  const coordinates: Point[] = [];
  for (const points of geometry) {
    points.forEach((point, index) => {
      if (index % stride !== 0 && index !== points.length - 1) return;
      const last = coordinates.at(-1);
      if (!last || last[0] !== point[0] || last[1] !== point[1]) coordinates.push(point);
    });
  }
  if (coordinates.length < 2 || coordinates.length > maxMapPoints) throw providerFailure();
  return { coordinates, legs, distanceKm: distanceMeters / 1000, provider: 'KAKAO' };
}

type RouteOptions = {
  apiKey: string;
  fetcher?: typeof fetch;
  now?: () => number;
  minuteLimit?: number;
  dailyLimit?: number;
  concurrentLimit?: number;
  timeoutMs?: number;
};

export function createDayRouteHandler({
  apiKey, fetcher = fetch, now = Date.now, minuteLimit = 24, dailyLimit = 240, concurrentLimit = 4, timeoutMs = 6500,
}: RouteOptions) {
  const key = apiKey.trim();
  // These buckets bound this isolate without storing visitor identities or trusting a forwarded IP.
  // Kakao app quotas remain the distributed usage ceiling across Edge isolates.
  let minuteWindow = -1, dayWindow = -1, recent = 0, today = 0, active = 0, cooldownUntil = 0;

  const cooldown = (retryAfter: string | null, fallbackSeconds: number) => {
    const requested = retryAfter && /^\d{1,5}$/.test(retryAfter) ? Number(retryAfter) : fallbackSeconds;
    const seconds = Math.max(fallbackSeconds, Math.min(3600, requested));
    cooldownUntil = Math.max(cooldownUntil, now() + seconds * 1000);
    return new RouteFailure(429, 'ROUTE_RATE_LIMITED', seconds);
  };

  return async (request: Request): Promise<Response> => {
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin', 'X-Content-Type-Options': 'nosniff' });
    const origin = request.headers.get('Origin');
    const failure = (error: RouteFailure) => {
      if (error.retryAfter) headers.set('Retry-After', String(error.retryAfter));
      return Response.json({ error: error.code }, { status: error.status, headers });
    };
    if (!origin || !browserOrigins.has(origin)) return failure(new RouteFailure(403, 'ORIGIN_NOT_ALLOWED'));
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Expose-Headers', 'Retry-After');
    if (request.method === 'OPTIONS' && request.headers.get('Access-Control-Request-Method') === 'POST') {
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, apikey');
      headers.set('Access-Control-Max-Age', '600');
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'POST') {
      headers.set('Allow', 'POST, OPTIONS');
      return failure(new RouteFailure(405, 'POST_REQUIRED'));
    }
    if (!jsonMedia(request.headers.get('Content-Type'))) return failure(new RouteFailure(415, 'JSON_REQUIRED'));
    if (!key) return failure(new RouteFailure(503, 'ROUTING_NOT_CONFIGURED'));

    let counted = false;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const invalid = new RouteFailure(400, 'INVALID_STOPS');
      const stops = readStops(await boundedJson(request, maxRequestBytes, invalid, new RouteFailure(413, 'REQUEST_TOO_LARGE')));
      const drivingStops = stops.filter((stop, index) => index === 0 || !samePosition(stops[index - 1], stop));
      const minimumKm = drivingStops.slice(1).reduce((km, stop, i) => km + beelineKm(drivingStops[i], stop), 0);
      if (drivingStops.length < 2 || minimumKm >= 1500) throw new RouteFailure(404, 'NO_ROAD_ROUTE');

      const instant = now();
      const thisMinute = Math.floor(instant / minuteMs), thisDay = Math.floor(instant / dayMs);
      if (minuteWindow !== thisMinute) { minuteWindow = thisMinute; recent = 0; }
      if (dayWindow !== thisDay) { dayWindow = thisDay; today = 0; }
      if (instant < cooldownUntil) throw new RouteFailure(429, 'ROUTE_RATE_LIMITED', Math.ceil((cooldownUntil - instant) / 1000));
      if (today >= dailyLimit) throw new RouteFailure(429, 'ROUTE_RATE_LIMITED', Math.ceil((dayMs - instant % dayMs) / 1000));
      if (recent >= minuteLimit) throw new RouteFailure(429, 'ROUTE_RATE_LIMITED', Math.ceil((minuteMs - instant % minuteMs) / 1000));
      if (active >= concurrentLimit) throw new RouteFailure(429, 'ROUTE_RATE_LIMITED', 5);
      const signal = AbortSignal.any([request.signal, timeout]);
      signal.throwIfAborted();
      recent++;
      today++;
      active++;
      counted = true;

      const upstream = await fetcher(...routeRequest(drivingStops, key, signal));
      if (upstream.status === 429) {
        await upstream.body?.cancel().catch(() => {});
        throw cooldown(upstream.headers.get('Retry-After'), 60);
      }
      if (upstream.status === 400 && jsonMedia(upstream.headers.get('Content-Type'))) {
        const rejection = await boundedJson(upstream, 4096, providerFailure());
        if (record(rejection) && rejection.code === -10) throw cooldown(upstream.headers.get('Retry-After'), 300);
        throw providerFailure();
      }
      if (!upstream.ok || !jsonMedia(upstream.headers.get('Content-Type'))) {
        await upstream.body?.cancel().catch(() => {});
        throw providerFailure();
      }
      const payload = await boundedJson(upstream, maxProviderBytes, providerFailure());
      return Response.json(routeResult(payload, stops, drivingStops.length - 1), { headers });
    } catch (error) {
      if (error instanceof RouteFailure) return failure(error);
      if (timeout.aborted) return failure(new RouteFailure(504, 'ROUTING_TIMEOUT'));
      return failure(providerFailure());
    } finally {
      if (counted) active--;
    }
  };
}

export function createAuthenticatedDayRoute(options: RouteOptions, auth: RouteAuthSettings) {
  return memberRoute(createDayRouteHandler(options), browserOrigins, auth);
}

if (typeof Deno !== 'undefined') {
  Deno.serve(createAuthenticatedDayRoute({ apiKey: Deno.env.get('SPOTLOG_KAKAO_REST_API_KEY') ?? '' }, {
    projectUrl: Deno.env.get('SUPABASE_URL') ?? '', publicKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  }));
}
