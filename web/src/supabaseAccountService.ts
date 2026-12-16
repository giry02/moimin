import type { SupabaseClient, User } from '@supabase/supabase-js';
import { draftPolicies, signupConsentPayload, type PolicyBundle } from './accountPolicies.ts';
import { ANDROID_KAKAO_CALLBACK, isOAuthCode } from './androidKakaoAuth.ts';
import { isRecord, ServiceError } from './serviceRequest.ts';
import { isLoginProvider, validEmail, validSignupPassword, validatePolicies, validateReturnTo, validateSocialUser, type AccountProvider, type LoginProvider, type SocialAccountAdapter, type SocialAccountUser, type SocialSession } from './socialAccountService.ts';

type AuthClient = Pick<SupabaseClient, 'auth' | 'rpc'>;
type EnrollmentConsent = ReturnType<typeof signupConsentPayload>;
type AuthOptions = { projectOrigin?: string; clearNotificationSubscription?: () => Promise<void> };
const oauthProviders = { KAKAO: 'kakao', NAVER: 'custom:naver', GOOGLE: 'google', APPLE: 'apple' } as const;
const providerNames: Record<string, AccountProvider> = { email: 'EMAIL', kakao: 'KAKAO', 'custom:naver': 'NAVER', google: 'GOOGLE', apple: 'APPLE' };
const callbackMarker = 'auth_callback';
const signupRequired = () => new ServiceError(412, 'signup-consent-required');

function authFailure(error: { status?: number; code?: string; name?: string }): ServiceError {
  if (error.code === 'email_not_confirmed') return new ServiceError(409, 'email-verification-required');
  if (error.code === 'otp_expired') return new ServiceError(410, 'invalid-verification-code');
  if (error.code === 'email_address_not_authorized') return new ServiceError(503, 'email-delivery-not-enabled');
  if (error.code === 'signup_disabled' || error.code === 'provider_disabled') return new ServiceError(503, 'signup-method-unavailable');
  if (error.code === 'invalid_credentials' || error.code === 'session_not_found' || error.code === 'user_not_found' || error.name === 'AuthSessionMissingError' || error.status === 401 || error.status === 403) return new ServiceError(401, 'account-authentication-failed');
  return new ServiceError(error.status && error.status >= 400 ? error.status : 503, 'account-service-unavailable');
}
function verifiedMember(user: User | null, emailLogin = false): SocialAccountUser {
  if (!user || user.is_anonymous || !user.id) throw new ServiceError(401, 'verified-member-required');
  const provider = emailLogin ? 'EMAIL' : providerNames[String(user.app_metadata?.provider || 'email')];
  if (!provider || (provider === 'EMAIL' && !user.email_confirmed_at)) throw new ServiceError(401, 'verified-member-required');
  const metadata = user.user_metadata ?? {};
  const displayName = [metadata.display_name, metadata.displayName, metadata.full_name, metadata.name].find(value => typeof value === 'string' && value.trim());
  const email = user.email?.trim() || null;
  return validateSocialUser({ id: user.id, displayName: typeof displayName === 'string' ? displayName.trim().slice(0, 40) : email?.split('@')[0]?.slice(0, 40) || '모임 멤버', email, provider });
}

function signupCallback(returnTo: string): URL {
  const current = new URL(window.location.href);
  const target = new URL(validateReturnTo(returnTo), current.origin);
  if (target.origin !== current.origin || target.pathname !== current.pathname) throw new ServiceError(0, 'invalid-return-route');
  const callbackUrl = new URL(current.pathname, current.origin);
  callbackUrl.searchParams.set(callbackMarker, '1');
  return callbackUrl;
}

/** Email verification and the OAuth PKCE exchange run through the configured Supabase project. */
export function createSupabaseAccountAdapter(client: AuthClient | null, requested = Boolean(client), options: AuthOptions = {}): SocialAccountAdapter {
  const requireClient = () => { if (!client) throw new ServiceError(503, 'supabase-configuration-required'); return client; };
  const enroll = Boolean(options.projectOrigin);
  // Serialize SDK writes so an aborted login can discard its own late session
  // before a later login begins. No password or customer data enters this queue.
  let mutation: Promise<unknown> = Promise.resolve();
  let changingAuthentication = false;
  const afterAuthentication = new Set<() => void>();
  const write = <T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> => {
    const operation = mutation.then(async () => {
      signal.throwIfAborted(); changingAuthentication = true;
      try { return await action(); }
      finally { changingAuthentication = false; afterAuthentication.forEach(release => release()); }
    });
    mutation = operation.catch(() => undefined);
    return operation;
  };
  const unavailable = async (signal: AbortSignal, reason: string): Promise<never> => { signal.throwIfAborted(); throw new ServiceError(503, reason); };
  const rpc = async (name: string, signal: AbortSignal, input?: Record<string, unknown>, token?: string): Promise<unknown> => {
    signal.throwIfAborted();
    if (!enroll) return unavailable(signal, 'signup-method-unavailable');
    const request = requireClient().rpc(name, input).abortSignal(signal);
    if (token) request.setHeader('Authorization', `Bearer ${token}`);
    const result = await request;
    signal.throwIfAborted();
    if (result.error) {
      if (result.error.code === '40001') throw new ServiceError(412, 'signup-policy-changed');
      if (result.error.code === '42501') throw new ServiceError(403, 'signup-method-unavailable');
      throw new ServiceError(503, 'account-service-unavailable');
    }
    return result.data;
  };
  const startupConfiguration = async (signal: AbortSignal): Promise<{ policy: PolicyBundle; methods: Set<AccountProvider> }> => {
    const response = await rpc('moimin_account_signup_configuration', signal);
    if (response == null) return { policy: structuredClone(draftPolicies), methods: new Set() };
    if (!isRecord(response) || !Array.isArray(response.methods)) throw new ServiceError(502, 'invalid-signup-configuration');
    const policy = validatePolicies(response.policy);
    const methods = new Set<AccountProvider>(response.methods.filter(method => method === 'EMAIL' || isLoginProvider(method)));
    return { policy, methods: policy.status === 'PUBLISHED' ? methods : new Set() };
  };
  const requireMethod = async (provider: AccountProvider, signal: AbortSignal) => {
    const { methods } = await startupConfiguration(signal);
    if (!methods.has(provider)) throw new ServiceError(503, 'signup-method-unavailable');
  };
  const isEnrolled = async (signal: AbortSignal, token: string) => {
    if (!enroll) return true;
    const result = await rpc('moimin_account_is_enrolled', signal, undefined, token);
    if (typeof result !== 'boolean') throw new ServiceError(502, 'invalid-enrollment-status');
    return result;
  };
  const recordConsent = async (consent: EnrollmentConsent, signal: AbortSignal, token: string) => {
    if (await rpc('moimin_account_complete_signup', signal, { p_consent: consent }, token) !== true) throw new ServiceError(502, 'invalid-enrollment-status');
  };
  const discardSession = async (issuedToken: string | undefined) => {
    if (!issuedToken) return;
    const auth = requireClient().auth;
    if ((await auth.getSession()).data.session?.access_token === issuedToken) await auth.signOut({ scope: 'local' });
  };
  const checkedUser = async (issuedToken: string, expectedId: string, signal: AbortSignal, emailLogin = false) => {
    const verified = await requireClient().auth.getUser(issuedToken);
    signal.throwIfAborted();
    if (verified.error) throw authFailure(verified.error);
    if (verified.data.user?.id !== expectedId) throw new ServiceError(502, 'account-identity-changed');
    return verifiedMember(verified.data.user, emailLogin);
  };
  const authenticatedSession = async (user: SocialAccountUser, token: string, signal: AbortSignal): Promise<SocialSession> =>
    await isEnrolled(signal, token) ? { state: 'SIGNED_IN', user } : { state: 'PENDING_SIGNUP', provider: user.provider };
  const exchangeVerifiedCode = async (code: string, signal: AbortSignal, requireKakao = false) => {
    const result = await requireClient().auth.exchangeCodeForSession(code);
    if (result.error) throw authFailure(result.error);
    const token = result.data.session?.access_token;
    try {
      signal.throwIfAborted();
      if (!token || !result.data.user) throw new ServiceError(502, 'invalid-authentication-response');
      const verified = await requireClient().auth.getUser(token);
      signal.throwIfAborted();
      if (verified.error) throw authFailure(verified.error);
      const account = verified.data.user;
      if (!account || account.id !== result.data.user.id) throw new ServiceError(502, 'account-identity-changed');
      if (requireKakao && account.app_metadata?.provider !== 'kakao' && !account.identities?.some(identity => identity.provider === 'kakao')) {
        throw new ServiceError(409, 'unexpected-provider');
      }
      return { user: verifiedMember(account), token };
    } catch (error) {
      await discardSession(token);
      throw error;
    }
  };
  const authorize = async (provider: LoginProvider, redirectTo: string, signal: AbortSignal) => {
    await requireMethod(provider, signal);
    return write(signal, async () => {
      const result = await requireClient().auth.signInWithOAuth({
        provider: oauthProviders[provider],
        options: {
          redirectTo,
          skipBrowserRedirect: true,
          // Supabase appends scopes to the Kakao defaults. An explicit provider scope replaces them.
          ...(provider === 'KAKAO' ? { queryParams: { scope: 'profile_nickname' } } : {}),
        },
      });
      signal.throwIfAborted();
      if (result.error) throw authFailure(result.error);
      let url: URL;
      try { url = new URL(result.data.url); } catch { throw new ServiceError(502, 'invalid-authorize-url'); }
      if (url.origin !== options.projectOrigin || url.username || url.password || url.hash || url.pathname !== '/auth/v1/authorize'
        || url.searchParams.get('provider') !== oauthProviders[provider] || url.searchParams.get('redirect_to') !== redirectTo
        || url.searchParams.get('code_challenge_method') !== 's256' || !url.searchParams.get('code_challenge')
        || provider === 'KAKAO' && url.searchParams.get('scope') !== 'profile_nickname') throw new ServiceError(502, 'invalid-authorize-url');
      return url.href;
    });
  };
  let attemptedConsent: { email: string; consent: EnrollmentConsent; expiresAt: number } | undefined;
  // Only exchange a callback intended for this app. Keep the request alive across component remounts.
  let callbackExchange: Promise<void> | undefined;
  function resolveCallback(): Promise<void> | undefined {
    if (!enroll || typeof window === 'undefined') return;
    if (callbackExchange) return callbackExchange;
    const current = new URL(window.location.href);
    if (current.searchParams.get(callbackMarker) !== '1') return;
    const code = current.searchParams.get('code');
    const cleanUrl = `${current.pathname}#profile`;
    window.history.replaceState(window.history.state, '', cleanUrl);
    window.dispatchEvent(new Event('hashchange'));
    const signal = new AbortController().signal;
    callbackExchange = write(signal, async () => {
      if (!isOAuthCode(code) || current.searchParams.has('error') || current.searchParams.has('error_code')) throw new ServiceError(400, 'oauth-callback-failed');
      await exchangeVerifiedCode(code, signal);
    });
    const exchange = callbackExchange;
    const release = () => { if (callbackExchange === exchange) callbackExchange = undefined; };
    exchange.then(release, release);
    return exchange;
  }
  return {
    configured: Boolean(client) || requested,
    ...(enroll ? {
      signupMethods: async (signal: AbortSignal) => (await startupConfiguration(signal)).methods,
      beginAndroidKakaoSignIn: (signal: AbortSignal) => authorize('KAKAO', ANDROID_KAKAO_CALLBACK, signal),
      async finishAndroidKakaoSignIn(code: string, signal: AbortSignal) {
        if (!isOAuthCode(code)) throw new ServiceError(400, 'oauth-callback-failed');
        await requireMethod('KAKAO', signal);
        return write(signal, async () => {
          const { user, token } = await exchangeVerifiedCode(code, signal, true);
          try {
            const session = await authenticatedSession(user, token, signal);
            signal.throwIfAborted();
            return session;
          } catch (error) {
            await discardSession(token);
            throw error;
          }
        });
      },
    } : {}),
    async session(signal) {
      signal.throwIfAborted();
      await resolveCallback(); signal.throwIfAborted();
      const auth = requireClient().auth;
      const stored = await auth.getSession(); signal.throwIfAborted();
      if (stored.error) { const failure = authFailure(stored.error); if (failure.status === 401) return { state: 'GUEST' }; throw failure; }
      if (!stored.data.session) return { state: 'GUEST' };
      // getSession supplies tokens only. Never trust its locally stored user ID.
      const token = stored.data.session.access_token;
      const verified = await auth.getUser(token); signal.throwIfAborted();
      if (verified.error) { const failure = authFailure(verified.error); if (failure.status === 401) return { state: 'GUEST' }; throw failure; }
      const user = verifiedMember(verified.data.user);
      return authenticatedSession(user, token, signal);
    },
    async policies(signal) { signal.throwIfAborted(); return enroll ? (await startupConfiguration(signal)).policy : structuredClone(draftPolicies); },
    async signInEmail(email, password, signal) {
      if (!validEmail(email) || !password || password.length > 128) throw new ServiceError(0, 'invalid-email-input');
      return write(signal, async () => {
        const auth = requireClient().auth;
        let issuedToken: string | undefined;
        try {
          const result = await auth.signInWithPassword({ email: email.trim(), password });
          issuedToken = result.data.session?.access_token;
          if (result.error) throw authFailure(result.error);
          signal.throwIfAborted();
          if (!issuedToken || !result.data.user) throw new ServiceError(502, 'invalid-authentication-response');
          const user = await checkedUser(issuedToken, result.data.user.id, signal, true);
          if (!(await isEnrolled(signal, issuedToken))) throw signupRequired();
          return user;
        } catch (error) {
          // SDK sign-in persists a session before resolving. If the caller left
          // or verification failed, remove only this attempt's session.
          if (!(error instanceof ServiceError && error.message === 'signup-consent-required') || signal.aborted) await discardSession(issuedToken);
          throw error;
        }
      });
    },
    async signOut(signal) {
      return write(signal, async () => {
        await options.clearNotificationSubscription?.(); signal.throwIfAborted();
        const result = await requireClient().auth.signOut({ scope: 'local' }); signal.throwIfAborted();
        attemptedConsent = undefined;
        if (result.error) throw authFailure(result.error);
      });
    },
    subscribeSession(listener) {
      if (!client) return () => {};
      const timers = new Set<ReturnType<typeof setTimeout>>();
      let deferred = false;
      const notify = () => {
        const timer = setTimeout(() => { timers.delete(timer); listener(); }, 0);
        timers.add(timer);
      };
      const release = () => { if (deferred) { deferred = false; notify(); } };
      afterAuthentication.add(release);
      const { data } = client.auth.onAuthStateChange(event => {
        if (event === 'INITIAL_SESSION') return;
        // The SDK emits SIGNED_IN before our getUser verification finishes.
        // Publishing it early could remount/abort the very login being checked.
        if (changingAuthentication) { deferred = true; return; }
        // Do not call Auth APIs from inside the SDK's locked callback.
        notify();
      });
      return () => { data.subscription.unsubscribe(); afterAuthentication.delete(release); timers.forEach(timer => clearTimeout(timer)); timers.clear(); };
    },
    async beginSignIn(provider, returnTo, signal) {
      if (!isLoginProvider(provider)) throw new ServiceError(0, 'invalid-provider');
      return authorize(provider, signupCallback(returnTo).href, signal);
    },
    async completeSignup(bundle, choices, signal, expectedProvider) {
      const consent = signupConsentPayload(validatePolicies(bundle), choices);
      return write(signal, async () => {
        const { data: { session }, error } = await requireClient().auth.getSession(); signal.throwIfAborted();
        if (error) throw authFailure(error);
        if (!session?.access_token) throw new ServiceError(401, 'verified-member-required');
        const user = await checkedUser(session.access_token, session.user.id, signal);
        if (expectedProvider && expectedProvider !== user.provider) throw new ServiceError(409, 'unexpected-provider');
        await recordConsent(consent, signal, session.access_token);
        return user;
      });
    },
    async signUpEmail(input, bundle, choices, signal) {
      const email = input.email.trim();
      const displayName = input.displayName.trim();
      if (!validEmail(email) || !validSignupPassword(input.password) || !displayName || displayName.length > 40) throw new ServiceError(0, 'invalid-signup-input');
      const consent = signupConsentPayload(validatePolicies(bundle), choices);
      await requireMethod('EMAIL', signal);
      return write(signal, async () => {
        const auth = requireClient().auth;
        attemptedConsent = undefined;
        const emailRedirectTo = signupCallback(window.location.pathname).href;
        const result = await auth.signUp({ email, password: input.password, options: { emailRedirectTo, data: { display_name: displayName } } });
        if (result.data.session) {
          await discardSession(result.data.session.access_token);
          throw new ServiceError(503, 'email-confirmation-not-enabled');
        }
        signal.throwIfAborted();
        if (result.error) throw authFailure(result.error);
        if (!result.data.user) throw new ServiceError(502, 'invalid-authentication-response');
        attemptedConsent = { email: email.toLowerCase(), consent, expiresAt: Date.now() + 60 * 60 * 1000 };
        return { state: 'VERIFICATION_REQUIRED', email };
      });
    },
    async verifyEmail(email, code, signal) {
      if (!validEmail(email) || !/^\d{6}$/.test(code)) throw new ServiceError(0, 'invalid-verification-code');
      await requireMethod('EMAIL', signal);
      return write(signal, async () => {
        let issuedToken: string | undefined;
        try {
          const result = await requireClient().auth.verifyOtp({ email: email.trim(), token: code, type: 'email' });
          issuedToken = result.data.session?.access_token; signal.throwIfAborted();
          if (result.error) throw authFailure(result.error);
          if (!issuedToken || !result.data.user) throw new ServiceError(502, 'invalid-authentication-response');
          const user = await checkedUser(issuedToken, result.data.user.id, signal, true);
          if (user.email?.toLowerCase() !== email.trim().toLowerCase()) throw new ServiceError(502, 'account-identity-changed');
          if (!(await isEnrolled(signal, issuedToken))) {
            if (!attemptedConsent || attemptedConsent.email !== user.email.toLowerCase() || attemptedConsent.expiresAt < Date.now()) throw signupRequired();
            try { await recordConsent(attemptedConsent.consent, signal, issuedToken); }
            catch (error) {
              if (error instanceof ServiceError && error.status === 412) throw signupRequired();
              throw error;
            }
          }
          return user;
        } catch (error) {
          if (!(error instanceof ServiceError && error.message === 'signup-consent-required') || signal.aborted) await discardSession(issuedToken);
          throw error;
        } finally { if (issuedToken) attemptedConsent = undefined; }
      });
    },
    async resendVerification(email, signal) {
      if (!validEmail(email)) throw new ServiceError(0, 'invalid-email-input');
      await requireMethod('EMAIL', signal);
      const result = await requireClient().auth.resend({ email: email.trim(), type: 'signup', options: { emailRedirectTo: signupCallback(window.location.pathname).href } });
      signal.throwIfAborted();
      if (result.error) throw authFailure(result.error);
    },
    resetPassword: (_email, signal) => unavailable(signal, 'password-recovery-service-required'),
    removeAccount: signal => unavailable(signal, 'account-removal-service-required'),
  };
}
