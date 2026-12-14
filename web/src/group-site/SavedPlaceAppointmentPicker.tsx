import { useId, useState, type FormEvent } from 'react';
import { CalendarDays, MapPin, Plus } from 'lucide-react';
import type { Place } from '../data';
import type { TogetherActivity } from '../together/model';
import './saved-place-actions.css';

export interface SavedPlaceAppointmentChoice {
  activity: TogetherActivity;
  groupName: string;
}

export default function SavedPlaceAppointmentPicker({ place, options, onApply, onCreate }: {
  place: Place;
  options: SavedPlaceAppointmentChoice[];
  onApply: (activity: TogetherActivity) => void | Promise<void>;
  onCreate: () => void;
}) {
  const optionsLabel = useId();
  const [selected, setSelected] = useState<{ id: string; revision: number }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = options.find(({ activity }) => activity.id === selected?.id && activity.revision === selected.revision);
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!active || busy) return;
    setBusy(true);
    try { await onApply(active.activity); }
    catch (reason) { setError(reason instanceof Error ? reason.message : '장소를 반영하지 못했어요.'); }
    finally { setBusy(false); }
  };

  return <form className="saved-place-use" onSubmit={confirm}>
    <div className="saved-place-venue"><MapPin size={19} aria-hidden="true"/><div><strong>{place.name}</strong><small>{place.address || place.area}</small></div></div>
    {options.length ? <>
      <h3 id={optionsLabel}>만날 장소를 바꿀 약속을 고르세요</h3>
      <div className="saved-place-options" role="radiogroup" aria-labelledby={optionsLabel}>
        {options.map(({ activity, groupName }) => <label key={activity.id} className="saved-place-option">
          <input type="radio" name="saved-place-appointment" checked={active?.activity.id === activity.id} onChange={() => {
            setSelected({ id: activity.id, revision: activity.revision }); setError('');
          }}/>
          <span><strong>{activity.title}</strong><small>{groupName} · {activity.date ? [activity.date, activity.startTime].filter(Boolean).join(' ') : '날짜 미정'}</small>
            <small>{activity.meetingPoint ? '현재 장소 · ' + activity.meetingPoint : '만나는 장소 미정'}</small></span>
          <CalendarDays size={17} aria-hidden="true"/>
        </label>)}
      </div>
    </> : <p>장소를 바꿀 수 있는 기존 약속이 없어요.</p>}
    {selected && !active && <p role="status">약속 내용이 바뀌었어요. 현재 약속을 다시 선택해 주세요.</p>}
    {error && <p role="alert">{error}</p>}
    {options.length > 0 && <button className="saved-place-primary" type="submit" disabled={!active || busy}>만나는 장소로 적용</button>}
    <button className="saved-place-secondary" type="button" disabled={busy} onClick={onCreate}><Plus size={17} aria-hidden="true"/>이 장소로 새 일회성 약속 만들기</button>
  </form>;
}
