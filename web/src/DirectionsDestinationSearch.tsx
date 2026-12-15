import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MapPin, Search } from 'lucide-react';
import { directionsCoordinates, type DirectionsPlace, type RouteCoordinates } from './placeDirections';

export type DirectionsSearchResult = DirectionsPlace & RouteCoordinates & { id: string };

async function findDestinations(key: string, query: string): Promise<DirectionsSearchResult[]> {
  const { loadKakaoMaps } = await import('./KakaoDirectionsMap');
  const maps = await loadKakaoMaps(key);
  if (!maps.services) throw new Error('Kakao place search unavailable');
  const search = new maps.services.Places();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Kakao place search timed out')), 7000);
    try {
      search.keywordSearch(query, (data, status) => {
        window.clearTimeout(timer);
        if (status === 'ZERO_RESULT') { resolve([]); return; }
        if (status !== 'OK' || !Array.isArray(data)) { reject(new Error('Kakao place search failed')); return; }
        const matches = new Map<string, DirectionsSearchResult>();
        for (const item of data) {
          if (!item || typeof item !== 'object') continue;
          const { id, place_name, x, y, road_address_name, address_name } = item as Record<string, unknown>;
          if (typeof id !== 'string' || !id || typeof place_name !== 'string' || !place_name.trim()
            || typeof x !== 'string' || !x.trim() || typeof y !== 'string' || !y.trim()) continue;
          const name = place_name.trim();
          const address = [road_address_name, address_name].find(value => typeof value === 'string' && value.trim());
          const coordinates = directionsCoordinates({ name, lat: Number(y), lng: Number(x) });
          if (coordinates) matches.set(id, { id, name, address: typeof address === 'string' ? address.trim() : undefined, ...coordinates });
        }
        resolve([...matches.values()]);
      }, { size: 6 });
    } catch (error) {
      window.clearTimeout(timer);
      reject(error);
    }
  });
}

export default function DirectionsDestinationSearch({ initialName, sdkKey, onSelect, en }: {
  initialName: string;
  sdkKey: string;
  onSelect: (result: DirectionsSearchResult) => void;
  en?: boolean;
}) {
  const [query, setQuery] = useState(initialName.slice(0, 120));
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'failed' } | { status: 'done'; matches: DirectionsSearchResult[] }>({ status: 'idle' });
  const currentRequest = useRef(0);
  useEffect(() => () => { currentRequest.current++; }, []);

  const search = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!query.trim() || state.status === 'loading') return;
    const request = ++currentRequest.current;
    setState({ status: 'loading' });
    try {
      const matches = await findDestinations(sdkKey, query.trim());
      if (currentRequest.current === request) setState({ status: 'done', matches });
    } catch {
      if (currentRequest.current === request) setState({ status: 'failed' });
    }
  };

  return <div className="directions-destination-search">
    <form aria-label={en ? 'Find destination on map' : '지도에서 목적지 찾기'} onSubmit={search}>
      <label>{en ? 'Find your destination' : '지도에서 목적지 찾기'}
        <input type="search" value={query} maxLength={120} placeholder={en ? 'Place or street address' : '장소명이나 도로명 주소'} onChange={event => {
          currentRequest.current++;
          setQuery(event.currentTarget.value);
          setState({ status: 'idle' });
        }}/>
      </label>
      <button type="submit" className="google-directions-primary" disabled={!query.trim() || state.status === 'loading'}>
        <Search size={16} aria-hidden="true"/>{en ? 'Search' : '검색'}
      </button>
    </form>
    {state.status === 'loading' && <p className="google-directions-note" role="status">{en ? 'Searching KakaoMap…' : '카카오맵에서 찾는 중이에요.'}</p>}
    {state.status === 'failed' && <p className="google-directions-note" role="status">{en ? 'Search failed. Try again.' : '장소를 불러오지 못했어요. 다시 검색해 주세요.'}</p>}
    {state.status === 'done' && (state.matches.length > 0
      ? <ul aria-label={en ? 'Destination results' : '목적지 검색 결과'}>
        {state.matches.map(result => <li key={result.id}><button type="button" onClick={() => onSelect(result)}>
          <MapPin size={16} aria-hidden="true"/><span><strong>{result.name}</strong>{result.address && <small>{result.address}</small>}</span>
        </button></li>)}
      </ul>
      : <p className="google-directions-note" role="status">{en ? 'No matches. Try the full place name or address.' : '검색 결과가 없어요. 지역이나 주소를 추가해 보세요.'}</p>)}
  </div>;
}
