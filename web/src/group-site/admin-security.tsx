import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { isRecord, requestJson, ServiceError } from '../serviceRequest';
import { adminPost, formatDate, invalidResponse } from './admin-api';
import { Busy } from './admin-operations';
import './admin-security.css';

type Status = { configured: boolean; required: boolean; enabled: boolean; verified: boolean };
type Setup = { secret: string; issuer: string; account: string; expiresAt: string };
type Operation = 'setup' | 'confirm' | 'verify' | 'disable';
const path = '/api/admin/security';

function decodeStatus(value: unknown): Status {
  if (!isRecord(value)) return invalidResponse();
  const { configured, required, enabled, verified } = value;
  if (typeof configured !== 'boolean' || typeof required !== 'boolean' || typeof enabled !== 'boolean' || typeof verified !== 'boolean') return invalidResponse();
  return { configured, required, enabled, verified };
}

function decodeSetup(value: unknown): Setup {
  if (!isRecord(value)) return invalidResponse();
  const { secret, issuer, account, expiresAt } = value;
  if (typeof secret !== 'string' || !/^[A-Z2-7]{32}$/.test(secret) || typeof issuer !== 'string'
    || typeof account !== 'string' || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) return invalidResponse();
  return { secret, issuer, account, expiresAt };
}

function errorMessage(error: unknown): string {
  if (!(error instanceof ServiceError)) return '보안 확인을 완료하지 못했습니다. 다시 시도해 주세요.';
  if (error.status === 401) return '관리자 계정으로 다시 로그인해 주세요.';
  if (error.status === 429) return '요청이 많습니다. 5분 뒤 다시 시도해 주세요.';
  switch (error.code) {
    case 'reauthentication':
    case 'OPERATOR_PASSWORD_INVALID': return '현재 비밀번호를 확인해 주세요.';
    case 'OPERATOR_MFA_CODE_INVALID': return '이미 사용했거나 만료된 코드입니다. 인증 앱의 새 코드를 입력해 주세요.';
    case 'OPERATOR_MFA_CODE_FORMAT': return '인증 앱의 숫자 6자리를 입력해 주세요.';
    case 'OPERATOR_MFA_NOT_CONFIGURED': return '관리자 인증을 사용할 수 있는 서버 설정이 필요합니다.';
    case 'OPERATOR_MFA_SETUP_EXPIRED': return '설정 시간이 지났습니다. 새 설정 키를 발급해 주세요.';
    case 'OPERATOR_MFA_DISABLE_FORBIDDEN': return '이 서버에서는 관리자 2단계 인증이 필수입니다.';
    default: return '보안 확인을 완료하지 못했습니다. 다시 시도해 주세요.';
  }
}

export function AdminSecurity({ mode, onReady, onLogout }: {
  mode: 'gate' | 'settings'; onReady: () => void; onLogout?: () => void;
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const isGate = mode === 'gate';

  useEffect(() => {
    const request = new AbortController();
    setLoading(true);
    setError('');
    void requestJson(`${path}/status`, { signal: request.signal }).then(value => {
      if (!request.signal.aborted) setStatus(decodeStatus(value));
    }).catch(reason => {
      if (!request.signal.aborted) setError(errorMessage(reason));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [retry]);
  useEffect(() => () => pending.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>, operation: Operation) {
    event.preventDefault();
    if (pending.current) return;
    const values = new FormData(event.currentTarget);
    const password = values.get('password');
    const code = values.get('code');
    const body = { ...(typeof password === 'string' ? { password } : {}), ...(typeof code === 'string' ? { code } : {}) };
    event.currentTarget.reset();
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await adminPost(`${path}/${operation}`, body, request.signal);
      if (request.signal.aborted) return;
      if (operation === 'setup') {
        setSetup(decodeSetup(result));
      } else {
        setStatus(decodeStatus(result));
        setSetup(null);
        setDisabling(false);
        if (isGate) onReady();
        else setNotice(operation === 'disable' ? '2단계 인증을 해제했습니다.' : '2단계 인증을 확인했습니다.');
      }
    } catch (reason) {
      if (!request.signal.aborted) {
        if (reason instanceof ServiceError && reason.code === 'OPERATOR_MFA_SETUP_EXPIRED') setSetup(null);
        setError(errorMessage(reason));
      }
    } finally {
      if (pending.current === request) pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function codeInput() {
    return <label>인증 코드<input name="code" type="text" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}"
      maxLength={6} minLength={6} required disabled={busy} /></label>;
  }

  function passwordInput() {
    return <label>현재 비밀번호<input name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>;
  }

  const details = <div className="admin-security-content">
    {loading && <Busy>관리자 보안 설정을 확인하는 중</Busy>}
    {error && <p className="admin-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!loading && !status && <button className="admin-button" type="button" onClick={() => setRetry(value => value + 1)}>다시 확인</button>}
    {!loading && status && (!status.configured
      ? <p className="admin-muted">2단계 인증을 켜려면 서버에 관리자 인증 키를 설정해야 합니다.</p>
      : !status.enabled && setup
        ? <form className="admin-login" onSubmit={event => void submit(event, 'confirm')}>
          <p>인증 앱에서 계정을 추가하고 아래 설정 키를 입력해 주세요. 시간 기반 코드를 선택하세요.</p>
          <dl className="admin-security-assignment"><div><dt>서비스</dt><dd>{setup.issuer}</dd></div><div><dt>계정</dt><dd>{setup.account}</dd></div></dl>
          <div className="admin-security-seed"><span>설정 키</span><code>{setup.secret}</code><small>{formatDate(setup.expiresAt)}까지 사용</small></div>
          {codeInput()}
          <button type="submit" className="admin-button admin-primary" disabled={busy}>{busy ? '확인 중' : '인증 설정 완료'}</button>
          <button type="button" className="admin-button" disabled={busy} onClick={() => { setSetup(null); setError(''); }}>새 설정 키 받기</button>
        </form>
        : !status.enabled
          ? <form className="admin-login" onSubmit={event => void submit(event, 'setup')}>
            <p>{isGate ? '관리자 화면을 열려면 2단계 인증을 먼저 설정해 주세요.' : '인증 앱을 등록하면 관리자 화면에 다시 접속할 때 비밀번호와 인증 코드를 확인합니다.'}</p>
            {passwordInput()}
            <button type="submit" className="admin-button admin-primary" disabled={busy}>{busy ? '확인 중' : '설정 키 받기'}</button>
          </form>
          : !status.verified
            ? <form className="admin-login" onSubmit={event => void submit(event, 'verify')}>
              <p>등록한 인증 앱에서 현재 코드를 확인해 주세요.</p>
              {codeInput()}
              <button type="submit" className="admin-button admin-primary" disabled={busy}>{busy ? '확인 중' : '인증 확인'}</button>
            </form>
            : disabling
              ? <form className="admin-login" onSubmit={event => void submit(event, 'disable')}>
                <p>비밀번호와 인증 앱의 새 코드를 입력하면 이 계정의 2단계 인증을 해제합니다.</p>
                {passwordInput()}{codeInput()}
                <button type="submit" className="admin-button admin-primary" disabled={busy}>{busy ? '확인 중' : '2단계 인증 해제'}</button>
                <button type="button" className="admin-button" disabled={busy} onClick={() => { setDisabling(false); setError(''); }}>취소</button>
              </form>
              : <>
                <p className="admin-security-verified"><ShieldCheck aria-hidden="true" size={18} />2단계 인증이 설정되어 있습니다.</p>
                {isGate && <button type="button" className="admin-button admin-primary" onClick={onReady}>관리자 화면 열기</button>}
                {!isGate && !status.required && <button type="button" className="admin-button" onClick={() => { setDisabling(true); setNotice(''); }}>2단계 인증 해제</button>}
                {!isGate && status.required && <p className="admin-muted">이 서버에서는 관리자 2단계 인증이 필수입니다.</p>}
              </>)}
  </div>;

  // The existing Moimin sign-in card is the base. Refcat's StackAI login flow
  // (2026-06-03) surfaced a similar reference, whose detailed capture is locked.
  return isGate
    ? <main className="admin-gate" aria-labelledby="admin-security-title"><div className="admin-gate-panel admin-security-gate">
      <ShieldCheck aria-hidden="true" size={24} /><h1 id="admin-security-title">관리자 2단계 인증</h1>
      {details}
      {onLogout && <button type="button" className="admin-button" disabled={busy} onClick={onLogout}>다른 계정으로 로그인</button>}
    </div></main>
    : <section className="admin-security-settings admin-panel" aria-labelledby="admin-security-title">
      <h2 id="admin-security-title">2단계 인증</h2>{details}
    </section>;
}
