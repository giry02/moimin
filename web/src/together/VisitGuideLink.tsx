import { useEffect, useState } from 'react';
import { ArrowLeft, Info } from 'lucide-react';
import { ScreenHeader } from '../ScreenHeader';
import { VisitGuideGuest } from './VisitGuidePanel';
import { createVisitGuidePublicStore, visitGuidePublicStorageKey } from './visitGuideStorage';
import type { VisitGuidePublication } from './visitGuideTypes';
import { isLocalBackend } from '../localBackend';
import { isVisitGuidePublication } from './visitGuides';

/** Read only the explicitly published limited cache; no account/member repository is searched. */
export default function VisitGuideLink({ token, onBack }: { token: string; onBack: () => void }) {
  const read = (): { token: string; publication?: VisitGuidePublication } => {
    try { return { token, publication: createVisitGuidePublicStore(window.localStorage).read(token) }; }
    catch { return { token }; }
  };
  const [result, setResult] = useState(read);
  const online = isLocalBackend();
  const [loading, setLoading] = useState(online);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => { if (!online) { setResult(read()); return; }
      void fetch(`/api/visit-guide?token=${encodeURIComponent(token)}`, { cache: 'no-store' }).then(async response => response.ok ? response.json() : null).then(value => { if (!cancelled) setResult({ token, publication: isVisitGuidePublication(value) ? value : undefined }); }).catch(() => { if (!cancelled) setResult({ token }); }).finally(() => { if (!cancelled) setLoading(false); });
    };
    const storage = (event: StorageEvent) => { if (!event.key || event.key === visitGuidePublicStorageKey) refresh(); };
    refresh();
    window.addEventListener('focus', refresh); window.addEventListener('storage', storage);
    const timer = window.setInterval(refresh, 30_000);
    return () => { cancelled = true; window.removeEventListener('focus', refresh); window.removeEventListener('storage', storage); window.clearInterval(timer); };
  }, [token, online]);
  const publication = result.token === token ? result.publication : undefined;
  return <><ScreenHeader title="공유받은 방문 안내" variant="detail" leading={<button type="button" aria-label="홈으로" onClick={onBack}><ArrowLeft size={20}/></button>}/><div className="tg-pad">{loading ? <p role="status">방문 안내를 불러오는 중…</p> : publication ? <VisitGuideGuest publication={publication} online={online}/> : <section className="visit-guide"><div className="vg-local-note"><Info size={20}/><p>이 안내를 열 수 없어요. 공유가 중단·만료되었거나 일정이 변경됐을 수 있어요.</p></div><button type="button" className="vg-primary" onClick={onBack}>홈으로</button></section>}</div></>;
}
