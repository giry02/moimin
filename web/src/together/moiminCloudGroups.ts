import { reportDataMode } from '../reportSample.ts';
import { getSpotlogSupabase, isSpotlogSupabaseConfigured, parseSpotlogSupabasePublicSettings } from '../supabaseClient.ts';
import { isChatStickerId } from './chatExpressionContract.ts';
import { isChatMemberMentions } from './chatMentions.ts';
import { roomIdForGroup, roomIdForActivity, type GroupDiscoveryProfile, type GroupPublicActivitySnapshot, type TogetherActivity, type TogetherApplication, type TogetherGroup, type TogetherMember, type TogetherMessage, type TogetherState } from './model.ts';
import { isTogetherState, type TogetherRepository } from './repository.ts';

export type MoiminGroupAction = 'publish' | 'unpublish' | 'join' | 'withdraw' | 'approve' | 'decline' | 'block' | 'unblock' | 'send' | 'delete-message';

export interface MoiminCloudRepository extends TogetherRepository {
  refresh(groupId?: string): Promise<boolean>;
  command(groupId: string, action: MoiminGroupAction, data?: Record<string, unknown>): Promise<void>;
  revision(groupId: string): number;
}

export class MoiminCloudError extends Error {
  readonly code: string;
  constructor(code: string, message = '모임 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.') {
    super(message);
    this.code = code;
  }
}

export const moiminCloudEnabled = () => import.meta.env?.VITE_MOIMIN_CLOUD_GROUPS === '1'
  && !reportDataMode && isSpotlogSupabaseConfigured();

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const withoutControl = (value: string) => value.replace(/[\u0000-\u001f\u007f]/gu, '').trim();
const boundedText = (value: string, limit: number) => value.slice(0, limit).replace(/[\ud800-\udbff]$/u, '');
const timestamp = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const fail = (): never => { throw new MoiminCloudError('INVALID_FEED', '서버 모임 자료를 확인할 수 없어요. 잠시 후 다시 시도해 주세요.'); };
const sessionMismatch = () => new MoiminCloudError('ACCOUNT_CHANGED', '로그인 계정을 다시 확인해 주세요.');
const localCollections = [
  'notices', 'tasks', 'polls', 'posts', 'media', 'invites', 'sharedJournals', 'games', 'challenges',
  'placeFeedback', 'placeMenus', 'decisions', 'personalRoutes', 'visitGuides',
] as const;
const readOnlyNotice = '이 기록은 모임 서버에서 관리해요. 최신 내용을 다시 확인해 주세요.';

interface CloudGroup {
  group: TogetherGroup;
  revision: number;
  members: TogetherMember[];
  applicants: TogetherMember[];
  applications: TogetherApplication[];
  activities: GroupPublicActivitySnapshot[];
  messages: TogetherMessage[];
}

function publicImage(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1000) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : '';
  } catch { return ''; }
}

function readMember(value: unknown): TogetherMember {
  if (!object(value) || !uuid(value.id) || typeof value.name !== 'string' || !value.name.trim() || [...value.name].length > 80) return fail();
  return { id: value.id, name: value.name };
}

function readApplication(value: unknown, groupId: string): { application: TogetherApplication; member: TogetherMember } {
  if (!object(value) || !uuid(value.userId) || value.id !== `${groupId}:${value.userId}` || value.groupId !== groupId
    || value.status !== 'PENDING' && value.status !== 'APPROVED' && value.status !== 'DECLINED'
    || typeof value.message !== 'string' || [...value.message].length > 500 || !timestamp(value.createdAt)
    || value.decidedAt != null && !timestamp(value.decidedAt) || value.decidedBy != null && !uuid(value.decidedBy)
    || value.joinMode !== 'DIRECT' && value.joinMode !== 'APPROVAL') return fail();
  const member = readMember({ id: value.userId, name: value.name });
  const joinProfile = { nickname: boundedText(withoutControl(member.name), 30), introduction: boundedText(value.message, 500),
    answers: [], availableTimes: [], rulesAccepted: true };
  return { member, application: { id: value.id, groupId, userId: value.userId, status: value.status, message: value.message,
    createdAt: value.createdAt, joinProfile, ...(value.decidedAt ? { decidedAt: value.decidedAt } : {}),
    ...(value.decidedBy ? { decidedBy: value.decidedBy } : {}), joinMode: value.joinMode } };
}

function readActivity(value: unknown, groupId: string): GroupPublicActivitySnapshot {
  if (!object(value) || !id(value.id) || value.groupId !== groupId
    || typeof value.title !== 'string' || typeof value.date !== 'string' || typeof value.endDate !== 'string'
    || typeof value.description !== 'string' || value.status !== 'PLANNED' && value.status !== 'COMPLETED') return fail();
  return { id: value.id, groupId, title: value.title, date: value.date, endDate: value.endDate, description: value.description,
    status: value.status, ...(value.kind === 'MEETUP' || value.kind === 'TRIP' ? { kind: value.kind } : {}),
    ...(typeof value.startTime === 'string' ? { startTime: value.startTime } : {}), ...(typeof value.endTime === 'string' ? { endTime: value.endTime } : {}) };
}

function readMessage(value: unknown, roomId: string): TogetherMessage {
  if (!object(value) || !uuid(value.id) || value.roomId !== roomId || !uuid(value.authorId) && value.authorId !== 'former-member'
    || typeof value.body !== 'string' || [...value.body].length > 4000 || !timestamp(value.createdAt) || typeof value.deleted !== 'boolean'
    || value.replyToMessageId != null && !uuid(value.replyToMessageId)) return fail();
  const message = { id: value.id, roomId, authorId: value.authorId, createdAt: value.createdAt, deleted: value.deleted };
  if (value.deleted) return { ...message, body: '' };
  const stickerId = isChatStickerId(value.stickerId) ? value.stickerId : undefined;
  const body = !value.body && value.stickerId && !stickerId ? '이 스티커를 표시할 수 없어요.' : value.body;
  return { ...message, body, ...(stickerId ? { stickerId } : {}),
    ...(value.replyToMessageId ? { replyToMessageId: value.replyToMessageId } : {}),
    ...(isChatMemberMentions(body, value.mentions, roomId) ? { mentions: value.mentions } : {}) };
}

function readFeed(data: unknown, actorId: string, groupId?: string): CloudGroup[] {
  if (!Array.isArray(data) || data.length > (groupId ? 1 : 300)) return fail();
  const seen = new Set<string>();
  return data.map(value => {
    if (!object(value) || !id(value.id) || seen.has(value.id) || groupId && groupId !== value.id || !uuid(value.ownerId)
      || typeof value.name !== 'string' || typeof value.region !== 'string' || typeof value.introduction !== 'string'
      || !['FAMILY', 'FRIENDS', 'HOBBY', 'GUIDE'].includes(String(value.kind)) || !object(value.discovery)
      || typeof value.published !== 'boolean' || !timestamp(value.createdAt) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 1
      || !Number.isSafeInteger(value.memberCount) || Number(value.memberCount) < 1
      || !Array.isArray(value.members) || !Array.isArray(value.applications) || !Array.isArray(value.publicActivities)
      || value.publicActivities.length > 30 || !Array.isArray(value.messages) || value.messages.length > 180) return fail();
    seen.add(value.id);
    const records = (actorId ? value.members : []).map(readMember);
    const isMember = Boolean(actorId && records.some(member => member.id === actorId));
    if (!value.published && !isMember) return fail();
    const members = isMember ? records : [];
    const applications = (actorId ? value.applications : []).map(item => readApplication(item, value.id as string))
      .filter(entry => actorId === value.ownerId || entry.member.id === actorId);
    const groupProfiles = value.kind === 'HOBBY' || value.kind === 'GUIDE' ? Object.fromEntries(members.map(member =>
      [member.id, { nickname: boundedText(withoutControl(member.name), 40), introduction: '' }])) : undefined;
    const activities = value.publicActivities.map(item => readActivity(item, value.id as string));
    const messages = isMember && groupId ? value.messages.map(item => readMessage(item, roomIdForGroup(groupId))) : [];
    return { revision: Number(value.revision), members, applicants: applications.map(item => item.member),
      applications: applications.map(item => item.application), activities, messages,
      group: { id: value.id, name: value.name, region: value.region, introduction: value.introduction, cover: publicImage(value.cover),
        ownerId: value.ownerId, kind: value.kind as TogetherGroup['kind'], createdAt: value.createdAt,
        spaceType: 'GROUP', visibility: value.published ? 'PUBLIC' : 'PRIVATE', promotionPublished: value.published,
        promotionActivityIds: activities.map(item => item.id), promotionActivitySnapshots: activities,
        discovery: value.discovery as unknown as GroupDiscoveryProfile, archived: false, sourceKind: 'SERVER',
        memberIds: [...new Set(members.map(member => member.id))], managerIds: [],
        ...(groupProfiles ? { memberPresentations: groupProfiles } : {}),
        blockedMemberIds: actorId === value.ownerId && Array.isArray(value.blockedMemberIds) ? value.blockedMemberIds.filter(uuid) : [],
        publicMemberCount: Number(value.memberCount) } };
  });
}

function tokenActor(token: string): string | undefined {
  try {
    const payload = token.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/');
    if (!payload) return undefined;
    const claims: unknown = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')));
    return object(claims) && typeof claims.sub === 'string' && claims.is_anonymous !== true ? claims.sub : undefined;
  } catch { return undefined; }
}

function rpcError(code?: string, status?: number): MoiminCloudError {
  if (code === '42501' || status === 401 || status === 403) return new MoiminCloudError('42501', '현재 모임에서 할 수 없는 작업이에요. 가입 상태와 로그인 계정을 확인해 주세요.');
  if (code === 'P0002') return new MoiminCloudError(code, '이 모임을 더 이상 볼 수 없어요.');
  if (code === '40001') return new MoiminCloudError(code, '모임 정보가 바뀌었어요. 최신 내용을 확인하고 다시 시도해 주세요.');
  if (code === '22023' || code === '22P02' || code === '23514') return new MoiminCloudError(code, '모임에 보낼 내용을 다시 확인해 주세요.');
  return new MoiminCloudError(code || 'NETWORK');
}

async function rpc(actorId: string, name: 'moimin_group_feed' | 'moimin_group_command', args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const client = getSpotlogSupabase();
  if (!client) throw new MoiminCloudError('UNCONFIGURED');
  const verifiedActorToken = async () => {
    const { data: { session }, error } = await client.auth.getSession();
    signal?.throwIfAborted();
    if (error || session?.user?.id !== actorId || !session.access_token || tokenActor(session.access_token) !== actorId) throw sessionMismatch();
    return session.access_token;
  };
  const publicSettings = actorId ? null : parseSpotlogSupabasePublicSettings(import.meta.env?.VITE_SUPABASE_URL ?? '', import.meta.env?.VITE_SUPABASE_ANON_KEY ?? '');
  const token = actorId ? await verifiedActorToken() : publicSettings?.anonKey;
  if (!token || !actorId && name === 'moimin_group_command') throw sessionMismatch();
  // Pin the current token to this request. Supabase still verifies the JWT and assigns authority in the RPC.
  const request = client.rpc(name, args).setHeader('Authorization', `Bearer ${token}`);
  const { data, error, status } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (error) throw rpcError(error.code, status);
  if (actorId && name === 'moimin_group_feed') await verifiedActorToken();
  return data;
}

function frozen<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}

function ownedServerGroupIds(base: TogetherState, rows: Iterable<CloudGroup>, actorId: string): Set<string> {
  const eligible = new Set([...rows].filter(row => row.group.ownerId === actorId && row.group.memberIds.includes(actorId)).map(row => row.group.id));
  return new Set(base.groups.filter(group => eligible.has(group.id) && group.ownerId === actorId && group.spaceType !== 'ACTIVITY').map(group => group.id));
}

function project(base: TogetherState, rows: Iterable<CloudGroup>, knownGroupIds: ReadonlySet<string>, actorId: string): TogetherState {
  const selected = [...rows];
  const localOwnedIds = ownedServerGroupIds(base, selected, actorId);
  const retained = (groupId: string) => !knownGroupIds.has(groupId) || localOwnedIds.has(groupId);
  const members = new Map(base.members.map(member => [member.id, member]));
  for (const row of selected) for (const member of [...row.members, ...row.applicants]) {
    if (!members.has(member.id)) members.set(member.id, row.group.memberPresentations ? { id: member.id, name: '모임원' } : member);
  }
  const ownedById = new Map(base.groups.filter(group => localOwnedIds.has(group.id)).map(group => [group.id, group]));
  const activitiesById = new Map(base.activities.filter(activity => retained(activity.groupId)).map(activity => [activity.id, activity]));
  for (const row of selected) for (const activity of row.activities) {
    const local = activitiesById.get(activity.id);
    if (local && local.groupId !== activity.groupId) continue;
    const placeholder: TogetherActivity = { ...activity, leadId: row.group.ownerId, meetingPoint: '', editorIds: [], participants: {}, arrivedIds: [], revision: 1 };
    activitiesById.set(activity.id, local ? { ...local, ...activity } : placeholder);
  }
  return { ...base,
    groups: [...base.groups.filter(group => !knownGroupIds.has(group.id)),
      ...selected.map(({ group }) => {
        const owned = ownedById.get(group.id);
        const ownProfile = owned?.memberPresentations?.[actorId];
        return { ...owned, ...group, ...(ownProfile ? { memberPresentations: { ...group.memberPresentations, [actorId]: ownProfile } } : {}) };
      })],
    members: [...members.values()],
    activities: [...activitiesById.values()],
    applications: [...base.applications.filter(item => !knownGroupIds.has(item.groupId)), ...selected.flatMap(row => row.applications)],
    messages: [...base.messages.filter(item => !item.roomId.startsWith('group:') || !knownGroupIds.has(item.roomId.slice(6))), ...selected.flatMap(row => row.messages)],
    notices: base.notices.filter(item => retained(item.groupId)),
    tasks: base.tasks.filter(item => retained(item.groupId)),
    polls: base.polls.filter(item => retained(item.groupId)),
    posts: base.posts.filter(item => retained(item.groupId)),
    media: base.media.filter(item => retained(item.groupId)),
    invites: base.invites.filter(item => !item.groupId || retained(item.groupId)),
    sharedJournals: base.sharedJournals.filter(item => retained(item.groupId)),
    ...(base.games ? { games: base.games.filter(item => retained(item.groupId)) } : {}),
    ...(base.challenges ? { challenges: base.challenges.filter(item => retained(item.groupId)) } : {}),
    ...(base.placeFeedback ? { placeFeedback: base.placeFeedback.filter(item => retained(item.groupId)) } : {}),
    ...(base.placeMenus ? { placeMenus: base.placeMenus.filter(item => retained(item.groupId)) } : {}),
    ...(base.decisions ? { decisions: base.decisions.filter(item => retained(item.groupId)) } : {}),
    ...(base.personalRoutes ? { personalRoutes: base.personalRoutes.filter(item => retained(item.groupId)) } : {}),
    ...(base.visitGuides ? { visitGuides: base.visitGuides.filter(item => retained(item.groupId)) } : {}),
  };
}

function keepLocalRows<T>(local: readonly T[], before: readonly T[], edited: readonly T[], protect: (item: T) => boolean): T[] {
  if (JSON.stringify(before.filter(protect)) !== JSON.stringify(edited.filter(protect))) throw new Error(readOnlyNotice);
  return [...edited.filter(item => !protect(item)), ...local.filter(protect)];
}

export function createMoiminCloudRepository(base: TogetherRepository, actorId: string, transport = rpc): MoiminCloudRepository {
  let rows = new Map<string, CloudGroup>();
  const knownGroupIds = new Set<string>();
  const listeners = new Set<() => void>();
  let snapshot = base.getSnapshot();
  let baseSnapshot = snapshot;
  let error: string | null = null;
  let active: AbortController | null = null;
  let roomScope: string | undefined;
  let unsubscribeBase: (() => void) | null = null;
  let fingerprint = '';

  const notify = () => listeners.forEach(listener => listener());
  const publish = (force = false) => {
    const latest = base.getSnapshot();
    const nextFingerprint = JSON.stringify([...rows.values()]);
    if (!force && latest === baseSnapshot && nextFingerprint === fingerprint) return;
    const next = project(latest, rows.values(), knownGroupIds, actorId);
    if (!isTogetherState(next)) return fail();
    snapshot = frozen(next);
    baseSnapshot = latest;
    fingerprint = nextFingerprint;
    notify();
  };

  const revokePrivate = (groupId?: string) => {
    const result = new Map<string, CloudGroup>();
    for (const row of rows.values()) {
      if (groupId && row.group.id !== groupId) { result.set(row.group.id, row); continue; }
      if (!row.group.promotionPublished) continue;
      result.set(row.group.id, { ...row, members: [], applicants: [], messages: [], applications: [], group: { ...row.group, memberIds: [], blockedMemberIds: [], memberPresentations: undefined } });
    }
    rows = result;
  };

  const refresh = async (groupId?: string): Promise<boolean> => {
    if (groupId !== undefined && !id(groupId)) return false;
    active?.abort();
    if (roomScope !== groupId) {
      roomScope = groupId;
      rows = new Map([...rows].map(([key, row]) => [key, key === roomScope ? row : { ...row, messages: [] }]));
      publish();
    }
    const request = new AbortController();
    active = request;
    try {
      const result = readFeed(await transport(actorId, 'moimin_group_feed', { p_group_id: groupId ?? null }, request.signal), actorId, groupId);
      request.signal.throwIfAborted();
      const next = groupId ? new Map([...rows].map(([key, row]) => [key, { ...row, messages: [] }])) : new Map<string, CloudGroup>();
      if (groupId) next.delete(groupId);
      result.forEach(row => next.set(row.group.id, row));
      const checkedIds = new Set([...knownGroupIds, ...result.map(row => row.group.id)]);
      if (!isTogetherState(project(base.getSnapshot(), next.values(), checkedIds, actorId))) return fail();
      result.forEach(row => knownGroupIds.add(row.group.id));
      rows = next;
      const hadError = error !== null;
      error = null;
      publish(hadError);
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      const reason = cause instanceof MoiminCloudError ? cause : new MoiminCloudError('NETWORK');
      revokePrivate(reason.code === 'ACCOUNT_CHANGED' ? undefined : groupId);
      error = reason.message;
      publish(true);
      return false;
    } finally {
      if (active === request) active = null;
    }
  };

  return {
    getSnapshot: () => snapshot,
    getError: () => error || base.getError(),
    revision: groupId => rows.get(groupId)?.revision ?? 0,
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      unsubscribeBase ??= base.subscribe(() => publish());
      publish();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { unsubscribeBase?.(); unsubscribeBase = null; }
      };
    },
    refreshTemporaryRooms(at) {
      const ok = base.refreshTemporaryRooms(at);
      publish();
      return ok;
    },
    update(recipe) {
      const before = snapshot;
      const local = base.getSnapshot();
      const edited = structuredClone(before);
      const projectedMembers = new Set(before.members.filter(member => !local.members.some(item => item.id === member.id)).map(member => member.id));
      const publicActivityIds = new Set([...rows.values()].flatMap(row => row.activities.map(item => item.id)));
      const localOwnedIds = ownedServerGroupIds(local, rows.values(), actorId);
      const protectedGroup = (groupId: string) => knownGroupIds.has(groupId);
      const protectedLocalContent = (item: { groupId?: string }) => Boolean(item.groupId && protectedGroup(item.groupId) && !localOwnedIds.has(item.groupId));
      const protectedActivity = (activity: TogetherActivity) => publicActivityIds.has(activity.id) || protectedLocalContent(activity);
      const protectedRooms = new Set([...Array.from(knownGroupIds, roomIdForGroup), ...Array.from(publicActivityIds, roomIdForActivity)]);
      const protectedMessage = (message: TogetherMessage) => protectedRooms.has(message.roomId);
      const result = base.update(draft => {
        recipe(edited);
        // Only local records go back through the base repository. Server records
        // are not serialized even when an unrelated local setting is changed.
        const groups = keepLocalRows(draft.groups, before.groups, edited.groups, item => protectedGroup(item.id));
        const members = keepLocalRows(draft.members, before.members, edited.members, item => projectedMembers.has(item.id));
        const activities = keepLocalRows(draft.activities, before.activities, edited.activities, protectedActivity);
        const applications = keepLocalRows(draft.applications, before.applications, edited.applications, item => protectedGroup(item.groupId));
        const messages = keepLocalRows(draft.messages, before.messages, edited.messages, protectedMessage);
        const preserved = Object.fromEntries(localCollections.flatMap(field => {
          if (draft[field] === undefined && edited[field] === undefined) return [];
          return [[field, keepLocalRows<{ groupId?: string }>(draft[field] || [], before[field] || [], edited[field] || [], protectedLocalContent)]];
        }));
        Object.assign(draft, edited, preserved, { groups, members, activities, applications, messages });
      });
      if (result) error = null;
      publish(true);
      return result;
    },
    async command(groupId, action, data = {}) {
      if (!actorId) throw sessionMismatch();
      if (!id(groupId)) throw new MoiminCloudError('INVALID_GROUP', '모임을 다시 선택해 주세요.');
      try {
        await transport(actorId, 'moimin_group_command', { p_group_id: groupId, p_action: action, p_data: data });
      } catch (cause) {
        const reason = cause instanceof MoiminCloudError ? cause : new MoiminCloudError('NETWORK');
        if (reason.code === 'ACCOUNT_CHANGED') { active?.abort(); revokePrivate(); publish(true); }
        if (['42501', 'P0002', '40001'].includes(reason.code)) await refresh(groupId);
        throw reason;
      }
      await refresh(groupId);
    },
  };
}