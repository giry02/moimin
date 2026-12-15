import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { build } from 'vite';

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
          'reviewAccountService', 'together/seed', 'together/discovery', 'together/groupTaxonomy',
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

async function publicConfig() {
  const local = parseEnv(await readFile(fromRoot('web/.env.local'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  }));
  const config = {};
  // Never copy an entire dotenv file or include a Supabase secret or Kakao REST key.
  for (const key of ['VITE_KAKAO_MAP_JAVASCRIPT_KEY', 'VITE_KAKAO_ROUTE_ENDPOINT', 'VITE_PLACE_DIRECTIONS_ENDPOINT']) {
    const value = (process.env[key] ?? local[key] ?? '').trim();
    if (!value) continue;
    if (key.endsWith('_ENDPOINT')) {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw new Error('Invalid public route endpoint for ' + key);
      }
    } else if (!/^[0-9a-zA-Z_-]+$/.test(value)) throw new Error('Invalid map JavaScript key format');
    config[key] = value;
  }
  return config;
}

async function exportAssets(destination) {
  const api = await modules();
  const viewerId = api.TOGETHER_REVIEW_MEMBER_ID;
  const adapter = api.createReviewAccountAdapter(null, { initiallySignedIn: true });
  const { user } = await adapter.session(new AbortController().signal);
  if (user.id !== viewerId || !user.email.endsWith('.test') || user.email !== adapter.reviewAccount.email) throw new Error('Only the local fixture login can be exported');
  const { email, password } = adapter.reviewAccount;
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
  const state = api.createReportGroupSeed(viewerId, user.displayName, places);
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
  for (const message of state.messages) {
    if (!/^redcap-[a-z-]+$/.test(message.stickerId ?? '')) continue;
    const file = message.stickerId.slice('redcap-'.length) + '.webp';
    message.stickerImage = 'media/stickers/' + file;
    imagePaths.set(message.stickerImage, fromRoot('web/src/together/sticker-art/red-cap/' + file));
  }
  state.messages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const seed = { viewerId, viewerName: user.displayName, today: api.koreaDay(), exportedAt: new Date().toISOString(), ...state, places,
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
  payload.photoSources = api.photoSources.filter(row => used.has(row.image.replace(/^\//, '')))
    .map(row => ({ ...row, image: row.image.replace(/^\//, '') }));
  const config = await publicConfig();
  await mkdir(destination, { recursive: true });
  for (const path of used) {
    const output = resolve(destination, path);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(imagePaths.get(path), output);
  }
  const json = (file, data) => writeFile(resolve(destination, file), JSON.stringify(data) + '\n', 'utf8');
  await Promise.all([json('public-config.json', config), json('review.json', { email, password }), json('seed.json', payload)]);
  console.log('Native seed: %d groups, %d appointments, %d messages, %d posts, %d places, %d local images.',
    state.groups.length, state.activities.length, state.messages.length, state.posts.length, places.length, used.size);
}

if (process.argv.length !== 3 || !process.argv[2]?.trim()) throw new Error('Usage: node android-native/export.mjs <assets-directory>');
await exportAssets(resolve(process.argv[2]));
