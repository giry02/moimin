import { reportDataMode } from '../reportSample.ts';
import { isLocalBackend } from '../localBackend.ts';
import { getSpotlogSupabase, isSpotlogSupabaseConfigured } from '../supabaseClient.ts';

const workerFile = 'group-notifications-sw.js';
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bindingKey = () => `spotlog.moimin.web-push.v1:${import.meta.env?.BASE_URL ?? '/'}`;
type PushBinding = { actorId: string; id: string; key: string };

function publicKeyBytes(key: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[\w-]{87}$/.test(key)) return;
  try {
    const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='), char => char.charCodeAt(0));
    return bytes.length === 65 && bytes[0] === 4 ? bytes : undefined;
  } catch { return undefined; }
}

let localPushKey = '';
let localConfigChecked = 0;
let loadingLocalConfig: Promise<void> | undefined;

async function refreshLocalConfig() {
  if (!isLocalBackend() || Date.now() - localConfigChecked < 30_000) return;
  loadingLocalConfig ??= (async () => {
    try {
      const response = await fetch('/api/push/config', { credentials: 'same-origin', signal: AbortSignal.timeout(5000) });
      if (!response.ok) return;
      const key: unknown = (await response.json()).publicKey;
      localPushKey = typeof key === 'string' && publicKeyBytes(key) ? key : '';
      localConfigChecked = Date.now();
    } catch { /* A transient config failure keeps a working binding unchanged. */ }
  })().finally(() => { loadingLocalConfig = undefined; });
  return loadingLocalConfig;
}

function configuredKey() { return isLocalBackend() ? localPushKey : import.meta.env?.VITE_MOIMIN_PUSH_PUBLIC_KEY?.trim() || ''; }
export function moiminWebPushConfigured() {
  return !reportDataMode && (isLocalBackend() || isSpotlogSupabaseConfigured()) && Boolean(publicKeyBytes(configuredKey()));
}

export function moiminWebPushSupported() {
  return typeof PushManager !== 'undefined' && typeof ServiceWorkerRegistration !== 'undefined' && 'pushManager' in ServiceWorkerRegistration.prototype;
}

function readBinding(): PushBinding | undefined {
  try {
    const value = JSON.parse(window.localStorage.getItem(bindingKey()) ?? 'null');
    if (value && typeof value.actorId === 'string' && validId.test(value.actorId) && typeof value.id === 'string'
        && validId.test(value.id) && typeof value.key === 'string') return value;
  } catch { /* An unreadable binding cannot activate server push. */ }
}

export function hasMoiminPushBinding(actorId: string) {
  const binding = readBinding();
  return moiminWebPushConfigured() && moiminWebPushSupported() && binding?.actorId === actorId && binding.key === configuredKey();
}

async function runForRegistration<T>(action: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(bindingKey(), action);
  return action();
}

function forgetBinding(binding: PushBinding) {
  if (readBinding()?.id === binding.id) window.localStorage.removeItem(bindingKey());
}

async function clientFor(actorId: string) {
  const client = getSpotlogSupabase();
  const session = await client?.auth.getSession();
  const active = session?.data.session;
  if (!client || session?.error || active?.user.id !== actorId || active.user.is_anonymous || !active.access_token) return;
  return { client, token: active.access_token };
}

async function requestPush(actorId: string, name: string, data: Record<string, string | string[]>) {
  if (isLocalBackend()) {
    const response = await fetch('/api/rpc/' + name, { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': actorId },
      body: JSON.stringify(data), signal: AbortSignal.timeout(8000) });
    return response.ok ? { data: await response.json(), error: false } : { error: true };
  }
  const auth = await clientFor(actorId);
  if (!auth) return { error: true };
  return auth.client.rpc(name, data).setHeader('Authorization', `Bearer ${auth.token}`);
}

async function removeSubscription(actorId: string, id: string) {
  try { return !(await requestPush(actorId, 'moimin_push_remove', { p_subscription_id: id })).error; }
  catch { return false; }
}

function samePublicKey(subscription: PushSubscription, expected: Uint8Array) {
  const key = subscription.options.applicationServerKey;
  if (!key || key.byteLength !== expected.byteLength) return false;
  const actual = new Uint8Array(key);
  return expected.every((byte, index) => byte === actual[index]);
}

function mutedRoomIds(rooms: readonly string[]) {
  return [...new Set(rooms.filter(room => /^(group|activity):[\w-]{1,128}$/.test(room)))].slice(0, 500);
}

export async function connectMoiminWebPush(actorId: string, registration: ServiceWorkerRegistration, mutedRooms: readonly string[], signal?: AbortSignal) {
  if (!validId.test(actorId)) throw new Error('다시 로그인한 뒤 알림을 켜 주세요.');
  await refreshLocalConfig();
  const key = configuredKey();
  const applicationServerKey = publicKeyBytes(key);
  if (!applicationServerKey) throw new Error('백그라운드 알림 설정을 확인해 주세요.');
  const failure = '백그라운드 알림을 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
  await runForRegistration(async () => {
    signal?.throwIfAborted();
    const binding = readBinding();
    let subscription = await registration.pushManager.getSubscription();
    signal?.throwIfAborted();
    // A browser registration belongs to one Moimin account at a time.
    // An unknown or previously signed-out account never reuses that endpoint.
    if (subscription && (binding?.actorId !== actorId || !samePublicKey(subscription, applicationServerKey))) {
      await subscription.unsubscribe();
      if (await registration.pushManager.getSubscription()) throw new Error(failure);
      subscription = null;
    }
    if (binding?.actorId === actorId && !subscription) await removeSubscription(actorId, binding.id);
    if (!isLocalBackend() && !await clientFor(actorId)) throw new Error('다시 로그인한 뒤 알림을 켜 주세요.');
    signal?.throwIfAborted();
    let id: string | undefined;
    try {
      subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      signal?.throwIfAborted();
      // Let mutation finish to learn its id and clean it up if consent was withdrawn mid-flight.
      const result = await requestPush(actorId, 'moimin_push_register', { p_endpoint: subscription.endpoint, p_muted_rooms: mutedRoomIds(mutedRooms) });
      if (typeof result.data === 'string' && validId.test(result.data)) id = result.data;
      if (result.error || !id) throw new Error(failure);
      signal?.throwIfAborted();
      window.localStorage.setItem(bindingKey(), JSON.stringify({ actorId, id, key }));
    } catch (error) {
      if (id) await removeSubscription(actorId, id);
      await subscription?.unsubscribe().catch(() => false);
      throw error;
    }
  });
}

export async function syncMoiminPushMutedRooms(actorId: string, rooms: readonly string[]) {
  if (!hasMoiminPushBinding(actorId)) return true;
  return runForRegistration(async () => {
    const binding = readBinding();
    if (!binding || binding.actorId !== actorId) return true;
    try {
      const result = await requestPush(actorId, 'moimin_push_sync_muted', { p_subscription_id: binding.id, p_room_ids: mutedRoomIds(rooms) });
      return !result.error;
    } catch { return false; }
  });
}

/** Do not unregister the service worker: same-origin UI may still display foreground alerts. */
export async function disconnectMoiminWebPush(actorId: string, registration?: ServiceWorkerRegistration) {
  return runForRegistration(async () => {
    const binding = readBinding();
    if (!binding || binding.actorId !== actorId) return true;
    const revoked = await removeSubscription(actorId, binding.id);
    let ended = false;
    try {
      const base = new URL(import.meta.env?.BASE_URL ?? '/', window.location.origin);
      const current = registration ?? await navigator.serviceWorker.getRegistration(base.href);
      const expected = new URL(workerFile, base).href;
      if (!current || ![current.active, current.waiting, current.installing].some(worker => worker?.scriptURL === expected)) ended = !current;
      else if (current.pushManager) {
        const existing = await current.pushManager.getSubscription();
        ended = !existing || await existing.unsubscribe();
      }
    } catch { /* Server revocation is sufficient when browser cleanup is unavailable. */ }
    if (revoked || ended) {
      try { forgetBinding(binding); } catch { /* Device registration has already ended. */ }
    }
    return revoked || ended;
  });
}

export async function refreshMoiminWebPushBinding(actorId: string) {
  if (actorId) await refreshLocalConfig();
  if (!hasMoiminPushBinding(actorId)) return;
  try {
    const binding = readBinding();
    const base = new URL(import.meta.env?.BASE_URL ?? '/', window.location.origin);
    const registration = await navigator.serviceWorker.getRegistration(base.href);
    if (binding && (registration?.active?.scriptURL !== new URL(workerFile, base).href
      || !await registration.pushManager.getSubscription())) await disconnectMoiminWebPush(actorId, registration);
  } catch { /* A transient failure leaves the established subscription intact. */ }
}

/** Called before explicit account sign-out, while the server can still revoke its device. */
export async function clearMoiminPushBeforeSignOut() {
  if (reportDataMode) return;
  const binding = readBinding();
  if (binding) await disconnectMoiminWebPush(binding.actorId).catch(() => false);
}
