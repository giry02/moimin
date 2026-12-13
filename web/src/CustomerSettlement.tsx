import { useEffect, useRef, useState } from 'react';
import { customerStorage, reportDataMode, reportSampleMode, reportSampleStorageKey } from './reportSample';
import SettlementPanel from './SettlementPanel';
import { buildSettlementReviewDemo, canOpenSettlementReviewDemo } from './settlementReviewDemo';
import { readSettlementStorage, saveSettlementStorage, settlementStorageKey, type SettlementScope } from './settlementStorage';
import type { SettlementLedger, SettlementMember } from './settlementModel';

interface Props {
  scope: SettlementScope;
  title: string;
  roster?: readonly SettlementMember[];
  canEdit: boolean;
  allowFamilyExample?: boolean;
}

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });

export default function CustomerSettlement(props: Props) {
  return <ScopedSettlement key={settlementStorageKey(props.scope)} {...props}/>;
}

function ScopedSettlement({ scope, title, roster, canEdit, allowFamilyExample }: Props) {
  const storage = (() => { try { return customerStorage(); } catch { return undefined; } })();
  const participants = roster ?? [];
  const example = allowFamilyExample && canOpenSettlementReviewDemo(reportSampleMode, scope, participants, canEdit);
  const exampleLedger = () => buildSettlementReviewDemo(participants, dayFormat.format(new Date()));
  const [snapshot, setSnapshot] = useState(() => readSettlementStorage(storage, scope, participants));
  const latest = useRef(snapshot);
  const [resetPending, setResetPending] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const storageKey = settlementStorageKey(scope);
  const eventKey = reportDataMode ? reportSampleStorageKey(storageKey) : storageKey;

  useEffect(() => {
    const refresh = () => {
      const next = readSettlementStorage(storage, scope, roster ?? []);
      if (next.raw === latest.current.raw && next.error === latest.current.error) return;
      latest.current = next;
      setSnapshot(next);
    };
    const onStorage = (event: StorageEvent) => { if (event.key === eventKey || event.key === null) refresh(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', refresh);
    };
  }, [eventKey, storage, scope, roster]);

  function save(ledger: SettlementLedger) {
    if (!canEdit) return false;
    try {
      const next = saveSettlementStorage(storage, scope, latest.current, ledger);
      latest.current = next;
      setSnapshot(next);
      setError('');
      setResetPending(false);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '정산 내역을 저장하지 못했어요.');
      const next = readSettlementStorage(storage, scope, participants);
      latest.current = next;
      setSnapshot(next);
      return false;
    }
  }

  const ledger = example && snapshot.raw === null && !snapshot.error ? exampleLedger() : snapshot.ledger;
  return <>
    <p className="settlement-panel__notice">{example ? '가상 참석자와 영수증 예시가 담긴 장부예요.' : '정산 내역은 이 기기에 저장돼요.'}</p>
    {(error || snapshot.error) && <p role="alert" className="settlement-panel__notice settlement-panel__negative">{error || snapshot.error}</p>}
    <SettlementPanel key={revision} scopeTitle={title} ledger={ledger} roster={roster} preferredPayerId={scope.accountId}
      canEdit={canEdit && !snapshot.error} demoReceipt={example ? import.meta.env.BASE_URL + 'demo/settlement-receipt-busan.png' : undefined} onSave={save}/>
    {example && snapshot.raw !== null && !snapshot.error && <div className="settlement-panel__notice">
      {resetPending && <p>예시 장부를 처음 상태로 되돌릴까요?</p>}
      <button className="outline" type="button" onClick={() => {
        if (!resetPending) { setResetPending(true); return; }
        if (save(exampleLedger())) setRevision(value => value + 1);
      }}>{resetPending ? '예시 장부 초기화 확인' : '예시 장부 다시 시작'}</button>
      {resetPending && <button className="outline" type="button" onClick={() => setResetPending(false)}>취소</button>}
    </div>}
  </>;
}
