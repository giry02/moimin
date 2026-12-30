import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, ChevronRight } from 'lucide-react';
import { isRecord, requestJson } from '../serviceRequest';
import { formatCount, formatDate, invalidResponse } from './admin-api';

export type ChatRisk = 'URGENT' | 'REVIEW';
export const chatRiskLabel: Record<ChatRisk, string> = { URGENT: '긴급 확인', REVIEW: '검토 필요' };
export type ChatContextData = {
  roomName: string;
  messages: { id: string; body: string; authorName: string; createdAt: string; isTarget: boolean }[];
};
type ChatAlert = { id: string; groupName: string; reason: string; riskLevel: ChatRisk };
type ChatAlerts = { count: number; roomCount: number; latest: ChatAlert | null };

export function isChatRisk(value: unknown): value is ChatRisk {
  return value === 'URGENT' || value === 'REVIEW';
}

export function decodeChatContext(value: unknown): ChatContextData | null {
  if (value == null) return null;
  if (!isRecord(value) || typeof value.roomName !== 'string' || !Array.isArray(value.messages)) return invalidResponse();
  const messages = value.messages.map((message: unknown) => {
    if (!isRecord(message)) return invalidResponse();
    const { id, body, authorName, createdAt, isTarget } = message;
    if (typeof id !== 'string' || typeof body !== 'string' || typeof authorName !== 'string'
      || typeof createdAt !== 'string' || typeof isTarget !== 'boolean') return invalidResponse();
    return { id, body, authorName, createdAt, isTarget };
  });
  return { roomName: value.roomName, messages };
}

function decodeChatAlerts(value: unknown): ChatAlerts {
  if (!isRecord(value) || typeof value.count !== 'number' || !Number.isSafeInteger(value.count) || value.count < 0) {
    return invalidResponse();
  }
  const roomCount = typeof value.roomCount === 'number' && Number.isSafeInteger(value.roomCount) && value.roomCount > 0
    ? value.roomCount : 0;
  if (value.latest == null) return { count: value.count, roomCount, latest: null };
  if (!isRecord(value.latest)) return invalidResponse();
  const { id, groupName, reason, riskLevel } = value.latest;
  if (typeof id !== 'string' || typeof groupName !== 'string' || typeof reason !== 'string' || !isChatRisk(riskLevel)) {
    return invalidResponse();
  }
  return { count: value.count, roomCount, latest: { id, groupName, reason, riskLevel } };
}

export function useChatAlerts(enabled: boolean, checkAccess: (error: unknown) => boolean) {
  const [alerts, setAlerts] = useState<ChatAlerts | null>(null);
  const request = useRef<AbortController | null>(null);
  const refreshAlerts = useCallback(async (replacePending = true) => {
    if (!enabled || document.visibilityState !== 'visible') return;
    if (request.current && !replacePending) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = decodeChatAlerts(await requestJson('/api/admin/reports/alerts', { signal: controller.signal }));
      if (!controller.signal.aborted) setAlerts(next);
    } catch (error) {
      if (!controller.signal.aborted) checkAccess(error);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [enabled, checkAccess]);

  useEffect(() => {
    if (!enabled) {
      setAlerts(null);
      return;
    }
    const abort = () => {
      request.current?.abort();
      request.current = null;
    };
    const poll = () => void refreshAlerts(false);
    poll();
    const timer = window.setInterval(poll, 20000);
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('pagehide', abort);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('pagehide', abort);
      abort();
    };
  }, [enabled, refreshAlerts]);

  return { alerts: enabled ? alerts : null, refreshAlerts };
}

export function ChatAlertBanner({ alerts, disabled, open }: {
  alerts: ChatAlerts | null; disabled: boolean; open: (reportId?: string) => void;
}) {
  const latest = alerts?.latest;
  return <div className="admin-chat-alerts">
    <div role="status">
      {!!alerts?.count && <div className="admin-chat-alert-copy">
        <strong><Bell size={17} aria-hidden="true" />공개 채팅 자동 감지 {formatCount.format(alerts.count)}건{alerts.roomCount > 0 && ` · 모임 ${formatCount.format(alerts.roomCount)}곳`}</strong>
        {latest && <p><span className="admin-chat-risk" data-risk={latest.riskLevel}>{chatRiskLabel[latest.riskLevel]}</span>
          {latest.groupName} · {latest.reason}</p>}
      </div>}
    </div>
    {!!alerts?.count && <button type="button" className="admin-button" disabled={disabled} onClick={() => open(latest?.id)}>
      {latest ? '감지 건 검토' : '검토 대기 보기'}<ChevronRight size={16} aria-hidden="true" />
    </button>}
  </div>;
}

export function ChatContext({ data, automatic }: { data: ChatContextData; automatic: boolean }) {
  return <section className="admin-detail-section" aria-labelledby="admin-chat-context-title">
    <h3 id="admin-chat-context-title">앞뒤 대화</h3>
    <p className="admin-chat-room">{data.roomName}</p>
    {data.messages.length ? <ol className="admin-chat-context">{data.messages.map(message => <li key={message.id} data-target={message.isTarget}>
      <div className="admin-chat-context-meta">
        <strong>{message.authorName || '이름을 확인할 수 없는 회원'}</strong>
        <time dateTime={message.createdAt}>{formatDate(message.createdAt)}</time>
        {message.isTarget && <span className="admin-state">{automatic ? '감지된 메시지' : '신고된 메시지'}</span>}
      </div>
      <p className="admin-prewrap">{message.body || '표시할 텍스트가 없습니다.'}</p>
    </li>)}</ol> : <p className="admin-muted">표시할 앞뒤 대화가 없습니다.</p>}
  </section>;
}
