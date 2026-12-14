import { useState } from 'react';
import { AtSign, Bell, CalendarDays, ChevronRight, MessageSquareReply } from 'lucide-react';
import { ScreenHeader } from '../ScreenHeader';
import { AppMenuButton } from '../AppMenu';
import { ConversationInboxSections } from '../together/ConversationInboxView';
import type { ConversationNotification } from '../together/conversationNotifications';
import './group-notifications.css';

const alertKinds = {
  MENTION: { Icon: AtSign, label: '나를 태그' },
  REPLY: { Icon: MessageSquareReply, label: '내 대화에 답장' },
  NOTICE: { Icon: Bell, label: '공지' },
  ACTIVITY: { Icon: CalendarDays, label: '약속 공유' },
};
const alertTime = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Seoul' });

interface Props {
  items: ConversationNotification[];
  readIds: ReadonlySet<string>;
  signedIn: boolean;
  onOpen: (id: string) => void;
  onReadAll: () => void;
  onShowChats: () => void;
  onLogin: () => void;
  browserControls?: { enabled: boolean; busy: boolean; description: string; action?: () => void; upgrade?: () => void };
}

export default function GroupNotificationsView({ items, readIds, signedIn, onOpen, onReadAll, onShowChats, onLogin, browserControls }: Props) {
  const [filter, setFilter] = useState<'ALL' | 'MENTION' | 'UNREAD'>('ALL');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const unread = items.filter(item => !readIds.has(item.id)).length;
  const visible = items.filter(item => filter === 'ALL' || (filter === 'MENTION' ? item.type === 'MENTION' : !readIds.has(item.id)));

  return <div className="conversation-inbox group-notifications">
    <ScreenHeader title="대화함" actions={<>{signedIn && browserControls && <button type="button" className="group-notifications__settings-button" aria-label="브라우저 알림 설정" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(open => !open)}><Bell size={21} aria-hidden="true"/></button>}<AppMenuButton/></>}/>
    <ConversationInboxSections alertsOpen unread={unread} onChange={showAlerts => { if (!showAlerts) onShowChats(); }}/>
    <div className="conversation-inbox__body group-notifications__body">
      {!signedIn ? <section className="conversation-inbox__empty"><Bell size={27}/><h2>나를 태그한 대화와 공지</h2><p>로그인하면 내 모임과 약속의 알림을 볼 수 있어요.</p><button type="button" onClick={onLogin}>로그인</button></section> : <>
        {settingsOpen && browserControls && <section className="group-notifications__settings" aria-label="브라우저 알림 설정">
          <p>{browserControls.description}</p>
          <div className="group-notifications__settings-actions">
            {browserControls.upgrade && <button type="button" disabled={browserControls.busy} onClick={browserControls.upgrade}>앱을 닫아도 알림 받기</button>}
            {browserControls.action && <button type="button" disabled={browserControls.busy} onClick={browserControls.action}>{browserControls.busy ? '설정 확인 중…' : browserControls.enabled ? '브라우저 알림 끄기' : '브라우저 알림 켜기'}</button>}
          </div>
        </section>}
        <div className="group-notifications__toolbar">
          <div className="conversation-inbox__filters" role="group" aria-label="알림 종류">{([['ALL', '전체'], ['MENTION', '@ 멘션'], ['UNREAD', '안 읽음']] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
          {unread > 0 && <button type="button" className="group-notifications__read" onClick={onReadAll}>모두 읽음</button>}
        </div>
        {visible.length ? <ul className="group-notifications__list">{visible.map(item => {
          const { Icon, label } = alertKinds[item.type];
          const isUnread = !readIds.has(item.id);
          const context = item.groupName === item.roomTitle ? item.groupName : `${item.groupName} › ${item.roomTitle}`;
          return <li key={item.id}><button type="button" className="group-notifications__row" onClick={() => onOpen(item.id)}>
            <span className="group-notifications__icon" data-type={item.type}><Icon size={19} aria-hidden="true"/></span>
            <span className="group-notifications__copy"><small>{context}</small><strong>{item.senderName && (item.type === 'MENTION' || item.type === 'REPLY') ? `${item.senderName} · ${label}` : item.title}</strong>{item.preview && <span>{item.preview}</span>}<time dateTime={item.createdAt}>{alertTime.format(Date.parse(item.createdAt))}</time></span>
            {isUnread ? <span className="group-notifications__unread" aria-label="읽지 않은 알림"/> : <ChevronRight className="group-notifications__chevron" size={16} aria-hidden="true"/>}
          </button></li>;
        })}</ul> : <section className="conversation-inbox__empty"><Bell size={26}/><h2>{filter === 'MENTION' ? '나를 태그한 대화가 없어요' : filter === 'UNREAD' ? '새 알림을 모두 확인했어요' : '도착한 알림이 없어요'}</h2><p>{filter === 'ALL' ? '모임 공지와 대화에서 받은 멘션이 여기에 나타나요.' : '전체 알림에서 이전 알림을 볼 수 있어요.'}</p></section>}
      </>}
    </div>
  </div>;
}
