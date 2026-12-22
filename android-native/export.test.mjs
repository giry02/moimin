import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const assets = mkdtempSync(join(tmpdir(), 'moimin-android-seed-'));
after(() => rmSync(assets, { recursive: true, force: true }));
const command = fileURLToPath(new URL('./export.mjs', import.meta.url));
execFileSync(process.execPath, [command, assets], {
  env: { ...process.env,
    MOIMIN_ANDROID_API_ORIGIN: 'https://api.example.org',
    VITE_KAKAO_MAP_JAVASCRIPT_KEY: 'public_map_javascript',
    VITE_KAKAO_ROUTE_ENDPOINT: 'https://example.org/drive',
    VITE_PLACE_DIRECTIONS_ENDPOINT: 'https://example.org/other',
    SPOTLOG_KAKAO_REST_API_KEY: 'must-never-be-exported', VITE_SUPABASE_ANON_KEY: 'not-requested',
  },
});
const read = file => JSON.parse(readFileSync(join(assets, file), 'utf8'));
const seed = read('seed.json');
const stickerCatalog = read('stickers.json');
const find = (key, id) => seed[key].find(row => row.id === id);

test('exports only review identity, explicitly public map settings and offline media', () => {
  assert.equal(seed.viewerId, 'spotlog-local-review-member');
  assert.equal(find('members', seed.viewerId).name, seed.viewerName);
  assert.deepEqual(read('public-config.json'), {apiOrigin: 'https://api.example.org'});
  assert.doesNotMatch(JSON.stringify(seed), /must-never-be-exported|not-requested|file:\/\/|[a-z]:[\\/]Spotlog-Groups-Standalone/i);
  const raster = /^media\/[a-zA-Z0-9_\/.\-]+\.(?:png|webp|jpe?g)$/;
  const actual = readdirSync(assets, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  const all = new Set(actual.map(item => join(item.parentPath, item.name).slice(assets.length + 1).replaceAll('\\', '/')));
  for (const path of all) {
    assert.ok(raster.test(path) || ['seed.json', 'public-config.json', 'stickers.json'].includes(path), path);
  }
  const used = new Set();
  JSON.stringify([seed, stickerCatalog], (key, value) => {
    if (value && ['cover', 'image', 'avatar', 'url', 'stickerImage'].includes(key)) {
      assert.match(value, raster);
      assert.ok(all.has(value), value);
      used.add(value);
    }
    return value;
  });
  assert.equal(used.size + 3, all.size);
  assert.ok(seed.photoSources.every(row => row.author && row.license && row.licenseUrl));
  assert.equal(stickerCatalog.packs.length, 13);
  assert.equal(stickerCatalog.stickers.length, 385);
  for (const pack of stickerCatalog.packs) {
    assert.ok(stickerCatalog.stickers.some(item => item.id === pack.coverId && item.pack === pack.id));
  }
  assert.ok([...seed.groups, ...seed.activities].every(row => row.cover));
});

test('verified assembly points are exact, never derived from arbitrary place names', () => {
  const family = find('activities', 'family-next');
  assert.equal(family.startTime, '10:30');
  assert.equal(family.meetingPoint, '부산역 2번 출구');
  assert.equal(family.lat, 35.11500762086877);
  assert.equal(family.lng, 129.0410821453515);
  assert.ok(family.date >= seed.today);
  assert.equal(family.journey.days.length, 3);
  assert.equal(find('activities', 'family-undated').lat, undefined);
  for (const id of ['forest', 'culture', 'mangwon']) {
    const row = find('activities', 'discovery-seoul-' + id + '-next');
    const venue = find('places', row.venuePlaceId);
    assert.equal(row.meetingPoint, venue.name);
    assert.equal(row.lat, venue.lat);
    assert.equal(row.lng, venue.lng);
    assert.ok(row.lat > 37 && row.lat < 38 && row.lng > 126 && row.lng < 128);
  }
});

test('review rooms, chat, album and review threads remain linked to the real fixture data', () => {
  assert.ok(seed.messages.some(row => row.roomId === 'group:family-busan'));
  assert.ok(seed.messages.some(row => row.roomId === 'activity:family-next' && row.stickerImage));
  assert.equal(new Set(seed.messages.map(row => row.id)).size, seed.messages.length);
  for (const row of seed.messages) {
    assert.ok(find('members', row.authorId));
    if (row.replyToMessageId) assert.equal(find('messages', row.replyToMessageId)?.roomId, row.roomId);
    if (row.placeProposal?.publicPlaceId) assert.ok(find('places', row.placeProposal.publicPlaceId));
  }
  assert.ok(find('posts', 'family-post').attachments.length > 0);
  assert.ok(find('posts', 'family-post').comments.some(comment => comment.parentId));
  assert.ok(seed.posts.some(post => post.placeRatings?.length && post.attachments?.length));
  assert.ok(seed.media.some(item => item.comments?.length));
});
test('native build rejects insecure, hosted Supabase or credential-bearing origins', () => {
  for (const origin of ['http://example.org','https://placeholder.supabase.co','https://example.org/login','https://user:password@example.org']) {
    assert.throws(() => execFileSync(process.execPath, [command, assets], {
      env: { ...process.env, MOIMIN_ANDROID_API_ORIGIN: origin }, stdio: 'pipe',
    }), /MOIMIN_ANDROID_API_ORIGIN/);
  }
});

test('account-only exports omit the demo workspace and keep the real catalog', () => {
  const accountAssets = mkdtempSync(join(tmpdir(), 'moimin-account-assets-'));
  try {
    const exportAccount = (variant, origin, ...arguments_) => {
      execFileSync(process.execPath, [command, accountAssets, variant, ...arguments_], {
        env: { ...process.env, MOIMIN_ANDROID_API_ORIGIN: origin }, stdio: 'pipe',
      });
      return JSON.parse(readFileSync(join(accountAssets, 'public-config.json'), 'utf8'));
    };
    assert.deepEqual(exportAccount('local-account', 'http://unrelated.invalid', '8793'), {
      apiOrigin: 'http://127.0.0.1:8793', accountOnly: true,
    });
    const data = JSON.parse(readFileSync(join(accountAssets, 'seed.json'), 'utf8'));
    assert.equal(data.viewerId, 'guest');
    for (const field of ['groups', 'members', 'activities', 'messages', 'posts', 'notices', 'media']) {
      assert.deepEqual(data[field], []);
    }
    assert.equal(data.places.length, seed.places.length);
    assert.deepEqual(JSON.parse(readFileSync(join(accountAssets, 'stickers.json'), 'utf8')), stickerCatalog);
    assert.deepEqual(exportAccount('account', 'https://api.example.org/'), {
      apiOrigin: 'https://api.example.org', accountOnly: true,
    });
    assert.throws(() => exportAccount('account', ''), /MOIMIN_ANDROID_API_ORIGIN/);
    assert.throws(() => exportAccount('account', 'https://api.example.org/?'), /MOIMIN_ANDROID_API_ORIGIN/);
    assert.throws(() => exportAccount('local-account', '', '65536'), /Invalid loopback API port/);
  } finally {
    rmSync(accountAssets, { recursive: true, force: true });
  }
});
