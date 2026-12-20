import { routeAuth } from './routeAuth.ts';
import type { Place } from './data';
import { fetchKakaoDrivingRoute } from './routeData.ts';
import { ServiceError } from './serviceRequest.ts';

export type DirectionsPlace = Pick<Place, 'name'> & Partial<Pick<Place, 'address' | 'lat' | 'lng' | 'area' | 'locationVerified'>>;
export type GoogleTravelMode = 'walking' | 'driving' | 'transit';

function hasVerifiedCoordinates(place: DirectionsPlace): place is DirectionsPlace & { lat: number; lng: number } {
  const { lat, lng } = place;
  return place.locationVerified !== false && typeof lat === 'number' && typeof lng === 'number'
    && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
}

function googlePlaceQuery(place: DirectionsPlace): string {
  if (hasVerifiedCoordinates(place)) return `${place.lat},${place.lng}`;
  const name = place.name.trim();
  const locality = place.address?.trim() || place.area?.trim();
  return [...new Set([name, locality].filter(Boolean))].join(' ');
}

/** Without an explicit origin, Google Maps chooses the start location if the device makes it available. */
export function googleDirectionsUrl(place: DirectionsPlace, mode?: GoogleTravelMode, origin?: DirectionsPlace): string | null {
  const destination = googlePlaceQuery(place);
  if (!destination) return null;
  const params = new URLSearchParams({ api: '1', destination });
  if (origin) {
    const start = googlePlaceQuery(origin);
    if (!start) return null;
    params.set('origin', start);
  }
  if (mode) params.set('travelmode', mode);
  const url = `https://www.google.com/maps/dir/?${params}`;
  return url.length <= 2048 ? url : null;
}

const kakaoTravelModes: Record<GoogleTravelMode, string> = { driving: 'car', transit: 'traffic', walking: 'walk' };

/** Kakao's public directions links preserve both endpoints and the selected travel mode. */
export function kakaoDirectionsUrl(place: DirectionsPlace, mode: GoogleTravelMode, origin?: DirectionsPlace): string | null {
  if (!origin) {
    const name = place.name.trim() || place.address?.trim() || place.area?.trim();
    if (!name) return null;
    const url = hasVerifiedCoordinates(place) ? `https://map.kakao.com/link/to/${encodeURIComponent(name)},${place.lat},${place.lng}`
      : `https://map.kakao.com/link/search/${encodeURIComponent([...new Set([place.name.trim(), place.address?.trim() || place.area?.trim()].filter(Boolean))].join(' '))}`;
    return url.length <= 2048 ? url : null;
  }
  if (!hasVerifiedCoordinates(place) || !hasVerifiedCoordinates(origin)) return null;
  const startName = origin.name.trim(), endName = place.name.trim();
  if (!startName || !endName) return null;
  return `https://map.kakao.com/link/by/${kakaoTravelModes[mode]}/${encodeURIComponent(startName)},${origin.lat},${origin.lng}/${encodeURIComponent(endName)},${place.lat},${place.lng}`;
}

/** Open Naver's route form with this destination; leave origin/transport to the user. */
export function naverDirectionsUrl(place: DirectionsPlace): string {
  if (!hasVerifiedCoordinates(place)) {
    return `https://map.naver.com/p/search/${encodeURIComponent([place.name, place.address || place.area].filter(Boolean).join(' '))}`;
  }
  const params = new URLSearchParams({
    elng: String(place.lng), elat: String(place.lat), etext: place.name, menu: 'route',
  });
  return `https://map.naver.com/index.nhn?${params}`;
}

export type RouteCoordinates = { lat: number; lng: number };
export type KakaoRouteMode = GoogleTravelMode;
export type KakaoRouteStep = {
  mode: 'WALKING' | 'BUS' | 'SUBWAY';
  guidance: string;
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][];
  vehicles?: string[];
  from?: string;
  to?: string;
};
type KakaoRouteDetails = {
  provider: 'kakao';
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][];
  mode?: 'transit' | 'walking';
  steps?: KakaoRouteStep[];
  transfers?: number;
  fareKrw?: number;
  fareRangeKrw?: { min: number; max: number };
};
export type KakaoRoute = KakaoRouteDetails & { alternatives?: KakaoRouteDetails[] };

export function directionsCoordinates(place: DirectionsPlace): RouteCoordinates | null {
  return hasVerifiedCoordinates(place) ? { lat: place.lat, lng: place.lng } : null;
}

export function googleTransitEmbedUrl(key: string, origin: RouteCoordinates, place: DirectionsPlace, en?: boolean): string | null {
  const destination = googlePlaceQuery(place);
  if (!key || !destination) return null;
  const params = new URLSearchParams({
    key, origin: `${origin.lat},${origin.lng}`, destination, mode: 'transit', language: en ? 'en' : 'ko', region: 'KR',
  });
  return `https://www.google.com/maps/embed/v1/directions?${params}`;
}

export function placeDirectionsEndpoint(value: string | undefined, siteOrigin: string): URL | null {
  if (!value) return null;
  try {
    if (value !== '/api/routes/directions' && value !== '/api/place-directions' && !value.startsWith('https://')) return null;
    const url = new URL(value, siteOrigin);
    const pathAllowed = url.pathname === '/api/place-directions' || (url.origin === siteOrigin && url.pathname === '/api/routes/directions')
      || url.origin === 'https://qefqqfonuljtxocjewkf.supabase.co' && url.pathname === '/functions/v1/moimin-place-directions';
    if (url.username || url.password || url.search || url.hash || !pathAllowed ||
      (url.protocol !== 'https:' && (url.origin !== siteOrigin || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) return null;
    return url;
  } catch { return null; }
}

function isKakaoRoute(value: unknown): value is KakaoRouteDetails {
  if (typeof value !== 'object' || !value) return false;
  const route = value as Partial<KakaoRoute>;
  const geometry = (points: unknown, minimum: number): points is [number, number][] => Array.isArray(points) && points.length >= minimum && points.length <= 20000
    && points.every(point => Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])
      && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90 && (point[0] !== 0 || point[1] !== 0));
  const optionalName = (name: unknown) => name === undefined || typeof name === 'string' && name.length <= 200;
  return route.provider === 'kakao' && typeof route.distanceMeters === 'number' && Number.isFinite(route.distanceMeters) && route.distanceMeters > 0
    && typeof route.durationSeconds === 'number' && Number.isFinite(route.durationSeconds) && route.durationSeconds >= 0
    && geometry(route.geometry, 2)
    && (route.mode === undefined || route.mode === 'transit' || route.mode === 'walking')
    && (route.transfers === undefined || Number.isInteger(route.transfers) && route.transfers >= 0)
    && (route.fareKrw === undefined || Number.isFinite(route.fareKrw) && route.fareKrw >= 0)
    && (route.fareRangeKrw === undefined || route.fareRangeKrw && Number.isFinite(route.fareRangeKrw.min) && Number.isFinite(route.fareRangeKrw.max)
      && route.fareRangeKrw.min >= 0 && route.fareRangeKrw.max >= route.fareRangeKrw.min)
    && (route.steps === undefined || Array.isArray(route.steps) && route.steps.length > 0 && route.steps.length <= 128
      && route.steps.every(step => step && ['WALKING', 'BUS', 'SUBWAY'].includes(step.mode) && typeof step.guidance === 'string' && step.guidance.length <= 2000
        && Number.isFinite(step.distanceMeters) && step.distanceMeters >= 0 && Number.isFinite(step.durationSeconds) && step.durationSeconds >= 0
        && geometry(step.geometry, 0) && optionalName(step.from) && optionalName(step.to)
        && (step.vehicles === undefined || Array.isArray(step.vehicles) && step.vehicles.length <= 12 && step.vehicles.every(name => typeof name === 'string' && name.length <= 200))));
}

async function directionsRequest<T>(signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const lookup = new AbortController();
  const cancel = () => lookup.abort(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => lookup.abort(), 15_000);
  try { return await request(lookup.signal); }
  finally { clearTimeout(timeout); signal.removeEventListener('abort', cancel); }
}

export function fetchKakaoCarDirections(endpoint: URL, origin: RouteCoordinates, destination: RouteCoordinates,
  signal: AbortSignal): Promise<KakaoRoute | null> {
  return directionsRequest(signal, async requestSignal => {
    try {
      const route = await fetchKakaoDrivingRoute(endpoint, [{ id: 'origin', ...origin }, { id: 'destination', ...destination }], requestSignal);
      return { provider: 'kakao', geometry: route.coordinates, distanceMeters: Math.round(route.distanceKm * 1000),
        durationSeconds: Math.round(route.legs[0].minutes * 60) };
    } catch (error) {
      if (error instanceof ServiceError && error.status === 404) return null;
      throw error;
    }
  });
}

export function fetchKakaoDirections(endpoint: URL, mode: KakaoRouteMode, origin: RouteCoordinates, destination: RouteCoordinates,
  signal: AbortSignal): Promise<KakaoRoute | null> {
  return directionsRequest(signal, async requestSignal => {
    const auth = await routeAuth(endpoint);
    requestSignal.throwIfAborted();
    const response = await fetch(endpoint, {
      method: 'POST',
      body: JSON.stringify({ mode, origin, destination }),
      ...auth,
      redirect: 'error',
      cache: 'no-store',
      signal: requestSignal,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new ServiceError(response.status, 'Kakao directions request failed');
    const value: unknown = await response.json();
    if (!isKakaoRoute(value)) throw new Error('Invalid Kakao directions');
    const isTransit = (route: KakaoRouteDetails) => route.mode === 'transit' && route.steps?.some(step => step.mode === 'BUS' || step.mode === 'SUBWAY');
    const matchesMode = mode === 'transit' ? isTransit(value)
      : mode === 'walking' ? (value.mode === undefined || value.mode === 'walking') && !value.steps?.some(step => step.mode !== 'WALKING')
      : value.mode === undefined && !value.steps;
    if (!matchesMode) throw new Error('Invalid Kakao directions');
    const { alternatives: candidates, ...primary } = value as KakaoRoute;
    const alternatives = mode === 'transit' && Array.isArray(candidates) ? candidates.slice(0, 4).filter(candidate => isKakaoRoute(candidate) && isTransit(candidate)) : [];
    return alternatives.length ? { ...primary, alternatives } : primary;
  });
}
