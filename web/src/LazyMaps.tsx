import { lazy, type ComponentProps } from 'react';
import { OfflineRouteMap } from './OfflineRouteMap';
import { useLocale } from './locale';

function SavedRouteMap({ places, selectedVisitId, onSelectVisit, locationPolicy }: ComponentProps<typeof import('./RouteMap').default>) {
  return <section className="map-card"><OfflineRouteMap places={places} selectedVisitId={selectedVisitId}
    onSelectVisit={onSelectVisit} locationPolicy={locationPolicy} reason="unavailable"/></section>;
}

export const LazyRouteMap = lazy(() => import('./RouteMap').catch(() => ({ default: SavedRouteMap })));

function PlacesMapUnavailable() {
  const { locale } = useLocale();
  return <p role="status">{locale === 'en' ? 'The map could not be loaded. Places and addresses are available in the list.' : '지도를 불러오지 못했어요. 장소 이름과 주소는 목록에서 볼 수 있어요.'}</p>;
}

export const LazyInterestPlacesMap = lazy(() => import('./InterestPlacesMap').catch(() => ({ default: PlacesMapUnavailable })));
