import type { Journey } from '../data';
import { getSpotlogSupabase } from '../supabaseClient';
import type { TogetherActivity } from './model';

export type SharedRoomKind = 'MEETUP' | 'TRIP';
type Stop = { name: string; time: string };
export interface SharedSchedule {
  date: string;
  time: string;
  place: string;
  days?: Array<{ day: number; stops: Stop[] }>;
}
export interface SharedRoomSource {
  sourceId: string;
  kind: SharedRoomKind;
  title: string;
  schedule: SharedSchedule;
}
export interface SharedRoom {
  id: string;
  kind: SharedRoomKind;
  title: string;
  owner_id: string;
  source_id?: string;
  schedule: SharedSchedule;
  revision: number;
}
export interface SharedMessage {
  id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  created_at: string;
}
export interface SharedRoomState {
  room: SharedRoom;
  messages: SharedMessage[];
  notices: SharedMessage[];
  has_older_messages?: boolean;
  has_older_notices?: boolean;
}

const roomIdPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const routePattern = new RegExp(`^shared-(room|invite)-(${roomIdPattern})$`);
export const sharedRoomsRoute = 'shared-rooms';
export const isSharedRoomRoute = (route: string) => route === sharedRoomsRoute || routePattern.test(route);
export const parseSharedRoomRoute = (route: string) => route.match(routePattern);
export const openSharedRoomRoute = (id: string) => `shared-room-${id}`;
export const sharedRoomKindLabel = (kind: SharedRoomKind) => kind === 'TRIP' ? '여행' : '약속';

const shortText = (value: string | undefined, length: number) => (value ?? '').trim().slice(0, length);
const calendarDate = (value: string | undefined) => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value! : '';
const clockTime = (value: string | undefined) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value || '') ? value! : '';
function plannedDays(journey: Journey | undefined) {
  return journey?.days.slice(0, 30).map(day => ({
    day: day.day,
    stops: day.places.slice(0, 30).map(place => ({
      name: shortText(place.name, 120),
      time: clockTime(place.time),
    })).filter(stop => stop.name),
  }));
}

export function sharedSourceFromActivity(activity: TogetherActivity): SharedRoomSource {
  const kind = activity.kind ?? (activity.journey ? 'TRIP' : 'MEETUP');
  return {
    sourceId: `activity:${activity.id}`,
    kind,
    title: shortText(activity.title, 120),
    schedule: {
      date: calendarDate(activity.date),
      time: clockTime(activity.startTime),
      place: shortText(activity.meetingPoint, 240),
      ...(kind === 'TRIP' ? { days: plannedDays(activity.journey) ?? [] } : {}),
    },
  };
}

export function sharedSourceFromJourney(journey: Journey): SharedRoomSource {
  return {
    sourceId: `journey:${journey.id}`,
    kind: 'TRIP',
    title: shortText(journey.title, 120),
    schedule: {
      date: calendarDate(journey.startDate) || calendarDate(journey.days[0]?.date),
      time: '',
      place: '',
      days: plannedDays(journey) ?? [],
    },
  };
}

export class SharedRoomFailure extends Error {
  constructor(readonly code: string) { super('공유 일정을 불러오지 못했어요.'); }
}

function tokenActor(token: string): string | undefined {
  try {
    const payload = token.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/');
    if (!payload) return undefined;
    const claims: { sub?: unknown } = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')));
    return typeof claims.sub === 'string' ? claims.sub : undefined;
  } catch { return undefined; }
}

async function rpc<T>(actorId: string, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const client = getSpotlogSupabase();
  if (!client) throw new SharedRoomFailure('UNCONFIGURED');
  const { data: { session }, error: sessionError } = await client.auth.getSession();
  signal?.throwIfAborted();
  const token = session?.access_token;
  if (sessionError) throw new SharedRoomFailure(sessionError.status === 401 ? '42501' : 'NETWORK');
  // The server verifies the token. The subject check also prevents this view
  // from acting as another account if a different tab switches the SDK session.
  if (!token || tokenActor(token) !== actorId) throw new SharedRoomFailure('42501');
  const request = client.rpc(name, args).setHeader('Authorization', `Bearer ${token}`);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (error) {
    const code = error.code === '22023' && error.message === 'invite_unavailable' ? 'P0002' : error.code || 'NETWORK';
    throw new SharedRoomFailure(code);
  }
  return data as T;
}

export const createSharedRoom = (actorId: string, source: SharedRoomSource) => rpc<string>(actorId, 'spotlog_create_shared_room', {
  p_source_id: source.sourceId, p_kind: source.kind, p_title: source.title, p_schedule: source.schedule,
});
export const createSharedInvite = (actorId: string, id: string, signal: AbortSignal) => rpc<string>(actorId, 'spotlog_create_shared_invite', { p_room_id: id }, signal);
export const revokeSharedInvite = (actorId: string, token: string, signal: AbortSignal) => rpc(actorId, 'spotlog_revoke_shared_invite', { p_token: token }, signal);
export const previewSharedInvite = (actorId: string, token: string, signal?: AbortSignal) =>
  rpc<Pick<SharedRoom, 'kind' | 'title'>>(actorId, 'spotlog_preview_shared_invite', { p_token: token }, signal);
export const acceptSharedInvite = (actorId: string, token: string, signal: AbortSignal) => rpc<string>(actorId, 'spotlog_accept_shared_invite', { p_token: token }, signal);
export const listSharedRooms = (actorId: string, signal?: AbortSignal) => rpc<SharedRoom[]>(actorId, 'spotlog_shared_rooms', {}, signal);
export const readSharedRoom = (actorId: string, id: string, signal?: AbortSignal) => rpc<SharedRoomState>(actorId, 'spotlog_shared_room_state', { p_room_id: id }, signal);
export const writeSharedMessage = (actorId: string, id: string, body: string, kind: 'message' | 'notice', requestId: string, signal: AbortSignal) =>
  rpc(actorId, 'spotlog_write_shared_message', { p_room_id: id, p_body: body, p_kind: kind, p_request_id: requestId }, signal);
export const updateSharedSchedule = (actorId: string, id: string, schedule: SharedSchedule, revision: number, signal: AbortSignal) =>
  rpc<number>(actorId, 'spotlog_update_shared_schedule', { p_room_id: id, p_schedule: schedule, p_revision: revision }, signal);
