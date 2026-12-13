import type { SupabaseClient, User } from '@supabase/supabase-js';
import { draftPolicies } from './accountPolicies.ts';
import { ServiceError } from './serviceRequest.ts';
import { validEmail, validateSocialUser, type AccountProvider, type SocialAccountAdapter, type SocialAccountUser } from './socialAccountService.ts';

type AuthClient = Pick<SupabaseClient, 'auth'>;
const providerNames: Record<string, AccountProvider> = { email: 'EMAIL', kakao: 'KAKAO', naver: 'NAVER', google: 'GOOGLE', apple: 'APPLE' };
function authFailure(error: { status?: number; code?: string; name?: string }): ServiceError {
  if (error.code === 'email_not_confirmed') return new ServiceError(409, 'email-verification-required');
  if (error.code === 'invalid_credentials' || error.code === 'session_not_found' || error.code === 'user_not_found' || error.name === 'AuthSessionMissingError' || error.status === 401 || error.status === 403) return new ServiceError(401, 'account-authentication-failed');
  return new ServiceError(error.status && error.status >= 400 ? error.status : 503, 'account-service-unavailable');
}
function verifiedMember(user: User | null, emailLogin = false): SocialAccountUser {
  if (!user || user.is_anonymous || !user.id) throw new ServiceError(401, 'verified-member-required');
  const provider = emailLogin ? 'EMAIL' : providerNames[String(user.app_metadata?.provider || 'email')];
  if (!provider || (provider === 'EMAIL' && !user.email_confirmed_at)) throw new ServiceError(401, 'verified-member-required');
  const metadata = user.user_metadata ?? {};
  const displayName = [metadata.display_name, metadata.displayName, metadata.full_name, metadata.name].find(value => typeof value === 'string' && value.trim());
  return validateSocialUser({ id: user.id, displayName: typeof displayName === 'string' ? displayName.trim().slice(0, 40) : user.email?.split('@')[0]?.slice(0, 40) || '여행자', email: user.email ?? null, provider });
}

/** Existing real accounts only; published signup policies remain a separate gate. */
export function createSupabaseAccountAdapter(client: AuthClient | null, requested = Boolean(client)): SocialAccountAdapter {
  const requireClient = () => { if (!client) throw new ServiceError(503, 'supabase-configuration-required'); return client; };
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
  return {
    configured: Boolean(client) || requested,
    async session(signal) {
      signal.throwIfAborted();
      const auth = requireClient().auth;
      const stored = await auth.getSession(); signal.throwIfAborted();
      if (stored.error) { const failure = authFailure(stored.error); if (failure.status === 401) return { state: 'GUEST' }; throw failure; }
      if (!stored.data.session) return { state: 'GUEST' };
      // getSession supplies tokens only. Never trust its locally stored user ID.
      const verified = await auth.getUser(); signal.throwIfAborted();
      if (verified.error) { const failure = authFailure(verified.error); if (failure.status === 401) return { state: 'GUEST' }; throw failure; }
      return { state: 'SIGNED_IN', user: verifiedMember(verified.data.user) };
    },
    async policies(signal) { signal.throwIfAborted(); return structuredClone(draftPolicies); },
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
          const verified = await auth.getUser(issuedToken); signal.throwIfAborted();
          if (verified.error) throw authFailure(verified.error);
          if (verified.data.user?.id !== result.data.user.id) throw new ServiceError(502, 'account-identity-changed');
          return verifiedMember(verified.data.user, true);
        } catch (error) {
          // SDK sign-in persists a session before resolving. If the caller left
          // or verification failed, remove only this attempt's session.
          if (issuedToken) {
            const current = await auth.getSession();
            if (current.data.session?.access_token === issuedToken) await auth.signOut({ scope: 'local' });
          }
          throw error;
        }
      });
    },
    async signOut(signal) {
      return write(signal, async () => {
        const result = await requireClient().auth.signOut({ scope: 'local' }); signal.throwIfAborted();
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
    beginSignIn: (_provider, _returnTo, signal) => unavailable(signal, 'supabase-social-authentication-not-enabled'),
    completeSignup: (_bundle, _choices, signal) => unavailable(signal, 'published-signup-service-required'),
    signUpEmail: (_input, _bundle, _choices, signal) => unavailable(signal, 'published-signup-service-required'),
    verifyEmail: (_email, _code, signal) => unavailable(signal, 'published-signup-service-required'),
    resendVerification: (_email, signal) => unavailable(signal, 'published-signup-service-required'),
    resetPassword: (_email, signal) => unavailable(signal, 'password-recovery-service-required'),
    removeAccount: signal => unavailable(signal, 'account-removal-service-required'),
  };
}
