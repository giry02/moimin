import { createCloudDatabase } from '../web/server/cloud/database.mjs';
import { createVercelMediaStorage } from '../web/server/cloud/media.mjs';
import { createLocalApi } from '../web/server/local/server.mjs';
import { draftPolicies } from '../web/src/accountPolicies.ts';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Import only the synthetic QA accounts and two rooms. The running API never
// connects to the cloud database, reuses a cloud session or writes to Blob.
const groupIds = ['demo-incheon-food-202612', 'demo-family-coast-202612'];
const emails = ['m@m.test', 'q@q.test', ...Array.from({ length: 5 }, (_, index) => `demo.m${index + 1}@moimin.example.test`)];
const placeholders = values => values.map(() => '?').join(',');
const apiPort = port(process.env.MOIMIN_LOCAL_QA_PORT, 18904);
const modelPort = port(process.env.MOIMIN_LOCAL_MODEL_PORT, 11435);
const origin = `http://127.0.0.1:${apiPort}`;
const root = process.env.MOIMIN_LOCAL_QA_DIRECTORY;
if (!root) throw new Error('Configure MOIMIN_LOCAL_QA_DIRECTORY on the QA data drive.');
mkdirSync(resolve(root), { recursive: true, mode: 0o700 });
const directory = mkdtempSync(resolve(root, 'moimin-ai-snapshot-'));
const mediaDirectory = resolve(directory, 'objects');
const modelUrl = `http://127.0.0.1:${modelPort}/v1/chat/completions`;
const model = process.env.MOIMIN_LOCAL_MODEL_NAME || 'moimin-local-qwen3';
const cloud = createCloudDatabase();
const snapshot = new Map();
let catalog;

function port(value, fallback) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < 1 || number > 65535) throw new Error('Invalid QA port.');
  return number;
}
function select(table, condition, values) {
  const rows = cloud.prepare(`SELECT * FROM ${table} WHERE ${condition} ORDER BY rowid`).all(...values);
  snapshot.set(table, rows);
  return rows;
}
try {
  const accounts = select('users', `email IN (${placeholders(emails)})`, emails);
  if (accounts.length !== emails.length || accounts.some(account => !emails.includes(account.email.toLowerCase()))) {
    throw new Error('Required demo accounts are missing.');
  }
  const userIds = accounts.map(account => account.id);
  const userList = placeholders(userIds);
  const groupList = placeholders(groupIds);
  const clubs = select('clubs', `id IN (${groupList}) AND owner IN (${userList})`, [...groupIds, ...userIds]);
  if (clubs.length !== groupIds.length || clubs.some(group => !JSON.parse(group.profile).name?.startsWith('[시연]'))) {
    throw new Error('Required demo groups are missing or are not marked as synthetic.');
  }
  const groupFilter = `gid IN (${groupList})`;
  const otherMembers = cloud.prepare(`SELECT count(*) AS count FROM people WHERE ${groupFilter} AND uid NOT IN (${userList})`).get(...groupIds, ...userIds);
  if (otherMembers.count !== 0) throw new Error('Demo group contains a non-demo member.');
  const memberFilter = `${groupFilter} AND uid IN (${userList})`;
  const groupMemberIds = [...groupIds, ...userIds];
  for (const table of ['people', 'join_profiles', 'chat_reads', 'media', 'venue_feedback', 'venue_menus']) {
    select(table, memberFilter, groupMemberIds);
  }
  for (const table of ['appointments', 'settlements', 'registered_business_groups']) {
    select(table, groupFilter, groupIds);
  }
  const entryFilter = `${groupFilter} AND (author IS NULL OR author IN (${userList}))`;
  select('entries', entryFilter, groupMemberIds);
  for (const [table, entryColumn] of [['comments', 'post'], ['marks', 'entry'], ['mention_refs', 'entry']]) {
    select(table, `${entryColumn} IN (SELECT id FROM entries WHERE ${entryFilter}) AND (uid IS NULL OR uid IN (${userList}))`, [...groupMemberIds, ...userIds]);
  }
  select('workspace_tools', `${entryFilter} AND (assignee IS NULL OR assignee IN (${userList}))`, [...groupMemberIds, ...userIds]);
  select('room_participation', entryFilter, groupMemberIds);
  select('registered_business_places', `id IN (SELECT place_id FROM registered_business_groups WHERE ${groupFilter})`, groupIds);
  catalog = cloud.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get()?.payload;
  if (!catalog) throw new Error('Public catalog is missing.');
} finally {
  cloud.close();
}

// Initialize the ordinary local schema, then load the selected rows using the
// original IDs and entry sequence. Sessions and provider credentials are omitted.
const catalogFile = resolve(directory, 'public-places.json');
writeFileSync(catalogFile, catalog, { mode: 0o600 });
// Do not inherit external push or authentication settings in this isolated API.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('MOIMIN_FCM_')) delete process.env[key];
}
const api = createLocalApi({ directory, mediaDirectory, origin, publicCatalogFile: catalogFile, key: '',
  auth: { policies: draftPolicies, sendCode: false, oauth: { env: {} } },
  ai: { provider: 'openai-compatible', modelUrl, model, apiKey: '', enableRoom: true, enableChat: true, timeoutMs: 35000 },
  notifications: { vapidJwk: '', subject: '' },
  onError: error => console.error('QA gateway error', String(error?.code || error?.name || 'Error').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)),
});
const order = ['users', 'clubs', 'people', 'join_profiles', 'appointments', 'entries', 'chat_reads', 'comments', 'marks', 'mention_refs', 'media',
  'settlements', 'workspace_tools', 'room_participation', 'registered_business_places', 'registered_business_groups', 'venue_feedback', 'venue_menus'];
try {
  api.db.exec('BEGIN IMMEDIATE');
  for (const table of order) {
    const rows = snapshot.get(table);
    if (!rows?.length) continue;
    const columns = Object.keys(rows[0]);
    if (!columns.every(key => /^[a-z_][a-z0-9_]*$/i.test(key))) throw new Error('Invalid snapshot schema.');
    const insert = api.db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders(columns)})`);
    for (const row of rows) insert.run(...columns.map(column => row[column]));
  }
  if (api.db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Snapshot has invalid references.');
  api.db.exec('COMMIT');
} catch (error) {
  api.db.exec('ROLLBACK');
  await api.close();
  throw error;
}
console.log('Synthetic snapshot ready:', directory);
console.log('Snapshot counts:', JSON.stringify(Object.fromEntries([...snapshot].map(([table, rows]) => [table, rows.length]))));
api.server.listen(apiPort, '127.0.0.1', () => console.log(`Local Qwen QA gateway listening ${origin}`));
process.once('SIGINT', () => void api.close());
process.once('SIGTERM', () => void api.close());

// Photos are optional for model validation. Fetch only selected synthetic media
// objects, never list the private store. Store bytes locally under their IDs.
const photos = snapshot.get('media');
try {
  const sourceMedia = createVercelMediaStorage();
  let copied = 0;
  for (let index = 0; index < photos.length; index += 5) {
    await Promise.all(photos.slice(index, index + 5).map(async photo => {
      try {
        const bytes = await sourceMedia.read(photo.id);
        if (!bytes) return;
        writeFileSync(resolve(mediaDirectory, photo.id), bytes, { flag: 'wx', mode: 0o600 });
        copied++;
      } catch { /* Missing optional photo. Other demo data remains usable. */ }
    }));
  }
  console.log(`Synthetic photos copied: ${copied}/${photos.length}`);
} catch {
  console.log('Optional synthetic photos unavailable.');
}
