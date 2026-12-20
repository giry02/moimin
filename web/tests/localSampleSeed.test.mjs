import { listenLoopback } from './helpers/listen-loopback.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLocalApi } from '../server/local/server.mjs';
import { seedSample } from '../server/local/seed-sample.mjs';
import { createEmptyState } from '../src/together/model.ts';

test('the bundled sample survives in SQLite and the account API serves each group with proper access', async t => {
  const temp = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temp, 'moimin-seed-test-'));
  const catalog = join(directory, 'catalog');
  const database = join(directory, 'data');
  let api;
  t.after(async () => {
    if (api) await api.close();
    if (dirname(directory) === temp && basename(directory).startsWith('moimin-seed-test-')) {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../../android-native/export.mjs', import.meta.url)), catalog,
  ]);
  api = createLocalApi({ directory: database });
  const password = randomBytes(18).toString('base64url');
  const genuine = await api.auth.provision({ email: 'viewer@example.test', displayName: '검수 사용자', password });
  const now = new Date('2027-01-01T11:00:00.000Z');
  const imported = await seedSample(api, catalog, { password, now });
  assert.ok(imported.groups > imported.publicGroups);
  assert.ok(imported.posts > 0 && imported.comments > 0 && imported.albumPhotos > 0 && imported.images > 0);
  assert.ok(imported.appointments > 0 && imported.messages > 0 && imported.places > 0);
  assert.equal(imported.settlements, 2);
  assert.equal(imported.avatars, 3);
  assert.deepEqual(await seedSample(api, catalog), { ...imported, alreadyImported: true });
  assert.equal(api.db.prepare('SELECT count(*) AS n FROM users').get().n, imported.accounts + 1);
  assert.equal(api.db.prepare("SELECT count(*) AS n FROM media WHERE ref NOT LIKE 'avatar:%'").get().n, imported.images);
  assert.equal(api.db.prepare("SELECT count(*) AS n FROM media WHERE ref LIKE 'avatar:%'").get().n, imported.avatars);
  assert.equal(api.db.prepare('SELECT id FROM users WHERE email=?').get(genuine.email).id, genuine.id);
  assert.deepEqual(api.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(api.db.prepare("SELECT json_array_length(payload) AS n FROM sample_catalog WHERE section='places'").get().n, imported.places);
  await api.close();

  api = createLocalApi({ directory: database });
  await listenLoopback(api.server);
  const origin = 'http://127.0.0.1:' + api.server.address().port;
  async function call(path, body, token, expected = 200) {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Moimin-Client': 'android',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(response.status, expected, path);
    return response;
  }
  const signIn = async email => {
    const response = await call('account/email/sign-in', { email, password });
    return (await response.json()).token;
  };
  const rpc = async (name, data, token) => (await call('rpc/moimin_' + name, data, token)).json();
  const owner = await signIn('sample-owner@moimin.example.test');
  const member = await signIn('sample-member@moimin.example.test');
  const viewer = await signIn(genuine.email);
  const places = await (await call('catalog/places')).json();
  const catalogRows = JSON.parse(api.db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload);
  assert.equal(places.length, imported.places);
  assert.deepEqual(places, catalogRows);
  assert.ok(places.every(place => !place.personal));
  await call('catalog/polls', undefined, viewer, 405);

  const publicFeed = await rpc('group_feed', {});
  assert.equal(publicFeed.length, imported.publicGroups);
  assert.ok(publicFeed.every(group => group.name.startsWith('[예시] ') && group.published && !group.members.length && !group.messages.length));
  const [published] = publicFeed.filter(group => group.publicActivities.length > 0);
  assert.ok(published.publicActivities.every(appointment => !appointment.meetingPoint && !appointment.journey && !appointment.participants));
  assert.match((await call(published.cover.slice(5))).headers.get('content-type'), /^image\//);

  const family = { p_group_id: 'sample-family-busan' };
  assert.deepEqual(await rpc('group_feed', family), []);
  assert.deepEqual(await rpc('group_feed', family, viewer), []);
  const [familyGroup] = await rpc('group_feed', family, member);
  assert.equal(familyGroup.sampleSourceId, 'family-busan');
  assert.equal(familyGroup.published, false);
  assert.equal(familyGroup.applications.length, 0);
  const sharedLedger = await rpc('settlement_ledger', family, member);
  assert.equal(sharedLedger.ledger.expenses.length, 3);
  assert.ok(sharedLedger.ledger.expenses.every(expense => expense.title.startsWith('[예시] ')));
  const pastLedger = await rpc('settlement_ledger', { ...family, p_activity_id: 'sample-family-past' }, member);
  assert.ok(pastLedger.ledger.final?.transfers.length > 0);
  assert.ok(pastLedger.ledger.final.transfers.every(transfer => transfer.paid));
  assert.equal((await rpc('group_feed', family, owner))[0].applications[0].status, 'PENDING');
  await call(familyGroup.cover.slice(5), undefined, viewer, 404);
  const parent = api.db.prepare('SELECT id,email FROM users WHERE email=?').get('sample-member@moimin.example.test');
  const familyAvatar = api.db.prepare('SELECT id, mime FROM media WHERE gid=? AND ref=?')
    .get(family.p_group_id, 'avatar:' + parent.id);
  assert.equal(familyGroup.members.find(person => person.id === parent.id)?.avatar, '/api/media/' + familyAvatar.id);
  const avatar = await call('media/' + familyAvatar.id, undefined, member);
  assert.equal(avatar.headers.get('content-type'), familyAvatar.mime);
  const avatarData = Buffer.from(await avatar.arrayBuffer());
  await call('media/' + familyAvatar.id, undefined, viewer, 404);
  await call('media/' + familyAvatar.id, undefined, undefined, 404);
  const next = { ...family, p_activity_id: 'sample-family-next' };
  const familyWorkspace = await rpc('workspace_feed', next, member);
  assert.equal(familyWorkspace.activities[0].meetingPoint, '부산역 2번 출구');
  assert.equal(familyWorkspace.activities[0].kind, 'TRIP');
  api.db.prepare("UPDATE appointments SET payload=json_remove(payload,'$.kind') WHERE id=?").run('sample-family-next');
  const overview = (await rpc('workspace_feed', family, member)).activities.find(activity => activity.id === 'sample-family-next');
  assert.equal(overview.kind, 'TRIP');
  assert.equal(overview.journey, undefined);
  assert.equal((await rpc('workspace_feed', next, member)).activities[0].kind, 'TRIP');
  assert.ok(familyWorkspace.activities[0].date >= '2027-01-01');
  const place = familyWorkspace.activities[0].journey.days.flatMap(day => day.places).find(place => place.image);
  assert.match((await call(place.image.slice(5), undefined, member)).headers.get('content-type'), /^image\//);
  const chat = familyWorkspace.messages.find(message => message.replyToMessageId);
  assert.ok(chat.replyPreview?.text);
  const history = await rpc('history', { ...next, p_kind: 'messages', p_before: familyWorkspace.messages[0].id, p_limit: 30 }, member);
  assert.ok(history.items.length > 0);

  const past = await rpc('workspace_feed', { ...family, p_activity_id: 'sample-family-past' }, member);
  const review = past.posts.find(post => post.id === 'sample-post-family-post');
  assert.equal(review.photoCount, 2);
  assert.ok(review.comments.some(comment => comment.parentId));
  const photos = await rpc('board_photos', { ...family, p_post_id: review.id }, member);
  assert.match((await call(photos[0].url.slice(5), undefined, member)).headers.get('content-type'), /^image\//);
  const album = past.media.find(photo => photo.comments.some(comment => comment.parentId));
  assert.match((await call(album.url.slice(5), undefined, member)).headers.get('content-type'), /^image\//);
  await call(album.url.slice(5), undefined, viewer, 404);

  // Simulate an existing pre-avatar installation and a member who rejoined
  // with a reused fixture address after deleting their original account.
  api.db.exec("DELETE FROM media WHERE ref LIKE 'avatar:%';"
    + " UPDATE fixture_imports SET summary=json_remove(summary, '$.avatars') WHERE id='bundled-moimin-v1'");
  api.groups.collect();
  const replacement = api.groups.importSample(storePhoto =>
    storePhoto(family.p_group_id, parent.id, 'avatar:' + parent.id, avatarData, familyAvatar.mime));
  const siblingEmail = 'sample-example-sibling@moimin.example.test';
  api.db.prepare('DELETE FROM users WHERE email=?').run(siblingEmail);
  const recreated = await api.auth.provision({ email: siblingEmail, displayName: '새로운 지우', password });
  api.db.prepare('INSERT INTO people VALUES(?,?,?,?,?,?,?)').run(family.p_group_id, recreated.id,
    'APPROVED', recreated.displayName, '', 'DIRECT', '2027-01-02T11:00:00.000Z');
  const backfilled = await seedSample(api, catalog);
  assert.deepEqual(backfilled, { ...imported, avatars: 1, alreadyImported: true });
  const current = api.db.prepare('SELECT id FROM media WHERE gid=? AND ref=?');
  assert.equal('/api/media/' + current.get(family.p_group_id, 'avatar:' + parent.id).id, replacement);
  assert.equal(current.get(family.p_group_id, 'avatar:' + recreated.id), undefined);
  api.db.prepare('DELETE FROM media WHERE gid=? AND ref=?').run(family.p_group_id, 'avatar:' + parent.id);
  assert.deepEqual(await seedSample(api, catalog), backfilled);
  assert.equal(current.get(family.p_group_id, 'avatar:' + parent.id), undefined);
});

test('a registered address conflicting with a reserved fixture account leaves both SQLite data and import marker untouched', async t => {
  const temp = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temp, 'moimin-seed-collision-'));
  const api = createLocalApi({ directory: join(directory, 'db') });
  t.after(async () => {
    await api.close();
    if (dirname(directory) === temp && basename(directory).startsWith('moimin-seed-collision-')) {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  const viewerId = 'spotlog-local-review-member';
  const now = new Date('2026-12-16T11:00:00.000Z');
  const state = createEmptyState(viewerId, '검수 사용자');
  state.members.push({ id: 'example-parent', name: '가족' });
  writeFileSync(join(directory, 'seed.json'), JSON.stringify({
    ...state, viewerId, today: '2026-12-16', exportedAt: now.toISOString(), places: [],
  }));
  const email = 'sample-member@moimin.example.test';
  const genuine = await api.auth.provision({ email, password: randomBytes(16).toString('base64url'), displayName: 'Existing user' });
  await assert.rejects(seedSample(api, directory, { now }), { status: 409, code: 'conflict' });
  assert.deepEqual(api.db.prepare('SELECT id,email FROM users').all().map(row => ({ ...row })), [{ id: genuine.id, email }]);
  assert.equal(api.db.prepare('SELECT count(*) AS n FROM fixture_imports').get().n, 0);
});
