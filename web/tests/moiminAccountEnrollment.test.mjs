import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftPolicies, signupConsentPayload } from '../src/accountPolicies.ts';
import { createSupabaseAccountAdapter } from '../src/supabaseAccountService.ts';

const projectOrigin = 'https://supabase.example.test';
const siteOrigin = 'https://pages.example.test';
const email = 'new-member@example.test';
const browser = (suffix = '#profile') => {
  globalThis.window = {
    location: new URL(siteOrigin + '/moimin/' + suffix),
    history: { replaceState: (_state, _title, target) => { window.location = new URL(target, siteOrigin); } },
    dispatchEvent() {},
  };
};
const policy = { ...structuredClone(draftPolicies), status: 'PUBLISHED', operator: { name: 'Policy fixture', address: 'Test service', email: 'support@example.test' },
  documents: draftPolicies.documents.map(document => ({ ...document, version: 'fixture-1' })) };
const choices = { terms: true, collection: true, age: true, marketing: false };
const signal = () => new AbortController().signal;
const otp = '012345';

function authFixture({ configuration = { policy, methods: ['EMAIL', 'GOOGLE', 'KAKAO', 'NAVER', 'APPLE'] }, provider = 'email', initiallyEnrolled = false } = {}) {
  const calls = [];
  const user = { id: 'member-id', app_metadata: { provider }, user_metadata: { display_name: 'Member fixture' }, email, email_confirmed_at: new Date().toISOString() };
  const signedIn = { user, access_token: 'issued-fixture-token' };
  let signedSession = null, enrolled = initiallyEnrolled;
  const authenticate = () => { signedSession = signedIn; return { data: { session: signedIn, user } }; };
  const auth = {
    async getSession() { return { data: { session: signedSession } }; },
    async getUser(token) { calls.push(['getUser', token]); return { data: { user } }; },
    async signInWithPassword() { return authenticate(); },
    async signUp(request) { calls.push(['signup', request]); return { data: { session: null, user } }; },
    async resend(request) { calls.push(['resend', request]); return { data: {} }; },
    async verifyOtp(request) { calls.push(['otp', request]); return authenticate(); },
    async signInWithOAuth(request) {
      calls.push(['oauth', request]);
      const params = new URLSearchParams({ provider: request.provider, redirect_to: request.options.redirectTo, code_challenge_method: 's256', code_challenge: 'fixture-challenge' });
      for (const [key, value] of Object.entries(request.options.queryParams ?? {})) params.set(key, value);
      return { data: { url: `${projectOrigin}/auth/v1/authorize?${params}` } };
    },
    async exchangeCodeForSession(code) { calls.push(['exchange', code]); return authenticate(); },
    async signOut() { calls.push(['logout']); signedSession = null; return { error: null }; },
  };
  const rpc = (name, input) => {
    let authHeader;
    return {
      abortSignal() { return this; },
      setHeader(key, value) { assert.equal(key, 'Authorization'); authHeader = value; return this; },
      then(resolve) {
        calls.push([name, input, authHeader]);
        if (name === 'moimin_account_signup_configuration') return resolve({ data: configuration });
        assert.equal(authHeader, `Bearer ${signedIn.access_token}`);
        if (name === 'moimin_account_is_enrolled') return resolve({ data: enrolled });
        assert.equal(name, 'moimin_account_complete_signup');
        assert.deepEqual(input.p_consent, signupConsentPayload(policy, choices));
        enrolled = true;
        return resolve({ data: true });
      },
    };
  };
  const client = { auth, rpc };
  return { client, calls, adapter: createSupabaseAccountAdapter(client, true, { projectOrigin }), user };
}

test('email signup records the supplied agreement only after the correct verified account is confirmed', async () => {
  browser();
  const { adapter, calls } = authFixture();
  try {
    assert.deepEqual(await adapter.signUpEmail({ email, displayName: ' Member fixture ', password: 'fixture-password' }, policy, choices, signal()), { state: 'VERIFICATION_REQUIRED', email });
    assert.deepEqual(await adapter.session(signal()), { state: 'GUEST' });
    assert.ok(calls.every(call => call[0] !== 'moimin_account_complete_signup'));
    assert.deepEqual(calls.find(([name]) => name === 'signup')[1].options, { emailRedirectTo: `${siteOrigin}/moimin/?auth_callback=1`, data: { display_name: 'Member fixture' } });
    await adapter.resendVerification(email, signal());
    assert.equal(calls.find(([name]) => name === 'resend')[1].type, 'signup');
    const user = await adapter.verifyEmail(email, otp, signal());
    assert.equal(user.provider, 'EMAIL');
    assert.equal(calls.find(([name]) => name === 'otp')[1].type, 'email');
    assert.equal((await adapter.session(signal())).state, 'SIGNED_IN');
  } finally { delete globalThis.window; }
});

test('registration configuration does not manufacture published policies and preserves administrator-issued accounts', async () => {
  browser();
  const { adapter, calls } = authFixture({ configuration: null, initiallyEnrolled: true });
  try {
    assert.equal((await adapter.policies(signal())).status, 'DRAFT');
    assert.deepEqual([...await adapter.signupMethods(signal())], []);
    await assert.rejects(adapter.beginSignIn('GOOGLE', '/moimin/#profile', signal()), { message: 'signup-method-unavailable' });
    assert.ok(calls.every(call => call[0] !== 'oauth'));
    assert.equal((await adapter.signInEmail(email, 'fixture-password', signal())).email, email);
  } finally { delete globalThis.window; }
});

test('all four provider buttons resolve to the configured project with PKCE and verify consent on callback', async () => {
  browser();
  const { adapter, calls, user } = authFixture({ provider: 'custom:naver' });
  user.email = '';
  user.user_metadata = {};
  try {
    for (const [name, key] of [['KAKAO', 'kakao'], ['NAVER', 'custom:naver'], ['GOOGLE', 'google'], ['APPLE', 'apple']]) {
      const url = new URL(await adapter.beginSignIn(name, '/moimin/#profile', signal()));
      assert.equal(url.origin, projectOrigin);
      assert.equal(url.searchParams.get('provider'), key);
      assert.equal(url.searchParams.get('code_challenge_method'), 's256');
      assert.equal(url.searchParams.get('scope'), name === 'KAKAO' ? 'profile_nickname' : null);
    }
    await assert.rejects(adapter.beginSignIn('APPLE', '//phishing.example/#profile', signal()), { message: 'invalid-return-route' });
    browser('?auth_callback=1&code=00000000-0000-0000-0000-000000000000#unused');
    const [first, concurrent] = await Promise.all([adapter.session(signal()), adapter.session(signal())]);
    assert.deepEqual(first, { state: 'PENDING_SIGNUP', provider: 'NAVER' });
    assert.deepEqual(concurrent, first);
    assert.equal(calls.filter(([name]) => name === 'exchange').length, 1);
    assert.equal(window.location.search, '');
    assert.equal(window.location.hash, '#profile');
    await assert.rejects(adapter.completeSignup(policy, choices, signal(), 'GOOGLE'), { message: 'unexpected-provider' });
    const naverMember = await adapter.completeSignup(policy, choices, signal(), 'NAVER');
    assert.equal(naverMember.provider, 'NAVER');
    assert.equal(naverMember.email, null);
  } finally { delete globalThis.window; }
});

test('an OTP verified after leaving signup still requires a current agreement', async () => {
  browser();
  const { adapter, calls } = authFixture();
  try {
    await assert.rejects(adapter.verifyEmail(email, otp, signal()), { message: 'signup-consent-required' });
    assert.deepEqual(await adapter.session(signal()), { state: 'PENDING_SIGNUP', provider: 'EMAIL' });
    assert.ok(calls.every(call => call[0] !== 'moimin_account_complete_signup'));
    assert.equal((await adapter.completeSignup(policy, choices, signal(), 'EMAIL')).provider, 'EMAIL');
  } finally { delete globalThis.window; }
});

test('auto-confirm from a misconfigured backend never installs an enrolled session', async () => {
  browser();
  const { adapter, client, calls, user } = authFixture();
  try {
    client.auth.signUp = async () => {
      await client.auth.signInWithPassword();
      return { data: { session: { access_token: 'issued-fixture-token' }, user } };
    };
    await assert.rejects(adapter.signUpEmail({ email, displayName: 'Member fixture', password: 'fixture-password' }, policy, choices, signal()), { message: 'email-confirmation-not-enabled' });
    assert.equal((await adapter.session(signal())).state, 'GUEST');
    assert.ok(calls.every(call => call[0] !== 'moimin_account_complete_signup'));
  } finally { delete globalThis.window; }
});

test('Android Kakao hands Supabase PKCE to the app callback and requires consent for a new member', async () => {
  browser();
  const { adapter, calls } = authFixture({ provider: 'kakao' });
  try {
    const url = new URL(await adapter.beginAndroidKakaoSignIn(signal()));
    assert.equal(url.origin, projectOrigin);
    assert.equal(url.searchParams.get('redirect_to'), 'kr.moimin.android.preview://auth/callback');
    assert.equal(url.searchParams.get('provider'), 'kakao');
    assert.equal(url.searchParams.get('scope'), 'profile_nickname');
    assert.equal(url.searchParams.get('code_challenge_method'), 's256');
    assert.deepEqual(await adapter.finishAndroidKakaoSignIn('00000000-0000-0000-0000-000000000000', signal()), { state: 'PENDING_SIGNUP', provider: 'KAKAO' });
    assert.equal(calls.filter(([name]) => name === 'exchange').length, 1);
    assert.ok(calls.every(([name]) => name !== 'moimin_account_complete_signup'));
    assert.equal((await adapter.completeSignup(policy, choices, signal(), 'KAKAO')).provider, 'KAKAO');
  } finally { delete globalThis.window; }
});

test('Android Kakao callback accepts the verified enrolled account and clears the wrong provider session', async () => {
  browser();
  const code = '01234567-0123-4567-0123-456789abcdef';
  try {
    const existing = authFixture({ provider: 'kakao', initiallyEnrolled: true });
    assert.equal((await existing.adapter.finishAndroidKakaoSignIn(code, signal())).state, 'SIGNED_IN');
    const unrelated = authFixture({ provider: 'google', initiallyEnrolled: true });
    await assert.rejects(unrelated.adapter.finishAndroidKakaoSignIn(code, signal()), { message: 'unexpected-provider' });
    assert.equal((await unrelated.adapter.session(signal())).state, 'GUEST');
  } finally { delete globalThis.window; }
});

test('unpublished Kakao signup and invalid callback values do not run an Android exchange', async () => {
  const { adapter, calls } = authFixture({ configuration: null });
  await assert.rejects(adapter.beginAndroidKakaoSignIn(signal()), { message: 'signup-method-unavailable' });
  await assert.rejects(adapter.finishAndroidKakaoSignIn('invalid code', signal()), { message: 'oauth-callback-failed' });
  await assert.rejects(adapter.finishAndroidKakaoSignIn('00000000-0000-0000-0000-000000000000', signal()), { message: 'signup-method-unavailable' });
  assert.ok(calls.every(([name]) => name !== 'exchange' && name !== 'oauth'));
});
