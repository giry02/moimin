import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stageMedia } from '../server/local/stage-media.mjs';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const post = { id: 'p1', group_id: 'g', author_id: 'private-user', activity_id: 'a1', body: 'private-post',
  attachments: [{ id: 'pic-1', url: png, caption: 'private-caption' }] };
const appointment = { id: 'a1', group_id: 'g', lead_id: 'private-leader', cover: png, description: 'private-plan' };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'moimin-stage-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'export');
  const data = join(dir, 'data');
  mkdirSync(input);
  const write = (name, rows) => writeFileSync(join(input, name + '.json'), JSON.stringify(rows));
  return { input, data, write, run: () => stageMedia(input, data) };
}

test('offline export preserves photo associations and hashes, deduplicates bytes and isolates each run', t => {
  const { input, data, write, run } = setup(t);
  write('moimin_groups', [{ id: 'g', owner_id: 'private-owner', kind: 'HOBBY', published: false, name: 'private-name' }]);
  write('moimin_appointments', [appointment, { ...appointment, id: 'a2', cover: 'https://example.test/photo?token=private-signed' }]);
  write('moimin_board_posts', [post]);
  write('users', [{ email: 'private@example.test', password: 'private-auth' }]);
  const original = readFileSync(join(input, 'moimin_board_posts.json'));
  const first = run();
  const second = run();
  assert.notEqual(first.directory, second.directory);
  assert.equal(first.uniquePhotos, 1);
  assert.equal(first.skippedRemoteCovers, 1);
  const metadata = readFileSync(join(first.directory, 'manifest.json'), 'utf8');
  assert.doesNotMatch(metadata, /private|example|data:|base64|https:|password|owner_id|lead_id|author_id/);
  const { rows } = JSON.parse(metadata);
  assert.deepEqual(rows.moimin_groups, [{ id: 'g', kind: 'HOBBY', published: false }]);
  const cover = rows.moimin_appointments[0].cover;
  const photo = rows.moimin_board_posts[0].attachments[0];
  assert.deepEqual(photo, { id: 'pic-1', ...cover });
  const file = join(first.directory, photo.file);
  const bytes = readFileSync(file);
  assert.deepEqual(bytes, Buffer.from(png.split(',')[1], 'base64'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), photo.sha256);
  assert.equal(photo.mime, 'image/png');
  assert.equal(first.totalBytes, bytes.length);
  assert.equal(photo.bytes, bytes.length);
  assert.deepEqual(readdirSync(data), ['staging']);
  assert.deepEqual(original, readFileSync(join(input, 'moimin_board_posts.json')));
  if (process.platform !== 'win32') {
    assert.equal(statSync(first.directory).mode & 0o077, 0);
    assert.equal(statSync(file).mode & 0o077, 0);
  }
});

test('rejects invalid exports and never reports raw data or stages partially validated files', t => {
  const { input, data, write, run } = setup(t);
  write('users', [{ email: 'private@example.test' }]);
  assert.throws(run, /No supported JSON/);
  write('moimin_appointments', [appointment]);
  for (const url of [png.replace('png', 'jpeg'), png.slice(0, -4), 'https://example.test/private',
    'data:image/svg+xml;base64,AA==', 'data:image/png;base64,' + 'A'.repeat(800000)]) {
    write('moimin_board_posts', [{ ...post, attachments: [{ id: 'pic', url, caption: '' }] }]);
    assert.throws(run, /^Error: Invalid moimin_board_posts row 1$/);
  }
  write('moimin_board_posts', [post, post]);
  assert.throws(run, /row 2/);
  write('moimin_board_posts', [{ ...post, group_id: '../../private' }]);
  assert.throws(run, /row 1/);
  writeFileSync(join(input, 'moimin_board_posts.json'), '{"email":"private@example.test"');
  assert.throws(run, /^Error: Invalid JSON export for moimin_board_posts$/);
  assert.equal(existsSync(data), false);
});

test('stages empty covers, rejects remote input and does not put output in the export directory', t => {
  const { input, data, write, run } = setup(t);
  write('moimin_appointments', [{ ...appointment, cover: '' }]);
  assert.throws(() => stageMedia('https://example.test', data), /local directory/);
  assert.throws(() => stageMedia(input, input), /private output/);
  assert.equal(existsSync(join(input, 'staging')), false);
  assert.equal(run().uniquePhotos, 0);
});
