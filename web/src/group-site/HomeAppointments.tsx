import { CalendarDays, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { homeAppointmentLabels, type HomeAppointment, type HomeAppointmentKind } from './homeAppointmentModel';

export type HomeAppointmentView = { kind: HomeAppointmentKind | 'ALL'; expanded: boolean };
export const initialHomeAppointmentView: HomeAppointmentView = { kind: 'ALL', expanded: false };

const previewCount = 3;
const kinds = Object.keys(homeAppointmentLabels) as HomeAppointmentKind[];
const dateLabel = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', timeZone: 'Asia/Seoul' });
const formatDay = (day: string) => dateLabel.format(new Date(`${day}T12:00:00+09:00`));

function AppointmentRow({ item, onOpen }: { item: HomeAppointment; onOpen: (id: string) => void }) {
  const day = item.range?.startDate;
  const end = item.range?.endDate;
  const dates = day ? [formatDay(day), ...(end && end !== day ? [formatDay(end)] : [])].join(' ~ ') : '날짜 미정';
  const context = [item.context, dates, item.startTime].filter(Boolean).join(' · ');
  return <li><button type="button" className="group-home-appointments__row" onClick={() => onOpen(item.id)}>
    <span className="group-home-appointments__day" aria-hidden="true">
      {item.isToday ? <strong>오늘</strong> : day ? <><span>{`${Number(day.slice(5, 7))}월`}</span><strong>{Number(day.slice(8))}</strong></> : <CalendarDays size={20}/>}
    </span>
    <span className="group-home-appointments__copy">
      <span className="group-home-appointments__tags">
        <span className="group-home-appointments__kind" data-kind={item.kind}>{homeAppointmentLabels[item.kind]}</span>
        <span>{item.status}</span>
      </span>
      <strong>{item.title}</strong>
      <small>{context}</small>
    </span>
    <ChevronRight size={17} aria-hidden="true"/>
  </button></li>;
}

export default function HomeAppointments({ items, signedIn, view, onViewChange, onOpen, onCalendar, onNewOneOff, onLogin }: {
  items: HomeAppointment[];
  signedIn: boolean;
  view: HomeAppointmentView;
  onViewChange: (view: HomeAppointmentView) => void;
  onOpen: (id: string) => void;
  onCalendar: () => void;
  onNewOneOff: () => void;
  onLogin: () => void;
}) {
  const { kind, expanded } = view;
  const matches = kind === 'ALL' ? items : items.filter(item => item.kind === kind);
  const visible = expanded ? matches : matches.slice(0, previewCount);

  return <section className="group-home-appointments" aria-labelledby="group-home-appointments-title">
    <header className="group-home-appointments__head">
      <h2 id="group-home-appointments-title">내 약속</h2>
      {signedIn && <button type="button" onClick={onCalendar}><CalendarDays size={16} aria-hidden="true"/>캘린더</button>}
    </header>
    {signedIn ? <>
      <div className="group-home-appointments__filters" role="group" aria-label="약속 종류">
        {(['ALL', ...kinds] as const).map(value => <button type="button" key={value} aria-pressed={kind === value} onClick={() => onViewChange({ kind: value, expanded: false })}>
          {value === 'ALL' ? '전체' : homeAppointmentLabels[value]}
        </button>)}
      </div>
      {visible.length > 0
        ? <ul className="group-home-appointments__list">{visible.map(item => <AppointmentRow key={item.id} item={item} onOpen={onOpen}/>)}</ul>
        : <p className="group-home-appointments__empty">{kind === 'ALL' ? '다가오는 약속이나 날짜 미정인 약속이 없어요.' : `표시할 ${homeAppointmentLabels[kind]} 약속이 없어요.`}</p>}
      {matches.length > previewCount && <button type="button" className="group-home-appointments__more" aria-expanded={expanded} onClick={() => onViewChange({ kind, expanded: !expanded })}>
        {expanded ? '약속 목록 접기' : `약속 ${matches.length}개 모두 보기`}<ChevronDown size={16} aria-hidden="true"/>
      </button>}
      <div className="group-home-appointments__actions"><button type="button" onClick={onNewOneOff}><Plus size={16} aria-hidden="true"/>일회성 약속 만들기</button></div>
    </> : <div className="group-home-appointments__guest">
      <p>로그인하면 가족·친구·모임 약속을 한곳에서 볼 수 있어요.</p>
      <button type="button" onClick={onLogin}>로그인</button>
    </div>}
  </section>;
}
