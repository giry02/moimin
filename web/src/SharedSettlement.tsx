import { useCallback, useEffect, useRef, useState } from 'react';
import SettlementPanel from './SettlementPanel';
import { isSettlementLedger, type SettlementChange, type SettlementLedger } from './settlementModel';
import { isBudgetEvidence, isHistoryEntry, type BudgetEvidence, type HistoryEntry } from './settlementEstimate';

type Props = { actorId: string; groupId: string; activityId?: string; title: string };
type Snapshot = { ledger: SettlementLedger; revision: number; canEdit: boolean; budgetEvidence?: BudgetEvidence };
const updateKinds = new Set(['settlement', 'rsvp', 'join', 'leave', 'approve', 'transfer',
  'block', 'account-deleted', 'accept-invite', 'close-temporary', 'restore-temporary', 'expire-temporary', 'refresh']);

export default function SharedSettlement({ actorId, groupId, activityId, title }: Props) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const reading = useRef<AbortController | null>(null);
  const scope = useRef<AbortController | null>(null);
  const request = useCallback((name: string, body: Record<string, unknown>, signal?: AbortSignal) => fetch('/api/rpc/' + name, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': actorId },
    body: JSON.stringify({ p_group_id: groupId, ...body }),
  }), [actorId, groupId]);
  const refresh = useCallback(async () => {
    if (!scope.current || scope.current.signal.aborted) return;
    reading.current?.abort();
    const next = new AbortController();
    reading.current = next;
    try {
      const res = await request('moimin_settlement_ledger', { p_activity_id: activityId }, next.signal);
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        setSnapshot(undefined);
        throw new Error('정산을 볼 수 있는지 로그인과 참여 상태를 확인해 주세요.');
      }
      if (!res.ok) throw new Error('비용 정산을 불러오지 못했어요.');
      const result = await res.json();
      if (!isSettlementLedger(result?.ledger) || !Number.isSafeInteger(result.revision) || typeof result.canEdit !== 'boolean' ||
        (result.budgetEvidence !== undefined && !isBudgetEvidence(result.budgetEvidence))) {
        throw new Error('정산 내역을 확인할 수 없어요.');
      }
      if (!next.signal.aborted) { setSnapshot(result); setError(''); }
    } catch (cause) {
      if (!next.signal.aborted) setError(cause instanceof Error ? cause.message : '비용 정산을 불러오지 못했어요.');
    }
  }, [activityId, request]);
  const loadHistory = useCallback(async (month: string, signal: AbortSignal): Promise<HistoryEntry[]> => {
    const res = await request('moimin_settlement_history', { p_activity_id: activityId, p_month: month }, signal);
    if (!res.ok) throw new Error('정산 기록을 불러오지 못했어요. 참여 상태를 확인하거나 다시 시도해 주세요.');
    const result = await res.json();
    if (result?.month !== month || !Array.isArray(result.entries) ||
      !result.entries.every((entry: unknown) => isHistoryEntry(entry) && entry.date.startsWith(month + '-'))) {
      throw new Error('정산 기록의 날짜와 금액을 확인하지 못했어요.');
    }
    return result.entries;
  }, [activityId, request]);
  useEffect(() => {
    scope.current = new AbortController();
    const params = new URLSearchParams({actorId, groupId});
    if (activityId) params.set('activityId', activityId);
    let stream: EventSource | undefined;
    const connect = () => {
      if (document.visibilityState !== 'visible' || (stream && stream.readyState !== EventSource.CLOSED)) return;
      stream = new EventSource('/api/events?' + params);
      let resumable = false;
      stream.addEventListener('checkpoint', () => { resumable = true; });
      stream.onopen = () => { if (!resumable) void refresh(); };
      stream.onerror = () => { if (stream?.readyState === EventSource.CLOSED) void refresh(); };
      stream.onmessage = event => {
        let change: {kind?: string};
        try { change = JSON.parse(event.data); } catch { return; }
        if (change.kind === 'signed-out') {
          reading.current?.abort();
          setSnapshot(undefined);
          setError('로그인하고 비용 정산을 다시 열어 주세요.');
          stream?.close();
        } else if (change.kind && updateKinds.has(change.kind)) void refresh();
      };
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') connect();
      else { stream?.close(); stream = undefined; }
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', connect);
    connect();
    void refresh();
    return () => {
      scope.current?.abort();
      reading.current?.abort();
      stream?.close();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', connect);
    };
  }, [actorId, groupId, activityId, refresh]);
  const save = async (_: SettlementLedger, change?: SettlementChange, revision?: number) => {
    if (!change || revision === undefined || !scope.current) return false;
    const res = await request('moimin_workspace_command', {
      p_action: 'settlement', p_data: { activityId, revision, change },
    }, scope.current.signal);
    await refresh();
    if (res.status === 409) throw new Error('다른 기기에서 정산이 바뀌었어요. 최신 내역을 확인한 뒤 다시 수정해 주세요.');
    if (!res.ok) throw new Error('저장하지 못했어요. 정산 권한과 입력 내용을 다시 확인해 주세요.');
    return true;
  };
  return <>
    {error && <div className="tg-error" role="alert">{error} <button type="button" onClick={() => void refresh()}>다시 불러오기</button></div>}
    {snapshot ? <SettlementPanel scopeTitle={title} ledger={snapshot.ledger} roster={snapshot.ledger.members.filter(member => member.active !== false)}
      preferredPayerId={actorId} canEdit={snapshot.canEdit} revision={snapshot.revision} budgetEvidence={snapshot.budgetEvidence}
      loadHistory={loadHistory} onSave={save}/>
      : !error && <p role="status">비용 정산을 불러오는 중…</p>}
  </>;
}
