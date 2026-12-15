import type { ErrorEvent, Map, MapSourceDataEvent } from 'maplibre-gl';

const TILE_RETRY_DELAY = 600;
const TILE_STARTUP_TIMEOUT = 12_000;

/** Keep a partial basemap usable when individual raster tile requests fail. */
export function watchRasterMapStartup(
  map: Map,
  sourceId: string,
  onUnavailable: () => void,
  onReady?: () => void,
): () => void {
  let ready = false;
  let retryScheduled = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const deadline = setTimeout(fail, TILE_STARTUP_TIMEOUT);

  function cleanup() {
    clearTimeout(deadline);
    clearTimeout(retry);
    map.off('error', onError);
    map.off('sourcedata', onSourceData);
  }

  function fail() {
    cleanup();
    onUnavailable();
  }

  function onError(event: ErrorEvent) {
    if (!('sourceId' in event && event.sourceId === sourceId && 'tile' in event)) {
      fail();
      return;
    }
    if (ready || retryScheduled) return;
    retryScheduled = true;
    retry = setTimeout(() => {
      if (map.getSource(sourceId)) map.refreshTiles(sourceId);
    }, TILE_RETRY_DELAY);
  }

  function onSourceData(event: MapSourceDataEvent) {
    if (event.sourceId !== sourceId || !event.coord || event.tile?.state !== 'loaded') return;
    ready = true;
    clearTimeout(deadline);
    clearTimeout(retry);
    map.off('sourcedata', onSourceData);
    onReady?.();
  }

  map.on('error', onError);
  map.on('sourcedata', onSourceData);
  return cleanup;
}
