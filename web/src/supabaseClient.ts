import { isLocalBackend } from './localBackend.ts';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SpotlogSupabasePublicSettings { url: string; anonKey: string }

/** Public browser configuration only. Never accept a secret/service-role key. */
export function parseSpotlogSupabasePublicSettings(rawUrl: string, rawKey: string): SpotlogSupabasePublicSettings | null {
  const anonKey = rawKey.trim();
  let url: URL;
  try { url = new URL(rawUrl.trim()); } catch { return null; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) return null;
  if (/^sb_publishable_[A-Za-z0-9_-]{8,}$/.test(anonKey)) return { url: url.origin, anonKey };
  // Legacy anon JWTs remain supported. Decoding here classifies the public key;
  // membership is always verified by Supabase Auth, never by this payload.
  try {
    const parts = anonKey.split('.');
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
    const encoded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims: unknown = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    if (!claims || typeof claims !== 'object' || Array.isArray(claims) || (claims as { role?: unknown }).role !== 'anon') return null;
    return { url: url.origin, anonKey };
  } catch { return null; }
}

const publicValues = () => isLocalBackend() || import.meta.env?.VITE_MOIMIN_BACKEND === 'review' ? { url: '', key: '' } : ({ url: import.meta.env?.VITE_SUPABASE_URL ?? '', key: import.meta.env?.VITE_SUPABASE_ANON_KEY ?? '' });
/** A partial/invalid setting is still an explicit request, never review fallback. */
export function hasSpotlogSupabaseSettings(): boolean {
  const values = publicValues();
  return Boolean(values.url.trim() || values.key.trim());
}
export function isSpotlogSupabaseConfigured(): boolean {
  const values = publicValues();
  return Boolean(parseSpotlogSupabasePublicSettings(values.url, values.key));
}

let singleton: SupabaseClient | null = null;
/** Shared browser SDK client; no database/admin credentials are sent to the app. */
export function getSpotlogSupabase(): SupabaseClient | null {
  if (singleton) return singleton;
  const values = publicValues(), settings = parseSpotlogSupabasePublicSettings(values.url, values.key);
  if (!settings || typeof window === 'undefined') return null;
  singleton = createClient(settings.url, settings.anonKey, {
    auth: {
      persistSession: true, autoRefreshToken: true, detectSessionInUrl: false,
      flowType: 'pkce', storageKey: `spotlog.supabase.auth.v1:${new URL(settings.url).host}`,
    },
    global: { fetch: async (input, init) => {
      const controller = new AbortController();
      const incoming = init?.signal ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : null);
      const abort = () => controller.abort(incoming?.reason);
      if (incoming?.aborted) abort(); else incoming?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(), 15000);
      try { return await fetch(input, { ...init, cache: 'no-store', signal: controller.signal }); }
      finally { clearTimeout(timer); incoming?.removeEventListener('abort', abort); }
    } },
  });
  return singleton;
}
