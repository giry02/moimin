const preferencePrefix = 'spotlog.groups.browser-notifications.v1:';
const workerName = 'group-notifications-sw.js';
const notificationTag = 'spotlog-groups-inbox';
const operationVersions = new Map<string, number>();
const disabledInThisPage = new Set<string>();

export interface GroupBrowserNotificationStatus {
  supported: boolean;
  permission: NotificationPermission | 'unsupported';
  enabled: boolean;
  remotePushConnected: boolean;
}
export interface GroupBrowserNotificationResult {
  ok: boolean;
  status: GroupBrowserNotificationStatus;
  message?: string;
}
export interface GroupBrowserNotificationOptions { signal?: AbortSignal; test?: boolean; mutedRooms?: readonly string[] }

function validActor(actorId: string) { return typeof actorId === 'string' && actorId.trim().length > 0 && actorId.length <= 200; }
function preferenceKey(actorId: string) { return preferencePrefix + encodeURIComponent(actorId); }
function bumpOperation(actorId: string) {
  const version = (operationVersions.get(actorId) ?? 0) + 1;
  operationVersions.set(actorId, version); return version;
}
function supportIssue(): string | undefined {
  if (typeof window === 'undefined' || !globalThis.isSecureContext) return 'HTTPS 또는 localhost 주소에서 브라우저 알림을 사용할 수 있어요.';
  if (typeof Notification === 'undefined' || typeof navigator === 'undefined' || !('serviceWorker' in navigator)
      || typeof ServiceWorkerRegistration === 'undefined' || !('showNotification' in ServiceWorkerRegistration.prototype)) {
    return '이 브라우저에서는 알림을 사용할 수 없어요. 휴대폰에서는 지원 브라우저로 열거나 홈 화면에 추가한 뒤 확인해 주세요.';
  }
}
function targets() {
  const base = new URL(import.meta.env?.BASE_URL || '/', window.location.origin);
  if (base.origin !== window.location.origin || !base.pathname.endsWith('/')) throw new Error('알림 주소를 확인해 주세요.');
  return { base, worker: new URL(workerName, base) };
}
function ownsRegistration(registration: ServiceWorkerRegistration) {
  const expected = targets().worker.href;
  return [registration.active, registration.waiting, registration.installing].some(worker => worker?.scriptURL === expected);
}

/** This read never requests permission, registers a worker or contacts a push service. */
export function readGroupBrowserNotificationStatus(actorId: string): GroupBrowserNotificationStatus {
  const supported = !supportIssue();
  const permission = supported ? Notification.permission : 'unsupported';
  let enabled = false;
  if (supported && permission === 'granted' && validActor(actorId) && !disabledInThisPage.has(actorId)) {
    try { enabled = window.localStorage.getItem(preferenceKey(actorId)) === '1'; } catch { /* Unreadable storage never opts in. */ }
  }
  return { supported, permission, enabled, remotePushConnected: enabled && hasMoiminPushBinding(actorId) };
}
export async function refreshGroupBrowserNotificationStatus(actorId: string) {
  await refreshMoiminWebPushBinding(actorId);
  return readGroupBrowserNotificationStatus(actorId);
}
function result(actorId: string, ok: boolean, message?: string): GroupBrowserNotificationResult {
  return { ok, status: readGroupBrowserNotificationStatus(actorId), ...(message ? { message } : {}) };
}
function abortIfStale(actorId: string, version: number, signal?: AbortSignal) {
  if (signal?.aborted || operationVersions.get(actorId) !== version) throw new DOMException('Cancelled', 'AbortError');
}
function waitUntilActive(registration: ServiceWorkerRegistration, signal?: AbortSignal): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const observed = new Set<ServiceWorker>();
    const cleanup = () => {
      clearTimeout(timeout); signal?.removeEventListener('abort', abort);
      registration.removeEventListener('updatefound', inspect);
      for (const worker of observed) worker.removeEventListener('statechange', inspect);
    };
    const fail = (error: Error) => { cleanup(); reject(error); };
    const abort = () => fail(new DOMException('Cancelled', 'AbortError'));
    const inspect = () => {
      if (signal?.aborted) return abort();
      if (registration.active?.state === 'activated') { cleanup(); resolve(registration); return; }
      for (const worker of [registration.installing, registration.waiting, registration.active]) {
        if (worker && !observed.has(worker)) { observed.add(worker); worker.addEventListener('statechange', inspect); }
      }
    };
    const timeout = setTimeout(() => fail(new Error('브라우저 알림을 준비하지 못했어요. 잠시 뒤 다시 시도해 주세요.')), 8000);
    registration.addEventListener('updatefound', inspect);
    signal?.addEventListener('abort', abort, { once: true }); inspect();
  });
}
async function registrationForNotifications(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { base, worker } = targets();
  const current = await navigator.serviceWorker.getRegistration(base.href);
  signal?.throwIfAborted();
  if (current && !ownsRegistration(current)) throw new Error('이 주소에서 다른 앱의 알림을 사용 중이에요. 모임 전용 주소로 다시 열어 주세요.');
  const registration = current ?? await navigator.serviceWorker.register(worker.href, { scope: base.pathname, updateViaCache: 'none' });
  signal?.throwIfAborted();
  return waitUntilActive(registration, signal);
}

/** Invoke directly from the user's Enable button, before awaiting any other operation. */
export async function enableGroupBrowserNotifications(actorId: string, options: GroupBrowserNotificationOptions = {}): Promise<GroupBrowserNotificationResult> {
  if (!validActor(actorId)) return result(actorId, false, '로그인한 뒤 알림을 켜 주세요.');
  const unsupported = supportIssue();
  if (unsupported) return result(actorId, false, unsupported);
  const version = bumpOperation(actorId);
  try {
    abortIfStale(actorId, version, options.signal);
    // Permission must be requested within the button gesture, before worker/network awaits.
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    abortIfStale(actorId, version, options.signal);
    if (permission !== 'granted') return result(actorId, false, permission === 'denied'
      ? '브라우저 알림이 차단되어 있어요. 주소창의 사이트 설정에서 알림을 허용해 주세요.' : '알림 권한을 허용한 뒤 다시 켤 수 있어요.');
    const registration = await registrationForNotifications(options.signal);
    abortIfStale(actorId, version, options.signal);
    const remoteRequested = moiminWebPushConfigured() && moiminWebPushSupported();
    let backgroundUnavailable = false;
    if (remoteRequested) {
      try { await connectMoiminWebPush(actorId, registration, options.mutedRooms ?? [], options.signal); }
      catch {
        abortIfStale(actorId, version, options.signal);
        backgroundUnavailable = true;
      }
    }
    try {
      abortIfStale(actorId, version, options.signal);
      window.localStorage.setItem(preferenceKey(actorId), '1');
    } catch (error) {
      if (remoteRequested) await disconnectMoiminWebPush(actorId, registration);
      throw error;
    }
    disabledInThisPage.delete(actorId);
    return result(actorId, true, backgroundUnavailable ? '백그라운드 알림 연결에 실패했어요. 사이트가 열린 동안 브라우저 알림을 받으며, 설정에서 다시 연결할 수 있어요.' : undefined);
  } catch (error) {
    if (options.signal?.aborted || operationVersions.get(actorId) !== version) return result(actorId, false, '알림 설정을 적용하지 않았어요.');
    if (error instanceof DOMException) return result(actorId, false, error.name === 'NotAllowedError'
      ? '일반 브라우저 창에서 이 사이트의 알림을 허용한 뒤 다시 켜 주세요.'
      : '이 브라우저에서 백그라운드 알림을 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    return result(actorId, false, error instanceof Error && error.message ? error.message : '알림 설정을 저장하지 못했어요. 다시 시도해 주세요.');
  }
}

export async function disableGroupBrowserNotifications(actorId: string): Promise<GroupBrowserNotificationResult> {
  if (!validActor(actorId)) return result(actorId, false, '로그인한 계정을 확인해 주세요.');
  bumpOperation(actorId); disabledInThisPage.add(actorId);
  let saved = true;
  let disconnected = true;
  try { window.localStorage.removeItem(preferenceKey(actorId)); } catch { saved = false; }
  try {
    if (!supportIssue()) {
      const registration = await navigator.serviceWorker.getRegistration(targets().base.href);
      if (registration && ownsRegistration(registration)) {
        disconnected = await disconnectMoiminWebPush(actorId, registration);
        const notifications = await registration.getNotifications({ tag: notificationTag });
        for (const notification of notifications) notification.close();
      }
    }
  } catch { /* Turning off the local preference still succeeds if browser cleanup is unavailable. */ }
  if (!disconnected) return result(actorId, false, '서버 알림을 해제하지 못했어요. 연결을 확인하거나 이 사이트의 알림 권한을 꺼 주세요.');
  return result(actorId, saved, saved ? undefined : '이 화면의 알림은 껐지만 설정을 저장하지 못했어요. 다시 시도해 주세요.');
}

/** Local display only. Never subscribes, transmits a token, or exposes message/author/place text. */
export async function showGroupBrowserNotification(actorId: string, options: GroupBrowserNotificationOptions = {}): Promise<GroupBrowserNotificationResult> {
  if (!readGroupBrowserNotificationStatus(actorId).enabled) return result(actorId, false, '브라우저 알림을 먼저 켜 주세요.');
  const version = operationVersions.get(actorId) ?? 0;
  operationVersions.set(actorId, version);
  try {
    const registration = await registrationForNotifications(options.signal);
    abortIfStale(actorId, version, options.signal);
    if (!readGroupBrowserNotificationStatus(actorId).enabled) return result(actorId, false, '브라우저 알림이 꺼져 있어요.');
    await registration.showNotification('스팟인모임', {
      body: options.test ? '브라우저 알림이 켜져 있어요. 알림함을 열어 확인할 수 있어요.' : '새 알림이 있어요. 알림함에서 확인해 주세요.',
      tag: notificationTag, data: { type: 'GROUP_INBOX', schemaVersion: 1 },
    });
    return result(actorId, true);
  } catch { return result(actorId, false, '브라우저에 알림을 표시하지 못했어요. 알림함에서 확인해 주세요.'); }
}

/** Keeps an existing tab's in-memory drafts intact instead of reloading it on notification click. */
export function subscribeGroupBrowserNotificationClicks(onOpen: (route: 'chat-alerts' | 'chats') => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const receive = (event: MessageEvent) => {
    const source = event.source;
    if (event.origin !== window.location.origin || !source || !('scriptURL' in source)
        || source.scriptURL !== targets().worker.href || event.data?.schemaVersion !== 1) return;
    if (event.data.type === 'SPOTLOG_GROUP_OPEN_ALERTS') onOpen('chat-alerts');
    if (event.data.type === 'SPOTLOG_GROUP_OPEN_CHATS') onOpen('chats');
  };
  navigator.serviceWorker.addEventListener('message', receive);
  return () => navigator.serviceWorker.removeEventListener('message', receive);
}
import { connectMoiminWebPush, disconnectMoiminWebPush, hasMoiminPushBinding, moiminWebPushConfigured, moiminWebPushSupported, refreshMoiminWebPushBinding } from './moiminWebPush.ts';
