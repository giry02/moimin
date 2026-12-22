import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyState, isMember, memberName } from '../src/together/model.ts';
import { createMoiminCloudRepository, MoiminCloudError } from '../src/together/moiminCloudGroups.ts';

const owner = '11111111-1111-4111-8111-111111111111';
const applicant = '22222222-2222-4222-8222-222222222222';
const stranger = '33333333-3333-4333-8333-333333333333';
const messageId = '44444444-4444-4444-8444-444444444444';
const groupId = 'april-book-club';
const secondGroupId = 'walk-together';
const date = '2026-12-14T01:00:00Z';
const approval = { id: groupId + ':' + applicant, groupId, userId: applicant, name: '호수', message: '책을 함께 읽고 싶어요.', createdAt: date, decidedAt: null, decidedBy: null, status: 'PENDING', joinMode: 'APPROVAL' };
const member = { id: applicant, name: '호수' };
const meeting = { id: 'april-reading', groupId, title: '함께 읽기', date: '2026-12-30', endDate: '', description: '책 한 권 골라요.', status: 'PLANNED' };
const message = { id: messageId, roomId: 'group:' + groupId, authorId: owner, body: '다음 책 함께 골라요.', createdAt: date, deleted: false, mentions: [] };
const cloud = (extra = {}) => ({ id: groupId, ownerId: owner, name: '책 읽는 친구들', kind: 'HOBBY', region: '부산',
  introduction: '동네에서 같이 읽는 모임입니다.', cover: 'https://example.com/group.jpg', createdAt: date, published: true,
  discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' },
  revision: 2, memberCount: 1, applications: [], members: [], publicActivities: [], messages: [], ...extra });

function memory(actor, initialize = () => {}) {
  let state = createEmptyState(actor, '내 계정');
  initialize(state);
  const listeners = new Set();
  let error;
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    update(recipe) {
      const draft = structuredClone(state);
      try { recipe(draft); } catch (cause) { error = cause.message; return false; }
      state = draft;
      error = null;
      listeners.forEach(listener => listener());
      return true;
    },
    refreshTemporaryRooms: () => true,
    getError: () => error,
  };
}

test('guest and pending applicant see the public summary but never receive private room records', async () => {
  const guestBase = memory('');
  const ownerRow = { id: owner, name: '드로잉북' };
  const transport = async (_actor, _rpc, args) => {
    assert.deepEqual(args, { p_group_id: groupId });
    return [cloud({ members: [ownerRow], applications: [approval], messages: [message],
      publicActivities: [{ ...meeting, meetingPoint: '비공개 집결지', editorIds: [owner] }] })];
  };
  const guest = createMoiminCloudRepository(guestBase, '', transport);
  assert.equal(await guest.refresh(groupId), true);
  assert.equal(guest.getSnapshot().groups[0].publicMemberCount, 1);
  assert.deepEqual(guest.getSnapshot().members, []);
  assert.deepEqual(guest.getSnapshot().applications, []);
  assert.deepEqual(guest.getSnapshot().messages, []);
  assert.equal(guest.getSnapshot().activities[0].meetingPoint, '');
  assert.deepEqual(guest.getSnapshot().activities[0].editorIds, []);
  assert.ok(!JSON.stringify(guest.getSnapshot()).includes('비공개 집결지'));
  await assert.rejects(() => guest.command(groupId, 'join'), { code: 'ACCOUNT_CHANGED' });

  const pending = createMoiminCloudRepository(memory(applicant), applicant, transport);
  assert.equal(await pending.refresh(groupId), true);
  assert.equal(isMember(pending.getSnapshot(), applicant, groupId), false);
  assert.equal(pending.getSnapshot().applications[0].joinProfile.nickname, '호수');
  assert.deepEqual(pending.getSnapshot().messages, []);
});

test('chat sync preserves validated location and previous place cards only for approved members', async () => {
  const location = { kind: 'CURRENT', name: '현재 위치', lat: 37.5, lng: 127.02 };
  const messages = [
    { ...message, mentions: undefined, body: '현재 위치 공유', sharedLocation: location },
    { ...message, mentions: undefined, id: '55555555-5555-4555-8555-555555555555', body: '장소 제안 · 서울숲', placeProposal: { name: '서울숲', publicPlaceId: 'seoul-seoulforest' } },
    { ...message, mentions: undefined, id: '66666666-6666-4666-8666-666666666666', body: '현재 위치 공유', sharedLocation: { ...location, address: '비공개 상세 주소' } },
    { ...message, mentions: undefined, id: '77777777-7777-4777-8777-777777777777', body: '현재 위치 공유', sharedLocation: location, deleted: true },
  ];
  const base = memory(owner);
  const transport = async () => [cloud({ members: [{ id: owner, name: '모임장' }], messages })];
  const approved = createMoiminCloudRepository(base, owner, transport);
  assert.equal(await approved.refresh(groupId), true);
  const projected = approved.getSnapshot().messages;
  assert.deepEqual(projected[0].sharedLocation, location);
  assert.deepEqual(projected[1].placeProposal, messages[1].placeProposal);
  assert.equal(projected[2].sharedLocation, undefined);
  assert.equal(projected[3].sharedLocation, undefined);
  assert.equal(projected[3].body, '');
  assert.deepEqual(base.getSnapshot().messages, []);
  const outsider = createMoiminCloudRepository(memory(stranger), stranger, transport);
  assert.equal(await outsider.refresh(groupId), true);
  assert.deepEqual(outsider.getSnapshot().messages, []);
});

test('a no-meeting application flows across owner and applicant repositories with correct scoped nicknames', async () => {
  const calls = [];
  let application;
  const ownerRow = { id: owner, name: '드로잉북' };
  const transport = async (actor, endpoint, args) => {
    calls.push([actor, endpoint, args]);
    if (endpoint === 'moimin_group_command') {
      if (args.p_action === 'join' && actor === applicant) application = approval;
      else if (args.p_action === 'approve' && actor === owner && args.p_data.userId === applicant) application = { ...approval, status: 'APPROVED', decidedAt: date, decidedBy: owner };
      else throw new MoiminCloudError('42501');
      return null;
    }
    const approved = application?.status === 'APPROVED';
    const visibleMember = actor === owner || actor === applicant && approved;
    const shown = cloud({ applications: application && (actor === applicant || actor === owner) ? [application] : [],
      members: visibleMember ? (approved ? [ownerRow, member] : [ownerRow]) : [], messages: approved && visibleMember ? [message] : [],
      memberCount: approved ? 2 : 1, revision: approved ? 3 : 2 });
    return args.p_group_id === null ? [shown, cloud({ id: secondGroupId, members: [{ id: owner, name: '밤산책' }, member] })] : [shown];
  };
  const ownerRepository = createMoiminCloudRepository(memory(owner), owner, transport);
  const applicantBase = memory(applicant);
  const applicantRepository = createMoiminCloudRepository(applicantBase, applicant, transport);

  await applicantRepository.command(groupId, 'join');
  assert.equal(applicantRepository.getSnapshot().applications[0].status, 'PENDING');
  assert.equal(isMember(applicantRepository.getSnapshot(), applicant, groupId), false);
  await ownerRepository.refresh(groupId);
  assert.equal(ownerRepository.getSnapshot().applications[0].joinProfile.nickname, '호수');
  await ownerRepository.command(groupId, 'approve', { userId: applicant });
  await applicantRepository.refresh(groupId);
  assert.equal(applicantRepository.revision(groupId), 3);
  assert.equal(isMember(applicantRepository.getSnapshot(), applicant, groupId), true);
  assert.equal(applicantRepository.getSnapshot().messages[0].body, message.body);
  assert.equal(memberName(applicantRepository.getSnapshot(), owner, groupId), '드로잉북');
  await applicantRepository.refresh();
  assert.deepEqual(applicantRepository.getSnapshot().messages, []);
  assert.equal(memberName(applicantRepository.getSnapshot(), owner, secondGroupId), '밤산책');
  assert.equal(memberName(applicantRepository.getSnapshot(), owner), '모임원');
  assert.deepEqual(applicantBase.getSnapshot().groups, []);
  assert.deepEqual(applicantBase.getSnapshot().messages, []);
  assert.ok(calls.some(([actor, endpoint]) => actor === owner && endpoint === 'moimin_group_command'));
});

test('local writing persists device settings without serializing server data or overwriting hidden local records', async () => {
  const base = memory(applicant, state => {
    state.posts.push({ id: 'old-local', groupId, authorId: applicant, title: '기기 기록', body: '로컬 기록',
      category: 'FREE', createdAt: date, likes: [], comments: [] });
  });
  const repository = createMoiminCloudRepository(base, applicant, async () => [cloud({
    members: [member], messages: [message], applications: [{ ...approval, status: 'APPROVED' }],
    publicActivities: [meeting],
  })]);
  await repository.refresh(groupId);
  assert.equal(repository.getSnapshot().posts.length, 0);
  assert.equal(repository.update(state => { state.mutedRooms.push(message.roomId); }), true);
  assert.deepEqual(base.getSnapshot().mutedRooms, [message.roomId]);
  assert.equal(base.getSnapshot().posts[0].id, 'old-local');
  assert.deepEqual(base.getSnapshot().applications, []);
  assert.deepEqual(base.getSnapshot().activities, []);
  assert.deepEqual(base.getSnapshot().messages, []);
  assert.deepEqual(base.getSnapshot().groups, []);
  assert.equal(repository.update(state => { state.messages[0].body = '로컬에서 서버 글 수정'; }), false);
  assert.equal(repository.getSnapshot().messages[0].body, message.body);
});

test('permission loss erases private membership, messages and blocked IDs immediately', async () => {
  let fail;
  const repository = createMoiminCloudRepository(memory(owner), owner, async () => {
    if (fail) throw new MoiminCloudError(fail);
    return [cloud({ members: [{ id: owner, name: '드로잉북' }], applications: [approval], messages: [message], blockedMemberIds: [stranger] })];
  });
  await repository.refresh(groupId);
  assert.deepEqual(repository.getSnapshot().groups[0].blockedMemberIds, [stranger]);
  assert.equal(repository.getSnapshot().messages.length, 1);
  fail = 'ACCOUNT_CHANGED';
  assert.equal(await repository.refresh(groupId), false);
  assert.deepEqual(repository.getSnapshot().groups[0].blockedMemberIds, []);
  assert.ok(!repository.getSnapshot().groups[0].memberPresentations);
  assert.deepEqual(repository.getSnapshot().messages, []);
  assert.deepEqual(repository.getSnapshot().applications, []);
  assert.equal(isMember(repository.getSnapshot(), owner, groupId), false);
});

test('a late detail response cannot restore private messages after navigating to the directory', async () => {
  let releaseDetail;
  const repository = createMoiminCloudRepository(memory(applicant), applicant, async (_actor, _rpc, { p_group_id }) => {
    if (p_group_id) return new Promise(resolve => { releaseDetail = resolve; });
    return [cloud({ members: [member] })];
  });
  const oldDetail = repository.refresh(groupId);
  assert.equal(await repository.refresh(), true);
  releaseDetail([cloud({ members: [member], messages: [message] })]);
  assert.equal(await oldDetail, false);
  assert.deepEqual(repository.getSnapshot().messages, []);
});

test('a scoped group refresh does not invalidate unrelated one-off rooms whose appointments are not loaded', async () => {
  const temporaryId = 'oneoff-sample', activityId = 'oneoff-appointment';
  const ownerRow = { id: owner, name: '모임장' };
  const temporary = cloud({ id: temporaryId, name: '일회성 식사', ownerId: owner, published: false,
    spaceType: 'ACTIVITY', temporaryRoom: { purpose: 'DINNER' }, members: [ownerRow], publicActivities: [], archived: false });
  const regular = cloud({ members: [ownerRow], publicActivities: [] });
  const appointment = { ...meeting, id: activityId, groupId: temporaryId, meetingPoint: '', leadId: owner,
    editorIds: [], participants: {}, arrivedIds: [], revision: 1 };
  const transport = async (_actor, rpc, args) => {
    if (rpc === 'moimin_group_feed') return args.p_group_id === groupId ? [regular]
      : args.p_group_id === temporaryId ? [temporary] : [temporary, regular];
    if (rpc === 'moimin_workspace_feed') return { activities: args.p_group_id === groupId ? [] : [appointment], posts: [], messages: [] };
    throw new Error('Unexpected workspace request');
  };
  const repository = createMoiminCloudRepository(memory(owner), owner, transport, true, true);
  assert.equal(await repository.refresh(), true);
  assert.deepEqual(repository.getSnapshot().groups.find(group => group.id === temporaryId).temporaryRoom, { purpose: 'DINNER' });
  assert.equal(await repository.refresh(groupId), true);
  const partial = repository.getSnapshot().groups.find(group => group.id === temporaryId);
  assert.equal(partial.spaceType, 'ACTIVITY');
  assert.equal(partial.temporaryRoom, undefined);
  assert.equal(repository.getSnapshot().activities.some(activity => activity.id === activityId), false);
  assert.equal(repository.getError() ?? null, null);
  assert.equal(await repository.refresh(), true);
  assert.deepEqual(repository.getSnapshot().groups.find(group => group.id === temporaryId).temporaryRoom, { purpose: 'DINNER' });
  assert.equal(await repository.refresh(undefined, activityId), true);
  assert.equal(repository.getSnapshot().activities[0].id, activityId);
  assert.deepEqual(repository.getSnapshot().groups.find(group => group.id === temporaryId).temporaryRoom, { purpose: 'DINNER' });
});

test('private appointment and board records stay scoped, update across accounts and never persist in device storage', async () => {
  let approved = true;
  let sent = false;
  const appointment = { ...meeting, meetingPoint: '모임원만 보는 장소', leadId: owner, editorIds: [], participants: {}, arrivedIds: [], revision: 1 };
  const privateMessage = { ...message, roomId: 'activity:' + meeting.id, authorId: applicant };
  const post = { id: 'confirmed-post', groupId, activityId: meeting.id, authorId: owner, title: '게시글', body: '공유 글',
    category: 'FREE', createdAt: date, likes: [], comments: [], photoCount: 1 };
  const photos = [{ id: 'photo-1', caption: '사진', url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jftQAAAAASUVORK5CYII=' }];
  const transport = async (actor, endpoint, args) => {
    const canRead = actor === owner || actor === applicant && approved;
    if (endpoint === 'moimin_group_feed') return [cloud({ members: canRead ? [{ id: owner, name: '모임장' }, ...(approved ? [member] : [])] : [] })];
    if (endpoint === 'moimin_workspace_feed') {
      if (!canRead) return { activities: [], posts: [], messages: [] };
      return { activities: [appointment], posts: args.p_group_id || args.p_activity_id ? [post] : [],
        messages: args.p_activity_id && sent ? [privateMessage] : [] };
    }
    if (endpoint === 'moimin_board_photos') return canRead ? photos : [];
    if (endpoint === 'moimin_workspace_command') {
      if (!canRead || args.p_action !== 'send') throw new MoiminCloudError('42501');
      sent = true;
      return null;
    }
    throw new Error('Unexpected workspace endpoint');
  };
  const base = memory(applicant);
  const memberRepository = createMoiminCloudRepository(base, applicant, transport, true);
  const ownerRepository = createMoiminCloudRepository(memory(owner), owner, transport, true);
  assert.equal(await memberRepository.refresh(undefined, meeting.id), true);
  assert.equal(memberRepository.getSnapshot().activities[0].meetingPoint, appointment.meetingPoint);
  assert.equal(memberRepository.photoCount(post.id), 1);
  assert.deepEqual(await memberRepository.loadPhotos(groupId, post.id, new AbortController().signal), photos);
  await memberRepository.workspace(groupId, 'send', { activityId: meeting.id, id: messageId, body: message.body });
  await ownerRepository.refresh(undefined, meeting.id);
  assert.equal(ownerRepository.getSnapshot().messages[0].body, message.body);
  assert.equal(memberRepository.update(state => { state.readCursors[privateMessage.roomId] = date; }), true);
  assert.deepEqual(base.getSnapshot().activities, []);
  assert.deepEqual(base.getSnapshot().messages, []);
  assert.deepEqual(base.getSnapshot().posts, []);
  assert.equal(memberRepository.update(state => { state.posts[0].body = '로컬 덮어쓰기'; }), false);
  await memberRepository.refresh(groupId);
  assert.deepEqual(memberRepository.getSnapshot().messages, []);
  approved = false;
  assert.equal(await memberRepository.refresh(undefined, meeting.id), true);
  assert.deepEqual(memberRepository.getSnapshot().activities, []);
  assert.deepEqual(memberRepository.getSnapshot().posts, []);
  assert.deepEqual(await memberRepository.loadPhotos(groupId, post.id, new AbortController().signal), []);
});

test('room games and challenges are protected server records and vanish when group access is lost', async () => {
  const game = { id: 'game-1', groupId, version: 1, title: '책 고르기', type: 'WHEEL', source: 'OPTIONS', createdBy: owner,
    createdAt: date, round: 1, members: [], options: [{ id: 'book', label: '책' }, { id: 'coffee', label: '커피' }], result: { optionId: 'book' } };
  const challenge = { id: 'challenge-1', groupId, template: 'READING', title: '매일 독서', description: '', startDate: '2026-12-14', endDate: '2026-12-31',
    frequency: 'WEEKLY', weeklyTarget: 3, participantIds: [owner], certifications: [], closed: false, createdBy: owner, createdAt: date, revision: 1 };
  let approved = true;
  const transport = async (_actor, rpc, args) => {
    if (rpc === 'moimin_group_feed') return [cloud({ members: approved ? [{ id: owner, name: '모임장' }, member] : [],
      messages: approved && args.p_group_id ? [{ ...message, body: '', entity: { type: 'GAME', id: game.id } }] : [] })];
    if (rpc === 'moimin_workspace_feed') return { activities: [], posts: [], messages: [],
      games: approved && args.p_group_id ? [game] : [], challenges: approved && args.p_group_id ? [challenge] : [] };
    throw new Error('Unexpected workspace request');
  };
  const base = memory(applicant);
  const repository = createMoiminCloudRepository(base, applicant, transport, true, true);
  assert.equal(await repository.refresh(groupId), true);
  assert.deepEqual(repository.getSnapshot().games, [game]);
  assert.deepEqual(repository.getSnapshot().challenges, [challenge]);
  assert.deepEqual(repository.getSnapshot().messages[0].entity, { type: 'GAME', id: game.id });
  assert.equal(repository.update(state => { state.games[0].title = '기기에서 덮어쓰기'; }), false);
  assert.equal(repository.update(state => { state.readCursors[message.roomId] = date; }), true);
  assert.equal(base.getSnapshot().games?.length ?? 0, 0);
  assert.equal(base.getSnapshot().challenges?.length ?? 0, 0);
  approved = false;
  assert.equal(await repository.refresh(groupId), true);
  assert.equal(repository.getSnapshot().games?.length ?? 0, 0);
  assert.equal(repository.getSnapshot().challenges?.length ?? 0, 0);
  assert.deepEqual(repository.getSnapshot().messages, []);
});
import { historyFilters, filterRecentPosts } from '../src/together/historySearch.ts';
import { selectChatSearchMessages } from '../src/together/chatSearch.ts';

const pageMessage = i => ({ ...message, id: '55555555-5555-4555-8555-' + String(1000 - i).padStart(12, '0'), body: '메시지 ' + i });
const pagePost = i => ({ id: 'post-' + i, groupId, authorId: applicant, title: '오늘 ' + i, body: '점심 메뉴', category: 'FREE', createdAt: date, likes: [], comments: [], photoCount: 0 });
const thirty = make => Array.from({ length: 30 }, (_, i) => make(i + 30));
const recent = { members: [member], messages: thirty(pageMessage), cover: '/api/media/' + messageId };
const board = { activities: [], messages: [], posts: thirty(pagePost).reverse() };

test('server pages use stable cursors, deduplicate, preserve equal-time ordering and update without full polling', async () => {
  const calls = [];
  const store = memory(applicant);
  const repository = createMoiminCloudRepository(store, applicant, async (_, endpoint, args) => {
    calls.push([endpoint, args]);
    if (endpoint === 'moimin_group_feed') return [cloud(recent)];
    if (endpoint === 'moimin_workspace_feed') return board;
    if (endpoint === 'moimin_history') {
      assert.equal(args.p_limit, 30);
      assert.equal(args.p_group_id, groupId);
      assert.equal(args.p_activity_id, null);
      if (args.p_kind === 'posts') {
        assert.equal(args.p_before, 'post-30');
        return { items: [pagePost(29),pagePost(28)], hasMore: false };
      }
      if (args.p_before) {
        assert.equal(args.p_before, pageMessage(30).id);
        return { items: [pageMessage(28), pageMessage(29)], hasMore: false };
      }
      assert.equal(args.p_after, pageMessage(59).id);
      return { items: [pageMessage(59), pageMessage(60)], hasMore: false };
    }
    assert.fail(endpoint);
  }, true, true);
  assert.equal(await repository.refresh(groupId), true);
  assert.equal(repository.getSnapshot().groups[0].cover, recent.cover);
  assert.equal(repository.historyState('messages'), 'older');
  await repository.loadOlder('messages');
  await repository.loadOlder('messages');
  assert.equal(repository.historyState('messages'), undefined);
  await repository.loadOlder('posts');
  assert.equal(repository.getSnapshot().posts[0].id, 'post-28');
  assert.equal(repository.getSnapshot().messages[0].id, pageMessage(28).id);
  await repository.invalidate({ kind: 'send', groupId });
  assert.equal(repository.getSnapshot().messages.length, 33);
  assert.equal(repository.getSnapshot().messages.at(-1).id, pageMessage(60).id);
  assert.deepEqual(calls.map(row => row[0]), ['moimin_workspace_feed', 'moimin_group_feed', 'moimin_history', 'moimin_history', 'moimin_history']);
  assert.deepEqual(store.getSnapshot().posts, []);
  assert.deepEqual(store.getSnapshot().messages, []);
  const context = { state: repository.getSnapshot(), userId: applicant, groupId, roomId: message.roomId };
  const filters = historyFilters({ kind:'ALL', scope:'all' }, Date.parse(date));
  for(let i=0; i<100; i++) {
    assert.equal(selectChatSearchMessages(context, '메시지 60', filters).length, 1);
    assert.equal(filterRecentPosts(context.state.posts, '오늘 29', Date.parse(date)).length, 1);
  }
  assert.equal(calls.length, 5);
});

test('stale chat pages cannot restore data after logout, and unauthorized history clears the projection', async () => {
  let resolvePage;
  let denied = false;
  const repository = createMoiminCloudRepository(memory(applicant), applicant, async (_, endpoint) => {
    if (endpoint === 'moimin_group_feed') return [cloud(recent)];
    if (endpoint === 'moimin_workspace_feed') return board;
    if (denied) throw new MoiminCloudError('42501');
    return new Promise(resolve => { resolvePage = resolve; });
  }, true, true);
  await repository.refresh(groupId);
  const result = repository.loadOlder('messages');
  await repository.invalidate({ kind: 'signed-out' });
  resolvePage({items:[pageMessage(28)],hasMore:false});
  await result;
  assert.equal(repository.getSnapshot().messages.length, 0);
  assert.equal(repository.getSnapshot().posts.length, 0);
  assert.equal(repository.historyState('messages'), undefined);
  await repository.refresh(groupId);
  denied = true;
  await assert.rejects(repository.loadOlder('posts'), { code:'42501' });
  assert.equal(repository.getSnapshot().messages.length, 0);
  assert.equal(repository.getSnapshot().posts.length, 0);
});

test('local board and chat search use a 90-day KST window and reject excessive custom periods', () => {
  const now = Date.parse('2026-12-16T23:00:00+09:00');
  const filters = historyFilters({ kind:'ALL',scope:'all' }, now);
  assert.equal(filters.from, '2026-09-18');
  assert.equal(filters.to, '2026-12-16');
  assert.throws(() => historyFilters({ kind:'ALL', scope:'date', from:'2026-09-17', to:'2026-12-16' }, now), /90일/);
  const old = { ...pagePost(1), createdAt:'2026-09-17T23:59:59+09:00' };
  const current = { ...pagePost(2), createdAt:'2026-09-18T00:00:00+09:00' };
  assert.deepEqual(filterRecentPosts([old,current], '점심', now), [current]);
  assert.deepEqual(filterRecentPosts([old,current], '', now), [old,current]);
});
