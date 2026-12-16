import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const mediaId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const sha256 = data => createHash('sha256').update(data).digest('hex');

function readObject(directory, id) {
  const path = join(directory, id);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Invalid object file ' + id);
  return readFileSync(path);
}

function migrateMedia(dataDirectory, mediaDirectory) {
  if (!mediaDirectory) throw new Error('Set MOIMIN_MEDIA_DIR to the new photo storage directory.');
  if (process.argv.length !== 2) throw new Error('Configure MOIMIN_DATA_DIR and MOIMIN_MEDIA_DIR in the environment.');
  const source = join(realpathSync(dataDirectory), 'objects');
  mkdirSync(mediaDirectory, { recursive: true, mode: 0o700 });
  const destination = realpathSync(mediaDirectory);
  if (!relative(source, destination)) throw new Error('Select a different directory for photo storage.');
  const db = new DatabaseSync(join(dataDirectory, 'moimin.sqlite'), { readOnly: true });
  try {
    const entries = db.prepare('SELECT id FROM media ORDER BY id').all();
    const manifest = createHash('sha256');
    let copyCount = 0;
    let present = 0;
    let bytes = 0;
    for (const { id } of entries) {
      if (!mediaId.test(id)) throw new Error('Invalid photo ID in SQLite.');
      const original = readObject(source, id);
      const existing = readObject(destination, id);
      if (!original && !existing) throw new Error('Missing photo ' + id);
      const data = original ?? existing;
      if (!data.length) throw new Error('Empty photo ' + id);
      const checksum = sha256(data);
      if (existing) {
        if (sha256(existing) !== checksum) throw new Error('Destination differs for photo ' + id);
        present++;
      } else {
        const staging = mkdtempSync(join(destination, '.migrate-'));
        const temporary = join(staging, id);
        try {
          writeFileSync(temporary, data, { flag: 'wx', mode: 0o600, flush: true });
          if (sha256(readFileSync(temporary)) !== checksum) throw new Error('Copy verification failed for photo ' + id);
          linkSync(temporary, join(destination, id));
          copyCount++;
        } finally {
          if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
          rmdirSync(staging);
        }
      }
      manifest.update(id + ' ' + checksum + '\n');
      bytes += data.length;
    }
    return { verified: entries.length, copied: copyCount, present, bytes, manifestSha256: manifest.digest('hex') };
  } finally {
    db.close();
  }
}

try {
  const result = migrateMedia(resolve(process.env.MOIMIN_DATA_DIR || '.local/moimin'), process.env.MOIMIN_MEDIA_DIR);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
