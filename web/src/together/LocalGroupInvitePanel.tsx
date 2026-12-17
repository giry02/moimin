import { useEffect, useState } from 'react';
import type { MoiminCloudRepository, MoiminGroupInvitation } from './moiminCloudGroups';

export function localGroupInviteRoute(groupId: string, token: string) {
  return `group-invite-server-${groupId}-${token}`;
}
export function readLocalGroupInviteRoute(route: string) {
  const match = /^group-invite-server-([A-Za-z0-9_-]{1,128})-([a-f0-9]{64})$/.exec(route);
  return match ? { groupId: match[1], token: match[2] } : undefined;
}

export default function LocalGroupInvitePanel({ groupId, token, repository, open }: {
  groupId: string;
  token: string;
  repository: MoiminCloudRepository;
  open: (destination: string) => void;
}) {
  const [invite, setInvite] = useState<MoiminGroupInvitation>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable' | 'revoked'>('loading');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    const request = new AbortController();
    repository.readInvite(groupId, token, request.signal).then(data => {
      if (!request.signal.aborted) { setInvite(data); setStatus('ready'); }
    }).catch(() => { if (!request.signal.aborted) setStatus('unavailable'); });
    return () => request.abort();
  }, [groupId, token, repository]);
  if (status === 'loading') return <p role="status">초대를 확인하고 있어요.</p>;
  if (status === 'revoked') return <p role="status">초대 링크를 취소했어요.</p>;
  if (!invite || status === 'unavailable') return <p role="alert">이 초대를 열 수 없어요. 링크가 만료되거나 이미 사용됐는지 모임장에게 확인해 주세요.</p>;

  const groupDestination = 'group-' + groupId;
  const destination = invite.activityId ? 'activity-' + invite.activityId : groupDestination;
  const url = new URL(window.location.href);
  url.hash = localGroupInviteRoute(groupId, token);
  const share = async (method: 'copy' | 'share') => {
    try {
      if (method === 'share' && navigator.share) {
        await navigator.share({ title: invite.name + ' 모임 초대', url: url.href });
      } else {
        await navigator.clipboard.writeText(url.href);
        setMessage('초대 링크를 복사했어요.');
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setMessage('링크를 복사하거나 공유하지 못했어요.');
    }
  };
  const act = async (action: 'accept-invite' | 'revoke-invite') => {
    setBusy(true);
    setMessage('');
    try {
      await repository.command(groupId, action, { token });
      if (action === 'revoke-invite') setStatus('revoked');
      else open(destination);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '초대를 확인할 수 없어요.');
    } finally { setBusy(false); }
  };

  return <div className="tg-stack">
    <div className="tg-summary"><small>{invite.activityTitle ? '모임 약속 초대' : '모임 초대'}</small><h2>{invite.name}</h2>
      {invite.activityTitle && <strong>{invite.activityTitle}</strong>}
      <p>유효기간 {new Date(invite.expiresAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}까지</p>
    </div>
    {invite.owner ? <>
      <p>{invite.used ? '이 링크는 이미 한 사람이 사용했어요.' : '한 사람만 수락할 수 있는 링크예요. 다른 사람에게도 보내려면 새 링크를 만드세요.'}</p>
      {!invite.used && <div className="tg-row"><button type="button" className="tg-primary" onClick={() => void share('copy')}>초대 링크 복사</button>
        {typeof navigator.share === 'function' && <button type="button" onClick={() => void share('share')}>공유하기</button>}</div>}
      {!invite.used && <button type="button" disabled={busy} onClick={() => void act('revoke-invite')}>초대 링크 취소</button>}
      <button type="button" onClick={() => open(destination)}>{invite.activityId ? '약속으로 돌아가기' : '모임으로 돌아가기'}</button>
    </> : <>
      <p>수락하면 모임에 가입해 공동 일정과 대화를 볼 수 있어요. 약속 참가 여부는 직접 선택해 주세요.</p>
      <button type="button" className="tg-primary" disabled={busy} onClick={() => invite.alreadyMember ? open(destination) : void act('accept-invite')}>
        {busy ? '처리 중…' : invite.alreadyMember ? invite.activityId ? '약속 열기' : '모임 열기' : '초대 수락'}
      </button>
    </>}
    {message && <p role="status">{message}</p>}
  </div>;
}
