const directionsPath = '/api/place-directions';
const bodyLimit = 1024;
const providerBodyLimit = 12 * 1024 * 1024;
const maxGeometryPoints = 20_000;
const minute = 60_000;
const day = 24 * 60 * minute;

class DirectionsError extends Error {
  constructor(status, code, retryAfter) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function isCoordinate(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && (lat !== 0 || lng !== 0);
}

async function readRequest(request) {
  const type = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new DirectionsError(415, 'INVALID_REQUEST');
  if (Number(request.headers['content-length']) > bodyLimit) throw new DirectionsError(413, 'INVALID_REQUEST');

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) throw new DirectionsError(413, 'INVALID_REQUEST');
    chunks.push(chunk);
  }

  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new DirectionsError(400, 'INVALID_REQUEST');
  }
  if (!['driving', 'walking', 'transit'].includes(input?.mode)
    || !isCoordinate(input.origin?.lat, input.origin?.lng)
    || !isCoordinate(input.destination?.lat, input.destination?.lng)) {
    throw new DirectionsError(400, 'INVALID_REQUEST');
  }
  return input;
}

function limitedGeometry(points) {
  const geometry = [];
  for (const point of points) {
    if (!Array.isArray(point) || point.length !== 2 || !isCoordinate(point[1], point[0])) {
      throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
    }
    const previous = geometry.at(-1);
    if (previous?.[0] === point[0] && previous[1] === point[1]) continue;
    geometry.push(point);
  }
  if (geometry.length < 2) throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  if (geometry.length <= maxGeometryPoints) return geometry;

  const stride = Math.ceil((geometry.length - 1) / (maxGeometryPoints - 1));
  const end = geometry.length - 1;
  return geometry.filter((_, index) => index === end || (index < end && index % stride === 0));
}

function* drivingPoints(sections) {
  for (const section of sections) {
    for (const { vertexes } of section.roads) {
      for (let index = 0; index < vertexes.length; index += 2) {
        yield [vertexes[index], vertexes[index + 1]];
      }
    }
  }
}

function* walkingPoints(legs) {
  for (const leg of legs) {
    for (const step of leg.steps) {
      if (step.path?.points) yield* step.path.points;
    }
  }
}

function routeResult(distanceMeters, durationSeconds, points) {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  }
  return { provider: 'kakao', distanceMeters, durationSeconds, geometry: limitedGeometry(points) };
}

function transitRoute(data) {
  if (typeof data?.status !== 'string') throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  if (data.status !== 'OK') throw new DirectionsError(404, 'NO_ROUTE');
  const route = data.routes?.[0];
  if (!Array.isArray(route?.steps) || !route.steps.length || route.steps.length > 128) throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  const name = value => typeof value === 'string' ? value.trim().slice(0, 200) : '';
  const steps = route.steps.map(step => {
    const properties = step?.properties;
    if (!properties || !['WALKING', 'BUS', 'SUBWAY'].includes(properties.type)
      || typeof properties.guidance !== 'string' || properties.guidance.length > 2000
      || !Number.isFinite(properties.distance) || properties.distance < 0
      || !Number.isFinite(properties.time) || properties.time < 0) throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
    const points = step.path?.points;
    if (points !== undefined && (!Array.isArray(points) || points.length > 200_000)) throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
    // Missing geometry stays missing: do not draw a straight line across a transfer.
    const geometry = points?.length >= 2 ? limitedGeometry(points) : [];
    const vehicles = Array.isArray(properties.vehicles) ? properties.vehicles.slice(0, 12).map(vehicle => name(vehicle?.name)).filter(Boolean) : [];
    const stops = Array.isArray(properties.stops) ? properties.stops : [];
    return { mode: properties.type, guidance: properties.guidance.trim(), distanceMeters: properties.distance,
      durationSeconds: properties.time, geometry, ...(vehicles.length ? { vehicles } : {}),
      ...(name(stops[0]?.name) ? { from: name(stops[0].name) } : {}), ...(name(stops.at(-1)?.name) ? { to: name(stops.at(-1).name) } : {}) };
  });
  const result = routeResult(route.properties?.totalDistance, route.properties?.totalTime, steps.flatMap(step => step.geometry));
  const transfers = route.properties?.transfers, fare = route.properties?.fare?.value;
  return { ...result, mode: 'transit', steps,
    ...(Number.isInteger(transfers) && transfers >= 0 ? { transfers } : {}),
    ...(Number.isFinite(fare) && fare >= 0 ? { fareKrw: fare } : {}) };
}

function normalizeRoute(mode, data) {
  if (mode === 'transit') return transitRoute(data);
  if (mode === 'walking') {
    if (typeof data?.status !== 'string') throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
    if (data.status !== 'OK') throw new DirectionsError(404, 'NO_ROUTE');
    const { properties, legs } = data.route;
    return routeResult(properties.totalDistance, properties.totalTime, walkingPoints(legs));
  }

  const route = data?.routes?.[0];
  if (!Number.isInteger(route?.result_code)) throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  if (route.result_code !== 0) throw new DirectionsError(404, 'NO_ROUTE');
  return routeResult(route.summary.distance, route.summary.duration, drivingPoints(route.sections));
}

async function readProviderBody(response) {
  if (!response.body || Number(response.headers.get('content-length')) > providerBodyLimit) {
    await response.body?.cancel();
    throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > providerBodyLimit) {
        await reader.cancel();
        throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function requestKakaoRoute(input, apiKey, fetchProvider, timeoutMs) {
  const { mode, origin, destination } = input;
  const mapRoute = mode !== 'driving';
  const url = new URL(mapRoute ? `https://dapi.kakao.com/v2/routing/${mode === 'transit' ? 'publictraffic' : 'walk'}` : 'https://apis-navi.kakaomobility.com/v1/directions');
  url.search = new URLSearchParams(mapRoute ? {
    start_x: origin.lng, start_y: origin.lat, end_x: destination.lng, end_y: destination.lat,
    input_coord: 'WGS84', output_coord: 'WGS84',
  } : {
    origin: `${origin.lng},${origin.lat}`, destination: `${destination.lng},${destination.lat}`, summary: 'false',
  }).toString();

  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchProvider(url, {
      headers: { Authorization: `KakaoAK ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
    }
    return normalizeRoute(mode, await readProviderBody(response));
  } catch (error) {
    if (signal.aborted) throw new DirectionsError(504, 'PROVIDER_TIMEOUT');
    if (error instanceof DirectionsError) throw error;
    throw new DirectionsError(502, 'PROVIDER_UNAVAILABLE');
  }
}

function createQuota({ perIpPerMinute, totalPerMinute, totalPerDay, maxConcurrent }) {
  // Fixed windows keep counters bounded even if incoming requests spoof Origin.
  let minuteWindow = -1;
  let dayWindow = -1;
  let minuteTotal = 0;
  let dayTotal = 0;
  let concurrent = 0;
  const perIp = new Map();

  return {
    begin(address) {
      const now = Date.now();
      if (minuteWindow !== Math.floor(now / minute)) {
        minuteWindow = Math.floor(now / minute);
        minuteTotal = 0;
        perIp.clear();
      }
      if (dayWindow !== Math.floor(now / day)) {
        dayWindow = Math.floor(now / day);
        dayTotal = 0;
      }
      if (dayTotal >= totalPerDay) throw new DirectionsError(429, 'RATE_LIMITED', Math.ceil((day - now % day) / 1000));
      const hits = perIp.get(address) ?? 0;
      if (hits >= perIpPerMinute || minuteTotal >= totalPerMinute) {
        throw new DirectionsError(429, 'RATE_LIMITED', Math.ceil((minute - now % minute) / 1000));
      }
      if (concurrent >= maxConcurrent) throw new DirectionsError(429, 'RATE_LIMITED', 2);

      perIp.set(address, hits + 1);
      minuteTotal += 1;
      dayTotal += 1;
      concurrent += 1;
    },
    end() { concurrent -= 1; },
  };
}

export function createPlaceDirectionsHandler({
  apiKey,
  allowedOrigins,
  fetchProvider = fetch,
  timeoutMs = 8_000,
  perIpPerMinute = 20,
  totalPerMinute = 100,
  totalPerDay = 1000,
  maxConcurrent = 8,
}) {
  const allowed = new Set(allowedOrigins);
  for (const origin of allowed) {
    if (new URL(origin).origin !== origin || !/^https?:\/\//.test(origin)) {
      throw new TypeError('Each directions origin must be an exact HTTP(S) origin without a path.');
    }
  }
  const quota = createQuota({ perIpPerMinute, totalPerMinute, totalPerDay, maxConcurrent });

  return async function handle(request, response) {
    if (request.url !== directionsPath) return false;

    const origin = request.headers.origin;
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    const send = (status, payload) => {
      response.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(payload));
      return true;
    };

    if (!allowed.has(origin)) return send(403, { error: 'ORIGIN_NOT_ALLOWED' });
    headers['Access-Control-Allow-Origin'] = origin;
    if (request.method === 'OPTIONS') {
      if (request.headers['access-control-request-method'] !== 'POST') return send(405, { error: 'INVALID_REQUEST' });
      response.writeHead(204, {
        ...headers, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type',
      });
      response.end();
      return true;
    }
    if (request.method !== 'POST') {
      headers.Allow = 'POST, OPTIONS';
      return send(405, { error: 'INVALID_REQUEST' });
    }
    if (!apiKey) return send(503, { error: 'DIRECTIONS_NOT_CONFIGURED' });

    try {
      const input = await readRequest(request);
      if (input.origin.lat === input.destination.lat && input.origin.lng === input.destination.lng) {
        return send(404, { error: 'NO_ROUTE' });
      }
      quota.begin(request.socket.remoteAddress);
      try {
        return send(200, await requestKakaoRoute(input, apiKey, fetchProvider, timeoutMs));
      } finally {
        quota.end();
      }
    } catch (error) {
      if (request.aborted || response.destroyed) return true;
      if (!(error instanceof DirectionsError)) return send(500, { error: 'PROVIDER_UNAVAILABLE' });
      if (error.retryAfter) headers['Retry-After'] = String(error.retryAfter);
      if (error.status === 413) headers.Connection = 'close';
      return send(error.status, { error: error.code });
    }
  };
}
