import { isLocalBackend } from '../localBackend.ts';
import { reportDataMode } from '../reportSample.ts';
import { getSpotlogSupabase, isSpotlogSupabaseConfigured, parseSpotlogSupabasePublicSettings } from '../supabaseClient.ts';
import { isChatStickerId } from './chatExpressionContract.ts';
import { chatSharedLocationBody, isChatSharedLocation } from './chatSharedLocation.ts';
import { attachmentLabel, isChatAttachment } from './chatAttachments.ts';
import { isTogetherDecision } from './meetingDecision.ts';
import { isTogetherPersonalRoute } from './personalRoutes.ts';
import { isTogetherVisitGuide } from './visitGuides.ts';
import type { TogetherSharedJournal } from './model';
import type { TogetherDecision } from './decisionTypes';
import type { TogetherPersonalRoute } from './personalRouteTypes';
import type { TogetherVisitGuide } from './visitGuideTypes';
import { isTogetherPlaceFeedback, isTogetherPlaceMenu } from './businessAssessments.ts';
import type { TogetherPlaceFeedback, TogetherPlaceMenu } from './businessAssessmentTypes';
import { isChatPlaceProposalReference } from './placeProposal.ts';
import { ALLOWED_MESSAGE_REACTIONS } from './chatActions.ts';
import { isChatMemberMentions } from './chatMentions.ts';
import { isSafeTogetherImageUrl, isTogetherPhotoAttachments, isPublicReviewPreview } from './contentMedia.ts';
import { roomIdForGroup, roomIdForActivity, type GroupDiscoveryProfile, type GroupPublicActivitySnapshot, type TogetherActivity, type TogetherApplication, type TogetherGroup, type TogetherMember, type TogetherMessage, type TogetherMedia, type TogetherPhotoAttachment, type TogetherPoll, type TogetherPost, type TogetherState, type TogetherTask } from './model.ts';
import { isTogetherState, type TogetherRepository } from './repository.ts';
import { isTogetherPollFields } from './polls.ts';
import { isTogetherGame, type TogetherGame } from './roomGames.ts';
import { isTogetherChallenge, type TogetherChallenge } from './challenges.ts';
import { isChatEntityReference } from './chatEntities.ts';
import { canUseRoomProfiles } from './roomIdentity.ts';
import { isGroupJoinDraft, isGroupJoinFields } from './groupJoining.ts';

export type MoiminGroupAction = 'create-group' | 'edit-group' | 'create-invite' | 'accept-invite' | 'revoke-invite' | 'publish' | 'unpublish' | 'transfer' | 'set-role' | 'leave' | 'join' | 'withdraw' | 'approve' | 'decline' | 'block' | 'unblock' | 'withdraw-public-review' | 'send' | 'delete-message' | 'avatar';
import { isTemporaryRoomSettings } from './temporaryRooms.ts';

export type MoiminWorkspaceAction = 'decision-create' | 'decision-respond' | 'decision-apply' | 'personal-route-save' | 'personal-route-remove' | 'personal-route-acknowledge' | 'visit-guide-save' | 'visit-guide-publish' | 'visit-guide-revoke' | 'journal-share' | 'journal-withdraw' | 'create-standalone' | 'close-temporary' | 'restore-temporary' | 'create-appointment' | 'edit-appointment' | 'appointment-status' | 'repeat-appointment' | 'waitlist' | 'group-place' | 'activity-place' | 'send' | 'message-reaction' | 'rsvp' | 'arrival' | 'post' | 'comment' | 'like' | 'album-photo' | 'album-comment' | 'create-poll' | 'edit-poll' | 'vote-poll' | 'close-poll' | 'confirm-poll' | 'apply-poll' | 'create-task' | 'task-completion' | 'create-game' | 'rerun-game' | 'create-challenge' | 'join-challenge' | 'leave-challenge' | 'certify-challenge' | 'close-challenge';
type RpcName = 'moimin_group_feed' | 'moimin_group_command' | 'moimin_workspace_feed' | 'moimin_workspace_command' | 'moimin_board_photos' | 'moimin_history' | 'moimin_group_invite';
export type HistoryKind = 'messages' | 'posts';
const pageSize = 30;
const windowSize = { messages: 240, posts: 120 };
export type GroupChange = { groupId?: string; activityId?: string | null; entryId?: string; kind?: string };
// Use the database sequence order. Two writes may share the same timestamp,
// and UUIDs do not reflect insertion order.
function mergePage<T extends { id: string }>(current: T[], page: T[], maximum: number, before: boolean) {
  const ordered = before ? [...page, ...current] : [...current, ...page];
  return [...new Map(ordered.map(item => [item.id, item])).values()].slice(-maximum);
}

export interface MoiminGroupInvitation {
  groupId: string;
  name: string;
  expiresAt: string;
  owner: boolean;
  alreadyMember: boolean;
  used: boolean;
  activityId?: string;
  activityTitle?: string;
}

export interface MoiminCloudRepository extends TogetherRepository {
  historyState(kind: HistoryKind): 'older' | 'limit' | undefined;
  loadOlder(kind: HistoryKind): Promise<void>;
  invalidate(change: GroupChange): Promise<void>;
  refresh(groupId?: string, activityId?: string): Promise<boolean>;
  command(groupId: string, action: MoiminGroupAction, data?: Record<string, unknown>): Promise<void>;
  workspace(groupId: string, action: MoiminWorkspaceAction, data?: Record<string, unknown>): Promise<void>;
  isSharedActivity(activityId: string): boolean;
  isSharedPost(postId: string): boolean;
  photoCount(postId: string): number;
  photoPreview(postId: string): TogetherPhotoAttachment | undefined;
  loadPhotos(groupId: string, postId: string, signal: AbortSignal): Promise<TogetherPhotoAttachment[]>;
  readInvite(groupId: string, token: string, signal: AbortSignal): Promise<MoiminGroupInvitation>;
  workspaceEnabled: boolean;
  revision(groupId: string): number;
}

export class MoiminCloudError extends Error {
  readonly code: string;
  constructor(code: string, message = '모임 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.') {
    super(message);
    this.code = code;
  }
}

export const moiminCloudEnabled = () => !reportDataMode && (isLocalBackend() ||
  (import.meta.env?.VITE_MOIMIN_BACKEND === 'legacy' && import.meta.env?.VITE_MOIMIN_CLOUD_GROUPS === '1' && isSpotlogSupabaseConfigured()));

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
  sampleSourceId?: string;
  revision: number;
  members: TogetherMember[];
  applicants: TogetherMember[];
  applications: TogetherApplication[];
  activities: GroupPublicActivitySnapshot[];
  messages: TogetherMessage[];
}

interface WorkspacePost extends TogetherPost { photoCount: number; previewPhoto?: TogetherPhotoAttachment }
interface WorkspaceFeed {
  media: TogetherMedia[]; activities: TogetherActivity[]; posts: WorkspacePost[]; messages: TogetherMessage[];
  tasks: TogetherTask[]; polls: TogetherPoll[]; games: TogetherGame[]; challenges: TogetherChallenge[];
  decisions: TogetherDecision[]; personalRoutes: TogetherPersonalRoute[]; visitGuides: TogetherVisitGuide[]; sharedJournals: TogetherSharedJournal[];
  placeFeedback: TogetherPlaceFeedback[]; placeMenus: TogetherPlaceMenu[];
}
const emptyWorkspace: WorkspaceFeed = { media: [], activities: [], posts: [], messages: [], tasks: [], polls: [], games: [], challenges: [], decisions: [], personalRoutes: [], visitGuides: [], sharedJournals: [], placeFeedback: [], placeMenus: [] };

function publicImage(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1000) return '';
  if (/^\/api\/media\/[\da-f-]{36}$/i.test(value) || /^\/(?:media|assets)\/[\w./-]+$/.test(value) && isSafeTogetherImageUrl(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : '';
  } catch { return ''; }
}

function readMember(value: unknown): TogetherMember {
  if (!object(value) || !uuid(value.id) || typeof value.name !== 'string' || !value.name.trim() || [...value.name].length > 80) return fail();
  const avatar = typeof value.avatar === 'string' && value.avatar.startsWith('/api/media/') ? publicImage(value.avatar) : '';
  return { id: value.id, name: value.name, ...(avatar ? { avatar } : {}) };
}

function readApplication(value: unknown, groupId: string): { application: TogetherApplication; member: TogetherMember } {
  if (!object(value) || !uuid(value.userId) || value.id !== `${groupId}:${value.userId}` || value.groupId !== groupId
    || value.status !== 'PENDING' && value.status !== 'APPROVED' && value.status !== 'DECLINED'
    || typeof value.message !== 'string' || [...value.message].length > 500 || !timestamp(value.createdAt)
    || value.decidedAt != null && !timestamp(value.decidedAt) || value.decidedBy != null && !uuid(value.decidedBy)
    || value.joinMode !== 'DIRECT' && value.joinMode !== 'APPROVAL') return fail();
  const member = readMember({ id: value.userId, name: value.name });
  const joinProfile = isGroupJoinDraft(value.joinProfile) && value.joinProfile.rulesAccepted ? value.joinProfile
    : { nickname: boundedText(withoutControl(member.name), 30), introduction: boundedText(value.message, 500),
      answers: [], availableTimes: [], rulesAccepted: true };
  const questions = { questions: value.joinQuestions, welcome: '', availableTimes: [] };
  return { member, application: { id: value.id, groupId, userId: value.userId, status: value.status, message: value.message,
    createdAt: value.createdAt, joinProfile, ...(isGroupJoinFields(questions) ? { joinQuestions: questions.questions } : {}), ...(value.decidedAt ? { decidedAt: value.decidedAt } : {}),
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
  const reactions: Record<string, string[]> = {};
  if (object(value.reactions)) for (const [emoji, actors] of Object.entries(value.reactions)) {
    if (ALLOWED_MESSAGE_REACTIONS.some(value => value === emoji) && Array.isArray(actors) && actors.every(uuid)) reactions[emoji] = actors;
  }
  const entity = isChatEntityReference(value.entity) && ['POLL','TASK','GAME','CHALLENGE'].includes(value.entity.type) && id(value.entity.id) ? value.entity : undefined;
  const placeProposal = isChatPlaceProposalReference(value.placeProposal) ? value.placeProposal : undefined;
  const sharedLocation = !stickerId && !entity && !placeProposal && isChatSharedLocation(value.sharedLocation) && body === chatSharedLocationBody(value.sharedLocation)
    && value.mentions === undefined ? value.sharedLocation : undefined;
  const attachment = !stickerId && !entity && !placeProposal && !sharedLocation && !value.mentions && isChatAttachment(value.attachment) && body === attachmentLabel(value.attachment) ? value.attachment : undefined;
  return { ...message, body, ...(stickerId ? { stickerId } : {}), ...(entity ? { entity } : {}),
    ...(placeProposal ? { placeProposal } : {}), ...(sharedLocation ? { sharedLocation } : {}), ...(attachment ? { attachment } : {}),
    ...(value.replyToMessageId ? { replyToMessageId: value.replyToMessageId } : {}),
    ...(Object.keys(reactions).length ? { reactions } : {}),
    ...(isChatMemberMentions(body, value.mentions, roomId) ? { mentions: value.mentions } : {}) };
}

function readWorkspace(value: unknown, activityId?: string, previews = false, groupId?: string, actorId?: string): WorkspaceFeed {
  if (!object(value) || !Array.isArray(value.activities) || value.activities.length > 150 || !Array.isArray(value.posts)
    || value.posts.length > 80 || !Array.isArray(value.messages) || value.messages.length > 180) return fail();
  const activities = value.activities.map(item => {
    if (!object(item) || !id(item.groupId) || !id(item.id) || !Array.isArray(item.editorIds) || !item.editorIds.every(uuid)
      || !Array.isArray(item.arrivedIds) || !item.arrivedIds.every(uuid) || !object(item.participants)
      || !uuid(item.leadId) && item.leadId !== 'former-member'
      || typeof item.revision !== 'number' || !Number.isSafeInteger(item.revision) || item.revision < 1) return fail();
    const result = { ...item } as unknown as TogetherActivity;
    if (result.cover && !isSafeTogetherImageUrl(result.cover)) delete result.cover;
    return result;
  });
  const posts = value.posts.map(post => {
    if (!object(post) || !id(post.id) || !id(post.groupId) || post.activityId !== undefined && !id(post.activityId)
      || typeof post.photoCount !== 'number' || !Number.isInteger(post.photoCount) || post.photoCount < 0 || post.photoCount > 4) return fail();
    const { previewPhoto: candidate, ...fields } = post;
    const previewPhoto = post.photoCount > 0 && object(candidate) && uuid(candidate.id)
      && candidate.url === '/api/media/' + candidate.id && typeof candidate.caption === 'string'
      && candidate.caption.length <= 300
      ? { id: candidate.id, url: candidate.url, caption: candidate.caption }
      : undefined;
    return { ...fields, previewPhoto } as unknown as WorkspacePost;
  });
  const messages = activityId ? value.messages.map(item => readMessage(item, roomIdForActivity(activityId))) : [];
  if (previews && !activityId && value.previews !== undefined) {
    if (!Array.isArray(value.previews) || value.previews.length > activities.length) return fail();
    const allowed = new Set(activities.map(activity => roomIdForActivity(activity.id)));
    for (const item of value.previews) {
      if (!object(item) || typeof item.roomId !== 'string' || !allowed.delete(item.roomId)) return fail();
      messages.push(readMessage(item, item.roomId));
    }
  }
  const media = value.media ?? [];
  if (!Array.isArray(media) || media.length > 60 || media.some(item => !object(item) || !uuid(item.id)
    || !uuid(item.authorId) || !id(item.groupId) || !['PHOTO','VIDEO'].includes(String(item.kind)) || item.url !== '/api/media/' + item.id
    || !timestamp(item.createdAt) || activityId && item.activityId !== activityId)) return fail();
  const matchesScope = (row: unknown): row is Record<string, unknown> => Boolean(object(row) && id(row.id) && id(row.groupId)
    && (!groupId || row.groupId === groupId) && (!row.activityId || id(row.activityId))
    && (!groupId && !activityId || row.activityId === activityId));
  const tasks = value.tasks ?? [], polls = value.polls ?? [];
  const count = (amount: unknown) => typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0;
  if (!Array.isArray(tasks) || tasks.length > 200 || tasks.some(task => !matchesScope(task)
    || typeof task.title !== 'string' || !task.title.trim() || task.title.length > 200 || typeof task.completed !== 'boolean'
    || task.assigneeId !== undefined && !uuid(task.assigneeId)
    || !groupId && !activityId && task.assigneeId !== actorId
    || task.sourceMessageIds !== undefined && (!Array.isArray(task.sourceMessageIds)
      || task.sourceMessageIds.length > 12 || !task.sourceMessageIds.every(uuid)))) return fail();
  if (!Array.isArray(polls) || polls.length > 200 || !groupId && !activityId && polls.length
    || polls.some(poll => !matchesScope(poll) || !isTogetherPollFields(poll) || !Array.isArray(poll.options)
      || poll.options.length < 2 || poll.options.length > 12
      || poll.creatorId !== undefined && !uuid(poll.creatorId)
      || poll.anonymous && !count(poll.participantCount)
      || poll.options.some(option => !object(option) || !Array.isArray(option.voterIds) || !option.voterIds.every(uuid)
        || poll.anonymous && (!count(option.voteCount) || option.voterIds.some(uid => uid !== actorId))))) return fail();
  const games = value.games ?? [], challenges = value.challenges ?? [];
  if (!Array.isArray(games) || games.length > 200 || !groupId && !activityId && games.length
    || games.some(game => !matchesScope(game) || !isTogetherGame(game))) return fail();
  if (!Array.isArray(challenges) || challenges.length > 200 || !groupId && !activityId && challenges.length
    || challenges.some(challenge => !matchesScope(challenge) || !isTogetherChallenge(challenge))) return fail();
  const scoped = (row: {groupId: string; activityId?: string}) => Boolean(groupId && row.groupId === groupId && (!activityId || row.activityId === activityId) || activityId && row.activityId === activityId && activities.some(activity => activity.groupId === row.groupId));
  const decisions = value.decisions ?? [], personalRoutes = value.personalRoutes ?? [], visitGuides = value.visitGuides ?? [], sharedJournals = value.sharedJournals ?? [];
  if (!Array.isArray(decisions) || decisions.length > 1000 || decisions.some(row => !isTogetherDecision(row) || !scoped(row))
    || !Array.isArray(personalRoutes) || personalRoutes.length > 1000 || personalRoutes.some(row => !isTogetherPersonalRoute(row) || !scoped(row))
    || !Array.isArray(visitGuides) || visitGuides.length > 150 || visitGuides.some(row => !isTogetherVisitGuide(row) || !scoped(row))
    || !Array.isArray(sharedJournals) || sharedJournals.length > 1000 || sharedJournals.some(row => !object(row) || !id(row.id) || !id(row.groupId) || !scoped(row as unknown as TogetherSharedJournal))) return fail();
  const placeFeedback=value.placeFeedback??[],placeMenus=value.placeMenus??[];
  if(!Array.isArray(placeFeedback)||placeFeedback.length>300||placeFeedback.some(row=>!isTogetherPlaceFeedback(row)||!scoped(row))||!Array.isArray(placeMenus)||placeMenus.length>300||placeMenus.some(row=>!isTogetherPlaceMenu(row)||!scoped(row)))return fail();
  return { activities, posts, messages, media, tasks, polls, games, challenges, decisions, personalRoutes, visitGuides, sharedJournals, placeFeedback, placeMenus };
}

function readFeed(data: unknown, actorId: string, groupId?: string, previews = false): CloudGroup[] {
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
    const managerIds = isMember && Array.isArray(value.managerIds) ? [...new Set(value.managerIds.filter(uuid))].filter(id => id !== value.ownerId && members.some(member => member.id === id)) : [];
    const canManage = actorId === value.ownerId || managerIds.includes(actorId);
    const interestPlaceIds = isMember && Array.isArray(value.interestPlaceIds)
      ? [...new Set(value.interestPlaceIds.filter(id))].slice(0, 100) : undefined;
    const applications = (actorId ? value.applications : []).map(item => readApplication(item, value.id as string))
      .filter(entry => canManage || entry.member.id === actorId);
    const groupProfiles = members.length
      ? Object.fromEntries(members.map(member => [member.id, {
        nickname: boundedText(withoutControl(member.name), 40), introduction: '', ...(member.avatar ? { avatar: member.avatar } : {}),
      }])) : undefined;
    const activities = value.publicActivities.map(item => readActivity(item, value.id as string));
    const messages = isMember && groupId ? value.messages.map(item => readMessage(item, roomIdForGroup(groupId)))
      : isMember && previews ? value.messages.slice(-1).map(item => readMessage(item, roomIdForGroup(value.id as string))) : [];
    return { revision: Number(value.revision), members, applicants: applications.map(item => item.member),
      ...(id(value.sampleSourceId) ? { sampleSourceId: value.sampleSourceId } : {}),
      applications: applications.map(item => item.application), activities, messages,
      group: { id: value.id, name: value.name, region: value.region, introduction: value.introduction, cover: publicImage(value.cover),
        ownerId: value.ownerId, kind: value.kind as TogetherGroup['kind'], createdAt: value.createdAt,
        spaceType: isMember && !value.published && value.spaceType === 'ACTIVITY' ? 'ACTIVITY' : 'GROUP', visibility: value.published ? 'PUBLIC' : 'PRIVATE', promotionPublished: value.published,
        promotionActivityIds: activities.map(item => item.id), promotionActivitySnapshots: activities,
        discovery: value.discovery as unknown as GroupDiscoveryProfile, archived: isMember && value.archived === true, sourceKind: 'SERVER',
        ...(actorId && timestamp(value.accountRestrictedUntil) ? { accountRestrictedUntil: value.accountRestrictedUntil } : {}),
        ...(isMember && value.operatorHidden === true ? { operatorHidden: true } : {}),
        ...(isMember && isTemporaryRoomSettings(value.temporaryRoom) ? { temporaryRoom: value.temporaryRoom } : {}),
        memberIds: [...new Set(members.map(member => member.id))], managerIds,
        ...(groupProfiles ? { memberPresentations: groupProfiles } : {}),
        ...(interestPlaceIds ? { interestPlaceIds } : {}),
        ...(isGroupJoinFields(value.joinFields) ? { joinFields: value.joinFields } : {}),
        blockedMemberIds: canManage && Array.isArray(value.blockedMemberIds) ? value.blockedMemberIds.filter(uuid) : [],
        publicMemberCount: Number(value.memberCount),
        publicReviews: value.published && Array.isArray(value.publicReviews) ? value.publicReviews.filter(isPublicReviewPreview).slice(0,6) : [] } };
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
  if (status === 429) return new MoiminCloudError('RATE_LIMIT', '요청이 많아요. 잠시 후 다시 시도해 주세요.');
  if (code === 'ACCOUNT_CHANGED' || status === 401) return sessionMismatch();
  if (code === 'ACCOUNT_RESTRICTED') return new MoiminCloudError(code, '계정 이용이 제한되어 이 작업을 할 수 없어요.');
  if (code === '42501' || status === 403) return new MoiminCloudError('42501', '현재 모임에서 할 수 없는 작업이에요. 가입 상태와 로그인 계정을 확인해 주세요.');
  if (code === 'P0002') return new MoiminCloudError(code, '이 모임을 더 이상 볼 수 없어요.');
  if (code === '40001') return new MoiminCloudError(code, '모임 정보가 바뀌었어요. 최신 내용을 확인하고 다시 시도해 주세요.');
  if (code === '22023' || code === '22P02' || code === '23514') return new MoiminCloudError(code, '모임에 보낼 내용을 다시 확인해 주세요.');
  return new MoiminCloudError(code || 'NETWORK');
}

async function rpc(actorId: string, name: RpcName, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  if (isLocalBackend()) {
    if (!actorId && name !== 'moimin_group_feed') throw sessionMismatch();
    const response = await fetch('/api/rpc/' + name, {
      method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': actorId },
      body: JSON.stringify(args),
    });
    const data: unknown = response.status === 204 ? null : await response.json().catch(() => undefined);
    signal?.throwIfAborted();
    if (!response.ok) throw rpcError(object(data) && typeof data.code === 'string' ? data.code : undefined, response.status);
    if (data === undefined) return fail();
    return data;
  }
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
  if (!token || !actorId && name !== 'moimin_group_feed') throw sessionMismatch();
  // Pin the current token to this request. Supabase still verifies the JWT and assigns authority in the RPC.
  const request = client.rpc(name, args).setHeader('Authorization', `Bearer ${token}`);
  const { data, error, status } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  if (error) throw rpcError(error.code, status);
  if (actorId && name !== 'moimin_group_command' && name !== 'moimin_workspace_command') await verifiedActorToken();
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

function replacedExampleIds(base: TogetherState, rows: Iterable<CloudGroup>): Set<string> {
  const imported = new Set([...rows].map(row => row.sampleSourceId).filter(Boolean));
  return new Set(base.groups.filter(group => group.sourceKind === 'EXAMPLE' && imported.has(group.id)).map(group => group.id));
}

function project(base: TogetherState, rows: Iterable<CloudGroup>, knownGroupIds: ReadonlySet<string>, actorId: string, workspace: WorkspaceFeed, knownActivityIds: ReadonlySet<string>, partialScope?: { targetGroupId?: string }): TogetherState {
  const selected = [...rows];
  const localOwnedIds = ownedServerGroupIds(base, selected, actorId);
  const replacedExamples = replacedExampleIds(base, selected);
  const replacedActivities = new Set(base.activities.filter(activity => replacedExamples.has(activity.groupId)).map(activity => activity.id));
  const retained = (groupId: string) => !replacedExamples.has(groupId) && (!knownGroupIds.has(groupId) || localOwnedIds.has(groupId));
  const members = new Map(base.members.map(member => [member.id, member]));
  for (const row of selected) for (const member of [...row.members, ...row.applicants]) {
    if (!members.has(member.id)) {
      members.set(member.id, { id: member.id, name: canUseRoomProfiles(row.group) ? '모임원' : member.name });
    }
  }
  const ownedById = new Map(base.groups.filter(group => localOwnedIds.has(group.id)).map(group => [group.id, group]));
  const activitiesById = new Map(base.activities.filter(activity => retained(activity.groupId) && !knownActivityIds.has(activity.id)).map(activity => [activity.id, activity]));
  for (const row of selected) for (const activity of row.activities) {
    const local = activitiesById.get(activity.id);
    if (local && local.groupId !== activity.groupId) continue;
    const placeholder: TogetherActivity = { ...activity, leadId: row.group.ownerId, meetingPoint: '', editorIds: [], participants: {}, arrivedIds: [], revision: 1 };
    activitiesById.set(activity.id, local ? { ...local, ...activity } : placeholder);
  }
  const memberGroups = new Set(selected.filter(row => row.group.memberIds.includes(actorId)).map(row => row.group.id));
  const activities = workspace.activities.filter(activity => memberGroups.has(activity.groupId));
  const sharedRooms = new Set(activities.map(activity => roomIdForActivity(activity.id)));
  activities.forEach(activity => activitiesById.set(activity.id, activity));
  const loadedActivityGroups = new Set([...activitiesById.values()].map(activity => activity.groupId));
  return { ...base,
    groups: [...base.groups.filter(group => !knownGroupIds.has(group.id) && !replacedExamples.has(group.id)),
      ...selected.map(({ group }) => {
        const owned = ownedById.get(group.id);
        const ownProfile = owned?.memberPresentations?.[actorId];
        const ownPresentation = ownProfile && isLocalBackend()
          ? { ...ownProfile, avatar: group.memberPresentations?.[actorId]?.avatar }
          : ownProfile;
        const projected = { ...owned, ...group, ...(ownPresentation ? { memberPresentations: { ...group.memberPresentations, [actorId]: ownPresentation } } : {}) };
        if (!group.accountRestrictedUntil) delete projected.accountRestrictedUntil;
        if (!group.operatorHidden) delete projected.operatorHidden;
        // A scoped activity feed omits the appointments of other private rooms.
        // Keep their internal rows intact, but expose temporary-room settings only
        // when the corresponding appointment is present in the projected data.
        if (partialScope && projected.id !== partialScope.targetGroupId && projected.temporaryRoom && !loadedActivityGroups.has(projected.id)) delete projected.temporaryRoom;
        return projected;
      })],
    members: [...members.values()],
    activities: [...activitiesById.values()],
    applications: [...base.applications.filter(item => !knownGroupIds.has(item.groupId) && !replacedExamples.has(item.groupId)), ...selected.flatMap(row => row.applications)],
    messages: [...base.messages.filter(item => {
      if (item.roomId.startsWith('group:')) {
        const groupId = item.roomId.slice(6);
        return !knownGroupIds.has(groupId) && !replacedExamples.has(groupId);
      }
      if (item.roomId.startsWith('activity:')) {
        const activityId = item.roomId.slice(9);
        return !knownActivityIds.has(activityId) && !replacedActivities.has(activityId);
      }
      return true;
    }), ...selected.flatMap(row => row.messages),
      ...workspace.messages.filter(message => sharedRooms.has(message.roomId))],
    notices: base.notices.filter(item => retained(item.groupId)),
    tasks: [...base.tasks.filter(item => retained(item.groupId)), ...workspace.tasks.filter(item => memberGroups.has(item.groupId))],
    polls: [...base.polls.filter(item => retained(item.groupId)), ...workspace.polls.filter(item => memberGroups.has(item.groupId))],
    posts: [...base.posts.filter(item => retained(item.groupId)), ...workspace.posts.filter(post => memberGroups.has(post.groupId))],
    media: [...base.media.filter(item => retained(item.groupId)), ...workspace.media.filter(item => memberGroups.has(item.groupId))],
    invites: base.invites.filter(item => !item.groupId || retained(item.groupId)),
    sharedJournals: [...base.sharedJournals.filter(item => retained(item.groupId)), ...workspace.sharedJournals.filter(item => memberGroups.has(item.groupId))],
    ...(base.games || workspace.games.length ? { games: [...(base.games ?? []).filter(item => retained(item.groupId)), ...workspace.games.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.challenges || workspace.challenges.length ? { challenges: [...(base.challenges ?? []).filter(item => retained(item.groupId)), ...workspace.challenges.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.placeFeedback || workspace.placeFeedback.length ? { placeFeedback: [...(base.placeFeedback??[]).filter(item => retained(item.groupId)), ...workspace.placeFeedback.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.placeMenus || workspace.placeMenus.length ? { placeMenus: [...(base.placeMenus??[]).filter(item => retained(item.groupId)), ...workspace.placeMenus.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.decisions || workspace.decisions.length ? { decisions: [...(base.decisions??[]).filter(item => retained(item.groupId)), ...workspace.decisions.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.personalRoutes || workspace.personalRoutes.length ? { personalRoutes: [...(base.personalRoutes??[]).filter(item => retained(item.groupId)), ...workspace.personalRoutes.filter(item => memberGroups.has(item.groupId))] } : {}),
    ...(base.visitGuides || workspace.visitGuides.length ? { visitGuides: [...(base.visitGuides??[]).filter(item => retained(item.groupId)), ...workspace.visitGuides.filter(item => memberGroups.has(item.groupId))] } : {}),
  };
}

function keepLocalRows<T>(local: readonly T[], before: readonly T[], edited: readonly T[], protect: (item: T) => boolean): T[] {
  if (JSON.stringify(before.filter(protect)) !== JSON.stringify(edited.filter(protect))) throw new Error(readOnlyNotice);
  return [...edited.filter(item => !protect(item)), ...local.filter(protect)];
}

export function createMoiminCloudRepository(base: TogetherRepository, actorId: string, transport = rpc, workspaceEnabled = isLocalBackend() || import.meta.env?.VITE_MOIMIN_CLOUD_WORKSPACE === '1', paged = isLocalBackend()): MoiminCloudRepository {
  let rows = new Map<string, CloudGroup>();
  let workspace = emptyWorkspace;
  const knownGroupIds = new Set<string>();
  const knownActivityIds = new Set<string>();
  const listeners = new Set<() => void>();
  let snapshot = base.getSnapshot();
  let baseSnapshot = snapshot;
  let error: string | null = null;
  let active: AbortController | null = null;
  let roomScope: string | undefined;
  let appointmentScope: string | undefined;
  let unsubscribeBase: (() => void) | null = null;
  let fingerprint = '';
  let historyRequest: AbortController | null = null;
  let more = { messages: false, posts: false };
  let scopeRevision = 0;
  const invalidateRequests = () => {
    ++scopeRevision;
    active?.abort();
    historyRequest?.abort();
    historyRequest = null;
  };

  const notify = () => listeners.forEach(listener => listener());
  const publish = (force = false) => {
    const latest = base.getSnapshot();
    const nextFingerprint = JSON.stringify([[...rows.values()], workspace]);
    if (!force && latest === baseSnapshot && nextFingerprint === fingerprint) return;
    const next = project(latest, rows.values(), knownGroupIds, actorId, workspace, knownActivityIds, {});
    if (!isTogetherState(next)) return fail();
    snapshot = frozen(next);
    baseSnapshot = latest;
    fingerprint = nextFingerprint;
    notify();
  };

  const revokePrivate = (groupId?: string) => {
    invalidateRequests();
    workspace = emptyWorkspace;
    more = { messages: false, posts: false };
    const result = new Map<string, CloudGroup>();
    for (const row of rows.values()) {
      if (groupId && row.group.id !== groupId) { result.set(row.group.id, row); continue; }
      if (!row.group.promotionPublished) continue;
      result.set(row.group.id, { ...row, members: [], applicants: [], messages: [], applications: [], group: { ...row.group, memberIds: [], blockedMemberIds: [], memberPresentations: undefined } });
    }
    rows = result;
  };

  const refresh = async (groupId?: string, activityId?: string): Promise<boolean> => {
    if (groupId !== undefined && !id(groupId) || activityId !== undefined && !id(activityId)) return false;
    invalidateRequests();
    if (roomScope !== groupId || appointmentScope !== activityId) {
      roomScope = groupId;
      appointmentScope = activityId;
      more = { messages: false, posts: false };
      workspace = { ...workspace, messages: [], posts: [], media: [], tasks: [], polls: [], games: [], challenges: [] };
      rows = new Map([...rows].map(([key, row]) => [key, key === roomScope && !activityId ? row : { ...row, messages: [] }]));
      publish();
    }
    const request = new AbortController();
    active = request;
    try {
      const nextWorkspace = actorId && workspaceEnabled
        ? await transport(actorId, 'moimin_workspace_feed', { p_group_id: groupId ?? null, p_activity_id: activityId ?? null }, request.signal).then(raw => readWorkspace(raw, activityId, paged && !groupId && !activityId, groupId, actorId))
        : emptyWorkspace;
      // The board API presents newest first. Internally both streams run oldest first.
      if (paged && nextWorkspace !== emptyWorkspace) nextWorkspace.posts.reverse();
      const targetGroup = groupId || nextWorkspace.activities.find(item => item.id === activityId)?.groupId;
      const result = readFeed(await transport(actorId, 'moimin_group_feed', { p_group_id: targetGroup ?? null }, request.signal), actorId, targetGroup, paged && !groupId && !activityId);
      request.signal.throwIfAborted();
      const next = targetGroup ? new Map([...rows].map(([key, row]) => [key, { ...row, messages: [] }])) : new Map<string, CloudGroup>();
      if (targetGroup) next.delete(targetGroup);
      result.forEach(row => next.set(row.group.id, row));
      const checkedIds = new Set([...knownGroupIds, ...result.map(row => row.group.id)]);
      const checkedActivities = new Set([...knownActivityIds, ...nextWorkspace.activities.map(item => item.id)]);
      const partialScope = groupId || activityId ? { targetGroupId: targetGroup } : undefined;
      if (!isTogetherState(project(base.getSnapshot(), next.values(), checkedIds, actorId, nextWorkspace, checkedActivities, partialScope))) return fail();
      result.forEach(row => knownGroupIds.add(row.group.id));
      nextWorkspace.activities.forEach(activity => knownActivityIds.add(activity.id));
      rows = next;
      workspace = nextWorkspace;
      more = { messages: (activityId ? workspace.messages.length : result[0]?.messages.length ?? 0) >= pageSize, posts: workspace.posts.length >= pageSize };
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

  // Only one scoped page at a time. No text search reaches SQLite.
  const historyGroup = () => roomScope || workspace.activities.find(item => item.id === appointmentScope)?.groupId;
  const historyItems = (kind: HistoryKind) => kind === 'posts' ? workspace.posts
    : appointmentScope ? workspace.messages : rows.get(roomScope || '')?.messages ?? [];
  const historyState = (kind: HistoryKind) => {
    const groupId = historyGroup();
    if (!paged || !actorId || !groupId || !rows.get(groupId)?.group.memberIds.includes(actorId) || !more[kind]) return;
    return historyItems(kind).length >= windowSize[kind] ? 'limit' as const : 'older' as const;
  };
  const page = async (kind: HistoryKind, direction: 'before' | 'after') => {
    const groupId = historyGroup(), activityId = appointmentScope;
    const row = groupId && rows.get(groupId);
    if (!paged || !groupId || !row || !row.group.memberIds.includes(actorId)) return;
    if (direction === 'before' && (historyState(kind) !== 'older' || historyRequest)) return;
    const ordered = historyItems(kind);
    const cursor = direction === 'before' ? ordered[0]?.id : ordered.at(-1)?.id;
    if (!cursor || active || historyRequest) { await refresh(roomScope, appointmentScope); return; }
    const revision = scopeRevision;
    const request = new AbortController();
    historyRequest = request;
    try {
      const raw = await transport(actorId, 'moimin_history', {
        p_group_id: groupId, p_activity_id: activityId ?? null, p_kind: kind, p_limit: pageSize,
        [direction === 'before' ? 'p_before' : 'p_after']: cursor,
      }, request.signal);
      if (revision !== scopeRevision || request.signal.aborted) return;
      if (!object(raw) || !Array.isArray(raw.items) || raw.items.length > pageSize || typeof raw.hasMore !== 'boolean') return fail();
      // A burst bigger than one page means we missed events. Reconcile the latest window once.
      if (direction === 'after' && raw.hasMore) { await refresh(roomScope, appointmentScope); return; }
      const previousWorkspace = workspace, previousMessages = row.messages, previousMore = more[kind];
      if (kind === 'messages') {
        const roomId = activityId ? roomIdForActivity(activityId) : roomIdForGroup(groupId);
        const items = raw.items.map(item => readMessage(item, roomId));
        const merged = mergePage(activityId ? workspace.messages : row.messages, items, windowSize.messages, direction === 'before');
        if (activityId) workspace = { ...workspace, messages: merged };
        else rows.set(groupId, { ...row, messages: merged });
      } else {
        const { posts } = readWorkspace({ posts: raw.items, activities: [], messages: [] });
        if (posts.some(post => post.groupId !== groupId || activityId && post.activityId !== activityId || !timestamp(post.createdAt))) return fail();
        workspace = { ...workspace, posts: mergePage(workspace.posts, direction === 'before' ? posts.reverse() : posts, windowSize.posts, direction === 'before') };
      }
      more[kind] = direction === 'before' ? raw.hasMore || ordered.length + raw.items.length > windowSize[kind]
        : previousMore || historyItems(kind).length >= windowSize[kind];
      try { publish(more[kind] !== previousMore); }
      catch (reason) {
        rows.set(groupId, { ...row, messages: previousMessages });
        workspace = previousWorkspace;
        more[kind] = previousMore;
        throw reason;
      }
    } catch (reason) {
      if (request.signal.aborted) return;
      if (reason instanceof MoiminCloudError && ['ACCOUNT_CHANGED', '42501', 'P0002'].includes(reason.code)) {
        revokePrivate(reason.code === 'ACCOUNT_CHANGED' ? undefined : groupId);
        error = reason.message;
        publish(true);
      }
      throw reason;
    } finally { if (historyRequest === request) historyRequest = null; }
  };
  // Directory and inbox keep one preview per room, never the whole history.
  const preview = async (groupId: string, activityId?: string | null) => {
    const row = rows.get(groupId);
    if (!row?.group.memberIds.includes(actorId)) return;
    if (activityId && !workspace.activities.some(item => item.id === activityId && item.groupId === groupId)) return;
    const revision = scopeRevision;
    const roomId = activityId ? roomIdForActivity(activityId) : roomIdForGroup(groupId);
    try {
      const raw = await transport(actorId, 'moimin_history', {
        p_group_id: groupId, p_activity_id: activityId || null, p_kind: 'messages', p_latest: true, p_limit: 1,
      });
      if (revision !== scopeRevision) return;
      if (!object(raw) || !Array.isArray(raw.items) || raw.items.length > 1) return fail();
      const messages = raw.items.map(item => readMessage(item, roomId));
      if (activityId) workspace = { ...workspace, messages: [...workspace.messages.filter(item => item.roomId !== roomId), ...messages] };
      else rows.set(groupId, { ...row, messages });
      publish();
    } catch (reason) {
      if (revision !== scopeRevision) return;
      if (reason instanceof MoiminCloudError && ['ACCOUNT_CHANGED', '42501', 'P0002'].includes(reason.code)) {
        revokePrivate(reason.code === 'ACCOUNT_CHANGED' ? undefined : groupId);
        error = reason.message;
        publish(true);
      }
    }
  };
  const invalidate = async (change: GroupChange) => {
    if (change.kind === 'signed-out') {
      revokePrivate();
      error = sessionMismatch().message;
      publish(true);
      return;
    }
    const groupId = historyGroup();
    const append = change.kind === 'send' || change.kind === 'post';
    if (paged && !roomScope && !appointmentScope && actorId && change.groupId) {
      if (change.kind === 'send' || change.kind === 'delete-message') {
        if (active) await refresh(); else await preview(change.groupId, change.activityId);
        return;
      }
      if (change.kind && ['post', 'comment', 'like', 'message-reaction'].includes(change.kind)) return;
    }
    if (paged && append && groupId && groupId !== change.groupId) return;
    if (paged && append && change.groupId && groupId === change.groupId && actorId) {
      const kind = change.kind === 'send' ? 'messages' : 'posts';
      if (change.entryId && historyItems(kind).some(item => item.id === change.entryId)) return;
      if (change.kind === 'send' && (change.activityId || undefined) !== appointmentScope) return;
      if (change.kind === 'post' && appointmentScope && change.activityId !== appointmentScope) return;
      try { await page(kind, 'after'); return; }
      catch (reason) {
        if (reason instanceof MoiminCloudError && ['ACCOUNT_CHANGED', '42501', 'P0002'].includes(reason.code)) return;
      }
    }
    await refresh(roomScope, appointmentScope);
  };
  return {
    historyState,
    loadOlder: kind => page(kind, 'before'),
    invalidate,
    getSnapshot: () => snapshot,
    getError: () => error || base.getError(),
    revision: groupId => rows.get(groupId)?.revision ?? 0,
    workspaceEnabled,
    isSharedActivity: activityId => knownActivityIds.has(activityId),
    isSharedPost: postId => workspace.posts.some(post => post.id === postId),
    photoCount: postId => workspace.posts.find(post => post.id === postId)?.photoCount ?? 0,
    photoPreview: postId => workspace.posts.find(post => post.id === postId)?.previewPhoto,
    async readInvite(groupId, token, signal) {
      if (!actorId || !id(groupId) || !/^[a-f0-9]{64}$/.test(token)) throw sessionMismatch();
      const data = await transport(actorId, 'moimin_group_invite', { p_group_id: groupId, p_token: token }, signal);
      if (!object(data) || data.groupId !== groupId || typeof data.name !== 'string' || !timestamp(data.expiresAt)
        || typeof data.owner !== 'boolean' || typeof data.alreadyMember !== 'boolean' || typeof data.used !== 'boolean'
        || data.activityId !== undefined && (!id(data.activityId) || typeof data.activityTitle !== 'string')) return fail();
      return data as unknown as MoiminGroupInvitation;
    },
    async loadPhotos(groupId, postId, signal) {
      const photos = await transport(actorId, 'moimin_board_photos', { p_group_id: groupId, p_post_id: postId }, signal);
      if (!isTogetherPhotoAttachments(photos)) return fail();
      return photos;
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      unsubscribeBase ??= base.subscribe(() => publish());
      publish();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { invalidateRequests(); unsubscribeBase?.(); unsubscribeBase = null; }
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
      const replacedExamples = replacedExampleIds(local, rows.values());
      const publicActivityIds = new Set([
        ...knownActivityIds,
        ...[...rows.values()].flatMap(row => row.activities.map(item => item.id)),
        ...local.activities.filter(activity => replacedExamples.has(activity.groupId)).map(activity => activity.id),
      ]);
      const localOwnedIds = ownedServerGroupIds(local, rows.values(), actorId);
      const protectedGroup = (groupId: string) => knownGroupIds.has(groupId) || replacedExamples.has(groupId);
      const protectedLocalContent = (item: { groupId?: string }) => Boolean(item.groupId && protectedGroup(item.groupId) && !localOwnedIds.has(item.groupId));
      const protectedActivity = (activity: TogetherActivity) => publicActivityIds.has(activity.id) || protectedLocalContent(activity);
      const protectedRooms = new Set([
        ...Array.from(knownGroupIds, roomIdForGroup),
        ...Array.from(replacedExamples, roomIdForGroup),
        ...Array.from(publicActivityIds, roomIdForActivity),
      ]);
      const protectedPostIds = new Set(workspace.posts.map(post => post.id));
      const protectedPollIds = new Set(workspace.polls.map(poll => poll.id));
      const protectedTaskIds = new Set(workspace.tasks.map(task => task.id));
      const protectedGameIds = new Set(workspace.games.map(game => game.id));
      const protectedChallengeIds = new Set(workspace.challenges.map(challenge => challenge.id));
      const protectedMediaIds = new Set(workspace.media.map(media => media.id));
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
          return [[field, keepLocalRows<{ groupId?: string; id?: string }>(draft[field] || [], before[field] || [], edited[field] || [],
            item => protectedLocalContent(item) || field === 'posts' && Boolean(item.id && protectedPostIds.has(item.id))
              || field === 'media' && Boolean(item.id && protectedMediaIds.has(item.id))
              || field === 'polls' && Boolean(item.id && protectedPollIds.has(item.id))
              || field === 'tasks' && Boolean(item.id && protectedTaskIds.has(item.id))
              || field === 'games' && Boolean(item.id && protectedGameIds.has(item.id))
              || field === 'challenges' && Boolean(item.id && protectedChallengeIds.has(item.id)))]];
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
        if (['42501', 'P0002', '40001'].includes(reason.code)) await refresh(groupId, appointmentScope);
        throw reason;
      }
      if (paged && groupId === historyGroup() && action === 'send') {
        await invalidate({ kind: action, groupId, entryId: typeof data.id === 'string' ? data.id : undefined, activityId: typeof data.activityId === 'string' ? data.activityId : undefined });
      } else await refresh(groupId, appointmentScope);
    },
    async workspace(groupId, action, data = {}) {
      const roomTool = action.includes('-poll') || action === 'create-task' || action === 'task-completion';
      if (!actorId || !workspaceEnabled) throw sessionMismatch();
      if (!id(groupId)) throw new MoiminCloudError('INVALID_GROUP', '모임을 다시 선택해 주세요.');
      try {
        await transport(actorId, 'moimin_workspace_command', { p_group_id: groupId, p_action: action, p_data: data });
      } catch (cause) {
        const reason = cause instanceof MoiminCloudError ? cause : new MoiminCloudError('NETWORK');
        if (reason.code === 'ACCOUNT_CHANGED') { active?.abort(); revokePrivate(); publish(true); }
        if (['42501', 'P0002', '40001'].includes(reason.code)) await refresh(roomTool ? roomScope : groupId, appointmentScope);
        throw reason;
      }
      if (paged && groupId === historyGroup() && (action === 'send' || action === 'post' && !data.publicExcerpt)) {
        await invalidate({ kind: action, groupId, entryId: typeof data.id === 'string' ? data.id : undefined, activityId: typeof data.activityId === 'string' ? data.activityId : undefined });
      } else await refresh(roomTool ? roomScope : groupId, appointmentScope);
    },
  };
}
