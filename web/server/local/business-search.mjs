import { check } from './groups.mjs';
import { businessArea } from './business-catalog.mjs';

const endpoint = 'https://dapi.kakao.com/v2/local/search/keyword.json';
const requestedCategories = new Set(['', 'FD6', 'CE7', 'AD5', 'AT4', 'CT1', 'PK6', 'MT1', 'CS2']);
const queryFields = new Set(['query', 'category', 'page', 'lat', 'lng', 'radius', 'sort']);
const pageSize = 15;
const responseLimit = 128 * 1024;
const controlCharacters = /[\u0000-\u001f\u007f]/u;

export function normalizeBusinessSearch(body) {
  check(Object.keys(body).every(key => queryFields.has(key)), 400, 'INVALID_BUSINESS_SEARCH');
  const { query, category = '', page = 1, lat, lng, radius, sort = 'accuracy' } = body;
  const hasLocation = lat !== undefined && lng !== undefined;
  check(typeof query === 'string' && query.length <= 120 && !!query.trim() && !controlCharacters.test(query)
    && requestedCategories.has(category) && Number.isInteger(page) && page >= 1 && page <= 45
    && (lat === undefined) === (lng === undefined)
    && (!hasLocation || (Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180))
    && (radius === undefined || (hasLocation && Number.isInteger(radius) && radius >= 0 && radius <= 20000))
    && (sort === 'accuracy' || (sort === 'distance' && hasLocation)), 400, 'INVALID_BUSINESS_SEARCH');
  return { query: query.trim(), category, page, lat, lng, radius, sort, hasLocation };
}

function cleanField(value, maxLength) {
  return typeof value === 'string' && !controlCharacters.test(value) ? value.trim().slice(0, maxLength) : '';
}

function coordinate(value, limit) {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/u.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

function distanceMeters(fromLat, fromLng, toLat, toLng) {
  const radians = value => value * Math.PI / 180;
  const arc = Math.sin(radians(toLat - fromLat) / 2) ** 2
    + Math.cos(radians(fromLat)) * Math.cos(radians(toLat)) * Math.sin(radians(toLng - fromLng) / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, arc)))));
}

function normalizeResult(row, origin) {
  if (!row || typeof row !== 'object' || !/^\d{1,30}$/u.test(row.id ?? '')) return null;
  const providerId = String(row.id);
  const name = cleanField(row.place_name, 150);
  const lat = coordinate(row.y, 90), lng = coordinate(row.x, 180);
  if (!name || lat === null || lng === null) return null;
  const category = cleanField(row.category_name, 250);
  const categoryCode = /^[A-Z]{2}\d$/u.test(row.category_group_code ?? '') ? row.category_group_code : '';
  const address = cleanField(row.road_address_name, 220) || cleanField(row.address_name, 220);
  const area = businessArea(cleanField(row.address_name, 220) || address);
  const rawPhone = cleanField(row.phone, 40);
  const phone = /^[+\d()\-\s]+$/u.test(rawPhone) ? rawPhone : '';
  const distance = origin.hasLocation ? distanceMeters(origin.lat, origin.lng, lat, lng) : undefined;
  return { providerId, name, category, categoryCode, address, area, phone, lat, lng,
    url: `https://place.map.kakao.com/${providerId}`, ...(distance === undefined ? {} : { distanceMeters: distance }) };
}

async function boundedJson(response, signal) {
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
    || !(Number(response.headers.get('content-length') || 0) <= responseLimit)) {
    void response.body?.cancel().catch(() => {});
    check(false, 502, 'INVALID_BUSINESS_RESPONSE');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= responseLimit, 502, 'INVALID_BUSINESS_RESPONSE');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    void reader.cancel().catch(() => {});
    check(false, signal.aborted ? 504 : 502, signal.aborted ? 'BUSINESS_PROVIDER_TIMEOUT' : 'INVALID_BUSINESS_RESPONSE');
  } finally { reader.releaseLock(); }
}

/** Keyword search is a provider lookup only. Search results are not inserted into registered places. */
export function createBusinessSearch({ apiKey, fetcher = fetch }) {
  return async input => {
    check(typeof apiKey === 'string' && !!apiKey.trim(), 503, 'BUSINESS_SEARCH_NOT_CONFIGURED');
    const url = new URL(endpoint);
    const { query, category, page, lat, lng, radius, sort, hasLocation } = input;
    url.searchParams.set('query', query);
    url.searchParams.set('page', String(page));
    url.searchParams.set('size', String(pageSize));
    url.searchParams.set('sort', sort);
    if (category) url.searchParams.set('category_group_code', category);
    if (hasLocation) { url.searchParams.set('x', String(lng)); url.searchParams.set('y', String(lat)); }
    if (radius !== undefined) url.searchParams.set('radius', String(radius));
    const signal = AbortSignal.timeout(6000);
    let response;
    try {
      response = await fetcher(url, { method: 'GET', redirect: 'error', signal,
        headers: { Accept: 'application/json', Authorization: 'KakaoAK ' + apiKey.trim() } });
    } catch {
      check(false, signal.aborted ? 504 : 502, signal.aborted ? 'BUSINESS_PROVIDER_TIMEOUT' : 'BUSINESS_PROVIDER_UNAVAILABLE');
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      check(false, response.status === 429 ? 429 : 502,
        response.status === 429 ? 'BUSINESS_PROVIDER_RATE_LIMIT' : 'BUSINESS_PROVIDER_UNAVAILABLE');
    }
    const payload = await boundedJson(response, signal);
    const meta = payload?.meta;
    check(Array.isArray(payload?.documents) && payload.documents.length <= pageSize && meta
      && Number.isSafeInteger(meta.total_count) && meta.total_count >= 0
      && Number.isSafeInteger(meta.pageable_count) && meta.pageable_count >= 0 && meta.pageable_count <= 45
      && typeof meta.is_end === 'boolean', 502, 'INVALID_BUSINESS_RESPONSE');
    const seen = new Set();
    const normalized = [];
    for (const row of payload.documents) {
      const result = normalizeResult(row, input);
      if (result && !seen.has(result.providerId)) { seen.add(result.providerId); normalized.push(result); }
    }
    check(!payload.documents.length || normalized.length > 0, 502, 'INVALID_BUSINESS_RESPONSE');
    // Corroborate provider filters against actual category codes and coordinates. A valid page
    // may become empty after filtering; keep the upstream cursor and count for pagination.
    const results = normalized.filter(place => (!category || place.categoryCode === category)
      && (radius === undefined || place.distanceMeters <= radius));
    if (sort === 'distance') results.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return { source: 'KAKAO', results, page, hasMore: !meta.is_end && page < 45 && page * pageSize < meta.pageable_count, totalCount: meta.total_count };
  };
}
