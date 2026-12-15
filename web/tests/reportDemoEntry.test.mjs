import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { shouldStartReportDemo, selectAccountAdapterMode } from '../src/accountEntry.ts';
import { createReviewAccountAdapter } from '../src/reviewAccountService.ts';
import { createReportGroupSeed, createSeedState, hydratePublicReportDemo, TOGETHER_REVIEW_MEMBER_ID } from '../src/together/seed.ts';
import { isTogetherState } from '../src/together/repository.ts';
import { isDiscoverableGroup } from '../src/together/discovery.ts';
import { selectHomeAppointments } from '../src/group-site/homeAppointmentModel.ts';

const signal = () => new AbortController().signal;
const memory = () => { const values = new Map(); return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };
const normalKey = 'spotlog.review.account.session.v1';
const demoKey = `spotlog.report-data.v1:${normalKey}`;
const cafe = { id: 'approved-cafe', name: '공개 카페', kind: 'CAFE', area: '부산 해운대', address: '부산', image: '', description: '공개 장소 소개', note: '', duration: '', lat: 35, lng: 129 };

test('only an explicit enabled report demo with no real account configuration starts a review session', () => {
  assert.equal(shouldStartReportDemo({ reportSample: true, development: true }), true);
  assert.equal(shouldStartReportDemo({ reportSample: true, development: false, reviewMode: '1' }), true);
  for (const options of [
    { reportSample: false, development: true },
    { reportSample: true, development: false },
    { reportSample: true, development: false, reviewMode: 'true' },
    { reportSample: true, development: true, endpoint: 'https://accounts.example.test' },
    { reportSample: true, development: true, supabaseRequested: true },
  ]) assert.equal(shouldStartReportDemo(options), false);
  assert.equal(selectAccountAdapterMode({ endpoint: 'https://accounts.example.test', development: true, reportSample: true }), 'SERVICE');
  assert.equal(selectAccountAdapterMode({ endpoint: '', development: false, reviewMode: '1', supabaseRequested: true }), 'SUPABASE');
  assert.equal(selectAccountAdapterMode({ endpoint: '', development: false, reviewMode: '1', supabaseRequested: true, reportSample: true }), 'REVIEW');
});

test('direct demo starts with an explicit review identity without reading or changing the ordinary account key', async () => {
  const storage = memory(); storage.setItem(normalKey, 'ordinary-session-preserved');
  const demo = createReviewAccountAdapter(storage, { initiallySignedIn: true, sessionKey: demoKey });
  const session = await demo.session(signal());
  assert.equal(session.state, 'SIGNED_IN');
  assert.equal(session.user.id, TOGETHER_REVIEW_MEMBER_ID);
  assert.equal(session.user.displayName, '검수 여행자');
  assert.equal(storage.getItem(normalKey), 'ordinary-session-preserved');
  assert.equal(storage.getItem(demoKey), null);
  assert.equal((await createReviewAccountAdapter(memory()).session(signal())).state, 'GUEST');
});

test('demo logout stays signed out after recreation and explicit demo login never changes ordinary session bytes', async () => {
  const storage = memory(); storage.setItem(normalKey, 'signed');
  const demo = createReviewAccountAdapter(storage, { initiallySignedIn: true, sessionKey: demoKey });
  await demo.signOut(signal());
  assert.equal((await demo.session(signal())).state, 'GUEST');
  const reloaded = createReviewAccountAdapter(storage, { initiallySignedIn: true, sessionKey: demoKey });
  assert.equal((await reloaded.session(signal())).state, 'GUEST');
  const { email, password } = reloaded.reviewAccount;
  await assert.rejects(reloaded.signInEmail(email, 'wrong password', signal()));
  assert.equal((await reloaded.session(signal())).state, 'GUEST');
  await reloaded.signInEmail(email, password, signal());
  assert.equal((await reloaded.session(signal())).state, 'SIGNED_IN');
  assert.equal(storage.getItem(normalKey), 'signed');
  assert.equal(storage.getItem(demoKey), 'signed');
});

test('ordinary review sessions still become guest when their stored session is removed, and unsupported social/signup never succeeds', async () => {
  const storage = memory(), ordinary = createReviewAccountAdapter(storage);
  const { email, password } = ordinary.reviewAccount;
  await ordinary.signInEmail(email, password, signal());
  storage.removeItem(normalKey);
  assert.equal((await ordinary.session(signal())).state, 'GUEST');
  for (const method of ['beginSignIn', 'completeSignup', 'signUpEmail', 'verifyEmail', 'resendVerification', 'resetPassword', 'removeAccount']) await assert.rejects(ordinary[method]());
  assert.equal((await ordinary.session(signal())).state, 'GUEST');
});

test('public demo seeds all home categories in private spaces without creating real invitations or automatic RSVP', () => {
  const state = createReportGroupSeed(TOGETHER_REVIEW_MEMBER_ID, '검수 여행자', [cafe]);
  assert.equal(isTogetherState(state), true);
  const kinds = new Set(selectHomeAppointments(state, TOGETHER_REVIEW_MEMBER_ID).map(item => item.kind));
  for (const kind of ['FAMILY', 'FRIENDS', 'GROUP', 'PERSONAL', 'ONE_OFF']) assert.equal(kinds.has(kind), true, kind);
  for (const id of ['report-demo-hobby', 'report-demo-oneoff']) {
    const group = state.groups.find(item => item.id === id), activity = state.activities.find(item => item.groupId === id);
    assert.equal(group.visibility, 'PRIVATE'); assert.equal(group.sourceKind, 'EXAMPLE'); assert.equal(isDiscoverableGroup(group), false);
    assert.deepEqual(activity.participants, {}); assert.deepEqual(activity.arrivedIds, []);
    assert.equal(state.invites.some(item => item.groupId === id), false);
  }
});

test('family board demo has a checked-in photo, explicitly fictional 4/5 score and matching scoped assessment without a public preview', () => {
  const state = createReportGroupSeed(TOGETHER_REVIEW_MEMBER_ID, '검수 여행자', [cafe]);
  const post = state.posts.find(item => item.id === 'report-demo-family-review');
  assert.equal(post.groupId, 'family-busan'); assert.equal(post.activityId, undefined);
  assert.match(post.title, /데모/); assert.match(post.body, /실제 방문.*아니에요/);
  assert.deepEqual(post.placeRatings, [{ placeId: cafe.id, placeName: cafe.name, rating: 4 }]);
  assert.equal(post.publicPreview, undefined); assert.equal(post.attachments.length, 1);
  assert.match(post.attachments[0].caption, /데모 예시/);
  const jpg = readFileSync(new URL('../public' + post.attachments[0].url, import.meta.url));
  assert.equal(jpg[0], 0xff); assert.equal(jpg[1], 0xd8); assert.ok(jpg.length > 10000);
  const rating = state.placeFeedback.find(item => item.id === 'report-demo-family-rating');
  assert.equal(rating.placeId, cafe.id); assert.equal(rating.rating, 4); assert.equal(rating.authorId, post.authorId);
  assert.equal(rating.groupId, post.groupId); assert.equal(rating.activityId, undefined);
  assert.match(rating.note, /데모 예시/); assert.deepEqual(rating.photos, []);
});

test('demo enrichment is idempotent, leaves input untouched and preserves edited or withdrawn examples', () => {
  const state = createReportGroupSeed(TOGETHER_REVIEW_MEMBER_ID, '검수 여행자', [cafe]);
  const before = JSON.stringify(state);
  assert.equal(hydratePublicReportDemo(state, TOGETHER_REVIEW_MEMBER_ID), state);
  assert.equal(JSON.stringify(state), before);
  state.posts.find(item => item.id === 'report-demo-family-review').title = '내가 수정한 제목';
  state.placeFeedback.find(item => item.id === 'report-demo-family-rating').withdrawnAt = new Date().toISOString();
  state.activities.find(item => item.id === 'report-demo-oneoff-next').title = '내가 수정한 약속';
  const edited = structuredClone(state);
  assert.equal(hydratePublicReportDemo(state, TOGETHER_REVIEW_MEMBER_ID), state);
  assert.deepEqual(state, edited);
});

test('ordinary accounts and revoked family access never acquire public demo private memberships, conversations, posts or ratings', () => {
  const ordinary = createReportGroupSeed('actual-member', '실제 회원', [cafe]);
  assert.equal(ordinary.groups.some(group => group.memberIds.includes('actual-member')), false);
  assert.equal(ordinary.posts.length, 0); assert.equal(ordinary.messages.length, 0);
  assert.equal(hydratePublicReportDemo(ordinary, 'actual-member'), ordinary);
  const revoked = createSeedState(TOGETHER_REVIEW_MEMBER_ID, '검수 여행자', [cafe]);
  revoked.groups.find(group => group.id === 'family-busan').blockedMemberIds = [TOGETHER_REVIEW_MEMBER_ID];
  const before = structuredClone(revoked);
  assert.equal(hydratePublicReportDemo(revoked, TOGETHER_REVIEW_MEMBER_ID), revoked);
  assert.deepEqual(revoked, before);
});
