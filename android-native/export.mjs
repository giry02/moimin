import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chatStickerPickerPacks, chatStickers, getChatStickerTheme, emojiCategories } from '../web/src/together/chatExpressions.ts';

// Bundle the same pure TS selectors as the web app at build time. Only local
// raster files and JSON are exported, never a web entry point or JS bundle.
// Native fixtures use Korea calendar days even when a CI runner builds in UTC.
process.env.TZ = 'Asia/Seoul';
const root = fileURLToPath(new URL('../', import.meta.url));
const fromRoot = name => resolve(root, name);
const imagePaths = new Map();
const raster = /\.(?:webp|jpe?g|png)$/i;
const entry = 'moimin:android-seed';
const asset = '\0moimin:local-photo:';

async function modules() {
  const result = await build({
    configFile: false, publicDir: false, envDir: false, root, logLevel: 'error',
    plugins: [{
      name: 'moimin-offline-assets', enforce: 'pre',
      resolveId(id, importer) {
        if (id === entry) return '\0' + entry;
        if (!importer || !raster.test(id)) return;
        const source = resolve(dirname(importer), id);
        const local = relative(fromRoot('assets/spotlog'), source).replaceAll('\\', '/');
        if (!/^[a-zA-Z0-9_.\/-]+$/.test(local) || local.includes('..')) throw new Error('Unsupported photo: ' + local);
        const path = 'media/catalog/' + local;
        imagePaths.set(path, source);
        return asset + path;
      },
      load(id) {
        if (id.startsWith(asset)) return 'export default ' + JSON.stringify('/' + id.slice(asset.length)) + ';';
        if (id !== '\0' + entry) return;
        return ['data', 'photoSources', 'placeDirections', 'placePhotos', 'plannerBusinessCatalog',
          'reviewAccountService', 'together/model', 'together/seed', 'together/discovery', 'together/groupTaxonomy',
          'together/groupPhotoAssets'].map(file =>
            'export * from ' + JSON.stringify(fromRoot('web/src/' + file + '.ts')) + ';').join('\n');
      },
    }],
    build: { ssr: true, write: false, target: 'node22', minify: false, rolldownOptions: { input: entry } },
  });
  const output = [result].flat().flatMap(bundle => bundle.output);
  const [chunk] = output;
  if (output.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length) {
    throw new Error('The native seed must be independent of browser modules.');
  }
  return import('data:text/javascript;base64,' + Buffer.from(chunk.code).toString('base64'));
}

function publicConfig(mode, port) {
  const accountOnly = mode === 'account' || mode === 'local-account';
  if (mode === 'local-qa' || mode === 'local-account') {
    if (!/^[1-9][0-9]{0,4}$/.test(port ?? '') || Number(port) > 65535) throw new Error('Invalid loopback API port.');
    return { apiOrigin: 'http://127.0.0.1:' + port, ...(accountOnly && { accountOnly }) };
  }
  if (!['default', 'account'].includes(mode) || port !== undefined) throw new Error('Invalid native APK build mode.');
  // Web dotenv files and operator credentials stay outside the APK.
  const value = process.env.MOIMIN_ANDROID_API_ORIGIN?.trim();
  if (!value && !accountOnly) return {};
  const url = value && URL.parse(value);
  if (!url || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(value) || url.protocol !== 'https:' ||
      /(^|\.)supabase\.(co|in)\.?$/i.test(url.hostname)) {
    throw new Error('MOIMIN_ANDROID_API_ORIGIN must be an HTTPS origin of your own account server.');
  }
  return { apiOrigin: url.origin, ...(accountOnly && { accountOnly }) };
}

async function exportAssets(destination, config) {
  const api = await modules();
  let viewerId = 'guest';
  let viewerName = '게스트';
  if (!config.accountOnly) {
    viewerId = api.TOGETHER_REVIEW_MEMBER_ID;
    const adapter = api.createReviewAccountAdapter(null, { initiallySignedIn: true });
    const { user } = await adapter.session(new AbortController().signal);
    if (user.id !== viewerId || !user.email.endsWith('.test') || user.email !== adapter.reviewAccount.email) {
      throw new Error('Only the local fixture login can be exported');
    }
    viewerName = user.displayName;
  }
  const places = api.placeCatalog.filter(place => !place.personal).map(place => {
    const { video, ...data } = place;
    const candidates = api.photoSources.filter(source => source.placeId === place.id)
      .sort((a, b) => Number(b.image === place.image) - Number(a.image === place.image))
      .map(source => ({ image: source.image, sourceId: source.id, alt: source.title, caption: source.caption ?? source.title }));
    const photos = api.resolvePlacePhotos(place, candidates, true);
    const image = photos[0]?.image || '';
    const source = api.getPhotoSource(image);
    const attribution = source ? {
      imageCredit: [source.author, source.owner, source.license].filter(Boolean).join(' · '),
      imageSourceUrl: source.sourceUrl, imageLicenseUrl: source.licenseUrl,
    } : {};
    return { ...data, photos, image, ...attribution, referenceImage: Boolean(image && source?.placeId !== place.id) };
  });
  const state = config.accountOnly ? api.createEmptyState('', '') : api.createReportGroupSeed(viewerId, viewerName, places);
  const groupById = new Map(state.groups.map(group => [group.id, group]));
  const placeById = new Map(places.map(place => [place.id, place]));
  for (const activity of state.activities) {
    const group = groupById.get(activity.groupId);
    const artwork = api.memberActivityPhoto(group, activity);
    activity.cover = artwork.image || group.cover;
    activity.referenceImage = artwork.reference || !artwork.image;
    if (!group.cover && activity.cover) group.cover = activity.cover;
    // Same railway exit as ActivityPlacesRoute, not Busan Metro exit 2.
    const destination = activity.id === 'family-next' && activity.groupId === 'family-busan'
        && !activity.venuePlaceId && activity.meetingPoint === '부산역 2번 출구'
      ? { lat: 35.11500762086877, lng: 129.0410821453515, address: '부산 동구 중앙대로 206' }
      : placeById.get(activity.venuePlaceId);
    const coords = destination && api.directionsCoordinates(destination);
    if (coords) Object.assign(activity, coords, { address: destination.address });
  }
  // Every received sticker ID needs its original art, including empty account-only workspaces.
  // The four original vector packs have transparent bitmap exports for Android Views.
  const stickers = chatStickers.map(sticker => {
    const file = `media/stickers/${sticker.id}.${sticker.svg ? 'png' : 'webp'}`;
    const source = sticker.svg ? fromRoot(`android-native/sticker-art/vector/${sticker.id}.png`) : fileURLToPath(sticker.src);
    imagePaths.set(file, source);
    return { id: sticker.id, pack: sticker.pack, label: sticker.label, image: file,
      caption: !sticker.svg, theme: getChatStickerTheme(sticker) };
  });
  const stickerIndex = new Map(stickers.map(sticker => [sticker.id, sticker]));
  for (const message of state.messages) {
    const sticker = stickerIndex.get(message.stickerId);
    if (sticker) message.stickerImage = sticker.image;
  }
  state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const seed = { viewerId, viewerName, today: api.koreaDay(), exportedAt: new Date().toISOString(), ...state, places,
    topics: api.topicOptions, subtopics: api.groupSubtopics, businessSources: api.plannerBusinessSources };
  const used = new Set();
  const relativeUrl = (key, value) => {
    if (typeof value !== 'string' || !raster.test(value) || !/^\/?media\//.test(value)) return value;
    const path = value.replace(/^\//, '');
    if (/^media\/groups\/[a-z0-9-]+\.jpg$/.test(path)) imagePaths.set(path, fromRoot('web/public/' + path));
    if (!imagePaths.has(path)) throw new Error('Unknown native photo: ' + path);
    used.add(path);
    return path;
  };
  // Include attribution for every bundled source, excluding unused originals.
  const payload = JSON.parse(JSON.stringify(seed, relativeUrl));
  const stickerCatalog = JSON.parse(JSON.stringify({ packs: chatStickerPickerPacks, stickers, emojiCategories }, relativeUrl));
  payload.photoSources = api.photoSources.filter(row => used.has(row.image.replace(/^\//, '')))
    .map(row => ({ ...row, image: row.image.replace(/^\//, '') }));
  await mkdir(destination, { recursive: true });
  for (const path of used) {
    const output = resolve(destination, path);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(imagePaths.get(path), output);
  }
  const json = (file, data) => writeFile(resolve(destination, file), JSON.stringify(data) + '\n', 'utf8');
  await Promise.all([json('public-config.json', config), json('seed.json', payload), json('stickers.json', stickerCatalog)]);
  console.log('Native seed: %d groups, %d appointments, %d messages, %d posts, %d places, %d local images.',
    state.groups.length, state.activities.length, state.messages.length, state.posts.length, places.length, used.size);
}

const [destination, mode = 'default', port, ...unexpected] = process.argv.slice(2);
if (!destination?.trim() || unexpected.length) {
  throw new Error('Usage: node android-native/export.mjs <assets-directory> [default|account|local-qa|local-account] [loopback-port]');
}
await exportAssets(resolve(destination), publicConfig(mode, port));
