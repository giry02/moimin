import { createSocialAccountAdapter, isLoginProvider, validEmail, validSignupPassword, validateAuthorizeUrl, validateReturnTo, type AccountProvider, type SocialAccountAdapter } from './socialAccountService.ts';
import { isRecord, requestJson, ServiceError } from './serviceRequest.ts';

const accountPath = '/api/account';
const changedKey = 'moimin.local-session.changed';

/** Erase this account's browser records only after the server commits deletion. */
export function clearLocalAccountData(storage: Storage, userId: string): void {
  if (!userId) return;
  const owner = encodeURIComponent(userId);
  const keys = [
    'spotlog.groups.places.v1:', 'spotlog.groups.alerts.read.v1:', 'spotlog.groups.browser-notifications.v1:',
    'spotlog.discovery-picks.v1:account:', 'spotlog.discovery-regions.v1:', 'spotlog.groups.recent.v1:',
    'spotlog.together.local.v1:',
  ];
  const publicKey = 'spotlog.visit-guides.public.v1';
  try {
    const state = JSON.parse(storage.getItem('spotlog.together.local.v1:' + owner) || '{}');
    const guides = JSON.parse(storage.getItem(publicKey) || '{}');
    let changed = false;
    for (const guide of state.visitGuides ?? []) {
      const token = guide.publication?.token;
      if (/^[a-f0-9]{64}$/.test(token) && Object.hasOwn(guides, token)) { delete guides[token]; changed = true; }
    }
    if (changed) storage.setItem(publicKey, JSON.stringify(guides));
  } catch { /* An invalid shared cache must not prevent the account-specific purge. */ }
  for (const prefix of keys) storage.removeItem(prefix + owner);
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key?.startsWith('spotlog.settlement.v1:' + owner + ':')) storage.removeItem(key);
  }
}

function notifyOtherTabs() {
  try { window.localStorage.setItem(changedKey, crypto.randomUUID()); } catch { /* Focus will also recheck. */ }
}

export function createLocalAccountAdapter(options: { clearNotificationSubscription?(): Promise<void> } = {}): SocialAccountAdapter {
  const adapter = createSocialAccountAdapter(accountPath);
  let sessionCheck: ReturnType<SocialAccountAdapter['session']> | undefined;
  return {
    ...adapter, selfHosted: true,
    async session(signal) {
      signal.throwIfAborted();
      // A remounted account view must not cancel the browser's OAuth cookie exchange.
      sessionCheck ??= adapter.session(new AbortController().signal).finally(() => { sessionCheck = undefined; });
      const session = await sessionCheck;
      signal.throwIfAborted();
      return session;
    },
    subscribeSession(listener) {
      const onStorage = (event: StorageEvent) => { if (event.key === changedKey) listener(); };
      window.addEventListener('storage', onStorage);
      window.addEventListener('moimin-session-changed', listener);
      return () => {
        window.removeEventListener('storage', onStorage);
        window.removeEventListener('moimin-session-changed', listener);
      };
    },
    async loginMethods(signal) {
      const methods = await requestJson(accountPath + '/social/methods', { signal });
      return new Set<AccountProvider>(['EMAIL', ...(Array.isArray(methods) ? methods.filter(isLoginProvider) : [])]);
    },
    async linkedMethods(signal) {
      const result = await requestJson(accountPath + '/oauth/linked-methods', { signal, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' }, body: '{}' });
      return new Set(isRecord(result) && Array.isArray(result.methods) ? result.methods.filter(isLoginProvider) : []);
    },
    async beginLink(provider, password, returnTo, signal) {
      if (!isLoginProvider(provider) || provider === 'APPLE' || !password || password.length > 128) throw new ServiceError(400, 'invalid-link-input');
      const result = await requestJson(`${accountPath}/oauth/${provider.toLowerCase()}/start`, { signal, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' }, body: JSON.stringify({ intent: 'link', password, returnTo: validateReturnTo(returnTo) }) });
      if (!isRecord(result)) throw new ServiceError(502, 'invalid-start');
      return validateAuthorizeUrl(result.authorizeUrl, provider);
    },
    async signupMethods(signal) {
      const methods = await requestJson(accountPath + '/signup-methods', { signal });
      return new Set<AccountProvider>(Array.isArray(methods) ? methods.filter((method): method is AccountProvider => method === 'EMAIL' || isLoginProvider(method)) : []);
    },
    async completeSignup(bundle, choices, signal, provider) {
      const user = await adapter.completeSignup(bundle, choices, signal, provider);
      notifyOtherTabs();
      return user;
    },
    async signInEmail(email, password, signal) {
      const user = await adapter.signInEmail(email, password, signal);
      notifyOtherTabs();
      return user;
    },
    async verifyEmail(email, code, signal) {
      const user = await adapter.verifyEmail(email, code, signal);
      notifyOtherTabs();
      return user;
    },
    async passwordResetAvailable(signal) {
      const result = await requestJson(accountPath + '/email/password-reset/status', { signal });
      return isRecord(result) && result.available === true;
    },
    async completePasswordReset(email, code, password, signal) {
      if (!validEmail(email) || !/^\d{6}$/.test(code) || !validSignupPassword(password)) throw new ServiceError(400, 'invalid-reset-input');
      await requestJson(accountPath + '/email/password-reset/confirm', { signal, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' },
        body: JSON.stringify({ email: email.trim(), code, password }) });
      notifyOtherTabs();
      window.dispatchEvent(new Event('moimin-session-changed'));
    },
    async signOut(signal) {
      await options.clearNotificationSubscription?.();
      signal.throwIfAborted();
      await adapter.signOut(signal);
      notifyOtherTabs();
    },
    async removeAccount(signal, password, expectedUserId) {
      if (!expectedUserId) throw new ServiceError(400, 'reauthentication-required');
      await requestJson(accountPath + '/delete', { signal, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' },
        body: JSON.stringify({ expectedUserId, password, confirmed: true }) });
      try { clearLocalAccountData(window.localStorage, expectedUserId); } catch { /* Browser storage may be disabled. */ }
      notifyOtherTabs();
    },
  };
}
