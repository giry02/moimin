import { useId, useState, type FormEvent } from 'react';
import { CalendarDays, MapPin, Plus } from 'lucide-react';
import type { Place } from '../data';
import type { TogetherActivity } from '../together/model';
import './saved-place-actions.css';

export interface SavedPlaceAppointmentChoice {
  activity: TogetherActivity;
  groupName: string;
}

export default function SavedPlaceAppointmentPicker({ place, options, onApply, onCreate, groups = [], onCreateGroup }: {
  place: Place;
  options: SavedPlaceAppointmentChoice[];
  onApply: (activity: TogetherActivity) => void | Promise<void>;
  onCreate: () => void;
  groups?: Array<{ id: string; name: string }>;
  onCreateGroup?: (groupId: string) => void;
}) {
  const optionsLabel = useId();
  const [selected, setSelected] = useState<{ id: string; revision: number }>();
  const [groupId, setGroupId] = useState('');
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
    {groups.length > 0 && onCreateGroup && <div className="saved-place-new-group">
      <label>새 약속을 만들 모임<select aria-label="약속 모임 선택" value={groupId} onChange={event => setGroupId(event.target.value)}>
        <option value="">모임을 골라주세요</option>{groups.map(group => <option value={group.id} key={group.id}>{group.name}</option>)}
      </select></label>
      <button className="saved-place-secondary" type="button" disabled={busy || !groups.some(group => group.id === groupId)} onClick={() => onCreateGroup(groupId)}><Plus size={17} aria-hidden="true"/>이 모임에 새 약속 만들기</button>
    </div>}
    <button className="saved-place-secondary" type="button" disabled={busy} onClick={onCreate}><Plus size={17} aria-hidden="true"/>이 장소로 새 일회성 약속 만들기</button>
  </form>;
}
