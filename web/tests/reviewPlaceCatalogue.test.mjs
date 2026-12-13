import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyState } from '../src/together/model.ts';
import { isTogetherState } from '../src/together/repository.ts';
import { selectPublicGroupIntroduction } from '../src/together/groupContent.ts';
import { upsertPlaceFeedback, withdrawPlaceFeedback } from '../src/together/businessAssessments.ts';
import { commitReviewPostWithExperiences, searchReviewExperiencePlaces, selectReviewExperiencePlaces, MAX_REVIEW_PLACE_SEARCH_RESULTS } from '../src/together/reviewPlaceExperience.ts';

const place = (id, extra = {}) => ({ id, kind: 'FOOD', name: id, area: '부산 해운대', address: `부산 해운대 ${id}`, image: '', description: '공개 소개', note: '', duration: '', lat: 35, lng: 129, ...extra });
const catalogue = [place('shared'), place('branch-a', { name: '바다 식당', address: '부산 해운대 1' }), place('branch-b', { name: '바다 식당', address: '부산 수영 2' })];
const input = { title: '직접 다녀온 후기', body: '장소 평가에 복사하지 않을 본문', category: 'REVIEW', attachments: [] };
function fixture() {
  const state = createEmptyState('me', '나'); state.members.push({ id: 'other', name: '다른 멤버' });
  state.groups.push({ id: 'group', name: '우리 모임', kind: 'FRIENDS', region: '부산', introduction: '', cover: '', visibility: 'PUBLIC', promotionPublished: true, ownerId: 'me', memberIds: ['me', 'other'], managerIds: [], archived: false, interestPlaceIds: ['shared'] });
  state.groups.push({ ...structuredClone(state.groups[0]), id: 'another' });
  state.activities.push({ id: 'activity', groupId: 'group', title: '약속', date: '2026-11-10', endDate: '', meetingPoint: 'shared', description: '', status: 'COMPLETED', leadId: 'me', editorIds: [], participants: { me: 'JOINED', other: 'MAYBE' }, arrivedIds: ['me'], revision: 3, placeCandidateIds: ['shared'], venuePlaceId: 'shared', journey: { id: 'route', purpose: 'PLAN', title: '동선', days: [{ day: 1, date: '2026-11-10', places: [place('shared')], blocks: [] }] } });
  return state;
}
function selection(state, id = 'branch-b', places = catalogue, activityId = 'activity') {
  const source = searchReviewExperiencePlaces(state, 'me', 'group', places, id === 'shared' ? 'shared' : '바다', activityId).find(item => item.place.id === id);
  assert.ok(source);
  return { placeId: source.place.id, sourceVersion: source.sourceVersion, rating: 3, note: '이 지점의 직접 경험', recommended: false, experienceTags: ['QUIET'] };
}
const commit = (state, drafts, places = catalogue, activityId = 'activity') => commitReviewPostWithExperiences(state, 'me', 'group', input, drafts, places, activityId);

test('review search is explicit and pure, distinguishes branches and never expands default shared selection', () => {
  const state = fixture(), before = structuredClone(state);
  const rows = searchReviewExperiencePlaces(state, 'me', 'group', catalogue, '바다', 'activity');
  assert.deepEqual(rows.map(row => [row.place.id, row.place.address, row.source]), [['branch-a', '부산 해운대 1', 'CATALOG'], ['branch-b', '부산 수영 2', 'CATALOG']]);
  assert.deepEqual(selectReviewExperiencePlaces(state, 'me', 'group', catalogue, 'activity').map(row => row.place.id), ['shared']);
  assert.deepEqual(state, before);
});

test('explicit searched branch saves a separate review without adding a candidate, visit, RSVP or venue', () => {
  const state = fixture(), draft = selection(state), before = structuredClone(state);
  commit(state, [draft]);
  assert.equal(state.posts.length, 1); assert.equal(state.placeFeedback.length, 1);
  assert.equal(state.placeFeedback[0].placeId, 'branch-b'); assert.equal(state.placeFeedback[0].activityId, 'activity');
  assert.equal(state.placeFeedback[0].rating, 3); assert.equal(state.placeFeedback[0].recommended, false);
  assert.deepEqual(state.posts[0].placeRatings, [{ placeId: 'branch-b', placeName: '바다 식당', rating: 3 }]);
  assert.deepEqual(state.placeFeedback[0].photos, []); assert.deepEqual(state.placeFeedback[0].purposes, []);
  assert.equal(JSON.stringify(state.placeFeedback).includes(input.body), false);
  const expected = { ...before, posts: state.posts, placeFeedback: state.placeFeedback };
  assert.deepEqual(state, expected);
});

test('group-wide searched review keeps exact scope separate from an activity review', () => {
  const state = fixture(), draft = selection(state);
  draft.sourceVersion = searchReviewExperiencePlaces(state, 'me', 'group', catalogue, '바다')[1].sourceVersion;
  commitReviewPostWithExperiences(state, 'me', 'group', input, [draft], catalogue);
  assert.equal(state.placeFeedback[0].activityId, undefined);
  commit(state, [selection(state)]);
  assert.deepEqual(state.placeFeedback.map(row => row.activityId), [undefined, 'activity']);
  assert.deepEqual(state.activities[0].placeCandidateIds, ['shared']);
});

test('missing, private, withdrawn, duplicate and changed catalogue sources reject atomically', () => {
  for (const transform of [
    list => list.filter(item => item.id !== 'branch-b'),
    list => list.map(item => item.id === 'branch-b' ? { ...item, personal: true } : item),
    list => list.map(item => item.id === 'branch-b' ? { ...item, visibility: 'PRIVATE' } : item),
    ...['DRAFT', 'WITHDRAWN', 'HIDDEN'].map(publicationStatus => list => list.map(item => item.id === 'branch-b' ? { ...item, publicationStatus } : item)),
    list => [...list, { ...list[2] }],
    list => list.map(item => item.id === 'branch-b' ? { ...item, address: '새 주소' } : item),
    list => list.map(item => item.id === 'branch-b' ? { ...item, name: '새 상호' } : item),
  ]) {
    const state = fixture(), draft = selection(state), current = transform(structuredClone(catalogue)), before = structuredClone(state);
    assert.throws(() => commit(state, [draft], current)); assert.deepEqual(state, before);
  }
});

test('catalogue search does not expose personal, private, unpublished or ambiguous IDs', () => {
  const state = fixture(), places = [place('public', { name: '검색' }), place('personal', { name: '검색', personal: true }), place('private', { name: '검색', visibility: 'PRIVATE' }),
    ...['DRAFT', 'WITHDRAWN', 'HIDDEN'].map(publicationStatus => place(publicationStatus, { name: '검색', publicationStatus })), place('dup', { name: '검색' }), place('dup', { name: '다른 지점' })];
  assert.deepEqual(searchReviewExperiencePlaces(state, 'me', 'group', places, '검색').map(row => row.place.id), ['public']);
});

test('search normalizes terms, stays bounded and never returns an automatic empty-query selection', () => {
  const state = fixture(), places = Array.from({ length: 30 }, (_, i) => place(`p-${i}`, { name: `CAFE 바다 ${i}`, area: '부산' }));
  assert.equal(searchReviewExperiencePlaces(state, 'me', 'group', places, '  ＣＡＦＥ   부산 ').length, MAX_REVIEW_PLACE_SEARCH_RESULTS);
  for (const query of ['', '  ', null, 'x'.repeat(121), '없는 장소']) assert.deepEqual(searchReviewExperiencePlaces(state, 'me', 'group', places, query), []);
});

test('existing and withdrawn own records stay visible but cannot be overwritten from searched review', () => {
  for (const withdrawn of [false, true]) {
    const state = fixture(), draft = selection(state), scope = { groupId: 'group', activityId: 'activity', placeId: 'branch-b' };
    upsertPlaceFeedback(state, 'me', scope, { rating: 2, note: '기존 평가', recommended: true, purposes: [], photos: [] }, catalogue);
    if (withdrawn) withdrawPlaceFeedback(state, 'me', scope, 1);
    const row = searchReviewExperiencePlaces(state, 'me', 'group', catalogue, '바다', 'activity')[1];
    assert.equal(row.hasOwnReview, true); assert.equal(row.ownReview.withdrawn, withdrawn);
    const before = structuredClone(state); assert.throws(() => commit(state, [draft]), /이미 내 평가/); assert.deepEqual(state, before);
  }
});

test('catalogue source is bound to actor, group, activity and current membership', () => {
  for (const change of [state => state.groups[0].memberIds = ['other'], state => state.groups[0].blockedMemberIds = ['me'], state => state.groups[0].archived = true,
    state => state.activities[0].status = 'CANCELLED', state => state.activities[0].groupId = 'another']) {
    const state = fixture(), draft = selection(state); change(state); const before = structuredClone(state);
    assert.throws(() => commit(state, [draft])); assert.deepEqual(state, before);
  }
  for (const args of [['other', 'group', 'activity'], ['me', 'another', undefined], ['me', 'group', undefined]]) {
    const state = fixture(), draft = selection(state), before = structuredClone(state);
    assert.throws(() => commitReviewPostWithExperiences(state, args[0], args[1], input, [draft], catalogue, args[2])); assert.deepEqual(state, before);
  }
});

test('removing a previously shared source never silently converts its old selection into a catalogue review', () => {
  const state = fixture(), draft = selection(state, 'shared');
  state.activities[0].placeCandidateIds = []; state.activities[0].venuePlaceId = undefined; state.activities[0].journey = undefined;
  const before = structuredClone(state); assert.throws(() => commit(state, [draft]), /장소/); assert.deepEqual(state, before);
  assert.equal(searchReviewExperiencePlaces(state, 'me', 'group', catalogue, 'shared', 'activity')[0].source, 'CATALOG');
});

test('catalogue marker alone, malformed versions and invented place IDs cannot bypass preflight', () => {
  for (const patch of [{ sourceVersion: '["catalog-review-v1"]' }, { sourceVersion: 'catalog-review-v1' }, { placeId: 'invented' }, { sourceVersion: '{}' }, { rating: 0 }, { recommended: 'yes' }]) {
    const state = fixture(), draft = { ...selection(state), ...patch }, before = structuredClone(state);
    assert.throws(() => commit(state, [draft])); assert.deepEqual(state, before);
  }
});

test('review place snapshots survive persistence and remain excluded from public review previews', () => {
  const state = fixture(); state.activities = [];
  const draft = selection(fixture()); draft.sourceVersion = searchReviewExperiencePlaces(state, 'me', 'group', catalogue, '바다')[1].sourceVersion;
  const id = commitReviewPostWithExperiences(state, 'me', 'group', { ...input, publicExcerpt: '공개할 요약만' }, [draft], catalogue);
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(isTogetherState(restored), true);
  assert.deepEqual(restored.posts.find(post => post.id === id).placeRatings, [{ placeId: 'branch-b', placeName: '바다 식당', rating: 3 }]);
  assert.deepEqual(Object.keys(state.posts[0].publicPreview).sort(), ['excerpt', 'publishedAt', 'title']);
  const publicReview = selectPublicGroupIntroduction(state, 'group').reviews[0];
  assert.deepEqual(Object.keys(publicReview).sort(), ['excerpt', 'publishedAt', 'title']);
  assert.equal(JSON.stringify(publicReview).includes('바다 식당'), false);
  upsertPlaceFeedback(state, 'me', { groupId: 'group', placeId: 'branch-b' }, { rating: 1, note: '후에 수정', recommended: false, purposes: [], expectedRevision: 1 }, catalogue);
  assert.equal(state.posts[0].placeRatings[0].rating, 3, 'post snapshot retains what its author submitted at that time');
});

test('optional snapshot accepts legacy posts and rejects malformed, oversized or non-review snapshots', () => {
  const state = fixture(); state.activities = [];
  commitReviewPostWithExperiences(state, 'me', 'group', input, [], catalogue);
  assert.equal(Object.hasOwn(state.posts[0], 'placeRatings'), false); assert.equal(isTogetherState(state), true);
  const valid = { placeId: 'branch-b', placeName: '바다 식당', rating: 3 };
  for (const ratings of [null, [], [valid, valid], Array.from({ length: 9 }, (_, i) => ({ ...valid, placeId: `p-${i}` })),
    [{ ...valid, placeId: '' }], [{ ...valid, placeName: ' ' }], [{ ...valid, placeId: 'x'.repeat(301) }], [{ ...valid, placeName: 'x'.repeat(301) }],
    [{ ...valid, rating: 0 }], [{ ...valid, rating: 6 }], [{ ...valid, rating: '3' }], [{ ...valid, rating: 3.5 }], [{ ...valid, authorId: 'other' }]]) {
    const changed = structuredClone(state); changed.posts[0].placeRatings = ratings;
    assert.equal(isTogetherState(changed), false, JSON.stringify(ratings));
  }
  for (const category of ['FREE', 'QUESTION', 'NOTICE']) {
    const changed = structuredClone(state); changed.posts[0].placeRatings = [valid]; changed.posts[0].category = category;
    assert.equal(isTogetherState(changed), false);
  }
  state.posts[0].placeRatings = [valid]; assert.equal(isTogetherState(state), true);
});
