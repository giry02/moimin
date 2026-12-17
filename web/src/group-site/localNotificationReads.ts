import type { ConversationNotification } from '../together/conversationNotifications.ts';

async function callNotificationReads(actorId: string, action: 'alert_reads' | 'alert_mark_read' | 'alert_feed', body: object, signal?: AbortSignal) {
  if (!actorId) return;
  try {
    const timeout = AbortSignal.timeout(6000);
    const response = await fetch('/api/rpc/moimin_' + action, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': actorId },
      body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) return await response.json();
  } catch { /* The browser retains its read markers during a transient disconnect. */ }
}

export async function loadLocalAlertFeed(actorId: string, signal: AbortSignal) {
  const value: unknown = await callNotificationReads(actorId, 'alert_feed', {}, signal);
  if (Array.isArray(value) && value.length <= 100 && value.every(item => item && typeof item.id === 'string'
      && typeof item.roomId === 'string' && typeof item.groupId === 'string' && typeof item.createdAt === 'string'
      && /^(groupchat|activitychat)-[a-z0-9_-]+$/i.test(item.route)
      && ['MENTION','REPLY','NOTICE'].includes(item.type))) return value as ConversationNotification[];
}

export async function loadLocalAlertReads(actorId: string, signal: AbortSignal) {
  const value: unknown = await callNotificationReads(actorId, 'alert_reads', {}, signal);
  if (Array.isArray(value) && value.length <= 300 && value.every(id => typeof id === 'string' && id.length <= 400)) {
    return (value as string[]).reverse();
  }
}

export async function saveLocalAlertReads(actorId: string, ids: string[]) {
  return (await callNotificationReads(actorId, 'alert_mark_read', { p_alert_ids: ids }))?.ok === true;
}
