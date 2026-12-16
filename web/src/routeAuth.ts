import { isLocalBackend } from './localBackend.ts';
import { ServiceError } from './serviceRequest.ts';

export async function routeAuth(url: URL): Promise<Pick<RequestInit, 'credentials' | 'headers'>> {
  const headers: Record<string, string> = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (isLocalBackend()) {
    if (url.origin !== window.location.origin || !['/api/routes/day', '/api/routes/directions'].includes(url.pathname)) {
      throw new ServiceError(403, 'invalid-route-service');
    }
    headers['X-Requested-With'] = 'Spotlog';
    return { headers, credentials: 'same-origin' };
  }
  if (import.meta.env?.VITE_MOIMIN_BACKEND === 'legacy' && /^\/functions\/v1\/moimin-(day-route|place-directions)$/.test(url.pathname)) {
    const { getSpotlogSupabase, parseSpotlogSupabasePublicSettings } = await import('./supabaseClient.ts');
    const settings = parseSpotlogSupabasePublicSettings(import.meta.env.VITE_SUPABASE_URL || '', import.meta.env.VITE_SUPABASE_ANON_KEY || '');
    if (settings?.url !== url.origin) throw new ServiceError(403, 'invalid-route-service');
    const session = (await getSpotlogSupabase()?.auth.getSession())?.data.session;
    if (!session?.access_token || session.user.is_anonymous) throw new ServiceError(401, 'login-required');
    headers.Authorization = 'Bearer ' + session.access_token;
    headers.apikey = settings.anonKey;
  }
  return { headers, credentials: 'omit' };
}
