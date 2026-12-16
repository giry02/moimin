import { useState } from 'react';
import type { HistoryKind, MoiminCloudRepository } from './moiminCloudGroups';

export default function HistoryButton({ repository, kind, onBefore }: {
  repository: MoiminCloudRepository; kind: HistoryKind; onBefore?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = repository.historyState(kind);
  if (!status) return null;
  const load = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    onBefore?.();
    try { await repository.loadOlder(kind); }
    catch { setError('이전 기록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'); }
    finally { setBusy(false); }
  };
  return <div className="tg-history">
    {status === 'limit' ? <small>{kind === 'messages' ? '최근 대화 240개까지 볼 수 있어요.' : '최근 게시글 120개까지 볼 수 있어요.'}</small> :
      <button type="button" className="tg-text-button" disabled={busy} onClick={load}>
        {busy ? '불러오는 중…' : kind === 'messages' ? '이전 대화 불러오기' : '이전 게시글 불러오기'}
      </button>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
