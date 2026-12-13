import type { Journey, Place } from '../data';
import { copyJourneyForGroup, createEmptyState, roomIdForActivity, roomIdForGroup, type TogetherState } from './model.ts';
import { createDiscoveryCatalog, DISCOVERY_CATALOG_VERSION } from './discoveryExamples.ts';
import { koreaDay, shiftDay } from './discovery.ts';
import { exampleGroupPhoto } from './groupPhotoAssets.ts';
import { exampleMemberAvatar } from './exampleMemberAvatars.ts';
import { addReviewDemoMessages } from './reviewDemoMessages.ts';
import { addFamilyBoardReviewPhotos, addFamilyBoardReviewReplies, addReviewDemoPosts } from './reviewDemoPosts.ts';
import { readAlbumMedia } from './albumComments.ts';
import { MOA_CHAT_EXAMPLE_MESSAGES } from './chatSummaryExample.ts';
import { getReportEnterpriseDate } from '../enterprise/reportEnterpriseDate.ts';
import { customerStorage, reportSampleMode } from '../reportSample.ts';

export const TOGETHER_REVIEW_MEMBER_ID = 'spotlog-local-review-member';
export const REPORT_COMPANY_APPOINTMENT_ID = 'report-company-appointment';
const reportCompanyGroupId = 'report-company-room';
const familyReportMeetingPlace = '부산역 2번 출구';
const familyReportMeetingTime = '10:30';
const legacyFamilyReportMeetingPoint = `${familyReportMeetingPlace} · ${familyReportMeetingTime}`;
/** Fictional review members and conversations; group covers use synthetic activity photographs. */
export function createSeedState(viewerId: string, name: string, places: Place[]): TogetherState {
  const state = createEmptyState(viewerId, name);
  const now = new Date();
  const day = (offset: number) => { const date = new Date(now); date.setDate(date.getDate() + offset); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
  const time = (minute: number) => new Date(now.getTime() - (80 - minute) * 60_000).toISOString();
  const busan = places.filter(place => place.area.startsWith('부산'));
  const cover = busan.find(place => place.kind === 'LANDMARK' && place.image)?.image ?? places.find(place => place.image)?.image ?? '';
  const catalogue = createDiscoveryCatalog(places, now);
  state.groups.push(...catalogue.groups); state.members.push(...catalogue.members); state.activities.push(...catalogue.activities);
  state.discoveryCatalogVersion = DISCOVERY_CATALOG_VERSION;
  // Real account IDs receive no synthetic memberships or private sample conversations.
  if (viewerId !== TOGETHER_REVIEW_MEMBER_ID) return state;
  state.members.push(...[{ id: 'example-parent', name: '엄마' }, { id: 'example-sibling', name: '지우' }, { id: 'example-friend', name: '도윤' }, { id: 'example-applicant', name: '여행 친구' }].map(member => ({ ...member, avatar: exampleMemberAvatar(member.id) })));
  state.exampleMemberAvatarVersion = 1;
  state.groups.push(
    { id: 'family-busan', name: '우리 가족 여행', kind: 'FAMILY', region: '부산', introduction: '다음 여행도 지난 여행도 함께 모아 두는 우리 가족 공간.', cover: exampleGroupPhoto('family-busan'),
      visibility: 'PRIVATE', ownerId: viewerId, memberIds: [viewerId, 'example-parent', 'example-sibling'], managerIds: [], archived: false, promotionPublished: false },
    { id: 'weekend-walk', name: '우리 동네 취향 모임', kind: 'FRIENDS', region: '부산', introduction: '커피 한 잔부터 책 이야기까지, 편하게 만나 서로의 취향을 나눠요.', cover: exampleGroupPhoto('weekend-walk'), sourceKind: 'EXAMPLE', createdAt: '2026-10-01T00:00:00.000Z', discovery: { joinMode: 'APPROVAL', topics: ['SOCIAL', 'BOOK', 'CAFE'], district: '부산진구', style: 'NEIGHBORHOOD', recruitment: 'PAUSED', welcome: '친구끼리 가볍게 이야기 나누는 모임이에요.', joinGuide: '초대받은 사람만 들어올 수 있어요.' },
      visibility: 'PRIVATE', ownerId: 'example-friend', memberIds: [viewerId, 'example-friend', 'example-guide'], managerIds: [], archived: false, promotionPublished: false }
  );
  const selected = [busan.find(place => place.kind === 'LANDMARK' && place.name.includes('해운대')) ?? busan.find(place => place.kind === 'LANDMARK'), busan.find(place => place.kind === 'FOOD'), busan.find(place => place.kind === 'CAFE' && place.area.includes('해운대')) ?? busan.find(place => place.kind === 'CAFE'), busan.find(place => place.kind === 'STAY')].filter((place): place is Place => Boolean(place));
  const routePlaces = selected.map((place, index) => ({ ...structuredClone(place), note: '', visitId: `family-visit-${index + 1}`, bookingFixed: undefined, anchorVisitId: undefined, time: undefined, move: undefined }));
  state.groups.find(group => group.id === 'family-busan')!.interestPlaceIds = selected.map(place => place.id);
  const journey: Journey = { id: 'family-shared-trip', purpose: 'PLAN', planStage: 'READY', title: '부산 가족여행', region: '부산', dateRange: '2박 3일', duration: '2박 3일', status: 'PLANNING', visibility: 'PRIVATE', cover,
    summary: '', story: '', tags: ['가족', '여유롭게'], saves: 0, author: name, isMine: false, days: [
      { dayId: 'family-day-1', day: 1, date: day(3), title: '바다와 한 끼', story: '', places: routePlaces.filter(place => place.kind !== 'CAFE'),
        blocks: routePlaces.filter(place => place.kind !== 'CAFE').map(place => ({ id: `block-${place.visitId}`, type: 'PLACE', placeId: place.id, visitId: place.visitId })) },
      { dayId: 'family-day-2', day: 2, date: day(4), title: '카페에서 쉬어 가기', story: '', places: routePlaces.filter(place => place.kind === 'CAFE'),
        blocks: routePlaces.filter(place => place.kind === 'CAFE').map(place => ({ id: `block-${place.visitId}`, type: 'PLACE', placeId: place.id, visitId: place.visitId })) },
      { dayId: 'family-day-3', day: 3, date: day(5), title: '돌아가는 날', story: '', places: [], blocks: [] }
    ] };
  state.activities.push(
    { id: 'family-next', groupId: 'family-busan', title: '부산 가족여행', date: day(3), endDate: day(5), meetingPoint: legacyFamilyReportMeetingPoint, description: '오래 걷지 않고 바다와 식사를 여유롭게 즐기는 여행.', status: 'PLANNED', leadId: viewerId, editorIds: ['example-sibling'], participants: { [viewerId]: 'JOINED', 'example-parent': 'JOINED', 'example-sibling': 'MAYBE' }, arrivedIds: [], journey, revision: 1 },
    { id: 'family-past', groupId: 'family-busan', title: '지난 주말 바다 나들이', date: day(-14), endDate: day(-14), meetingPoint: '해변 입구', description: '다녀온 일정과 사진을 모아 두었어요.', status: 'COMPLETED', leadId: viewerId, editorIds: [], participants: { [viewerId]: 'JOINED', 'example-parent': 'JOINED' }, arrivedIds: [viewerId, 'example-parent'], revision: 1 },
    { id: 'family-undated', groupId: 'family-busan', title: '다음에는 카페 나들이', date: '', endDate: '', meetingPoint: '', description: '장소 후보부터 모으는 중이에요.', status: 'PLANNED', leadId: viewerId, editorIds: [], participants: {}, arrivedIds: [], revision: 1 },
    { id: 'friends-next', groupId: 'weekend-walk', title: '토요일 커피와 책 이야기', date: day(6), endDate: day(6), meetingPoint: '장소 후보는 참가자끼리 정해요.', description: '읽고 있는 책이나 좋아하는 이야기 하나를 가져와 커피와 함께 나눠요. 각자 주문과 이용 비용을 확인해요.', status: 'PLANNED', kind: 'MEETUP', startTime: '14:00', capacity: 8, leadId: 'example-friend', editorIds: [], participants: { [viewerId]: 'MAYBE', 'example-friend': 'JOINED' }, arrivedIds: [], revision: 1 }
  );
  state.invites.push({ id: 'seed-family-invite', intentId: 'seed-new-trip-intent', sourceTripId: 'seed-friend-personal-trip', sourceJourney: { ...copyJourneyForGroup(journey, '도윤'), title: '바다와 카페 주말 여행' }, senderId: 'example-friend', name: '다음 주말 함께 여행', kind: 'FRIENDS', region: '부산', acceptedBy: [], expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(), revoked: false });
  state.applications.push({ id: 'seed-family-application', groupId: 'family-busan', userId: 'example-applicant', status: 'PENDING' });
  const activityRoom = roomIdForActivity('family-next');
  state.messages.push(
    { id: 'family-general-1', roomId: roomIdForGroup('family-busan'), authorId: 'example-sibling', body: '지난 여행 사진은 앨범에 모아 둘게요. 다음 여행 이야기는 부산 가족여행 일정에서 해요.', createdAt: time(1) },
    { id: 'family-general-2', roomId: roomIdForGroup('family-busan'), authorId: viewerId, body: '좋아요. 공지와 다음 일정은 모임 홈에서도 볼 수 있어요.', createdAt: time(2) },
    { id: 'family-chat-1', roomId: activityRoom, authorId: 'example-sibling', body: '부산역에서 10시쯤 만나는 건 어때요?', createdAt: time(10) },
    { id: 'family-chat-2', roomId: activityRoom, authorId: viewerId, body: '기차 시간을 확인했어요. 부산역 10시 30분, 2번 출구로 확정해요.', createdAt: time(20) },
    { id: 'family-chat-3', roomId: activityRoom, authorId: 'example-parent', body: '계단이 적고 오래 걷지 않는 곳이면 좋겠어. 중간에 카페에서 쉬자.', createdAt: time(30) },
    { id: 'family-chat-4', roomId: activityRoom, authorId: 'example-sibling', body: '점심은 식당 A와 식당 B 중 골라요. 아직 결정하지 않았어요.', createdAt: time(40) },
    { id: 'family-chat-5', roomId: activityRoom, authorId: viewerId, body: '제가 식당 예약이 가능한지 알아볼게요. 아직 예약한 건 아니에요.', createdAt: time(50) },
    { id: 'family-chat-6', roomId: activityRoom, authorId: 'example-parent', body: '각자 보조배터리와 편한 신발을 챙기자.', createdAt: time(60) },
    { id: 'friends-chat-1', roomId: roomIdForGroup('weekend-walk'), authorId: 'example-friend', body: '토요일에 읽고 있는 책이나 좋아하는 이야기를 나눠요. 새 정모에 참가 여부를 남겨 주세요.', createdAt: time(35) }
  );
  state.notices.push({ id: 'family-notice', groupId: 'family-busan', title: '우리 가족 여행 안내', body: '여행별 이야기는 해당 일정 채팅에서 해요. 사진은 일정 앨범에 모아 주세요.', createdAt: time(1) },
    { id: 'family-meeting', groupId: 'family-busan', activityId: 'family-next', title: '만나는 시간·장소', body: '부산역 2번 출구에서 10시 30분에 만나요.', createdAt: time(20) });
  state.tasks.push({ id: 'family-task-reservation', groupId: 'family-busan', activityId: 'family-next', title: '점심 식당 예약 가능 여부 확인', assigneeId: viewerId, dueDate: day(2), completed: false, sourceMessageIds: ['family-chat-5'] },
    { id: 'family-task-battery', groupId: 'family-busan', activityId: 'family-next', title: '보조배터리와 편한 신발 챙기기', completed: false, sourceMessageIds: ['family-chat-6'] });
  state.polls.push({ id: 'family-food-poll', groupId: 'family-busan', activityId: 'family-next', question: '점심 식당 후보 고르기', options: [{ id: 'food-a', label: '식당 A · 후보', voterIds: ['example-parent'] }, { id: 'food-b', label: '식당 B · 후보', voterIds: ['example-sibling'] }], closed: false });
  state.posts.push({ id: 'family-post', groupId: 'family-busan', activityId: 'family-past', authorId: 'example-parent', title: '천천히 걸어서 더 좋았던 하루', body: '많은 곳보다 함께 쉬어 간 시간이 좋았어요. 다음에도 중간에 카페 시간을 넣으면 좋겠어요.', category: 'REVIEW', createdAt: new Date(now.getTime() - 12 * 86_400_000).toISOString(), likes: [viewerId], comments: [] });
  selected.filter(place => place.image).slice(0, 3).forEach((place, index) => state.media.push({ id: `family-photo-${index}`, groupId: 'family-busan', activityId: 'family-past', authorId: viewerId, url: place.image, kind: 'PHOTO', caption: `${place.name} · 기존 장소 사진으로 보는 앨범 예시`, createdAt: time(index) }));
  state.readCursors[activityRoom] = time(15);
  return hydrateReviewDemoContent(state, viewerId, places, now);
}

export function createReportGroupSeed(viewerId: string, name: string, places: Place[]): TogetherState {
  const state = createSeedState(viewerId, name, places);
  if (viewerId !== TOGETHER_REVIEW_MEMBER_ID) return state;
  const now = Date.now();
  const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  state.messages.push(...MOA_CHAT_EXAMPLE_MESSAGES.map((source, index) => ({ ...source, createdAt: minutesAgo(20 - index) })));
  state.readCursors[roomIdForActivity('family-next')] = minutesAgo(21);
  return hydrateReportGroupSample(state, viewerId);
}

export function hydrateReportGroupSample(state: TogetherState, viewerId: string, now = new Date()): TogetherState {
  const withEnterprise = hydratePublicReportDemo(hydrateReportEnterpriseAppointment(state, viewerId, now), viewerId, now);
  if (viewerId !== TOGETHER_REVIEW_MEMBER_ID || !withEnterprise.groups.some(group =>
    group.id === 'family-busan' && group.visibility === 'PRIVATE' && group.ownerId === viewerId)) return withEnterprise;
  const target = withEnterprise.activities.find(activity => activity.id === 'family-next' && activity.groupId === 'family-busan'
    && activity.leadId === viewerId && activity.status === 'PLANNED'
    && ((activity.startTime === undefined && activity.meetingPoint === legacyFamilyReportMeetingPoint)
      || (activity.startTime === familyReportMeetingTime && activity.meetingPoint === familyReportMeetingPlace)));
  if (!target) return withEnterprise;
  // Adding the original rainy-day cafe to the seed advanced the activity revision once.
  const sampleCafeId = 'catalog-busan-momos-domoheon';
  const onlySeededProposal = target.revision === 2 && target.placeCandidateIds?.length === 1
    && target.placeCandidateIds[0] === sampleCafeId && withEnterprise.messages.some(message =>
      message.id === 'place-proposal:review-demo-trip-rain-place' && message.roomId === roomIdForActivity(target.id)
      && message.authorId === 'example-sibling' && message.placeProposal?.publicPlaceId === sampleCafeId);
  if (target.revision !== 1 && !onlySeededProposal) return withEnterprise;
  const needsStructuredTime = target.startTime === undefined;
  const day = koreaDay(now);
  const journey = target.journey;
  // Keep the example usable after its last DAY without shifting any customer-edited schedule or reservation.
  const expiredSeed = target.endDate < day && /^\d{4}-\d{2}-\d{2}$/.test(target.date)
    && Number.isFinite(Date.parse(`${target.date}T00:00:00+09:00`))
    && !target.arrivedIds.length && journey?.id === 'family-shared-trip' && !journey.startDate
    && journey.days.length === 3 && target.endDate === shiftDay(target.date, 2)
    && journey.days.every((item, index) => item.dayId === `family-day-${index + 1}`
      && item.date === shiftDay(target.date, index) && item.places.every(place => !place.bookingFixed));
  if (!needsStructuredTime && !expiredSeed) return withEnterprise;

  const shiftedDate = expiredSeed ? shiftDay(day, 3) : target.date;
  const corrected = { ...target, meetingPoint: familyReportMeetingPlace, startTime: familyReportMeetingTime };
  if (expiredSeed && journey) {
    corrected.date = shiftedDate;
    corrected.endDate = shiftDay(shiftedDate, 2);
    corrected.journey = { ...journey, days: journey.days.map((item, index) => ({ ...item, date: shiftDay(shiftedDate, index) })) };
  }
  return {
    ...withEnterprise,
    activities: withEnterprise.activities.map(activity => activity === target ? corrected : activity),
    tasks: expiredSeed ? withEnterprise.tasks.map(task => task.id === 'family-task-reservation'
      && task.groupId === target.groupId && task.activityId === target.id && !task.completed
      && task.dueDate === shiftDay(target.date, -1) ? { ...task, dueDate: shiftDay(shiftedDate, -1) } : task) : withEnterprise.tasks,
  };
}

/** Direct report links add fictional, private examples only; existing edits and ordinary accounts stay intact. */
export function hydratePublicReportDemo(state: TogetherState, viewerId: string, now = new Date()): TogetherState {
  if (viewerId !== TOGETHER_REVIEW_MEMBER_ID || !Number.isFinite(now.getTime())) return state;
  const family = state.groups.find(group => group.id === 'family-busan' && group.ownerId === viewerId
    && group.visibility === 'PRIVATE' && !group.archived && group.spaceType !== 'ACTIVITY'
    && group.memberIds.includes(viewerId) && !group.blockedMemberIds?.includes(viewerId));
  if (!family || !state.members.some(member => member.id === viewerId)) return state;
  const next = structuredClone(state), today = koreaDay(now), timestamp = now.toISOString();
  let changed = false;
  if (!state.groups.some(group => group.id === 'report-demo-hobby')
    && !state.activities.some(activity => activity.id === 'report-demo-hobby-next')) {
    next.groups.push({ id: 'report-demo-hobby', name: '동네 보드게임 모임 · 데모', kind: 'HOBBY', region: '부산',
      introduction: '일반 모임의 약속과 대화를 둘러보는 데모 예시예요.', cover: exampleGroupPhoto('discovery-busan-boardgame'),
      sourceKind: 'EXAMPLE', visibility: 'PRIVATE', ownerId: viewerId, memberIds: [viewerId], managerIds: [],
      archived: false, promotionPublished: false, createdAt: timestamp });
    next.activities.push({ id: 'report-demo-hobby-next', groupId: 'report-demo-hobby', title: '주말 보드게임 약속 · 데모',
      date: shiftDay(today, 2), endDate: shiftDay(today, 2), startTime: '14:00', meetingPoint: '모일 장소를 정해 보세요 · 데모',
      description: '데모 예시 약속이에요. 실제 참가나 예약은 발생하지 않아요.', status: 'PLANNED', kind: 'MEETUP',
      leadId: viewerId, editorIds: [], participants: {}, arrivedIds: [], revision: 1 });
    changed = true;
  }
  if (!state.groups.some(group => group.id === 'report-demo-oneoff')
    && !state.activities.some(activity => activity.id === 'report-demo-oneoff-next')) {
    next.groups.push({ id: 'report-demo-oneoff', name: '한 번만 만나는 저녁 · 데모', kind: 'FRIENDS', region: '부산',
      introduction: '이번 만남만 준비하는 비공개 일회성 데모예요.', cover: exampleGroupPhoto('public-busan-food'),
      sourceKind: 'EXAMPLE', spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'DINNER' }, visibility: 'PRIVATE',
      ownerId: viewerId, memberIds: [viewerId], managerIds: [], archived: false, promotionPublished: false, createdAt: timestamp });
    next.activities.push({ id: 'report-demo-oneoff-next', groupId: 'report-demo-oneoff', title: '가볍게 저녁 한 끼 · 데모',
      date: shiftDay(today, 1), endDate: shiftDay(today, 1), startTime: '18:30', meetingPoint: '모일 장소를 정해 보세요 · 데모',
      description: '일회성 모임의 데모 약속이에요. 실제 초대·참가·예약은 발생하지 않아요.', status: 'PLANNED', kind: 'MEETUP',
      leadId: viewerId, editorIds: [], participants: {}, arrivedIds: [], revision: 1 });
    changed = true;
  }
  const place = state.activities.find(activity => activity.id === 'family-next' && activity.groupId === family.id)
    ?.journey?.days.flatMap(day => day.places).find(place => place.kind === 'CAFE' && !place.personal && place.id && place.name);
  const parent = 'example-parent';
  const postId = 'report-demo-family-review', feedbackId = 'report-demo-family-rating';
  if (place && family.memberIds.includes(parent) && !family.blockedMemberIds?.includes(parent)
    && state.members.some(member => member.id === parent)
    && !state.posts.some(post => post.id === postId)
    && !(state.placeFeedback || []).some(row => row.id === feedbackId
      || row.groupId === family.id && !row.activityId && row.placeId === place.id && row.authorId === parent)) {
    const base = (import.meta.env?.BASE_URL ?? '/').replace(/\/?$/, '/');
    next.posts.push({ id: postId, groupId: family.id, authorId: parent, category: 'REVIEW',
      title: '사진과 별점이 있는 가족 후기 · 데모',
      body: '데모용 예시 후기예요. 함께한 사진과 카페 별점을 한 글에 남기는 모습을 확인할 수 있어요. 실제 방문·이용 후기나 예약 기록이 아니에요.',
      attachments: [{ id: 'report-demo-family-photo', url: base + 'media/groups/cafe-conversation-20261109.jpg',
        caption: '미리 준비한 카페 대화 사진 · 데모 예시' }],
      placeRatings: [{ placeId: place.id, placeName: place.name, rating: 4 }], createdAt: timestamp, likes: [], comments: [] });
    next.placeFeedback = [...(next.placeFeedback || []), { id: feedbackId, groupId: family.id, placeId: place.id,
      authorId: parent, rating: 4, note: '화면 체험을 위해 준비한 4점 평가 · 데모 예시예요. 실제 이용 평가가 아니에요.',
      recommended: false, purposes: [], experienceTags: [], photos: [], revision: 1, createdAt: timestamp, updatedAt: timestamp }];
    changed = true;
  }
  return changed ? next : state;
}

/** A private fictional appointment in the same room and search schema as customer appointments. */
function hydrateReportEnterpriseAppointment(state: TogetherState, viewerId: string, now = new Date()): TogetherState {
  if (viewerId !== TOGETHER_REVIEW_MEMBER_ID || !state.members.some(member => member.id === viewerId)) return state;
  const group = state.groups.find(group => group.id === reportCompanyGroupId);
  const appointment = state.activities.find(activity => activity.id === REPORT_COMPANY_APPOINTMENT_ID);
  const title = '부산 고객 방문';
  const meetingPoint = '해운대역 3번 출구';
  const storage = reportSampleMode ? customerStorage() : undefined;
  if (group || appointment) {
    if (!group || group.ownerId !== viewerId || group.sourceKind !== 'EXAMPLE' || group.visibility !== 'PRIVATE'
      || !appointment || appointment.groupId !== group.id || appointment.leadId !== viewerId
      || appointment.revision !== 1 || appointment.status !== 'PLANNED' || appointment.arrivedIds.length
      || appointment.title !== title || appointment.startTime !== '15:00' || appointment.endTime !== '20:00'
      || appointment.meetingPoint !== meetingPoint || appointment.date !== appointment.endDate) return state;
    const date = getReportEnterpriseDate(now, storage, appointment.date);
    return date === appointment.date ? state : { ...state,
      activities: state.activities.map(activity => activity === appointment ? { ...activity, date, endDate: date } : activity) };
  }
  const next = structuredClone(state);
  const room = roomIdForActivity(REPORT_COMPANY_APPOINTMENT_ID);
  const date = getReportEnterpriseDate(now, storage);
  const staff = ['민서', '서준', '지은', '도현', '유나', '하준', '채영'].map((name, index) => ({ id: `report-company-member-${index + 1}`, name }));
  const members = [viewerId, ...staff.map(person => person.id)];
  next.members.push(...staff);
  next.groups.push({
    id: reportCompanyGroupId, name: title, kind: 'FRIENDS', region: '부산', introduction: '고객 방문을 준비하는 예시 약속이에요.',
    cover: '', spaceType: 'ACTIVITY', sourceKind: 'EXAMPLE', visibility: 'PRIVATE', ownerId: viewerId,
    memberIds: members, managerIds: [], archived: false, promotionPublished: false,
  });
  next.activities.push({
    id: REPORT_COMPANY_APPOINTMENT_ID, groupId: reportCompanyGroupId, kind: 'MEETUP', title, date, endDate: date,
    startTime: '15:00', endTime: '20:00', meetingPoint, description: '보고서의 8인 고객 방문 예시예요. 18:00에 단체 식사하는 일정입니다.',
    status: 'PLANNED', leadId: viewerId, editorIds: [], participants: Object.fromEntries(members.map(id => [id, 'JOINED'])),
    arrivedIds: [], revision: 1,
  });
  const chat: Array<[string, string]> = [
    [staff[0].id, '처음에는 오후 2시에 해운대역에서 모이는 걸로 제안했어요. 고객 도착 시간을 보고 다시 정해요.'],
    [viewerId, '고객 도착 시간을 확인했어요. 해운대역 3번 출구에서 오후 3시에 만나는 걸로 확정해요.'],
    [staff[2].id, '참석 인원은 8명이에요. 18:00 단체 식사에 채식 메뉴 1인분이 가능한지 확인이 필요해요.'],
    [staff[0].id, '마린 테이블의 예시 견적을 일정에 반영했어요. 실제 예약이나 결제는 진행하지 않았어요.'],
    [staff[1].id, '고객용 자료 8부와 발표용 HDMI 어댑터는 제가 챙길게요.'],
    [staff[3].id, '비가 오면 실내 방문으로 바꿀 수 있는지 제가 확인할게요.'],
  ];
  next.messages.push(...chat.map(([authorId, body], index) => ({ id: `report-company-chat-${index + 1}`, roomId: room,
    authorId, body, createdAt: new Date(now.getTime() - (14 - index) * 60_000).toISOString() })));
  return next;
}

/** Install the fictional conversations and reviews once, in existing private review rooms. */
export function hydrateReviewDemoContent(state: TogetherState, accountId: string, places: Place[], now = new Date()): TogetherState {
  if (accountId !== TOGETHER_REVIEW_MEMBER_ID || state.reviewDemoContentVersion === 4) return state;
  const hasReviewSpace = state.groups.some(group => group.visibility === 'PRIVATE' && !group.archived
    && group.memberIds.includes(accountId) && !group.blockedMemberIds?.includes(accountId)
    && (group.id === 'family-busan' && group.ownerId === accountId || group.id === 'weekend-walk' && group.ownerId === 'example-friend'));
  if (!hasReviewSpace) return state;
  const next = structuredClone(state);
  const previousVersion = state.reviewDemoContentVersion ?? 0;
  if (previousVersion === 0 || previousVersion === 1) addReviewDemoMessages(next, accountId, places, now, previousVersion);
  if (previousVersion === 0) addReviewDemoPosts(next, accountId, now);
  if (previousVersion < 3) addFamilyBoardReviewPhotos(next, accountId);
  addFamilyBoardReviewReplies(next, accountId, now);
  const family = next.groups.find(group => group.id === 'family-busan' && group.ownerId === accountId && group.visibility === 'PRIVATE');
  const album = family && readAlbumMedia(next, accountId, family.id, 'family-photo-0', 'family-past');
  if (album?.canComment && album.item.authorId === accountId
    && family?.memberIds.includes('example-parent') && !family.blockedMemberIds?.includes('example-parent')
    && next.members.some(member => member.id === 'example-parent')) {
    const parentId = 'family-photo-first-comment';
    if (previousVersion < 3 && album.item.comments === undefined) {
      album.item.comments = [{ id: parentId, authorId: 'example-parent',
        body: '이쪽 벤치에서 바다 보던 게 생각나네. 다음에도 여기 잠깐 앉았다 가자.', createdAt: album.item.createdAt }];
    }
    const thread = album.item.comments;
    if (thread?.length === 1 && thread[0].id === parentId && thread[0].authorId === 'example-parent'
      && family.memberIds.includes('example-sibling') && !family.blockedMemberIds?.includes('example-sibling')
      && next.members.some(member => member.id === 'example-sibling')) {
      thread.push({ id: 'family-photo-demo-reply', parentId, authorId: 'example-sibling',
        body: '좋아. 다음에는 따뜻한 차도 가져가자. 지난번 벤치에서 바람이 꽤 불었잖아.', createdAt: now.toISOString() });
    }
  }
  next.reviewDemoContentVersion = 4;
  return next;
}
