import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Place } from './data';
import { koreaDay } from './together/discovery';
import './place-assistant.css';
import { fetchVenuePreferences, postVenuePreference, type VenuePreference, type VenuePreferenceAction } from './venueRag';

type PreferenceState = {
  actor: string; preference: VenuePreference | null; busy: boolean; error: string;
};

export interface VenuePreferenceController {
  preference: VenuePreference | null;
  busy: boolean;
  error: string;
  update: (action: VenuePreferenceAction) => Promise<boolean>;
  refresh: () => Promise<boolean>;
  track: (action: Extract<VenuePreferenceAction, { action: 'SAVE' | 'UNSAVE' | 'VISIT' | 'UNVISIT' | 'SEARCH' }>) => void;
}
export const VenuePreferenceContext = createContext<VenuePreferenceController | null>(null);
export const useVenuePreference = () => useContext(VenuePreferenceContext);

export function useAccountVenuePreference(actor: string): VenuePreferenceController | null {
  const [value, setValue] = useState<PreferenceState>({ actor:'', preference:null, busy:false, error:'' });
  const current = useRef(actor); current.current = actor;
  const controller = useRef<AbortController | null>(null);
  const queue = useRef(Promise.resolve(true));
  const enabled = useRef(false);

  useEffect(() => {
    const request = new AbortController(); controller.current = request;
    enabled.current = false; queue.current = Promise.resolve(true);
    setValue({ actor, preference:null, busy:Boolean(actor), error:'' });
    if (actor) void fetchVenuePreferences(actor,request.signal).then(preference => {
      if (request.signal.aborted || current.current !== actor) return;
      enabled.current = preference.enabled;
      setValue({ actor, preference, busy:false, error:'' });
    }).catch(() => {
      if (!request.signal.aborted && current.current === actor) setValue({ actor, preference:null, busy:false, error:'추천 기록 설정을 조회하지 못했어요.' });
    });
    return () => request.abort();
  }, [actor]);

  async function refresh() {
    const signal=controller.current?.signal;
    if (!actor || !signal || signal.aborted || current.current!==actor)return false;
    try {
      const preference=await fetchVenuePreferences(actor,signal);
      if (current.current!==actor || signal.aborted)return false;
      setValue(previous=>({...previous,preference,error:''}));
      return true;
    } catch { return false; }
  }
  async function update(action: VenuePreferenceAction, quiet = false) {
    const signal = controller.current?.signal;
    if (!actor || !signal || signal.aborted || current.current !== actor) return false;
    if (action.action === 'SET_TRACKING' && !action.enabled) enabled.current = false;
    if (!quiet) setValue(previous => ({ ...previous, busy:true, error:'' }));
    const operation = queue.current.catch(() => false).then(async () => {
      if (current.current !== actor || signal.aborted) return false;
      if (quiet && !enabled.current && action.action !== 'UNSAVE') return false;
      try {
        const preference = await postVenuePreference(actor,action,signal);
        if (current.current !== actor || signal.aborted) return false;
        if (!quiet || preference.enabled === false) enabled.current = preference.enabled;
        setValue(previous => ({ actor, preference, busy:quiet ? previous.busy : false, error:'' }));
        return true;
      } catch {
        if (current.current === actor && !signal.aborted) {
          setValue(previous => ({ ...previous, busy:quiet ? previous.busy : false, error:quiet ? previous.error : '추천 기록 설정을 저장하지 못했어요.' }));
        }
        return false;
      }
    });
    queue.current = operation;
    return operation;
  }
  if (!actor) return null;
  const owned = value.actor === actor;
  return {
    preference: owned ? value.preference : null,
    busy: !owned || value.busy, error: owned ? value.error : '',
    update, refresh,
    track: action => {
      const deletingHistorical = action.action === 'UNSAVE' && value.preference?.savedPlaceIds.includes(action.placeId);
      if ((enabled.current || deletingHistorical) && current.current === actor) void update(action,true);
    },
  };
}

export default function VenuePreferenceControls({places = []}: {places?:ReadonlyArray<Place>} = {}) {
  const context = useVenuePreference();
  const [confirmClear, setConfirmClear] = useState(false);
  if (!context) return null;
  const { preference, busy, error, update } = context;
  return <section className="place-assistant__preferences" aria-label="개인 추천 기록">
    <div><strong>내 취향 추천</strong><label><input type="checkbox" checked={preference?.enabled === true} disabled={busy || !preference}
      onChange={event => void update({action:'SET_TRACKING',enabled:event.target.checked})}/>기록 활용</label></div>
    <p>동의하면 앞으로 저장하는 장소와 검색한 지역·업종을 내 추천에 반영해요. 상세 검색 문장이나 GPS 좌표는 선호 기록으로 보관하지 않아요.</p>
    {preference && <small>저장 장소 {preference.savedPlaceIds.length}곳 · 검색 기록 {preference.searches.length}개 · 방문 기록 {preference.visits.length}개</small>}
    {preference && places.length>0 && preference.publicRatingPlaceIds.length>0 && <details><summary>공개 별점 공유 관리 · {preference.publicRatingPlaceIds.length}곳</summary>{preference.publicRatingPlaceIds.map(id=><div className="place-assistant__public-rating" key={id}><span>{places.find(place=>place.id===id)?.name || '등록 장소'}</span><button type="button" disabled={busy} onClick={()=>void update({action:'WITHDRAW_PUBLIC_RATING',placeId:id})}>공유 해제</button></div>)}</details>}
    {error && <p role="alert">{error}</p>}
    {preference && (confirmClear ? <div><small>모아둔 개인 추천 기록을 모두 지울까요?</small><button type="button" disabled={busy} onClick={() => void update({ action:'CLEAR' }).then(ok => { if(ok) setConfirmClear(false); })}>삭제하기</button><button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>취소</button></div>
      : <button type="button" disabled={busy} onClick={() => setConfirmClear(true)}>개인 추천 기록 지우기</button>)}
  </section>;
}


export function VenueVisitControl({placeId}: {placeId:string}) {
  const controller = useVenuePreference();
  if (!controller?.preference?.enabled) return null;
  const today = koreaDay();
  const visited = controller.preference.visits.some(raw=>raw && typeof raw==='object' && Reflect.get(raw,'placeId')===placeId && Reflect.get(raw,'day')===today && Reflect.get(raw,'source')==='SELF_CONFIRMED');
  return <button type="button" aria-pressed={visited} disabled={controller.busy}
    onClick={()=>void controller.update({action:visited?'UNVISIT':'VISIT',placeId})}>{visited?'오늘 방문 기록 취소':'오늘 방문했어요'}</button>;
}
