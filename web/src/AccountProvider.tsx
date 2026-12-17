import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccountContext, type AccountView, type AccountEntry, type AccountContinuation } from './accountContext';
import { AccountSheet } from './AccountSheet';
import { type SocialAccountAdapter, type SocialSession } from './socialAccountService';
import { ACCOUNT_EXPIRED_EVENT } from './serviceRequest';
import { errorKindForFailure, type ErrorKind } from './errorStates';
import { defaultAccountAdapter as defaultAdapter } from './defaultAccountAdapter';
import { reportLoginMode } from './reportSample';
import { ANDROID_AUTH_READY, ANDROID_AUTH_RESULT, androidKakaoAuth, readAndroidAuthResult } from './androidKakaoAuth';

export function AccountProvider({ children, adapter = defaultAdapter }: { children: ReactNode; adapter?: SocialAccountAdapter }) {
  const startReviewLogin = reportLoginMode && Boolean(adapter.reviewAccount);
  const [session, setSession] = useState<SocialSession>({ state: 'GUEST' });
  const [status, setStatus] = useState<'CHECKING' | 'READY' | 'ERROR'>(adapter.configured ? 'CHECKING' : 'READY');
  const [sheet, setSheet] = useState<{ view: AccountView; reason?: string; entry?: AccountEntry; instance: number; continuation?: AccountContinuation; authFeedback?: string } | null>(
    () => startReviewLogin ? { view: 'login', entry: 'email', instance: 1 } : null);
  const sheetInstance = useRef(startReviewLogin ? 1 : 0);
  const completedSheet = useRef(0);
  const [generation, setGeneration] = useState(0);
  const [failureKind, setFailureKind] = useState<ErrorKind | null>(null);
  const request = useRef<AbortController | null>(null);
  const updateSession = useCallback((next: SocialSession) => { request.current?.abort(); setSession(next); setStatus('READY'); setFailureKind(null); }, []);
  useEffect(() => adapter.subscribeSession?.(() => setGeneration(current => current + 1)), [adapter]);
  useEffect(() => {
    const finish = adapter.finishAndroidKakaoSignIn;
    if (!finish) return;
    let listening = true;
    let exchange: AbortController | undefined;
    const showFeedback = (authFeedback: string) => {
      setSheet({ view: 'login', instance: ++sheetInstance.current, authFeedback });
    };
    const receive = () => {
      if (!listening || exchange) return;
      const result = readAndroidAuthResult(androidKakaoAuth()?.takeResult?.());
      if (!result) return;
      if ('error' in result) {
        showFeedback(result.error === 'cancelled' ? '카카오 인증을 취소했어요.' : '카카오 인증을 완료하지 못했어요. 다시 시도해 주세요.');
        return;
      }
      const controller = new AbortController();
      exchange = controller;
      request.current?.abort();
      setStatus('CHECKING');
      void finish(result.code, controller.signal).then(next => {
        if (controller.signal.aborted) return;
        updateSession(next);
        if (next.state === 'PENDING_SIGNUP') {
          const instance = ++sheetInstance.current;
          setSheet(current => ({ ...current, view: 'signup', entry: undefined, authFeedback: undefined, instance }));
        } else if (next.state === 'SIGNED_IN') {
          setSheet(current => current?.continuation ? current : null);
        }
      }).catch(() => {
        if (controller.signal.aborted) return;
        setStatus('READY');
        showFeedback('카카오 로그인 정보를 확인하지 못했어요. 카카오로 로그인을 다시 눌러주세요.');
      }).finally(() => { if (exchange === controller) exchange = undefined; });
    };
    window.addEventListener(ANDROID_AUTH_READY, receive);
    window.addEventListener(ANDROID_AUTH_RESULT, receive);
    queueMicrotask(receive);
    return () => {
      listening = false;
      exchange?.abort();
      window.removeEventListener(ANDROID_AUTH_READY, receive);
      window.removeEventListener(ANDROID_AUTH_RESULT, receive);
    };
  }, [adapter, updateSession]);
  useEffect(() => { const expired = () => { if (adapter.reviewAccount) void adapter.signOut(new AbortController().signal).catch(() => {}); updateSession({ state: 'GUEST' }); }; window.addEventListener(ACCOUNT_EXPIRED_EVENT, expired); return () => window.removeEventListener(ACCOUNT_EXPIRED_EVENT, expired); }, [updateSession, adapter]);
  useEffect(() => {
    const controller = new AbortController(); request.current?.abort(); request.current = controller;
    if (!adapter.configured) { setSession({ state: 'GUEST' }); setStatus('READY'); setFailureKind(null); return () => controller.abort(); }
    setStatus('CHECKING'); setFailureKind(null);
    void adapter.session(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setSession(next);
      setStatus('READY');
      if (next.state === 'PENDING_SIGNUP') setSheet(current => current ?? { view: 'signup', instance: ++sheetInstance.current });
      else if (next.state === 'SIGNED_IN') setSheet(current => current?.view === 'manage' || current?.continuation ? current : null);
      else if (next.authError) setSheet({ view: 'login', instance: ++sheetInstance.current,
        authFeedback: next.authError === 'OAUTH_SIGNUP_UNAVAILABLE'
          ? '아직 이 계정으로 회원가입할 수 없어요. 약관이 게시된 뒤 다시 시도해 주세요.'
          : '로그인 정보를 확인하지 못했어요. 다시 시도해 주세요.' });
    }).catch(error => { if (!controller.signal.aborted) { setSession({ state: 'GUEST' }); setFailureKind(errorKindForFailure(error)); setStatus('ERROR'); } });
    return () => controller.abort();
  }, [adapter, generation]);
  useEffect(() => {
    if (!adapter.configured) return;
    let lastCheck = Date.now();
    const recheck = () => { if (document.visibilityState !== 'hidden' && Date.now() - lastCheck > 30000) { lastCheck = Date.now(); setGeneration(g => g + 1); } };
    window.addEventListener('focus', recheck); document.addEventListener('visibilitychange', recheck);
    return () => { window.removeEventListener('focus', recheck); document.removeEventListener('visibilitychange', recheck); };
  }, [adapter]);
  const openAccount = (view: AccountView = session.state === 'SIGNED_IN' ? 'manage' : 'login', reason?: string, entry?: AccountEntry, continuation?: AccountContinuation) =>
    setSheet({ view, reason, entry, continuation, instance: ++sheetInstance.current });
  const sessionIdentity = session.state === 'SIGNED_IN' ? 'member:' + session.user.id : session.state === 'PENDING_SIGNUP' ? 'signup:' + session.provider : 'guest';
  return <AccountContext.Provider value={{ adapter, session, status, failureKind, updateSession, refresh: () => setGeneration(g => g + 1), openAccount, requireMember: reason => {
    if (status === 'READY' && session.state === 'SIGNED_IN') return true;
    openAccount('login', reason); return false;
  } }}>{children}{sheet && <AccountSheet key={sheet.instance + ':' + sessionIdentity} adapter={adapter} initialView={sheet.view} initialEntry={sheet.entry} reason={sheet.reason} authFeedback={sheet.authFeedback}
    onDeleted={() => setSheet({ view: 'login', instance: ++sheetInstance.current, authFeedback: '탈퇴가 완료됐어요.' })}
    onSignedIn={user => {
      if (sheetInstance.current !== sheet.instance || completedSheet.current === sheet.instance) return;
      completedSheet.current = sheet.instance;
      sheet.continuation?.onSignedIn(user);
    }}
    onClose={() => {
      if (sheetInstance.current !== sheet.instance) return;
      setSheet(null);
      if (completedSheet.current !== sheet.instance) {
        completedSheet.current = sheet.instance;
        sheet.continuation?.onCancel?.();
      }
    }}/>}</AccountContext.Provider>;
}
