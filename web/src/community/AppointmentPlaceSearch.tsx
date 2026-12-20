import { useId, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useBottomSheetDetail } from '../BottomSheet';
import type { Place } from '../data';
import PlaceAssistantSheet, { type PlaceAssistantSheetProps } from '../PlaceAssistantSheet';
import { placeSearchAiAvailable } from '../planningAiAvailability';
import PublicPlaceFacts from './PublicPlaceFacts';

interface AppointmentPlaceSearchProps {
  places: ReadonlyArray<Place>;
  prompt?: string;
  region?: string;
  district?: string;
  selectedId?: string;
  ragScope?: PlaceAssistantSheetProps['ragScope'];
  onSelect: (place: Place) => string | null;
}

/** Reuse the public place recommender without carrying private room or appointment information. */
export default function AppointmentPlaceSearch({ places, prompt, region, district, selectedId, ragScope, onSelect }: AppointmentPlaceSearchProps) {
  const scopeKey = useId();
  const openDetail = useBottomSheetDetail();
  const [detailId, setDetailId] = useState('');
  const detail = places.find(place => place.id === detailId && !place.personal);
  return <div className="appointment-place-search">
    {!detail && !placeSearchAiAvailable && !ragScope?.server && <p className="place-assistant__hint" role="status">등록 장소의 조건과 특징을 비교해 고를 수 있어요.</p>}
    <PlaceAssistantSheet active={!detail} inline places={places} initialRegion={region} initialDistrict={district}
      ragScope={ragScope} initialPrompt={prompt || '함께 만날 장소'} onClose={() => setDetailId('')}
      onOpenPlace={place => {
        if (openDetail) {
          openDetail({ title: place.name, description: place.hook || place.description, children: <PublicPlaceFacts place={place}/> });
        } else setDetailId(place.id);
      }}
      selection={{ scopeKey, contextLabel: '새 약속 · 만나는 장소', label: '이곳으로 정하기',
        selectedIds: selectedId ? [selectedId] : [], reasonLabel: '추천 근거', onSelect }}/>
    {detail && <section aria-label={`${detail.name} 상세 정보`}>
      <button type="button" onClick={() => setDetailId('')}><ChevronLeft size={16} aria-hidden="true"/>추천 목록으로</button>
      <h4>{detail.name}</h4><p>{detail.hook || detail.description}</p><PublicPlaceFacts place={detail}/>
    </section>}
  </div>;
}
