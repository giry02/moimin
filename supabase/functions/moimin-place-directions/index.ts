import { memberRoute, type RouteAuthSettings } from '../_shared/routeMember.ts';

const browserOrigins = new Set([
  'https://giry02.github.io',
  'https://127.0.0.1:5216',
  'http://127.0.0.1:5216',
  'http://127.0.0.1:5217',
  'http://127.0.0.1:5218',
]);
const endpoints = {
  walking: 'https://dapi.kakao.com/v2/routing/walk',
  transit: 'https://dapi.kakao.com/v2/routing/publictraffic',
} as const;
const routeUnavailable = {
  walking: new Set(['SAME_POINT', 'START_LINK_NOT_FOUND', 'END_LINK_NOT_FOUND', 'TOO_MANY_SEARCH_LINK', 'TOO_FAR_AWAY', 'ROUTE_RESULT_NOT_FOUND']),
  transit: new Set(['STARTNODES_NULL', 'ENDNODES_NULL', 'EQUAL_POINTS', 'NO_RESULTS']),
};
const maxGeometry = 20_000;
const maxTransitRoutes = 5;
const maxNativeResponseBytes = 4 * 1024 * 1024;
const utf8 = new TextEncoder();
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;

type Mode = keyof typeof endpoints;
type Coordinate = { lng: number; lat: number };
type Point = [lng: number, lat: number];

class DirectionsFailure extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  constructor(status: number, code: string, retryAfter?: number) {
    super(code);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (value: unknown, lower: number, upper: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= lower && value <= upper;
const jsonMedia = (value: string | null) => value?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
const unavailable = () => new DirectionsFailure(502, 'PROVIDER_UNAVAILABLE');
const noRoute = () => new DirectionsFailure(404, 'NO_ROUTE');
const invalidInput = (status = 400) => new DirectionsFailure(status, 'INVALID_REQUEST');

async function boundedJson(message: Request | Response, limit: number, invalid: DirectionsFailure, oversized = invalid): Promise<unknown> {
  if (!message.body) throw invalid;
  if (Number(message.headers.get('Content-Length')) > limit) {
    await message.body.cancel().catch(() => {});
    throw oversized;
  }
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw oversized;
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error instanceof DirectionsFailure ? error : invalid;
  } finally { reader.releaseLock(); }
}

function readInput(payload: unknown): { mode: Mode; origin: Coordinate; destination: Coordinate } {
  const parseCoordinate = (value: unknown): Coordinate => {
    if (!record(value) || Object.keys(value).length !== 2 || !within(value.lng, 123, 133) || !within(value.lat, 32, 40)) throw invalidInput();
    return { lng: value.lng, lat: value.lat };
  };
  if (!record(payload) || Object.keys(payload).length !== 3 || (payload.mode !== 'walking' && payload.mode !== 'transit')) throw invalidInput();
  const origin = parseCoordinate(payload.origin), destination = parseCoordinate(payload.destination);
  if (origin.lng === destination.lng && origin.lat === destination.lat) throw noRoute();
  return { mode: payload.mode, origin, destination };
}

function routePoints(values: Iterable<unknown>): Point[] {
  const points: Point[] = [];
  for (const value of values) {
    if (!Array.isArray(value) || value.length !== 2 || !within(value[0], 123, 133) || !within(value[1], 32, 40)) throw unavailable();
    const [lng, lat] = value;
    const last = points.at(-1);
    if (!last || last[0] !== lng || last[1] !== lat) points.push([lng, lat]);
  }
  if (points.length <= maxGeometry) return points;
  const last = points.length - 1, stride = Math.ceil(last / (maxGeometry - 1));
  return points.filter((_, index) => index === last || index % stride === 0);
}

function stepPoints(step: Record<string, unknown>): unknown[] {
  if (step.path === undefined || step.path === null) return [];
  if (!record(step.path) || !Array.isArray(step.path.points)) throw unavailable();
  return step.path.points;
}

function baseResult(properties: unknown, geometry: Point[]) {
  if (!record(properties) || !within(properties.totalDistance, 1, 1_500_000) ||
    !within(properties.totalTime, 0, 7 * 24 * 3600) || geometry.length < 2) throw unavailable();
  return { provider: 'kakao', distanceMeters: properties.totalDistance, durationSeconds: properties.totalTime, geometry };
}

function walkingResult(route: unknown) {
  if (!record(route) || !Array.isArray(route.legs) || !route.legs.length) throw unavailable();
  const steps: Array<{ mode: 'WALKING'; guidance: string; distanceMeters: number; durationSeconds: number; geometry: Point[] }> = [];
  const geometry: Point[][] = [];
  for (const leg of route.legs) {
    if (!record(leg) || !Array.isArray(leg.steps)) throw unavailable();
    for (const step of leg.steps) {
      if (!record(step)) throw unavailable();
      const points = routePoints(stepPoints(step));
      geometry.push(points);
      if (steps.length >= 128 || !record(step.properties)) continue;
      const { distance, time, guidance } = step.properties;
      if (!within(distance, 0, 1_500_000) || !within(time, 0, 7 * 24 * 3600) ||
        (guidance !== undefined && guidance !== null && typeof guidance !== 'string')) continue;
      steps.push({ mode: 'WALKING', guidance: typeof guidance === 'string' && guidance.trim() ? guidance.trim().slice(0, 2000) : '도보 이동',
        distanceMeters: distance, durationSeconds: time, geometry: points.length >= 2 ? points : [] });
    }
  }
  const result = baseResult(route.properties, routePoints(geometry.flat()));
  return steps.length ? { ...result, mode: 'walking', steps } : result;
}

function publicName(value: unknown) {
  return record(value) && typeof value.name === 'string' ? value.name.trim().slice(0, 200) : '';
}

function hasTransit(route: unknown): route is Record<string, unknown> & { steps: unknown[] } {
  return record(route) && Array.isArray(route.steps) && route.steps.some(step => record(step) && record(step.properties) &&
    (step.properties.type === 'BUS' || step.properties.type === 'SUBWAY'));
}

function parseTransitRoute(route: Record<string, unknown> & { steps: unknown[] }) {
  if (!record(route.properties) || route.steps.length > 128) throw unavailable();
  const steps = route.steps.map(step => {
    if (!record(step) || !record(step.properties)) throw unavailable();
    const { type, guidance, distance, time, vehicles, stops } = step.properties;
    if ((type !== 'WALKING' && type !== 'BUS' && type !== 'SUBWAY') || typeof guidance !== 'string' ||
      !within(distance, 0, 1_500_000) || !within(time, 0, 7 * 24 * 3600)) throw unavailable();

    const points = routePoints(stepPoints(step));
    const names = Array.isArray(vehicles) ? vehicles.slice(0, 12).map(publicName).filter(Boolean) : [];
    const from = Array.isArray(stops) ? publicName(stops[0]) : '';
    const to = Array.isArray(stops) ? publicName(stops.at(-1)) : '';
    return { mode: type, guidance: guidance.trim().slice(0, 2000), distanceMeters: distance, durationSeconds: time,
      geometry: points.length >= 2 ? points : [], ...(names.length ? { vehicles: names } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) };
  });
  const { transfers, fare } = route.properties;
  const fareValue = record(fare) ? fare.value : undefined;
  const minFare = record(fare) ? fare.min : undefined, maxFare = record(fare) ? fare.max : undefined;
  return { ...baseResult(route.properties, routePoints(steps.flatMap(step => step.geometry))), mode: 'transit', steps,
    ...(typeof transfers === 'number' && Number.isInteger(transfers) && transfers >= 0 ? { transfers } : {}),
    ...(within(fareValue, 0, 10_000_000) ? { fareKrw: fareValue } : {}),
    ...(within(minFare, 0, 10_000_000) && within(maxFare, minFare, 10_000_000) ? { fareRangeKrw: { min: minFare, max: maxFare } } : {}) };
}

function transitResult(routes: unknown) {
  if (!Array.isArray(routes)) throw unavailable();
  const candidates = routes.filter(hasTransit);
  if (!candidates.length) throw noRoute();

  type TransitRoute = ReturnType<typeof parseTransitRoute>;
  let primary: TransitRoute | undefined;
  const alternatives: TransitRoute[] = [];
  let remainingBytes = maxNativeResponseBytes - 32;
  for (const candidate of candidates) {
    let route: TransitRoute;
    try {
      route = parseTransitRoute(candidate);
    } catch (error) {
      if (!(error instanceof DirectionsFailure)) throw error;
      continue;
    }

    const routeBytes = utf8.encode(JSON.stringify(route)).byteLength + 1;
    if (routeBytes > remainingBytes) continue;
    remainingBytes -= routeBytes;
    if (!primary) {
      primary = route;
      continue;
    }
    alternatives.push(route);
    if (alternatives.length === maxTransitRoutes - 1) break;
  }
  if (!primary) throw unavailable();
  return alternatives.length ? { ...primary, alternatives } : primary;
}

export function normalizeKakaoMapDirections(mode: Mode, payload: unknown) {
  if (!record(payload) || typeof payload.status !== 'string') throw unavailable();
  if (routeUnavailable[mode].has(payload.status)) throw noRoute();
  if (payload.status !== 'OK') throw unavailable();
  return mode === 'walking' ? walkingResult(payload.route) : transitResult(payload.routes);
}

type Options = { apiKey: string; fetcher?: typeof fetch; now?: () => number; timeoutMs?: number };

export function createPlaceDirectionsHandler({ apiKey, fetcher = fetch, now = Date.now, timeoutMs = 6500 }: Options) {
  const key = apiKey.trim();
  // Local rate budgets do not trust visitor headers. Kakao account quotas cover all shared Edge instances.
  let minuteWindow = -1, dayWindow = -1, recent = 0, today = 0, active = 0, cooldownUntil = 0;
  function quotaFailure(seconds: number) { return new DirectionsFailure(429, 'RATE_LIMITED', seconds); }
  function coolDown(response: Response, minimum: number) {
    const raw = response.headers.get('Retry-After');
    const supplied = raw && /^\d{1,5}$/.test(raw) ? Number(raw) : minimum;
    const seconds = Math.max(minimum, Math.min(3600, supplied));
    cooldownUntil = Math.max(cooldownUntil, now() + seconds * 1000);
    return quotaFailure(seconds);
  }

  return async (request: Request): Promise<Response> => {
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin', 'X-Content-Type-Options': 'nosniff' });
    const origin = request.headers.get('Origin');
    const failure = (error: DirectionsFailure) => {
      if (error.retryAfter) headers.set('Retry-After', String(error.retryAfter));
      return Response.json({ error: error.message }, { status: error.status, headers });
    };
    if (!origin || !browserOrigins.has(origin)) return failure(new DirectionsFailure(403, 'ORIGIN_NOT_ALLOWED'));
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
      return failure(invalidInput(405));
    }
    if (!jsonMedia(request.headers.get('Content-Type'))) return failure(invalidInput(415));
    if (!key) return failure(new DirectionsFailure(503, 'DIRECTIONS_NOT_CONFIGURED'));

    const timeout = AbortSignal.timeout(timeoutMs);
    let counted = false;
    try {
      const payload = await boundedJson(request, 1024, invalidInput(), invalidInput(413));
      const input = readInput(payload);
      const instant = now();
      if (minuteWindow !== Math.floor(instant / minuteMs)) { minuteWindow = Math.floor(instant / minuteMs); recent = 0; }
      if (dayWindow !== Math.floor(instant / dayMs)) { dayWindow = Math.floor(instant / dayMs); today = 0; }
      if (instant < cooldownUntil) throw quotaFailure(Math.ceil((cooldownUntil - instant) / 1000));
      if (today >= 240) throw quotaFailure(Math.ceil((dayMs - instant % dayMs) / 1000));
      if (recent >= 24) throw quotaFailure(Math.ceil((minuteMs - instant % minuteMs) / 1000));
      if (active >= 4) throw quotaFailure(5);

      const url = new URL(endpoints[input.mode]);
      url.search = new URLSearchParams({ start_x: String(input.origin.lng), start_y: String(input.origin.lat),
        end_x: String(input.destination.lng), end_y: String(input.destination.lat), input_coord: 'WGS84', output_coord: 'WGS84' }).toString();
      const signal = AbortSignal.any([request.signal, timeout]);
      signal.throwIfAborted();
      recent++;
      today++;
      active++;
      counted = true;
      const upstream = await fetcher(url, { method: 'GET', headers: { Authorization: `KakaoAK ${key}`, Accept: 'application/json' },
        signal, redirect: 'error' });
      if (upstream.status === 429) {
        await upstream.body?.cancel().catch(() => {});
        throw coolDown(upstream, 60);
      }
      if (upstream.status === 400 && jsonMedia(upstream.headers.get('Content-Type'))) {
        const error = await boundedJson(upstream, 4096, unavailable());
        if (record(error) && error.code === -10) throw coolDown(upstream, 300);
        throw unavailable();
      }
      if (!upstream.ok || !jsonMedia(upstream.headers.get('Content-Type'))) {
        await upstream.body?.cancel().catch(() => {});
        throw unavailable();
      }
      const result = normalizeKakaoMapDirections(input.mode, await boundedJson(upstream, 8 * 1024 * 1024, unavailable()));
      return Response.json(result, { headers });
    } catch (error) {
      if (timeout.aborted) return failure(new DirectionsFailure(504, 'PROVIDER_TIMEOUT'));
      return failure(error instanceof DirectionsFailure ? error : unavailable());
    } finally {
      if (counted) active--;
    }
  };
}

export function createAuthenticatedPlaceDirections(options: Options, auth: RouteAuthSettings) {
  return memberRoute(createPlaceDirectionsHandler(options), browserOrigins, auth);
}

if (typeof Deno !== 'undefined') {
  Deno.serve(createAuthenticatedPlaceDirections({ apiKey: Deno.env.get('SPOTLOG_KAKAO_REST_API_KEY') ?? '' }, {
    projectUrl: Deno.env.get('SUPABASE_URL') ?? '', publicKey: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
  }));
}
