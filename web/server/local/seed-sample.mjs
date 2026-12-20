import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ALLOWED_MESSAGE_REACTIONS } from '../../src/together/chatActions.ts';
import { isSafeTogetherImageUrl } from '../../src/together/contentMedia.ts';
import { isTogetherState } from '../../src/together/repository.ts';
import {
  createSettlementLedger, finalizeSettlement, saveSettlementDeposit, saveSettlementExpense,
  setSettlementSettings, setSettlementTransferPaid,
} from '../../src/settlementModel.ts';
import { createLocalApi } from './server.mjs';

const catalogVersion = 'bundled-moimin-v1';
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const dayMs = 86_400_000;
const safeKey = /^[a-z0-9][a-z0-9_-]{0,99}$/i;
const sampleId = (source, kind = '') => {
  if (typeof source !== 'string' || !safeKey.test(source)) throw new Error('Invalid sample identifier');
  return 'sample-' + kind + source;
};
const reservedEmail = role => 'sample-' + role + '@moimin.example.test';
const sampleEmail = (id, viewerId) => reservedEmail(id === viewerId ? 'owner' : id === 'example-parent' ? 'member' : sampleId(id).slice(7));
const utcDate = value => new Date(value).toISOString().slice(0, 10);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const asUuid = key => {
  const digest = createHash('sha256').update(catalogVersion + ' ' + key).digest('hex');
  return [digest.slice(0, 8), digest.slice(8, 12), '5' + digest.slice(13, 16),
    '8' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
};
const imageMimes = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const koreaOffsetMs = 9 * 60 * 60 * 1000;
const label = '[예시] ';

function loadCatalog(directory) {
  const root = realpathSync(directory);
  const source = resolve(root, 'seed.json');
  if (statSync(source).size > 12 * 1024 * 1024) throw new Error('Sample catalog is too large');
  const catalog = JSON.parse(readFileSync(source, 'utf8'), (_, value) =>
    typeof value === 'string' && /^media\/[a-z0-9_./-]+\.(?:jpe?g|png|webp)$/i.test(value) ? '/' + value : value);
  if (!isTogetherState(catalog) || catalog.viewerId !== 'spotlog-local-review-member'
    || !timestamp(catalog.exportedAt) || !timestamp(catalog.today) || utcDate(catalog.today) !== catalog.today
    || catalog.activities.length > 200 || catalog.groups.length > 100 || catalog.members.length > 200
    || !Array.isArray(catalog.places)) throw new Error('Invalid Moimin sample catalog');
  for (const group of catalog.groups) {
    sampleId(group.id);
    // This CLI imports the bundled fictional catalog and never arbitrary user exports.
    if (group.visibility === 'PUBLIC' && (group.sourceKind !== 'EXAMPLE' || !group.promotionPublished)) {
      throw new Error('Unexpected public group in sample catalog');
    }
  }
  return { root, catalog };
}

function localPhoto(root, url) {
  const asset = /^\/(media\/[a-z0-9_.\/-]+\.(jpg|jpeg|png|webp))$/i.exec(url);
  if (!asset) return null;
  const file = realpathSync(resolve(root, asset[1]));
  const path = relative(root, file);
  if (!path || path.startsWith('..') || isAbsolute(path)) throw new Error('Sample image outside catalog');
  const length = statSync(file).size;
  if (length < 12 || length > 5 * 1024 * 1024) throw new Error('Unsupported sample image size');
  const data = readFileSync(file);
  const mime = imageMimes[asset[2].toLowerCase()];
  if (!isSafeTogetherImageUrl('data:' + mime + ';base64,' + data.subarray(0, 24).toString('base64'))) {
    throw new Error('Invalid sample image type');
  }
  return { data, mime };
}

const blankDiscovery = {
  topics: [], district: '', style: 'NEIGHBORHOOD', recruitment: 'PAUSED',
  welcome: '', joinGuide: '', joinMode: 'APPROVAL',
};

function importAvatars(db, root, catalog, storePhoto, importedAt) {
  const avatars = new Map(catalog.members.filter(member => member.avatar)
    .map(member => [sampleEmail(member.id, catalog.viewerId), member]));
  const approved = db.prepare('SELECT p.uid, p.created, u.email FROM people p JOIN users u ON u.id=p.uid'
    + " JOIN clubs c ON c.id=p.gid WHERE p.gid=? AND p.status='APPROVED' AND json_extract(c.profile,'$.sampleSourceId')=?");
  const alreadyHasPhoto = db.prepare('SELECT 1 FROM media WHERE gid=? AND ref=? LIMIT 1');
  let count = 0;
  for (const group of catalog.groups) {
    const candidates = new Set([group.ownerId, ...group.memberIds,
      ...catalog.applications.filter(application => application.groupId === group.id).map(application => application.userId)]);
    const gid = sampleId(group.id);
    for (const person of approved.all(gid, group.id)) {
      const source = avatars.get(person.email);
      if (!source || !candidates.has(source.id)) continue;
      // Legacy sample memberships were created at import. A later join with a
      // reused sample email does not inherit the deleted member's profile photo.
      if (importedAt && person.created !== importedAt) continue;
      const ref = 'avatar:' + person.uid;
      if (alreadyHasPhoto.get(gid, ref)) continue;
      const image = localPhoto(root, source.avatar);
      if (!image) continue;
      storePhoto(gid, person.uid, ref, image.data, image.mime);
      count++;
    }
  }
  return count;
}

// Only the reserved fictional family group receives a starter ledger. Never overwrite
// a saved ledger or recreate data for accounts that replaced the fixture members.
function importSampleSettlements(db, importedAt) {
  const gid = 'sample-family-busan';
  const club = db.prepare("SELECT owner FROM clubs WHERE id=? AND json_extract(profile,'$.sampleSourceId')='family-busan'").get(gid);
  if (!club) return 0;
  const people = db.prepare(`SELECT p.uid AS id, u.display_name AS name, u.email
    FROM people p JOIN users u ON u.id=p.uid
    WHERE p.gid=? AND p.status='APPROVED' AND p.created=?
      AND u.email IN ('sample-owner@moimin.example.test','sample-member@moimin.example.test')`).all(gid, importedAt);
  const owner = people.find(person => person.email === reservedEmail('owner'));
  const parent = people.find(person => person.email === reservedEmail('member'));
  if (!owner || !parent || club.owner !== owner.id) return 0;
  const members = [owner, parent].map(({ id, name }) => ({ id, name }));
  const participantIds = members.map(person => person.id);
  const before = days => utcDate(Date.parse(importedAt) + koreaOffsetMs - days * dayMs);
  const insert = db.prepare('INSERT OR IGNORE INTO settlements(gid,aid,revision,payload) VALUES(?,?,1,?)');
  const expense = (id, title, amount, date, payerId) => ({
    id: 'sample-' + id, title: label + title, amount, date, payerId, participantIds,
  });
  let ledger = setSettlementSettings(createSettlementLedger(members), { budget: 250_000, depositTarget: 80_000 });
  ledger = saveSettlementExpense(ledger, expense('family-bbq', '삼겹살 식사', 68_000, before(7), owner.id));
  ledger = saveSettlementExpense(ledger, expense('family-cafe', '카페·디저트', 14_000, before(7), parent.id));
  ledger = saveSettlementExpense(ledger, expense('family-sashimi', '광어회 식사', 92_000, before(35), parent.id));
  ledger = saveSettlementDeposit(ledger, { id: 'sample-family-deposit', memberId: owner.id, date: before(5), amount: 80_000 });
  let count = Number(insert.run(gid, '', JSON.stringify(ledger)).changes);

  const aid = 'sample-family-past';
  const past = db.prepare('SELECT payload FROM appointments WHERE gid=? AND id=?').get(gid, aid);
  if (!past) return count;
  const event = JSON.parse(past.payload);
  if (![owner.id, parent.id].every(id => id === event.leadId || event.participants?.[id] === 'JOINED')) return count;
  const date = event.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) || date > before(0)) return count;
  let trip = setSettlementSettings(createSettlementLedger(members), { budget: 220_000, depositTarget: 60_000 });
  for (const person of members) {
    trip = saveSettlementDeposit(trip, { id: 'sample-trip-deposit-' + person.id, memberId: person.id, date, amount: 60_000 });
  }
  trip = saveSettlementExpense(trip, expense('trip-fish', '모둠회 저녁', 86_000, date, owner.id));
  trip = saveSettlementExpense(trip, expense('trip-transit', '왕복 교통비', 24_000, date, parent.id));
  trip = saveSettlementExpense(trip, expense('trip-cafe', '커피와 디저트', 18_000, date, owner.id));
  trip = finalizeSettlement(trip, date + 'T13:00:00.000Z');
  for (const transfer of trip.final.transfers) trip = setSettlementTransferPaid(trip, transfer.id, true);
  count += Number(insert.run(gid, aid, JSON.stringify(trip)).changes);
  return count;
}

export async function seedSample(api, directory, { password, now = new Date() } = {}) {
  const { root, catalog } = loadCatalog(directory);
  const { db, auth, groups } = api;
  db.exec(`CREATE TABLE IF NOT EXISTS fixture_imports(
    id TEXT PRIMARY KEY, imported_at TEXT NOT NULL, summary TEXT NOT NULL
  ) STRICT`);
  const completed = db.prepare('SELECT imported_at, summary FROM fixture_imports WHERE id=?');
  const backfill = (existing, storePhoto) => {
    const summary = JSON.parse(existing.summary);
    if (summary.avatars === undefined) {
      summary.avatars = importAvatars(db, root, catalog, storePhoto, existing.imported_at);
      db.prepare('UPDATE fixture_imports SET summary=? WHERE id=?').run(JSON.stringify(summary), catalogVersion);
    }
    if (summary.settlements === undefined) {
      summary.settlements = importSampleSettlements(db, existing.imported_at);
      db.prepare('UPDATE fixture_imports SET summary=? WHERE id=?').run(JSON.stringify(summary), catalogVersion);
    }
    return { ...summary, alreadyImported: true };
  };
  if (completed.get(catalogVersion)) {
    return groups.importSample(storePhoto => backfill(completed.get(catalogVersion), storePhoto));
  }

  const viewer = catalog.members.find(member => member.id === catalog.viewerId);
  if (!viewer) throw new Error('Sample host missing');
  const seededUsers = new Map();
  const emailable = new Set([catalog.viewerId, 'example-parent']);
  for (const source of catalog.members) {
    const id = source.id;
    if (seededUsers.has(id)) throw new Error('Duplicate sample member');
    const insert = await auth.prepareProvision({
      email: sampleEmail(id, catalog.viewerId),
      displayName: source.name,
      password: (emailable.has(id) && password) || randomBytes(24).toString('base64url'),
    });
    seededUsers.set(id, insert);
  }

  return groups.importSample(storePhoto => {
    const existing = completed.get(catalogVersion);
    if (existing) return backfill(existing, storePhoto);
    const accounts = new Map(Array.from(seededUsers, ([id, insert]) => [id, insert()]));
    const account = id => {
      const row = accounts.get(id);
      if (!row) throw new Error('Unknown sample member: ' + id);
      return row;
    };
    const today = utcDate(now.getTime() + koreaOffsetMs);
    const shiftDays = Date.parse(today) - Date.parse(catalog.today);
    const shiftDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? utcDate(Date.parse(value) + shiftDays) : value;
    const shiftTime = value => timestamp(value) ? new Date(Date.parse(value) + now.getTime() - Date.parse(catalog.exportedAt)).toISOString() : now.toISOString();
    const groupSources = new Map(catalog.groups.map(row => [row.id, row]));
    const activitySources = new Map(catalog.activities.map(row => [row.id, row]));
    const groupFor = id => {
      if (!groupSources.has(id)) throw new Error('Unknown sample group: ' + id);
      return sampleId(id);
    };
    const activityFor = (groupId, id) => {
      if (!id) return '';
      if (activitySources.get(id)?.groupId !== groupId) throw new Error('Unlinked sample appointment: ' + id);
      return sampleId(id);
    };
    const insertGroup = db.prepare('INSERT INTO clubs VALUES(?,?,?,?,?,?)');
    const insertPerson = db.prepare('INSERT INTO people VALUES(?,?,?,?,?,?,?)');
    const insertActivity = db.prepare('INSERT INTO appointments VALUES(?,?,?)');
    const insertEntry = db.prepare('INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,?,?,?)');
    const insertComment = db.prepare('INSERT INTO comments VALUES(?,?,?,?,?,?)');
    const insertMention = db.prepare('INSERT OR IGNORE INTO mention_refs VALUES(?,?)');
    const insertMark = db.prepare('INSERT OR IGNORE INTO marks VALUES(?,?,?)');
    const insertSnapshot = db.prepare('INSERT OR IGNORE INTO sample_catalog VALUES(?,?)');
    const output = { groups: 0, publicGroups: 0, accounts: accounts.size, memberships: 0, applications: 0,
      appointments: 0, messages: 0, posts: 0, notices: 0, comments: 0, albumPhotos: 0, images: 0, places: catalog.places.length };
    const importedPhotos = new Map();
    function image(gid, uid, ref, url, caption = '', key) {
      if (!url) return '';
      const name = [gid, uid, ref, url, key].join('\0');
      if (importedPhotos.has(name)) return importedPhotos.get(name);
      const local = localPhoto(root, url);
      if (!local) return '';
      const route = storePhoto(gid, uid, ref, local.data, local.mime, caption, key);
      importedPhotos.set(name, route);
      output.images++;
      return route;
    }
    const activityDates = a => ({ date: shiftDate(a.date), endDate: shiftDate(a.endDate) });
    for (const group of catalog.groups) {
      const gid = groupFor(group.id);
      const owner = account(group.ownerId);
      const published = group.visibility === 'PUBLIC' && group.promotionPublished;
      const publicActivities = (published ? catalog.activities.filter(a => a.groupId === group.id
        && group.promotionActivityIds?.includes(a.id) && ['PLANNED', 'COMPLETED'].includes(a.status)) : [])
        .map(a => ({ id: activityFor(group.id, a.id), groupId: gid, title: a.title, ...activityDates(a),
          description: a.description, status: a.status, kind: a.kind, startTime: a.startTime, endTime: a.endTime }));
      const profile = { name: label + group.name, kind: group.kind, region: group.region,
        introduction: group.introduction, discovery: { ...blankDiscovery, ...group.discovery },
        sampleSourceId: group.id, publicActivities, cover: '' };
      insertGroup.run(gid, owner.id, Number(published), 1, shiftTime(group.createdAt), '{}');
      profile.cover = image(gid, owner.id, 'cover', group.cover);
      db.prepare('UPDATE clubs SET profile=? WHERE id=?').run(JSON.stringify(profile), gid);
      output.groups++;
      output.publicGroups += Number(published);
      const members = new Set([group.ownerId, ...group.memberIds]);
      const applications = new Map(catalog.applications.filter(row => row.groupId === group.id).map(row => [row.userId, row]));
      for (const id of new Set([...members, ...applications.keys()])) {
        const user = account(id);
        const application = applications.get(id);
        insertPerson.run(gid, user.id, members.has(id) ? 'APPROVED' : application.status,
          application?.joinProfile?.nickname || user.displayName, application?.message || '',
          application ? 'APPROVAL' : 'DIRECT', shiftTime(application?.createdAt));
        output.memberships += Number(members.has(id));
        output.applications += Number(Boolean(application));
      }
    }
    for (const a of catalog.activities) {
      const gid = groupFor(a.groupId), aid = activityFor(a.groupId, a.id);
      const lead = account(a.leadId);
      const journey = a.journey && JSON.parse(JSON.stringify(a.journey, (name, value) => {
        if (typeof value !== 'string') return value;
        if (name === 'date') return shiftDate(value);
        if (value.startsWith('/media/')) return image(gid, lead.id, 'journey:' + aid, value);
        return value;
      }));
      if (journey) journey.id = sampleId(journey.id);
      const { memberPresentations, waitlist, repeat, ...payload } = a;
      insertActivity.run(aid, gid, JSON.stringify({ ...payload, id: aid, groupId: gid, ...activityDates(a),
        leadId: lead.id, kind: a.kind || (journey ? 'TRIP' : 'MEETUP'), cover: image(gid, lead.id, 'appointment:' + aid, a.cover) || undefined, journey,
        editorIds: a.editorIds.map(id => account(id).id), arrivedIds: a.arrivedIds.map(id => account(id).id),
        participants: Object.fromEntries(Object.entries(a.participants).map(([id, status]) => [account(id).id, status])),
      }));
      output.appointments++;
    }
    const messageSources = new Map(catalog.messages.map(row => [row.id, row]));
    for (const row of [...catalog.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const [, type, scope] = /^(group|activity):(.+)$/.exec(row.roomId) || [];
      const source = type === 'group' ? scope : activitySources.get(scope)?.groupId;
      const gid = groupFor(source), aid = type === 'activity' ? activityFor(source, scope) : '';
      const author = account(row.authorId).id, id = asUuid('message:' + row.id);
      const roomId = aid ? 'activity:' + aid : 'group:' + gid;
      const reply = messageSources.get(row.replyToMessageId);
      const deleted = Boolean(row.deleted);
      const mentions = deleted ? [] : (row.mentions || []).map(mention => ({ ...mention, groupId: gid, roomId,
        userId: account(mention.userId).id }));
      insertEntry.run(id, gid, aid, 'messages', deleted ? null : author, JSON.stringify({
        id, roomId, body: deleted ? '' : row.body, deleted, createdAt: shiftTime(row.createdAt),
        stickerId: deleted ? undefined : row.stickerId,
        replyToMessageId: !deleted && reply?.roomId === row.roomId ? asUuid('message:' + reply.id) : undefined,
        mentions: mentions.length ? mentions : undefined,
        placeProposal: deleted ? undefined : row.placeProposal,
      }));
      for (const { userId } of mentions) insertMention.run(userId, id);
      if (!deleted) for (const [emoji, persons] of Object.entries(row.reactions ?? {})) {
        if (ALLOWED_MESSAGE_REACTIONS.includes(emoji)) for (const person of persons) insertMark.run(id, account(person).id, emoji);
      }
      output.messages++;
    }
    function comments(id, rows) {
      for (const row of rows || []) {
        insertComment.run(asUuid(id + ' comment:' + row.id), id, account(row.authorId).id,
          row.parentId ? asUuid(id + ' comment:' + row.parentId) : null, row.body, shiftTime(row.createdAt));
        output.comments++;
      }
    }
    for (const row of [...catalog.posts, ...catalog.notices.map(notice => ({ ...notice, category: 'NOTICE',
      authorId: groupSources.get(notice.groupId).ownerId }))].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const gid = groupFor(row.groupId), aid = activityFor(row.groupId, row.activityId);
      const uid = account(row.authorId).id, id = sampleId(row.id, 'post-');
      const { title, body, category, placeRatings } = row;
      insertEntry.run(id, gid, aid, 'posts', uid, JSON.stringify({ id, groupId: gid, activityId: aid || undefined,
        title, body, category, placeRatings, createdAt: shiftTime(row.createdAt) }));
      for (const { url, caption } of row.attachments || []) image(gid, uid, 'post:' + id, url, caption);
      comments(id, row.comments);
      for (const person of row.likes || []) insertMark.run(id, account(person).id, 'like');
      output[category === 'NOTICE' ? 'notices' : 'posts']++;
    }
    for (const row of catalog.media) {
      if (row.kind !== 'PHOTO') continue;
      const gid = groupFor(row.groupId), aid = activityFor(row.groupId, row.activityId);
      const uid = account(row.authorId).id, id = asUuid('album:' + row.id);
      const url = image(gid, uid, 'album', row.url, row.caption, id);
      if (!url) continue;
      insertEntry.run(id, gid, aid, 'album', uid, JSON.stringify({ id, groupId: gid, activityId: aid || undefined,
        caption: row.caption, kind: 'PHOTO', url, createdAt: shiftTime(row.createdAt) }));
      comments(id, row.comments);
      output.albumPhotos++;
    }
    // Keep public catalog sources and unsupported fictional fixture collections for backend handoff.
    // Only the public places section has an API. Shared features read the normalized tables above.
    for (const section of ['places', 'topics', 'subtopics', 'businessSources', 'photoSources', 'tasks',
      'polls', 'invites', 'sharedJournals', 'placeFeedback', 'readCursors', 'mutedRooms']) {
      if (catalog[section] !== undefined) insertSnapshot.run(section, JSON.stringify(catalog[section]));
    }
    output.avatars = importAvatars(db, root, catalog, storePhoto);
    output.settlements = importSampleSettlements(db, now.toISOString());
    db.prepare('INSERT INTO fixture_imports VALUES(?,?,?)').run(catalogVersion, now.toISOString(), JSON.stringify(output));
    return output;
  });
}

async function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== '--catalog' || !args[1]?.trim())) {
    throw new Error('Usage: node web/server/local/seed-sample.mjs [--catalog <native-export-directory>]');
  }
  let scratch, temporary;
  if (!args.length) {
    // Keep the transient export on the data volume as it can exceed system TEMP capacity.
    const dataDirectory = resolve(process.env.MOIMIN_DATA_DIR || '.local/moimin');
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    scratch = realpathSync(dataDirectory);
    temporary = mkdtempSync(resolve(scratch, 'moimin-catalog-'));
  }
  const directory = resolve(args[1] || temporary);
  try {
    if (temporary) {
      execFileSync(process.execPath, [resolve(repository, 'android-native/export.mjs'), directory], { cwd: repository });
    }
    const api = createLocalApi();
    try {
      const result = await seedSample(api, directory, { password: process.env.MOIMIN_SAMPLE_PASSWORD });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await api.close();
    }
  } finally {
    if (temporary && dirname(temporary) === scratch && basename(temporary).startsWith('moimin-catalog-')) {
      rmSync(temporary, { force: true, recursive: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
