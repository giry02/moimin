import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isSafeTogetherImageUrl, isTogetherPhotoAttachments } from '../../src/together/contentMedia.ts';

// Offline only. Never feed exports into the live SQLite store or the API's object directory.
const tables = ['moimin_groups', 'moimin_appointments', 'moimin_board_posts'];
const extensions = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };
const isId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const requireValid = (condition, message) => { if (!condition) throw new Error(message); };
const localPath = value => {
  requireValid(typeof value === 'string' && value.trim() && !/^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(value), 'Expected a local directory');
  return resolve(value);
};
const inTree = (file, dir) => file === dir || file.startsWith(dir + sep);

function parsePhoto(url, source, objects) {
  // 202612140002_moimin_rooms_board.sql limits the encoded value to 800,000 bytes.
  requireValid(typeof url === 'string' && url.startsWith('data:') && url.length <= 800000 && isSafeTogetherImageUrl(url), source);
  const mime = url.slice(5, url.indexOf(';'));
  const payload = url.slice(url.indexOf(',') + 1);
  const bytes = Buffer.from(payload, 'base64');
  requireValid(bytes.toString('base64') === payload && bytes.length >= 16, source);
  if (mime === 'image/jpeg') requireValid(bytes.readUInt16BE(bytes.length - 2) === 0xffd9, source);
  if (mime === 'image/png') requireValid(bytes.length >= 45 && bytes.toString('ascii', 12, 16) === 'IHDR'
    && bytes.toString('hex', bytes.length - 12) === '0000000049454e44ae426082', source);
  if (mime === 'image/webp') requireValid(bytes.readUInt32LE(4) + 8 === bytes.length
    && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)), source);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = sha256 + '.' + extensions[mime];
  objects.set(file, bytes);
  return { file, sha256, mime, bytes: bytes.length };
}

export function stageMedia(inputDirectory, dataDirectory = process.env.MOIMIN_DATA_DIR || '.local/moimin') {
  const input = localPath(inputDirectory);
  const root = localPath(dataDirectory);
  requireValid(lstatSync(input).isDirectory(), 'Expected a directory of JSON exports');
  const objects = new Map();
  const manifest = { version: 1, rows: {}, skippedRemoteCovers: 0, uniquePhotos: 0, totalBytes: 0 };
  let remaining = 64 * 1024 * 1024;
  for (const table of tables) {
    const file = join(input, table + '.json');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    requireValid(stat.isFile() && stat.size <= remaining, 'Expected regular JSON exports up to 64 MiB in total');
    remaining -= stat.size;
    let rows;
    try { rows = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
    catch { throw new Error('Invalid JSON export for ' + table); }
    requireValid(Array.isArray(rows) && rows.length <= 50000, 'Expected up to 50,000 rows for ' + table);
    const seen = new Set();
    manifest.rows[table] = rows.map((row, index) => {
      // Errors identify the table and 1-based row only. Do not echo export values or JSON parser excerpts.
      const source = 'Invalid ' + table + ' row ' + (index + 1);
      requireValid(isId(row?.id) && !seen.has(row.id), source);
      seen.add(row.id);
      const result = { id: row.id };
      if (table === 'moimin_groups') {
        requireValid(['FAMILY', 'FRIENDS', 'HOBBY', 'GUIDE'].includes(row.kind) && typeof row.published === 'boolean', source);
        result.kind = row.kind;
        result.published = row.published;
      } else {
        requireValid(isId(row.group_id), source);
        result.group_id = row.group_id;
      }
      if (table === 'moimin_board_posts') {
        requireValid(isTogetherPhotoAttachments(row.attachments) && Buffer.byteLength(JSON.stringify(row.attachments)) <= 2200000, source);
        if (row.activity_id != null) {
          requireValid(isId(row.activity_id), source);
          result.activity_id = row.activity_id;
        }
        result.attachments = row.attachments.map(photo => {
          requireValid(isId(photo.id), source);
          return { id: photo.id, ...parsePhoto(photo.url, source, objects) };
        });
      } else if (typeof row.cover === 'string' && row.cover.startsWith('https://')) {
        requireValid(isSafeTogetherImageUrl(row.cover), source);
        manifest.skippedRemoteCovers++;
      } else if (table === 'moimin_appointments' && row.cover !== '') {
        result.cover = parsePhoto(row.cover, source, objects);
      } else {
        requireValid(row.cover === '' || table === 'moimin_groups' && row.cover == null, source);
      }
      return result;
    });
  }
  requireValid(Object.keys(manifest.rows).length, 'No supported JSON exports found');

  // Reject static site destinations, including linked ancestors. Only publish the manifest after all files exist.
  const repository = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const staging = join(realpathSync(root), 'staging');
  requireValid((!inTree(staging, repository) || inTree(staging, join(repository, '.local')))
    && !inTree(staging, realpathSync(input)), 'Choose a private output outside public paths and the export directory');
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  requireValid(lstatSync(staging).isDirectory(), 'Invalid staging directory');
  const directory = mkdtempSync(join(staging, 'media-'));
  const options = { mode: 0o600, flag: 'wx' };
  manifest.uniquePhotos = objects.size;
  for (const [file, bytes] of objects) {
    writeFileSync(join(directory, file), bytes, options);
    manifest.totalBytes += bytes.length;
  }
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', options);
  return { directory, uniquePhotos: manifest.uniquePhotos, totalBytes: manifest.totalBytes, skippedRemoteCovers: manifest.skippedRemoteCovers };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    requireValid(process.argv.length === 3, 'Usage: node web/server/local/stage-media.mjs <export-directory>');
    console.log(JSON.stringify(stageMedia(process.argv[2])));
  } catch (error) {
    console.error(error.code || error.message);
    process.exitCode = 1;
  }
}
