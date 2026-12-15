import test from 'node:test';
import assert from 'node:assert/strict';
import { watchRasterMapStartup } from '../src/rasterMapStartup.ts';

function fixture(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const listeners = new Map();
  const calls = { ready: 0, unavailable: 0, retries: [] };
  const map = {
    on(event, handler) { listeners.set(event, handler); },
    off(event, handler) { if (listeners.get(event) === handler) listeners.delete(event); },
    getSource(sourceId) { return sourceId === 'osm' ? {} : undefined; },
    refreshTiles(sourceId) { calls.retries.push(sourceId); },
  };
  const cleanup = watchRasterMapStartup(map, 'osm', () => calls.unavailable++, () => calls.ready++);
  const emit = (event, data) => listeners.get(event)?.(data);
  const tick = (ms) => context.mock.timers.tick(ms);
  return { calls, cleanup, emit, tick };
}

const rasterError = { sourceId: 'osm', tile: {}, error: new Error('Tile unavailable') };
const loadedTile = { sourceId: 'osm', coord: {}, tile: { state: 'loaded' } };

test('healthy tiles keep a partially loaded map open and cancel an unnecessary retry', (context) => {
  const { calls, emit, tick } = fixture(context);
  emit('error', rasterError);
  emit('sourcedata', loadedTile);
  emit('error', rasterError);
  tick(12_000);
  assert.deepEqual(calls, { ready: 1, unavailable: 0, retries: [] });
});

test('a failed first tile batch retries once and keeps the map when raster data arrives', (context) => {
  const { calls, emit, tick } = fixture(context);
  emit('error', rasterError);
  emit('error', rasterError);
  tick(600);
  assert.deepEqual(calls.retries, ['osm']);
  emit('error', rasterError);
  emit('sourcedata', loadedTile);
  tick(12_000);
  assert.deepEqual(calls, { ready: 1, unavailable: 0, retries: ['osm'] });
});

test('source metadata and errored tiles do not count as a working basemap', (context) => {
  const { calls, emit, tick } = fixture(context);
  emit('sourcedata', { sourceId: 'osm' });
  emit('sourcedata', { ...loadedTile, tile: { state: 'errored' } });
  emit('error', rasterError);
  tick(600);
  tick(11_400);
  assert.deepEqual(calls, { ready: 0, unavailable: 1, retries: ['osm'] });
});

test('renderer errors fail immediately and closing the view cancels pending work', (context) => {
  const renderer = fixture(context);
  renderer.emit('error', { error: new Error('Renderer unavailable') });
  assert.equal(renderer.calls.unavailable, 1);
  renderer.tick(12_000);
  assert.deepEqual(renderer.calls, { ready: 0, unavailable: 1, retries: [] });

  context.mock.timers.reset();
  const closed = fixture(context);
  closed.emit('error', rasterError);
  closed.cleanup();
  closed.emit('sourcedata', loadedTile);
  closed.tick(12_000);
  assert.deepEqual(closed.calls, { ready: 0, unavailable: 0, retries: [] });
});
