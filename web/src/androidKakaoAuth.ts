/** Small bridge for the signed Android shell. Browsers continue using the web OAuth callback. */
export const ANDROID_KAKAO_CALLBACK = 'kr.moimin.android.preview://auth/callback';
export const ANDROID_AUTH_READY = 'moimin:android-auth-ready';
export const ANDROID_AUTH_RESULT = 'moimin:android-auth-result';

export type AndroidAuthResult = { code: string } | { error: 'cancelled' | 'failed' };
interface AndroidKakaoAuth {
  open(authorizeUrl: string): Promise<void>;
  takeResult?(): unknown;
}
declare global {
  interface Window { moiminAndroidAuth?: AndroidKakaoAuth }
}

export function androidKakaoAuth(): AndroidKakaoAuth | undefined {
  const bridge = typeof window === 'undefined' ? undefined : window.moiminAndroidAuth;
  return typeof bridge?.open === 'function' ? bridge : undefined;
}

export function isOAuthCode(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{20,512}$/.test(value);
}

export function readAndroidAuthResult(value: unknown): AndroidAuthResult | null {
  if (!value || typeof value !== 'object') return null;
  const result = value as Record<string, unknown>;
  if (isOAuthCode(result.code) && result.error === undefined) return { code: result.code };
  if (result.code === undefined && (result.error === 'cancelled' || result.error === 'failed')) return { error: result.error };
  return null;
}
