import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, List } from 'lucide-react';
import { getSettlementHistory, validSettlementMonth, type HistoryEntry } from './settlementEstimate';
import type { SettlementLedger } from './settlementModel';

export type SettlementHistoryLoader = (month: string, signal: AbortSignal) => Promise<HistoryEntry[]>;
const won = (amount: number) => new Intl.NumberFormat('ko-KR').format(amount) + '원';
const koreaDate = (date: Date) => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);
const prettyDay = (date: string) => new Intl.DateTimeFormat('ko-KR', {
  month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Seoul',
}).format(new Date(date + 'T12:00:00+09:00'));
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];

type Props = {
  ledger: SettlementLedger;
  title: string;
  loadHistory?: SettlementHistoryLoader;
};

export default function SettlementRecordHistory({ ledger, title, loadHistory }: Props) {
  const [month, setMonth] = useState(() => koreaDate(new Date()).slice(0, 7));
  const [selectedDay, setSelectedDay] = useState('');
  const [mode, setMode] = useState<'list' | 'calendar'>('calendar');
  const [serverEntries, setServerEntries] = useState<HistoryEntry[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const localEntries = useMemo(() => loadHistory ? undefined : getSettlementHistory(ledger, month, title),
    [ledger, month, title, loadHistory]);

  useEffect(() => {
    if (!loadHistory) return;
    const controller = new AbortController();
    setServerEntries(undefined);
    setError('');
    loadHistory(month, controller.signal).then(entries => {
      if (!controller.signal.aborted) setServerEntries(entries);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '정산 기록을 불러오지 못했어요.');
    });
    return () => controller.abort();
  }, [ledger, loadHistory, month, retry]);

  const entries = localEntries ?? serverEntries ?? [];
  const dayMap = useMemo(() => {
    const result = new Map<string, HistoryEntry[]>();
    for (const entry of entries) {
      const day = result.get(entry.date);
      if (day) day.push(entry);
      else result.set(entry.date, [entry]);
    }
    return result;
  }, [entries]);

  const monthly = entries.reduce((totals, entry) => ({
    spent: totals.spent + entry.spent,
    deposits: totals.deposits + entry.depositTotal,
    batches: totals.batches + entry.batches.length,
  }), { spent: 0, deposits: 0, batches: 0 });
  const shownDates = [...dayMap.keys()].filter(day => !selectedDay || day === selectedDay).sort((a, b) => b.localeCompare(a));
  const changeMonth = (next: string) => {
    if (!validSettlementMonth(next) || next === month) return;
    setMonth(next);
    setSelectedDay('');
    setServerEntries(undefined);
  };
  const stepMonth = (delta: number) => {
    const date = new Date(month + '-15T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + delta);
    changeMonth(date.toISOString().slice(0, 7));
  };
  const changeMode = (next: typeof mode) => {
    setMode(next);
    setSelectedDay('');
  };

  const daysInMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const firstWeekday = new Date(month + '-01T00:00:00Z').getUTCDay();
  const loading = Boolean(loadHistory && !error && !serverEntries);
  return <section className="settlement-history" aria-label="정산 기록">
    <div className="settlement-panel__section-title"><h3>정산 기록</h3>
      <div className="settlement-history__toggle" role="group" aria-label="정산 기록 보기 방식">
        <button type="button" aria-pressed={mode === 'list'} onClick={() => changeMode('list')}><List size={15} aria-hidden="true"/>목록</button>
        <button type="button" aria-pressed={mode === 'calendar'} onClick={() => changeMode('calendar')}><CalendarDays size={15} aria-hidden="true"/>달력</button>
      </div>
    </div>
    <div className="settlement-history__month">
      <button type="button" aria-label="정산 이전 달" onClick={() => stepMonth(-1)}><ChevronLeft size={19}/></button>
      <input type="month" aria-label="조회할 정산 월" value={month} onChange={event => changeMonth(event.currentTarget.value)}/>
      <button type="button" aria-label="정산 다음 달" onClick={() => stepMonth(1)}><ChevronRight size={19}/></button>
    </div>
    {loading && <p role="status" className="settlement-panel__meta">정산 기록을 불러오는 중…</p>}
    {error && <div className="settlement-panel__notice" role="alert">{error} <button type="button" onClick={() => setRetry(value => value + 1)}>다시 불러오기</button></div>}
    {!loading && !error && <>
      <dl className="settlement-history__totals">
        <div><dt>이달 지출</dt><dd>{won(monthly.spent)}</dd></div>
        <div><dt>이달 예치금</dt><dd>{won(monthly.deposits)}</dd></div>
        <div><dt>정산 확정</dt><dd>{monthly.batches}회</dd></div>
      </dl>
      {mode === 'calendar' && <>
        <div className="settlement-history__legend" aria-label="달력 기록 표시 안내">
          <span><i data-kind="expense"/>지출</span><span><i data-kind="deposit"/>예치금</span><span><i data-kind="batch"/>정산 확정</span>
        </div>
        <div className="settlement-history__grid" role="group" aria-label={month + ' 정산 달력'}>
          {weekdays.map(weekday => <small key={weekday}>{weekday}</small>)}
          {Array.from({ length: firstWeekday }, (_, index) => <span key={index}/>)}
          {Array.from({ length: daysInMonth }, (_, index) => {
            const day = month + '-' + String(index + 1).padStart(2, '0');
            const items = dayMap.get(day) ?? [];
            const expenseCount = items.reduce((count, item) => count + item.expenses.length, 0);
            const depositCount = items.reduce((count, item) => count + item.deposits.length, 0);
            const batchCount = items.reduce((count, item) => count + item.batches.length, 0);
            return <button type="button" key={day} aria-pressed={selectedDay === day}
              aria-label={day + ' 지출 ' + expenseCount + '건, 예치금 ' + depositCount + '건, 정산 ' + batchCount + '회'}
              onClick={() => setSelectedDay(selectedDay === day ? '' : day)}>
              {index + 1}<span className="settlement-history__dots" aria-hidden="true">
                {expenseCount > 0 && <i data-kind="expense"/>}
                {depositCount > 0 && <i data-kind="deposit"/>}
                {batchCount > 0 && <i data-kind="batch"/>}
              </span>
            </button>;
          })}
        </div>
      </>}
      <div className="settlement-panel__section-title">
        <h3>{selectedDay ? prettyDay(selectedDay) : '이달 내역'}</h3>
        {selectedDay && <button type="button" onClick={() => setSelectedDay('')}>월 전체 보기</button>}
      </div>
      {shownDates.length ? shownDates.map(day => <div className="settlement-history__day" key={day}>
        {!selectedDay && <h4>{prettyDay(day)}</h4>}
        {dayMap.get(day)?.map(entry => <HistoryDetails key={entry.activityId} entry={entry}/>)}
      </div>) : <p className="settlement-panel__empty">{selectedDay ? '이 날짜의 정산 기록이 없어요.' : '이달에는 정산 기록이 없어요. 다른 달을 선택해 보세요.'}</p>}
      <p className="settlement-panel__meta">정산 확정은 확정일 기준으로 표시해요. 입금일과 지출일은 실제 기록한 날짜이며 송금 완료 여부는 현재 기록입니다.</p>
    </>}
  </section>;
}

function HistoryDetails({ entry }: { entry: HistoryEntry }) {
  return <article className="settlement-history__entry">
    <strong>{entry.title}</strong>
    <ul className="settlement-history__items">
      {entry.expenses.map(expense => <li key={'e:' + expense.id} className="settlement-panel__row">
        <span className="settlement-panel__row-text"><small>지출</small><strong>{expense.title}</strong>
          <small>{expense.payerName} 결제 · {expense.participantCount}명 분담</small></span>
        <strong>{won(expense.amount)}</strong>
      </li>)}
      {entry.deposits.map(deposit => <li key={'d:' + deposit.id} className="settlement-panel__row">
        <span className="settlement-panel__row-text"><small>예치금</small><strong>{deposit.memberName ? deposit.memberName + ' 입금' : '입금 기록'}</strong></span>
        <strong>{won(deposit.amount)}</strong>
      </li>)}
      {entry.batches.map((batch, index) => <li key={batch.closedAt + ':' + index}>
        <div className="settlement-panel__row">
          <span className="settlement-panel__row-text"><small>정산 확정</small><strong>{batch.paidCount === batch.transferCount ? (batch.transferCount ? '송금 기록 모두 완료' : '주고받을 차액 없음') : batch.paidCount + '/' + batch.transferCount + '건 완료'}</strong>
            <small>완료 금액 {won(batch.paidAmount)}</small></span>
          <strong>{won(batch.total)}</strong>
        </div>
        {Boolean(batch.transfers?.length) && <details className="settlement-panel__details">
          <summary>사람별 지급 내역</summary>
          <ul className="settlement-history__items">
            {batch.transfers?.map((transfer, index) => <li key={index} className="settlement-panel__row">
              <span className="settlement-panel__row-text"><strong>{transfer.fromName} → {transfer.toName}</strong><small>{transfer.paid ? '완료' : '미완료'}</small></span><strong>{won(transfer.amount)}</strong>
            </li>)}
          </ul>
        </details>}
      </li>)}
    </ul>
  </article>;
}
