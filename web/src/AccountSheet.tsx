import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, LogOut, Mail, MapPin, ShieldCheck, Trash2, UserRound } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { Button, Field } from './ui';
import { PasswordField } from './PasswordField';
import { PolicyLink } from './PolicyDocumentView';
import { draftPolicies, emptySignupChoices, requiredSignupAccepted, type PolicyBundle, type PolicyId, type SignupChoices } from './accountPolicies';
import { isLoginProvider, validEmail, validSignupPassword, type AccountIntent, type AccountProvider, type LoginProvider, type SocialAccountAdapter, type SocialAccountUser, type SocialSession } from './socialAccountService';
import { defaultAccountAdapter as defaultAdapter } from './defaultAccountAdapter';
import { ACCOUNT_METHODS, accountProviderName as providerName } from './accountMethods';
import { initialEmailLoginCredentials } from './accountEntry';
import { reportLoginHref } from './reportSample';
import { useAccount, type AccountView, type AccountEntry } from './accountContext';
import { ServiceError } from './serviceRequest';
import { isNativeShell } from './nativeBridge';
import { androidKakaoAuth } from './androidKakaoAuth';
import './frontend-completion.css';
import './account-privacy.css';

type SheetView = AccountView | 'email-login' | 'signup-terms' | 'signup-details' | 'social' | 'consent' | 'verify' | 'reset' | 'delete';
function ConsentRow({ name, label, checked, onChange, policy, bundle, disabled }: { name: keyof SignupChoices; label: string; checked: boolean; onChange: (checked: boolean) => void; policy?: PolicyId; bundle: PolicyBundle; disabled: boolean }) {
  return <div className="signup-consent-row"><label><input type="checkbox" name={name} checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span>{label}</span></label>{policy && <PolicyLink id={policy} bundle={bundle} />}</div>;
}
export function AccountSheet({ onClose, adapter: suppliedAdapter, initialView = 'login', initialEntry, reason, authFeedback, onSignedIn, onDeleted, navigate = url => window.location.assign(url) }: { onClose: () => void; adapter?: SocialAccountAdapter; initialView?: AccountView; initialEntry?: AccountEntry; reason?: string; authFeedback?: string; onSignedIn?: (user: SocialAccountUser) => void; onDeleted?: () => void; navigate?: (url: string) => void }) {
  const account = useAccount(), adapter = suppliedAdapter ?? account?.adapter ?? defaultAdapter;
  const reviewAccount = adapter.reviewAccount;
  const [session, setSession] = useState<SocialSession>(account?.session ?? { state: 'GUEST' });
  const [bundle, setBundle] = useState<PolicyBundle>(draftPolicies);
  const [signupMethods, setSignupMethods] = useState<ReadonlySet<AccountProvider> | undefined>();
  const [loginMethods, setLoginMethods] = useState<ReadonlySet<AccountProvider> | undefined>();
  const [linkedMethods,setLinkedMethods]=useState<ReadonlySet<LoginProvider>>();
  const [linkProvider,setLinkProvider]=useState<LoginProvider>();
  const [linkPassword,setLinkPassword]=useState('');
  const [view, setView] = useState<SheetView>(() => initialEntry === 'reset' ? 'reset' : initialEntry === 'email' && account?.session.state !== 'SIGNED_IN' ? 'email-login' : initialEntry === 'delete' && account?.session.state === 'SIGNED_IN' && !reviewAccount ? 'delete' : (initialView === 'manage' || initialEntry === 'logout' || initialEntry === 'delete') && account?.session.state !== 'SIGNED_IN' ? 'login' : initialView);
  const [intent, setIntent] = useState<AccountIntent>(initialView === 'signup' ? 'signup' : 'login');
  const [selected, setSelected] = useState<LoginProvider>('GOOGLE');
  const [choices, setChoices] = useState(emptySignupChoices);
  const initialCredentials = initialEmailLoginCredentials({ initialView, initialEntry, reviewAccount, memberEmail: account?.session.state === 'SIGNED_IN' ? account.session.user.email : undefined });
  const [email, setEmail] = useState(initialCredentials.email), [password, setPassword] = useState(initialCredentials.password), [confirmation, setConfirmation] = useState(''), [name, setName] = useState(''), [code, setCode] = useState('');
  const [socialNotice, setSocialNotice] = useState('');
  const [passwordResetVersion, setPasswordResetVersion] = useState(0);
  const [verificationEmail, setVerificationEmail] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [resetAvailable, setResetAvailable] = useState(true);
  const codeInput = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [busy, setBusy] = useState(adapter.configured), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null), version = useRef(0), locked = useRef(false);
  const connected = adapter.configured;
  const member = session.state === 'SIGNED_IN' ? session.user : null;
  const needsDeletePassword = adapter.selfHosted && member?.provider === 'EMAIL';
  const maskPasswords = () => setPasswordResetVersion(current => current + 1);
  const close = () => { maskPasswords(); onClose(); };
  const clearVerification = () => { setVerificationEmail(''); setCode(''); };
  useEffect(() => {
    if (!busy && ((view === 'signup-details' && verificationEmail) || view === 'verify' || (view === 'reset' && resetEmail))) codeInput.current?.focus();
  }, [view, verificationEmail, resetEmail, busy]);
  useEffect(() => { if (account?.adapter === adapter) { setSession(account.session); if (account.session.state === 'GUEST') setView(current => current === 'delete' || current === 'manage' ? 'login' : current); } }, [account?.session, adapter]);
  const updateSession = (next: SocialSession) => { setSession(next); if (account?.adapter === adapter) account.updateSession(next); };
  const signedIn = (user: SocialAccountUser) => { maskPasswords(); updateSession({ state: 'SIGNED_IN', user }); setPassword(''); setConfirmation(''); clearVerification(); onSignedIn?.(user); onClose(); };
  const load = async (signal: AbortSignal) => {
    const next = await adapter.session(signal);
    if (signal.aborted) return;
    updateSession(next);
    if (next.state === 'SIGNED_IN' && initialView !== 'manage' && !['logout', 'delete', 'reset'].includes(initialEntry ?? '')) { onSignedIn?.(next.user); onClose(); return; }
    const [policies, methods, login, recovery, linked] = await Promise.all([adapter.policies(signal), adapter.signupMethods?.(signal), adapter.loginMethods?.(signal), adapter.passwordResetAvailable?.(signal),next.state==='SIGNED_IN'&&next.user.provider==='EMAIL'?adapter.linkedMethods?.(signal):undefined]);
    if (signal.aborted) return;
    setBundle(policies);
    setSignupMethods(methods);
    setLoginMethods(login);
    setLinkedMethods(linked);
    setResetAvailable(recovery ?? true);
    if (next.state === 'PENDING_SIGNUP') {
      if (isLoginProvider(next.provider)) setSelected(next.provider);
      setIntent('signup'); setView('consent');
    }
  };
  useEffect(() => {
    const c = new AbortController(); pending.current = c; const v = ++version.current;
    if (!connected) { setBusy(false); return () => c.abort(); }
    void load(c.signal).catch(() => { if (!c.signal.aborted && v === version.current) setError('계정을 확인하지 못했어요. 다시 시도해 주세요.'); }).finally(() => { if (!c.signal.aborted && v === version.current) setBusy(false); });
    return () => { version.current++; c.abort(); pending.current?.abort(); };
  }, [adapter, connected]);
  const run = async (action: (signal: AbortSignal) => Promise<void>, socialProvider?: LoginProvider) => {
    if (locked.current || !connected) return;
    locked.current = true; setBusy(true); setError(''); setNotice('');
    const v = ++version.current; pending.current?.abort(); const c = new AbortController(); pending.current = c;
    try { await action(c.signal); }
    catch (e) {
      if (c.signal.aborted || v !== version.current) return;
      if (socialProvider) {
        if (e instanceof ServiceError && e.status === 401) updateSession({ state: 'GUEST' });
        setSocialNotice(e instanceof ServiceError && e.message === 'signup-method-unavailable' ? '아직 사용할 수 없는 인증 방식이에요. 이메일이나 다른 방식을 선택해 주세요.'
          : e instanceof ServiceError && e.status === 429 ? '요청이 많아요. 잠시 후 다시 시도해 주세요.' : providerName(socialProvider) + ' 인증을 시작하지 못했어요. 다시 시도하거나 다른 방식을 선택해 주세요.');
        return;
      }
      if (e instanceof ServiceError && e.message === 'signup-consent-required') {
        try { await load(c.signal); } catch { if (!c.signal.aborted) setError('가입 정보를 다시 확인해 주세요.'); }
      } else if (e instanceof ServiceError && e.status === 409 && view === 'delete') {
        setDeletePassword('');
        setError('다른 멤버가 있는 모임을 운영 중이에요. 모임 관리에서 모임장을 넘긴 뒤 다시 탈퇴해 주세요.');
      } else if (e instanceof ServiceError && e.status === 403 && view === 'delete') {
        setDeletePassword('');
        setError(needsDeletePassword ? '현재 비밀번호를 다시 확인해 주세요. 탈퇴는 진행되지 않았어요.'
          : '같은 소셜 계정으로 다시 로그인한 뒤 탈퇴해 주세요.');
      } else if (e instanceof ServiceError && e.message === 'email-delivery-not-enabled') setError('이 이메일로 인증번호를 보낼 수 없어요. 다른 방법을 선택해 주세요.');
      else if (e instanceof ServiceError && e.status === 401) {
        updateSession({ state: 'GUEST' });
        setError(member ? '로그인이 만료됐어요. 다시 로그인해 주세요. 작성하던 내용은 유지돼요.' : '이메일과 비밀번호를 다시 확인해 주세요.');
        if (member) setView('login');
      } else if (e instanceof ServiceError && e.status === 409 && view === 'email-login') { setView('verify'); setPassword(''); setNotice('이메일 인증을 완료한 뒤 이용할 수 있어요.'); }
      else if (e instanceof ServiceError && (e.status === 412 || (e.status === 409 && view === 'consent'))) { setBundle(draftPolicies); setChoices(emptySignupChoices()); clearVerification(); if (view === 'signup-details') setView('signup-terms'); setError('약관 버전이 바뀌었어요. 계정 다시 확인 후 새 약관에 동의해 주세요.'); }
      else if (e instanceof ServiceError && (e.status === 400 || e.status === 410) && (view === 'verify' || (view === 'signup-details' && verificationEmail) || (view === 'reset' && resetEmail))) setError('인증번호가 맞지 않거나 만료됐어요. 확인하거나 다시 받아주세요.');
      else setError(e instanceof ServiceError && e.status === 429 ? '요청이 많아요. 잠시 후 다시 시도해 주세요.' : '요청을 완료하지 못했어요. 입력은 유지했으니 다시 시도해 주세요.');
    } finally { if (v === version.current) { locked.current = false; setBusy(false); } }
  };
  const changeView = (next: SheetView) => {
    maskPasswords();
    setDeletePassword(''); setConfirmDelete(false);
    version.current++; pending.current?.abort(); locked.current = false; setBusy(false);
    const sameEmailSignup = ['signup-terms', 'signup-details'].includes(view) && ['signup-terms', 'signup-details'].includes(next);
    setView(next); if (next === 'signup' || next === 'login') setIntent(next);
    setError(''); setNotice(''); setSocialNotice('');
    if (!sameEmailSignup) { setPassword(next === 'email-login' ? reviewAccount?.password ?? '' : ''); setConfirmation(''); }
    if (next === 'email-login' && reviewAccount) setEmail(reviewAccount.email);
    clearVerification();
    setResetEmail('');
  };
  const begin = (p: LoginProvider, nextIntent: AccountIntent = intent) => {
    if (busy || locked.current) return;
    changeView('social'); setSelected(p); setIntent(nextIntent);
    if (reviewAccount || !connected) { setSocialNotice(providerName(p) + ' 인증 연결이 아직 준비되지 않았어요. 다른 방식을 선택할 수 있어요.'); return; }
    const android = androidKakaoAuth();
    if (android && p === 'KAKAO' && adapter.beginAndroidKakaoSignIn) {
      const prepare = adapter.beginAndroidKakaoSignIn;
      void run(async signal => {
        const url = await prepare(signal);
        signal.throwIfAborted();
        await android.open(url);
        if (!signal.aborted) setSocialNotice('브라우저에서 카카오 인증을 마치면 앱으로 돌아와요.');
      }, p);
      return;
    }
    if (android || isNativeShell()) {
      setSocialNotice('앱에서 ' + providerName(p) + ' 인증 연결을 준비 중이에요.');
      return;
    }
    void run(async signal => { const url = await adapter.beginSignIn(p, window.location.pathname + '#profile', signal, nextIntent); if (!signal.aborted) navigate(url); }, p);
  };
  const agree = (key: keyof SignupChoices, value: boolean) => { clearVerification(); setChoices(current => ({ ...current, [key]: value })); };
  const consentProvider = session.state === 'PENDING_SIGNUP' ? session.provider : undefined;
  const isSignupAvailable = (provider: AccountProvider) => connected && bundle.status === 'PUBLISHED' && (!signupMethods || signupMethods.has(provider));
  const signupReady = requiredSignupAccepted(choices) && (view === 'consent' ? Boolean(consentProvider && isSignupAvailable(consentProvider))
    : isSignupAvailable('EMAIL') && validEmail(email) && validSignupPassword(password) && password === confirmation && Boolean(name.trim()) && name.trim().length <= 40);
  const requestSignupCode = () => {
    if (!signupReady || verificationEmail) return;
    void run(async signal => { const result = await adapter.signUpEmail({ email, password, displayName: name }, bundle, choices, signal); if (!signal.aborted) { setEmail(result.email); setVerificationEmail(result.email); setCode(''); setNotice(result.email + '로 인증번호를 보냈어요. 아래에서 인증을 완료해 주세요.'); } });
  };
  const requestResetCode = (address: string) => void run(async signal => {
    await adapter.resetPassword(address, signal);
    if (signal.aborted) return;
    if (adapter.completePasswordReset) {
      setResetEmail(address.trim());
      setCode('');
      setNotice('가입한 이메일이면 인증번호를 보내요. 받은편지함과 스팸함을 확인해 주세요.');
    } else setNotice('사용 가능한 계정이면 재설정 안내가 발송돼요. 이메일을 확인해 주세요.');
  });
  const resetReady = connected && resetAvailable && /^\d{6}$/.test(code) && validSignupPassword(password) && password === confirmation;
  const submitEmail = (event: FormEvent) => {
    event.preventDefault();
    if (view === 'email-login' && validEmail(email) && password) void run(async signal => { const user = await adapter.signInEmail(email, password, signal); if (!signal.aborted) signedIn(user); });
    else if (view === 'signup-details' && verificationEmail && signupReady && /^\d{6}$/.test(code)) void run(async signal => { const user = await adapter.verifyEmail(verificationEmail, code, signal); if (!signal.aborted) signedIn(user); });
    else if (view === 'verify' && /^\d{6}$/.test(code)) void run(async signal => { const user = await adapter.verifyEmail(email, code, signal); if (!signal.aborted) signedIn(user); });
    else if (view === 'reset' && resetAvailable && validEmail(email)) {
      const complete = adapter.completePasswordReset;
      if (!resetEmail || !complete) requestResetCode(email);
      else if (resetReady) void run(async signal => {
        await complete(resetEmail, code, password, signal);
        if (signal.aborted) return;
        maskPasswords();
        setPassword(''); setConfirmation(''); setCode(''); setResetEmail('');
        setView('email-login');
        setNotice('비밀번호를 변경했어요. 새 비밀번호로 로그인해 주세요.');
      });
    }
  };
  const title = view === 'delete' ? '회원 탈퇴' : view === 'reset' ? '비밀번호 찾기' : member ? '내 계정' : view === 'signup' ? '회원가입' : view === 'signup-terms' ? '이메일 회원가입 · 약관 동의' : view === 'signup-details' ? '회원가입 · 정보 입력' : view === 'consent' ? '가입 약관 확인' : view === 'social' ? providerName(selected) + (intent === 'signup' ? ' 회원가입' : ' 로그인') : view === 'email-login' ? '이메일 로그인' : view === 'verify' ? '이메일 인증' : '로그인';
  const reviewLink = reportLoginHref && !reviewAccount &&
    <a className="ui-button ui-button--secondary ui-button--regular account-review-link" href={reportLoginHref}>검수 계정으로 체험하기</a>;
  const passwordBoundary = `${view}:${intent}:${selected}:${session.state}:${member?.id ?? ''}:${account?.session.state === 'SIGNED_IN' ? account.session.user.id : account?.session.state ?? ''}:${passwordResetVersion}`;
  return <BottomSheet title={title} onClose={close}><div className="account-form">
    {reason && !member && <p className="account-notice">{reason} 로그인 후 돌아와서 직접 완료해 주세요.</p>}
    {authFeedback && (view === 'login' || view === 'signup') && <p className="account-notice" role="status">{authFeedback}</p>}
    {!connected && <p className="account-notice" role="status">인증 연결 전이에요. 화면을 확인할 수 있지만 실제 가입·이메일 발송·로그인은 아직 사용할 수 없어요.</p>}
    {reviewAccount && view === 'email-login' && <div className="account-review-notice"><div className="account-review-heading"><strong>화면 확인용 계정</strong><Button variant="ghost" size="compact" disabled={busy} onClick={() => { maskPasswords(); setEmail(reviewAccount.email); setPassword(reviewAccount.password); setError(''); }}>검수 계정 채우기</Button></div><p>실제 서비스 회원과 별도의 검수용 로그인이에요. 입력된 계정으로 화면을 확인할 수 있어요.</p></div>}
    {notice && <p className="account-notice" role="status">{notice}</p>}
    {busy && !member && <p role="status">계정을 확인하고 있어요.</p>}
    {member && view !== 'delete' && view !== 'reset' ? <>
      <div className="account-identity"><UserRound size={24} aria-hidden="true" /><div><strong>{member.displayName}</strong><p>{providerName(member.provider)} 계정 · {member.email ?? '이메일 미제공'}</p></div></div>
      {member.provider==='EMAIL'&&adapter.beginLink&&linkedMethods&&!reviewAccount&&<section className="account-welcome"><strong>소셜 계정 연결</strong>{linkedMethods.size>0?<p>{[...linkedMethods].map(providerName).join(', ')} 계정 연결 완료. 다음 로그인부터 함께 사용할 수 있어요.</p>:<><p>현재 이메일 계정에 소셜 계정 하나를 연결할 수 있어요.</p>{!linkProvider?<div className="account-method-buttons">{(['KAKAO','GOOGLE','NAVER'] as const).filter(provider=>loginMethods?.has(provider)).map(provider=><Button variant="secondary" disabled={busy} key={provider} onClick={()=>{setLinkPassword('');setLinkProvider(provider);}}>{providerName(provider)} 연결</Button>)}</div>:<><p>{providerName(linkProvider)} 연결을 위해 현재 계정의 비밀번호를 확인해요.</p><PasswordField label="현재 비밀번호" autoComplete="current-password" value={linkPassword} maxLength={128} onChange={event=>setLinkPassword(event.target.value)} disabled={busy}/><Button disabled={!linkPassword} loading={busy} onClick={()=>{const provider=linkProvider, secret=linkPassword;void run(async signal=>{try{const url=await adapter.beginLink!(provider,secret,window.location.pathname+'#profile',signal);if(!signal.aborted)navigate(url);}finally{setLinkPassword('');}});}}>인증 연결하기</Button><Button variant="ghost" disabled={busy} onClick={()=>{setLinkProvider(undefined);setLinkPassword('');}}>다른 연결 방식 선택</Button></>}</>}</section>}
      <Button onClick={close}>하던 작업으로 돌아가기</Button>
      <Button variant="secondary" loading={busy} onClick={() => void run(async signal => { await adapter.signOut(signal); if (!signal.aborted) { updateSession({ state: 'GUEST' }); changeView('login'); setNotice('로그아웃했어요. 이 기기의 여행은 유지돼요.'); } })}><LogOut size={16} />로그아웃</Button>
      {!reviewAccount && <Button variant="ghost" size="compact" disabled={busy} onClick={() => { setConfirmDelete(false); setView('delete'); }}><Trash2 size={16} />회원 탈퇴</Button>}
    </> : view === 'delete' ? <>
      <Button variant="ghost" size="compact" disabled={busy} onClick={() => changeView('manage')}><ArrowLeft size={16} />내 계정</Button>
      {adapter.selfHosted ? <>
        <p>탈퇴하면 모든 기기에서 로그아웃되고 계정, 내가 작성한 글·댓글·대화와 첨부 사진, 이 브라우저의 내 모임·정산 기록이 삭제돼요. 되돌릴 수 없어요.</p>
        <p>혼자 운영하는 모임은 함께 삭제돼요. 다른 멤버가 있는 모임은 먼저 모임장을 넘겨 주세요. 함께 쓰는 일정은 남아요.</p>
        {needsDeletePassword ? <PasswordField label="현재 비밀번호" autoComplete="current-password" value={deletePassword} maxLength={128} onChange={e => { setDeletePassword(e.target.value); setError(''); }} disabled={busy} required />
          : <p>소셜 계정은 로그인한 뒤 5분 안에 탈퇴를 확인할 수 있어요.</p>}
      </> : <p>계정과 서버의 회원 자료를 삭제해요. 이 기기의 기록과 다른 사람이 작성한 자료는 별도로 처리해요.</p>}
      <label className="account-check"><input type="checkbox" checked={confirmDelete} onChange={e => setConfirmDelete(e.target.checked)} disabled={busy} /><span>삭제 내용을 확인했고 탈퇴할게요.</span></label>
      <Button variant="danger" disabled={!confirmDelete || (needsDeletePassword && !deletePassword)} loading={busy} onClick={() => void run(async signal => { await adapter.removeAccount(signal, deletePassword, member?.id); if (!signal.aborted) { updateSession({ state: 'GUEST' }); changeView('login'); setChoices(emptySignupChoices()); setNotice('탈퇴가 완료됐어요.'); onDeleted?.(); } })}>탈퇴하기</Button>
    </> : <>
      {view === 'signup-details' ? <Button variant="ghost" size="compact" disabled={busy} onClick={() => changeView('signup-terms')}><ArrowLeft size={16} />약관 다시 확인</Button> : view === 'consent' ? <Button variant="ghost" size="compact" disabled={busy} onClick={() => void run(async signal => { await adapter.signOut(signal); if (!signal.aborted) { updateSession({ state: 'GUEST' }); changeView('signup'); setChoices(emptySignupChoices()); if (account?.adapter === adapter) account.openAccount('signup'); } })}><ArrowLeft size={16} />다른 가입 방식 선택</Button> : !['login', 'signup'].includes(view) && <Button variant="ghost" size="compact" onClick={() => changeView(view === 'reset' || view === 'verify' ? 'email-login' : intent)}><ArrowLeft size={16} />{view === 'reset' || view === 'verify' ? '이메일 로그인으로' : '다른 방식 선택'}</Button>}
      {(view === 'signup-terms' || view === 'signup-details') && <ol className="account-signup-steps" aria-label="회원가입 단계"><li aria-current={view === 'signup-terms' ? 'step' : undefined}>1. 약관 동의</li><li aria-current={view === 'signup-details' ? 'step' : undefined}>2. 정보 · 이메일 인증</li></ol>}
      {(view === 'login' || view === 'signup') && <>
        <div className="account-welcome"><strong>{view === 'signup' ? '어떤 방식으로 가입할까요?' : '어떤 계정으로 로그인할까요?'}</strong><p>{view === 'signup' ? '원하는 가입 방식을 선택해 주세요.' : '가입할 때 사용한 방식을 선택해 주세요.'}</p></div>
        <div className="account-method-buttons" aria-label={view === 'signup' ? '회원가입 방식' : '로그인 방식'}>{ACCOUNT_METHODS.filter(provider => provider === 'EMAIL' || !adapter.selfHosted || Boolean(loginMethods?.has(provider))).map(provider => <Button key={provider} variant="secondary" className={'account-method account-method-' + provider.toLowerCase()} disabled={busy} onClick={() => provider === 'EMAIL' ? changeView(view === 'signup' ? 'signup-terms' : 'email-login') : begin(provider, view)}>{provider === 'EMAIL' ? <Mail size={20} aria-hidden="true" /> : <span className="account-method-symbol" aria-hidden="true">{provider === 'KAKAO' ? 'K' : provider === 'NAVER' ? 'N' : provider === 'GOOGLE' ? 'G' : 'A'}</span>}<span>{providerName(provider)}로 {view === 'signup' ? '회원가입' : '로그인'}</span><ChevronRight size={18} aria-hidden="true" /></Button>)}</div>
        <div className="account-method-switch"><span>{view === 'signup' ? '이미 계정이 있나요?' : '아직 계정이 없나요?'}</span><Button variant="ghost" size="compact" disabled={busy} onClick={() => changeView(view === 'signup' ? 'login' : 'signup')}>{view === 'signup' ? '로그인' : '회원가입'}</Button></div>
        {view === 'login' && reviewLink}
        <div className="account-policy-links"><PolicyLink id="terms" bundle={bundle} label="이용약관" /><PolicyLink id="privacy" bundle={bundle} label="개인정보 처리방침" /></div>
        <Button variant="ghost" size="compact" onClick={close}>둘러보기 계속</Button>
      </>}
      {view === 'social' && <>
        <div className="signup-provider-summary"><ShieldCheck size={24} aria-hidden="true" /><div><strong>{providerName(selected)}로 {intent === 'signup' ? '회원가입' : '로그인'}</strong><p>인증 후 기존 계정은 로그인하고, 처음 가입하는 경우에만 가입 동의를 확인해요.</p></div></div>
        {socialNotice && <p className="account-social-notice" role="status">{socialNotice}</p>}
        {connected && !reviewAccount && (!isNativeShell() && !androidKakaoAuth() || selected === 'KAKAO' && adapter.beginAndroidKakaoSignIn && androidKakaoAuth()) && <Button loading={busy} onClick={() => begin(selected)}>{providerName(selected)} 인증 다시 시도</Button>}
        <Button variant="secondary" disabled={busy} onClick={() => changeView(intent === 'signup' ? 'signup-terms' : 'email-login')}>이메일로 {intent === 'signup' ? '회원가입' : '로그인'}</Button>
      </>}
      {view === 'email-login' && <>
        <div className="account-welcome"><strong>이메일 계정으로 로그인</strong><p>{reviewAccount ? '미리 입력된 이메일로 바로 로그인할 수 있어요.' : '가입한 이메일과 비밀번호를 입력해 주세요.'}</p></div>
        <form className="account-email-form" onSubmit={submitEmail}>
          <Field label="이메일"><input type="email" autoComplete="username" value={email} maxLength={254} onChange={e => setEmail(e.target.value)} disabled={busy} required /></Field>
          <PasswordField key={`login:${passwordBoundary}`} label="비밀번호" autoComplete="current-password" value={password} maxLength={128} onChange={e => setPassword(e.target.value)} disabled={busy} required />
          <Button type="submit" disabled={!connected || !validEmail(email) || !password} loading={busy}>이메일로 로그인</Button>
        </form>
        <div className="account-inline-actions"><Button variant="ghost" size="compact" disabled={busy} onClick={() => { setIntent('signup'); changeView('signup-terms'); }}>이메일 회원가입</Button>{!reviewAccount && <Button variant="ghost" size="compact" disabled={busy} onClick={() => changeView('reset')}>비밀번호 찾기</Button>}</div>
        {reviewLink}
        <div className="account-policy-links"><PolicyLink id="terms" bundle={bundle} label="이용약관" /><PolicyLink id="privacy" bundle={bundle} label="개인정보 처리방침" /></div>
        <Button variant="ghost" size="compact" disabled={busy} onClick={close}>둘러보기 계속</Button>
      </>}
      {(view === 'signup-terms' || view === 'consent') && <>
        {view === 'consent' && consentProvider && <div className="signup-provider-summary"><ShieldCheck size={20} aria-hidden="true" /><div><strong>{providerName(consentProvider)}로 가입</strong><p>처음 가입할 때만 필수 약관을 확인해요.</p></div></div>}
        {bundle.status === 'DRAFT' && <p className="account-notice">약관 검수 초안이에요. 운영자 정보와 정식 약관이 준비되면 가입할 수 있어요. 지금 체크는 실제 동의로 저장되지 않아요.</p>}
        {adapter.selfHosted && bundle.status === 'PUBLISHED' && !isSignupAvailable('EMAIL') && <p className="account-notice" role="status">인증 메일 발송이 준비되면 이메일로 가입할 수 있어요.</p>}
        <div className="account-email-form">
          <Button variant="secondary" disabled={busy} onClick={() => { clearVerification(); setChoices({ terms: true, collection: true, age: true, marketing: false }); }}>필수 항목만 동의</Button>
          <div className="signup-consent-list">
            <ConsentRow name="age" label={'[필수] 만 ' + bundle.minimumAge + '세 이상이에요'} checked={choices.age} onChange={v => agree('age', v)} bundle={bundle} disabled={busy} />
            <ConsentRow name="terms" label="[필수] 서비스 이용약관 동의" checked={choices.terms} onChange={v => agree('terms', v)} policy="terms" bundle={bundle} disabled={busy} />
            <ConsentRow name="collection" label="[필수] 개인정보 수집·이용 동의" checked={choices.collection} onChange={v => agree('collection', v)} policy="collection" bundle={bundle} disabled={busy} />
            <ConsentRow name="marketing" label="[선택] 이메일로 혜택·소식 받기" checked={choices.marketing} onChange={v => agree('marketing', v)} policy="marketing" bundle={bundle} disabled={busy} />
          </div>
          <div className="signup-policy-notice"><p>보관·삭제와 외부 연결 범위도 확인해 주세요.</p><PolicyLink id="privacy" bundle={bundle} /></div>
          <section className="privacy-summary"><MapPin size={20} aria-hidden="true" /><div><h3>위치는 필요할 때 선택</h3><p>내 위치 주변 찾기를 사용할 때 별도로 동의해요. 위치·소식 수신에 동의하지 않아도 가입할 수 있어요.</p><PolicyLink id="location" bundle={bundle} label="위치 이용 안내" /></div></section>
          <div className="account-submit">{view === 'signup-terms' ? <Button disabled={!isSignupAvailable('EMAIL') || !requiredSignupAccepted(choices) || busy} onClick={() => { setView('signup-details'); setError(''); setNotice(''); }}>동의하고 다음</Button> : <Button disabled={!signupReady} loading={busy} onClick={() => void run(async signal => { const user = await adapter.completeSignup(bundle, choices, signal, consentProvider); if (!signal.aborted) signedIn(user); })}>동의하고 가입하기</Button>}</div>
        </div>
      </>}
      {view === 'signup-details' && <>
        <p className="signup-short-note">휴대폰 번호 없이 이메일로 인증해요. 입력부터 인증까지 이 화면에서 완료할 수 있어요.</p>
        <form className="account-email-form" onSubmit={submitEmail}>
          <Field label="활동 이름"><input autoComplete="nickname" value={name} maxLength={40} onChange={e => setName(e.target.value)} disabled={busy || Boolean(verificationEmail)} required placeholder="여행기에서 사용할 이름" /></Field>
          <Field label="이메일"><input type="email" autoComplete="email" value={email} maxLength={254} onChange={e => setEmail(e.target.value)} disabled={busy || Boolean(verificationEmail)} required /></Field>
          <PasswordField key={`signup:${passwordBoundary}`} label="비밀번호" hint="10~128자. 다른 서비스에서 쓰는 비밀번호는 피해주세요." autoComplete="new-password" value={password} minLength={10} maxLength={128} onChange={e => setPassword(e.target.value)} disabled={busy || Boolean(verificationEmail)} required />
          <PasswordField key={`confirmation:${passwordBoundary}`} label="비밀번호 확인" autoComplete="new-password" value={confirmation} maxLength={128} onChange={e => setConfirmation(e.target.value)} disabled={busy || Boolean(verificationEmail)} required aria-invalid={Boolean(confirmation && password !== confirmation)} />
          {confirmation && password !== confirmation && <p className="ui-error">비밀번호가 서로 달라요.</p>}
          <section className="account-email-verification" aria-labelledby="signup-verification-title">
            <div className="account-verification-heading"><h3 id="signup-verification-title">이메일 인증</h3><Button variant="secondary" size="compact" disabled={busy || (!verificationEmail && !signupReady)} onClick={() => verificationEmail ? void run(async signal => { await adapter.resendVerification(verificationEmail, signal); if (!signal.aborted) { setCode(''); setNotice('이메일로 인증번호를 다시 보냈어요. 최신 번호를 확인하세요.'); codeInput.current?.focus(); } }) : requestSignupCode()}>{verificationEmail ? '인증번호 다시 받기' : '인증번호 받기'}</Button></div>
            {verificationEmail ? <p><strong>{verificationEmail}</strong>로 보낸 번호를 입력해 주세요.</p> : <p>위 정보를 입력한 뒤 인증번호를 받아주세요.</p>}
            <Field label="이메일 인증번호"><input ref={codeInput} inputMode="numeric" autoComplete="one-time-code" value={code} pattern="[0-9]{6}" maxLength={6} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} disabled={busy || !verificationEmail} required placeholder="메일로 받은 6자리 번호" /></Field>
            {verificationEmail && <Button variant="ghost" size="compact" disabled={busy} onClick={() => { clearVerification(); setError(''); setNotice('가입 정보를 바꾸고 인증번호를 다시 받아주세요.'); }}>이메일 · 가입 정보 수정</Button>}
          </section>
          <div className="account-submit"><Button type="submit" disabled={!verificationEmail || !signupReady || !/^\d{6}$/.test(code)} loading={busy}>인증하고 가입하기</Button></div>
        </form>
      </>}
      {view === 'verify' && <form className="account-email-form" onSubmit={submitEmail}>
        <p><strong>{email}</strong>로 받은 6자리 인증번호를 입력하세요.</p>
        <Field label="이메일 인증번호"><input ref={codeInput} inputMode="numeric" autoComplete="one-time-code" value={code} pattern="[0-9]{6}" maxLength={6} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} disabled={busy} required /></Field>
        <Button type="submit" disabled={!connected || !validEmail(email) || !/^\d{6}$/.test(code)} loading={busy}>인증하고 시작하기</Button>
        <Button variant="secondary" disabled={!connected || busy} onClick={() => void run(async signal => { await adapter.resendVerification(email, signal); if (!signal.aborted) { setCode(''); setNotice('인증번호를 다시 보냈어요. 최신 번호를 확인하세요.'); codeInput.current?.focus(); } })}>인증번호 다시 받기</Button>
        <Button variant="ghost" size="compact" disabled={busy} onClick={() => { setIntent('signup'); changeView('signup-terms'); }}>이메일 변경 · 가입 정보 다시 입력</Button>
      </form>}
      {view === 'reset' && <form className="account-email-form" onSubmit={submitEmail}>
        {!resetAvailable ? <p className="account-notice" role="status">인증 메일 연결이 준비되면 비밀번호를 재설정할 수 있어요.</p> : <p>{adapter.completePasswordReset ? '가입한 이메일로 인증번호를 받아 새 비밀번호를 정하세요.' : '가입한 이메일로 비밀번호 재설정 안내를 받아요.'}</p>}
        <Field label="이메일"><input type="email" autoComplete="email" value={email} maxLength={254} onChange={e => setEmail(e.target.value)} disabled={busy || Boolean(resetEmail)} required /></Field>
        {resetEmail && adapter.completePasswordReset ? <>
          <Field label="이메일 인증번호"><input ref={codeInput} inputMode="numeric" autoComplete="one-time-code" value={code} pattern="[0-9]{6}" maxLength={6} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} disabled={busy} required placeholder="메일로 받은 6자리 번호" /></Field>
          <PasswordField key={`reset:${passwordBoundary}`} label="새 비밀번호" hint="10~128자를 입력해 주세요." autoComplete="new-password" value={password} minLength={10} maxLength={128} onChange={e => setPassword(e.target.value)} disabled={busy} required />
          <PasswordField key={`reset-confirm:${passwordBoundary}`} label="새 비밀번호 확인" autoComplete="new-password" value={confirmation} maxLength={128} onChange={e => setConfirmation(e.target.value)} disabled={busy} required aria-invalid={Boolean(confirmation && password !== confirmation)} />
          {confirmation && password !== confirmation && <p className="ui-error">비밀번호가 서로 달라요.</p>}
          <Button type="submit" disabled={!resetReady} loading={busy}>인증하고 비밀번호 변경</Button>
          <div className="account-inline-actions">
            <Button variant="ghost" size="compact" disabled={busy || !resetAvailable} onClick={() => requestResetCode(resetEmail)}>인증번호 다시 받기</Button>
            <Button variant="ghost" size="compact" disabled={busy} onClick={() => changeView('reset')}>이메일 다시 입력</Button>
          </div>
        </> : <Button type="submit" disabled={!connected || !resetAvailable || !validEmail(email)} loading={busy}>{adapter.completePasswordReset ? '인증번호 받기' : '재설정 안내 받기'}</Button>}
      </form>}
    </>}
    {error && <div className="account-error"><p className="ui-error" role="alert">{error}</p>{connected && <Button variant="secondary" size="compact" disabled={busy} onClick={() => void run(load)}>계정 다시 확인</Button>}</div>}
  </div></BottomSheet>;
}
