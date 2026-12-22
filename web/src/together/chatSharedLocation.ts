/** Chat-only location snapshots are independent of venue recommendations. */
export interface ChatSharedLocation {
  kind: 'PLACE' | 'CURRENT';
  name: string;
  address?: string;
  lat: number;
  lng: number;
  placeId?: string;
}

const fields = new Set(['kind', 'name', 'address', 'lat', 'lng', 'placeId']);
const safeText = (value: unknown, max: number): value is string => typeof value === 'string'
  && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const isPlaceId = (value: unknown): value is string => typeof value === 'string'
  && /^[a-zA-Z0-9_-]{1,128}$/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);

export function isChatSharedLocation(value: unknown): value is ChatSharedLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (!Object.keys(row).every(key => fields.has(key)) || !safeText(row.name, 160)
      || typeof row.lat !== 'number' || !Number.isFinite(row.lat) || Math.abs(row.lat) > 90
      || typeof row.lng !== 'number' || !Number.isFinite(row.lng) || Math.abs(row.lng) > 180
      || row.lat === 0 && row.lng === 0) return false;

  if (row.kind === 'CURRENT') return row.name === '현재 위치' && row.address === undefined && row.placeId === undefined;
  return row.kind === 'PLACE' && isPlaceId(row.placeId)
    && (row.address === undefined || safeText(row.address, 300));
}

/** Generic previews are safe for notifications; exact GPS coordinates never enter the chat body. */
export function chatSharedLocationBody(value: ChatSharedLocation): string {
  return value.kind === 'CURRENT' ? '현재 위치 공유' : '장소 공유 · ' + value.name;
}
