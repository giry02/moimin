import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readGroupBrowserNotificationStatus, enableGroupBrowserNotifications, disableGroupBrowserNotifications, showGroupBrowserNotification, subscribeGroupBrowserNotificationClicks } from '../src/group-site/groupBrowserNotifications.ts';

const origin = 'http://127.0.0.1:5216';
const workerUrl = origin + '/group-notifications-sw.js';
let actorCounter = 0;
async function browserFixture(run) {
  const originals = new Map(), values = new Map(), calls = [], shown = [];
  const replace = (name, value) => { originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  const control = { permission: 'default', ask: null, failRegister: false, failStorage: false, current: undefined };
  const active = Object.assign(new EventTarget(), { scriptURL: workerUrl, state: 'activated' });
  class Registration extends EventTarget {
    active = active; installing = null; waiting = null;
    async showNotification(title, options) { shown.push({ title, options }); }
    async getNotifications() { return []; }
  }
  const registration = new Registration();
  const serviceWorker = Object.assign(new EventTarget(), {
    async getRegistration() { calls.push('getRegistration'); return control.current; },
    async register(url, options) { calls.push({ register: url, options }); if (control.failRegister) throw new Error('Worker unavailable'); control.current = registration; return registration; },
  });
  class BrowserNotification {
    static get permission() { return control.permission; }
    static requestPermission() { calls.push('permission'); return control.ask ? control.ask() : Promise.resolve(control.permission = 'granted'); }
  }
  const window = Object.assign(new EventTarget(), {
    location: { origin },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { if (control.failStorage) throw new Error('Storage unavailable'); values.set(key, value); },
      removeItem: key => { if (control.failStorage) throw new Error('Storage unavailable'); values.delete(key); },
    },
  });
  replace('window', window); replace('navigator', { serviceWorker }); replace('Notification', BrowserNotification);
  replace('ServiceWorkerRegistration', Registration); replace('isSecureContext', true);
  try { await run({ actor: `browser-notification-actor-${++actorCounter}`, control, calls, shown, values, serviceWorker, registration, window }); }
  finally { for (const [name, descriptor] of originals) descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]; }
}

test('reading status never requests browser permission, registers or pretends remote push is connected', async () => {
  await browserFixture(async ({ actor, calls }) => {
    assert.deepEqual(readGroupBrowserNotificationStatus(actor), { supported: true, permission: 'default', enabled: false, remotePushConnected: false });
    assert.deepEqual(calls, []);
    const result = await showGroupBrowserNotification(actor);
    assert.equal(result.ok, false); assert.deepEqual(calls, []);
  });
});

test('explicit enable requests permission before any worker await and opts in only after activation', async () => {
  await browserFixture(async ({ actor, control, calls, values }) => {
    let grant; control.ask = () => new Promise(resolve => { grant = () => { control.permission = 'granted'; resolve('granted'); }; });
    const pending = enableGroupBrowserNotifications(actor);
    assert.deepEqual(calls, ['permission']); assert.equal(values.size, 0);
    grant(); const result = await pending;
    assert.equal(result.ok, true); assert.equal(result.status.enabled, true); assert.equal(result.status.remotePushConnected, false);
    assert.deepEqual(calls.at(-1), { register: workerUrl, options: { scope: '/', updateViaCache: 'none' } });
    assert.equal(readGroupBrowserNotificationStatus(actor + '-another').enabled, false);
  });
});

test('denied and dismissed permission never register a worker or persist an enabled preference', async () => {
  for (const permission of ['denied', 'default']) await browserFixture(async ({ actor, control, calls, values }) => {
    control.permission = permission; control.ask = () => Promise.resolve(permission);
    const result = await enableGroupBrowserNotifications(actor);
    assert.equal(result.ok, false); assert.equal(result.status.enabled, false); assert.equal(values.size, 0);
    assert.equal(calls.includes('getRegistration'), false);
  });
});

test('worker failures, another app worker and storage failures never report an enabled setup', async () => {
  for (const failure of ['worker', 'other-app', 'storage']) await browserFixture(async ({ actor, control, values, calls }) => {
    control.permission = 'granted'; control.failRegister = failure === 'worker'; control.failStorage = failure === 'storage';
    if (failure === 'other-app') control.current = { active: { scriptURL: origin + '/spotlog-offline-sw.js' } };
    const result = await enableGroupBrowserNotifications(actor);
    assert.equal(result.ok, false); assert.equal(result.status.enabled, false); assert.equal(values.size, 0);
    if (failure === 'other-app') assert.equal(calls.some(call => call.register), false);
  });
});

test('turning off while permission is pending prevents a late enable from writing the preference', async () => {
  await browserFixture(async ({ actor, control, values }) => {
    let grant; control.ask = () => new Promise(resolve => { grant = () => { control.permission = 'granted'; resolve('granted'); }; });
    const pending = enableGroupBrowserNotifications(actor);
    await disableGroupBrowserNotifications(actor); grant();
    assert.equal((await pending).ok, false); assert.equal(values.size, 0); assert.equal(readGroupBrowserNotificationStatus(actor).enabled, false);
  });
});

test('account abort never enables and local display accepts no private content or external link', async () => {
  await browserFixture(async ({ actor, shown, control }) => {
    const cancelled = new AbortController(); cancelled.abort();
    assert.equal((await enableGroupBrowserNotifications(actor, { signal: cancelled.signal })).ok, false);
    assert.equal(control.permission, 'default');
    assert.equal((await enableGroupBrowserNotifications(actor)).ok, true);
    assert.equal((await showGroupBrowserNotification(actor, { title: 'private author', body: 'secret message', url: 'https://untrusted.example' })).ok, true);
    assert.deepEqual(shown, [{ title: '스팟인모임', options: {
      body: '새 알림이 있어요. 알림함에서 확인해 주세요.', tag: 'spotlog-groups-inbox', data: { type: 'GROUP_INBOX', schemaVersion: 1 },
    } }]);
    await disableGroupBrowserNotifications(actor);
    assert.equal((await showGroupBrowserNotification(actor)).ok, false); assert.equal(shown.length, 1);
  });
});

test('unsupported or insecure browsers do not ask permission and a failed off write still stops this page', async () => {
  await browserFixture(async ({ actor, control, calls }) => {
    globalThis.isSecureContext = false;
    assert.equal((await enableGroupBrowserNotifications(actor)).ok, false); assert.deepEqual(calls, []);
    globalThis.isSecureContext = true;
    await enableGroupBrowserNotifications(actor); control.failStorage = true;
    const result = await disableGroupBrowserNotifications(actor);
    assert.equal(result.ok, false); assert.equal(result.status.enabled, false);
    assert.equal((await showGroupBrowserNotification(actor)).ok, false);
  });
});

test('inbox click messages accept only the same-origin notification worker and cleanup removes the listener', async () => {
  await browserFixture(async ({ serviceWorker }) => {
    let opened = 0; const unsubscribe = subscribeGroupBrowserNotificationClicks(() => opened++);
    const send = (source, fromOrigin = origin, data = { type: 'SPOTLOG_GROUP_OPEN_ALERTS', schemaVersion: 1 }) => {
      const event = new Event('message'); Object.assign(event, { source, origin: fromOrigin, data }); serviceWorker.dispatchEvent(event);
    };
    send({ scriptURL: 'https://untrusted.example/group-notifications-sw.js' });
    send({ scriptURL: workerUrl }, 'https://untrusted.example');
    send({ scriptURL: workerUrl }, origin, { type: 'SPOTLOG_GROUP_OPEN_ALERTS', schemaVersion: 2 });
    assert.equal(opened, 0); send({ scriptURL: workerUrl }); assert.equal(opened, 1);
    unsubscribe(); send({ scriptURL: workerUrl }); assert.equal(opened, 1);
  });
});

function notificationWorkerFixture(windows = []) {
  const listeners = new Map(), shown = [], opened = [];
  const self = { addEventListener: (name, callback) => listeners.set(name, callback),
    skipWaiting: async () => {}, registration: { scope: origin + '/', showNotification: async (title, options) => shown.push({ title, options }) },
    clients: { claim: async () => {}, matchAll: async () => windows, openWindow: async url => opened.push(url) },
  };
  vm.runInNewContext(readFileSync(new URL('../group-site/group-notifications-sw.js', import.meta.url), 'utf8'), { self, URL });
  const dispatch = async (name, extra = {}) => { let pending; listeners.get(name)(Object.defineProperties({ waitUntil: value => { pending = value; } }, Object.getOwnPropertyDescriptors(extra))); await pending; };
  return { listeners, shown, opened, dispatch };
}

test('the notification-only worker ignores push payload text and never intercepts fetches', async () => {
  const worker = notificationWorkerFixture();
  assert.equal(worker.listeners.has('fetch'), false);
  await worker.dispatch('push', { get data() { throw new Error('Payload must not be read'); } });
  assert.equal(worker.shown[0].title, '스팟인모임');
  assert.equal(worker.shown[0].options.body, '새 대화나 공지가 있어요. 대화함에서 확인해 주세요.');
});

test('a remote push opens the signed-in chat inbox and leaves a demo tab alone', async () => {
  const worker = notificationWorkerFixture([
    { url: origin + '/?demo=report#chats', focus: async () => { throw new Error('Must not focus sample data'); } },
  ]);
  await worker.dispatch('push');
  await worker.dispatch('notificationclick', { notification: { close() {}, data: worker.shown[0].options.data } });
  assert.deepEqual(worker.opened, [origin + '/#chats']);
});

test('notification click focuses an existing group tab without reloading its drafts or trusting payload URLs', async () => {
  const focused = [], messages = [];
  const worker = notificationWorkerFixture([
    { url: 'https://untrusted.example/', focus: async () => { throw new Error('Must not focus an external origin'); } },
    { url: origin + '/admin.html', focus: async () => { throw new Error('Must not focus another entry'); } },
    { url: origin + '/#group-fictional', focus: async () => focused.push(true), postMessage: value => messages.push(value) },
  ]);
  await worker.dispatch('notificationclick', { notification: { close() {}, data: { url: 'https://untrusted.example/secret' } } });
  assert.equal(focused.length, 1); assert.equal(messages[0].type, 'SPOTLOG_GROUP_OPEN_ALERTS'); assert.deepEqual(worker.opened, []);
  const missing = notificationWorkerFixture();
  await missing.dispatch('notificationclick', { notification: { close() {}, data: { url: 'https://untrusted.example' } } });
  assert.deepEqual(missing.opened, [origin + '/#chat-alerts']);
});
