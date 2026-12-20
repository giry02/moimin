import { existsSync, readFileSync, statSync } from 'node:fs';

const kinds = new Set(['LANDMARK', 'FOOD', 'CAFE', 'STAY', 'SHOP', 'LEISURE']);
const fields = ['id', 'name', 'kind', 'area', 'address', 'image', 'description', 'duration', 'imageCredit', 'imageSourceUrl', 'imageLicenseUrl'];
const imagePath = value => typeof value === 'string' && /^\/?media\/catalog\/[A-Za-z0-9_./-]+$/u.test(value)
  && !value.split('/').some(segment => segment === '..' || segment === '.') ? '/' + value.replace(/^\//u, '') : '';

export function seedPublicPlaces(db, filename) {
  if (!filename) return;
  const existing = db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get();
  if (existing && !existsSync(filename)) return;
  const info = statSync(filename);
  if (!info.isFile() || info.size > 10 * 1024 * 1024) throw new Error('Invalid public place catalog.');
  const exported = JSON.parse(readFileSync(filename, 'utf8'));
  const candidates = Array.isArray(exported) ? exported : exported?.places;
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 10000) throw new Error('Invalid public place catalog.');
  const seen = new Set();
  const places = [];
  for (const row of candidates) {
    if (!row || row.personal || row.bookingFixed) continue;
    if (typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,180}$/u.test(row.id) || seen.has(row.id)
      || !kinds.has(row.kind) || typeof row.name !== 'string' || !row.name.trim() || typeof row.area !== 'string') {
      throw new Error('Invalid public place catalog entry.');
    }
    seen.add(row.id);
    const place = Object.fromEntries(fields.map(key => [key, typeof row[key] === 'string' ? row[key].slice(0, 1000) : '']));
    place.image = imagePath(row.image);
    place.note = '';
    place.tags = Array.isArray(row.tags) ? row.tags.filter(tag => typeof tag === 'string').slice(0, 8).map(tag => tag.slice(0, 48)) : [];
    place.locationVerified = row.locationVerified === true;
    place.referenceImage = row.referenceImage === true;
    if (Number.isFinite(row.lat) && Math.abs(row.lat) <= 90 && Number.isFinite(row.lng) && Math.abs(row.lng) <= 180) {
      place.lat = row.lat;
      place.lng = row.lng;
    }
    places.push(place);
  }
  if (existing) {
    const current = JSON.parse(existing.payload);
    const published = new Map(places.map(place => [place.id, place]));
    // Older planning exports omitted addresses and the coordinate verification flag.
    // Repair matching built-in records using the newly exported public metadata.
    // Preserve full existing records and all other sources, including provider places.
    let changed = false;
    for (const place of current) {
      const source = published.get(place.id);
      if (!source || source.name !== place.name || source.kind !== place.kind || source.area !== place.area) continue;
      if (!place.address && source.address) { place.address = source.address; changed = true; }
      const missingCoordinates = !Number.isFinite(place.lat) || !Number.isFinite(place.lng);
      const sameCoordinates = place.lat === source.lat && place.lng === source.lng;
      if (place.locationVerified !== true && source.locationVerified && (missingCoordinates || sameCoordinates)) {
        Object.assign(place, { lat: source.lat, lng: source.lng, locationVerified: true });
        changed = true;
      }
    }
    if (changed) {
      const payload = JSON.stringify(current);
      if (Buffer.byteLength(payload) > 2_000_000) throw new Error('Invalid public place catalog size.');
      db.prepare("UPDATE sample_catalog SET payload=? WHERE section='places'").run(payload);
    }
    return;
  }
  const payload = JSON.stringify(places);
  if (!places.length || Buffer.byteLength(payload) > 2_000_000) throw new Error('Invalid public place catalog size.');
  db.prepare("INSERT OR IGNORE INTO sample_catalog(section,payload) VALUES('places',?)").run(payload);
}
