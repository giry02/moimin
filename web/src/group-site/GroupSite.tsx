import { isLocalBackend } from '../localBackend';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, CalendarDays, ChevronRight, CircleUserRound, Compass, House, LifeBuoy, ListChecks, LogIn, MapPin, MessageCircle, Plus, Sparkles, Store, Users } from 'lucide-react';
import { AppMenuButton, AppMenuContext } from '../AppMenu';
import { BottomSheet, replaceBottomSheetHistoryEntry } from '../BottomSheet';
import MyRegionSheet from '../MyRegionSheet';
import { ScreenHeader } from '../ScreenHeader';
import { ShareLinkActions } from '../ShareLinkActions';
import { useAccount } from '../accountContext';
import { useConsumerDensity } from '../consumerDensity';
import { activeRegion, myRegionStorageKey, readMyRegions } from '../discoveryRegionStore';
import { usePublicReview } from '../publicReview';
import type { Journey, Place } from '../data';
import { placeDisplayKind, placeDisplayKindLabels, placeDisplayKinds, placeDisplayLabel, type PlaceDisplayKind } from '../placeDisplayKind';
import { applyActivityPlaceAction, getActivityPlacesContext } from '../together/activityPlaces';
import { publicActivityTimeKey } from '../together/discovery';
import { isMember, type TogetherActivity } from '../together/model';
import ConversationInbox from '../together/ConversationInboxView';
import { resolveConversationNotification, selectConversationNotifications, type ConversationNotification } from '../together/conversationNotifications';
import { PublicGroupHome } from '../together/GroupDiscovery';
import { createConversationInboxView } from '../together/conversationInboxState';
import type { GroupDiscoveryFilters } from '../together/groupDiscoveryModel';
import { createPublicActivityIntent } from '../together/publicActivityIntent';
import { createTogetherRepository } from '../together/repository';
import { createMoiminCloudRepository, moiminCloudEnabled, type GroupChange } from '../together/moiminCloudGroups';
import TemporaryRoomForm from '../together/TemporaryRoomForm';
import { createTemporaryRoom, type TemporaryRoomInput } from '../together/temporaryRooms';
import { isTogetherWorkspaceSwitch } from '../together/workspaceNavigation';
import { createVisitGuidePublicStore, reconcileVisitGuidePublicStore } from '../together/visitGuideStorage';
import { placeSearchActionLabel, planningAiAvailable as configuredPlanningAi } from '../planningAiAvailability';
import { useAiRuntimeStatus } from '../aiRuntimeStatus';
import { customerStorage, reportDataMode, reportSampleMode, reportSampleStorageKey } from '../reportSample';
import GroupNotificationsView from './GroupNotificationsView';
import HomeAppointments, { initialHomeAppointmentView } from './HomeAppointments';
import KakaoBusinessSearch from './KakaoBusinessSearch';
import { KakaoBusinessRegistrationContext, isKakaoPlaceUrl } from './kakaoBusinessRegistration';
import VenuePreferenceControls, { VenueVisitControl, VenuePreferenceContext, useAccountVenuePreference } from '../venuePreference';
import SavedPlaceAppointmentPicker from './SavedPlaceAppointmentPicker';
import { selectHomeAppointments } from './homeAppointmentModel';
import { disableGroupBrowserNotifications, enableGroupBrowserNotifications, readGroupBrowserNotificationStatus, refreshGroupBrowserNotificationStatus, showGroupBrowserNotification, subscribeGroupBrowserNotificationClicks } from './groupBrowserNotifications';
import { moiminWebPushConfigured, moiminWebPushSupported, syncMoiminPushMutedRooms } from './moiminWebPush';
import { loadLocalAlertFeed, loadLocalAlertReads, saveLocalAlertReads } from './localNotificationReads';
import { useAccountBookmarks } from './useAccountBookmarks';

const TogetherApp = lazy(() => import('../together/TogetherApp'));
const PlaceAssistant = lazy(() => import('../PlaceAssistantSheet'));
const PlaceDetail = lazy(() => import('../together/ActivityPlacesRoute').then(module => ({ default: module.ActivityPlaceDetail })));
const MemberSupport = lazy(() => import('./MemberSupport'));
const PartnerCommerce = lazy(() => import('./PartnerCommerce'));
const noPersonalJourneys: Journey[] = [];
const tabs = [
  { route: 'home', label: '홈', Icon: House },
  { route: 'together-find', label: '모임 찾기', Icon: Compass },
  { route: 'together', label: '내 모임', Icon: Users },
  { route: 'chats', label: '대화함', Icon: MessageCircle },
  { route: 'profile', label: '마이', Icon: CircleUserRound },
] as const;
const siteShortcuts = [
  { route: 'ai-places', label: placeSearchActionLabel, Icon: MapPin },
  { route: 'business-search', label: '카카오 업체 검색', Icon: MapPin },
  { route: 'together-picks', label: '관심 약속', Icon: Bookmark },
  { route: 'together-calendar', label: '함께하는 캘린더', Icon: CalendarDays },
  { route: 'together-invites', label: '초대·가입 신청', Icon: LogIn },
  { route: 'together-tasks', label: '내 할 일', Icon: ListChecks },
  { route: 'together-oneoff', label: '일회성 모임', Icon: Users },
  { route: 'saved', label: '저장한 장소', Icon: MapPin },
] as const;

const rootRoutes = new Set<string>([...tabs.map(tab => tab.route), 'chat-alerts', 'together-oneoff']);
const siteRoute = /^(?:home|chats|chat-alerts|profile|support|partners|saved|ai-places|business-search|together(?:-find|-oneoff|-plan-group|-picks|-calendar|-invites|-tasks|-shares)?|(?:group|groupboard|groupalbum|groupchat|groupsummary|activity|activitychat|activitysummary|activitysettlement)-[a-z0-9_-]+|visit-guide-[a-f0-9]{64})$/i;
const groupLink = /^group-[a-z0-9_-]+$/i;
const readRoute = () => {
  const url = new URL(window.location.href);
  const shared = url.searchParams.get('share');
  const route = url.hash.slice(1) || (shared && groupLink.test(shared) ? shared : 'home');
  return siteRoute.test(route) ? route : 'home';
};
const storage = () => { try { return customerStorage(); } catch { return null; } };
const alertReadKey = (actor: string) => `spotlog.groups.alerts.read.v1:${encodeURIComponent(actor)}`;
const emptyAlertReadIds = new Set<string>();
const readAlertIds = (actor: string) => {
  if (!actor) return emptyAlertReadIds;
  try {
    const value: unknown = JSON.parse(storage()?.getItem(alertReadKey(actor)) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(-300) : []);
  } catch { return new Set<string>(); }
};

function readCatalog(value: unknown): Place[] {
  if (!Array.isArray(value) || value.length > 1000) return [];
  const isPlace = (row: unknown): row is Place => {
    if (!row || typeof row !== 'object') return false;
    const place = row as Record<string, unknown>;
    return typeof place.id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(place.id)
      && ['LANDMARK', 'STAY', 'FOOD', 'CAFE', 'SHOP', 'LEISURE'].includes(String(place.kind))
      && ['name', 'area', 'address', 'image', 'description', 'note', 'duration'].every(field => typeof place[field] === 'string')
      && typeof place.lat === 'number' && Math.abs(place.lat) <= 90
      && typeof place.lng === 'number' && Math.abs(place.lng) <= 180 && !place.personal;
  };
  return value.filter(isPlace);
}

export default function GroupSite() {
  useConsumerDensity();
  const aiRuntime = useAiRuntimeStatus();
  const planningAiAvailable = configuredPlanningAi && (!aiRuntime.managed || Boolean(aiRuntime.capabilities?.planningConfigured));
  const placeActionLabel = aiRuntime.managed && !aiRuntime.capabilities?.planningConfigured && !aiRuntime.capabilities?.venueAnswerConfigured ? '장소 추천·기록 검색' : placeSearchActionLabel;
  const shortcuts = siteShortcuts.map(item => item.route==='ai-places' ? {...item,label:placeActionLabel} : item);
  const account = useAccount()!;
  const { catalog: bundledPlaces } = usePublicReview();
  const member = account.session.state === 'SIGNED_IN' ? account.session.user : null;
  const uid = member?.id ?? '';
  const catalogActor = useRef(uid); catalogActor.current = uid;
  const [scopedCatalog, setScopedCatalog] = useState<{ actor: string; places: Place[]; hidden: string[] }>({ actor: '', places: [], hidden: [] });
  const serverPlaces = scopedCatalog.actor === uid ? scopedCatalog.places : [];
  const hiddenPlaces = scopedCatalog.actor===uid ? scopedCatalog.hidden : undefined;
  const catalogGeneration = useRef(0);
  useEffect(() => {
    if (!isLocalBackend() || account.status !== 'READY') return;
    const request = new AbortController();
    const refreshCatalog = async () => {
      const generation = ++catalogGeneration.current;
      try {
        const options:RequestInit={signal:request.signal,credentials:'same-origin',cache:'no-store'};
        const [response,policy]=await Promise.all([fetch('/api/catalog/places',options),fetch('/api/catalog/place-controls',options).catch(()=>null)]);
        if (!response.ok) return;
        const data = readCatalog(await response.json());
        const controls=policy?.ok?await policy.json().catch(()=>null):null;
        const hidden=Array.isArray(controls?.hiddenIds)?controls.hiddenIds.filter((id:unknown):id is string=>typeof id==='string'&&/^[a-z0-9_-]{1,128}$/i.test(id)):undefined;
        if (!request.signal.aborted && generation === catalogGeneration.current && catalogActor.current === uid) setScopedCatalog(previous=>({actor:uid,places:data,hidden:hidden??(previous.actor===uid?previous.hidden:[])}));
      } catch { /* Keep the bundled/last permitted catalog while the API is unavailable. */ }
    };
    void refreshCatalog();
    window.addEventListener('focus', refreshCatalog);
    window.addEventListener('moimin-place-catalog-updated', refreshCatalog);
    return () => { request.abort(); window.removeEventListener('focus', refreshCatalog); window.removeEventListener('moimin-place-catalog-updated', refreshCatalog); };
  }, [uid, account.status]);
  async function registerBusiness(selectionToken: string, signal: AbortSignal) {
    if (!uid) throw new Error('로그인 상태를 확인해 주세요.');
    const response = await fetch('/api/business/register', { method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': uid }, body: JSON.stringify({ selectionToken }) });
    if (!response.ok) throw new Error(response.status === 401 ? '로그인 상태를 확인해 주세요.' : response.status === 429 ? '등록 요청이 많아요. 잠시 뒤 다시 시도해 주세요.' : '업체 정보를 등록하지 못했어요. 검색한 결과를 다시 확인해 주세요.');
    const data = await response.json();
    const place = readCatalog([data?.place])[0];
    if (!place || place.source !== 'KAKAO' || signal.aborted || catalogActor.current !== uid) throw new Error('현재 계정의 업체 정보를 다시 확인해 주세요.');
    ++catalogGeneration.current;
    setScopedCatalog(previous => ({ actor: uid, places: [...(previous.actor === uid ? previous.places.filter(item => item.id !== place.id) : []), place],hidden:previous.actor===uid?previous.hidden:[] }));
    return place;
  }
  const places = useMemo(() => {
    const excluded=new Set(hiddenPlaces??[]);
    if (!serverPlaces.length) return bundledPlaces.filter(place=>!excluded.has(place.id));
    const bundled = new Map(bundledPlaces.map(place => [place.id, place]));
    const merged = new Map(serverPlaces.map(place => {
      const existing = bundled.get(place.id);
      // The desktop and Android catalog exports use different paths for images.
      const image = existing?.image || (/^media\/catalog\/[a-z0-9_./-]+$/i.test(place.image) ? '/' + place.image : '');
      const verifiedPosition = place.locationVerified === true || Boolean(place.locationVerified!==false&&existing?.locationVerified && existing.lat === place.lat && existing.lng === place.lng);
      const next: Place = {
        ...existing, id: place.id, kind: place.kind, name: place.name, area: place.area,
        address: place.address || existing?.address || '', lat: place.lat, lng: place.lng, locationVerified: verifiedPosition, description: place.description,
        note: place.note, duration: place.duration, image,
        ...(place.source === 'KAKAO' && isKakaoPlaceUrl(place.url) ? { source: place.source, providerId: place.providerId, url: place.url,
          phone: place.phone, tags: place.tags, verifiedAt: place.verifiedAt, locationVerified: verifiedPosition } : {}),
      };
      return [next.id, next];
    }));
    for (const entry of bundled) if (!merged.has(entry[0])) merged.set(...entry);
    return [...merged.values()].filter(place=>!excluded.has(place.id));
  }, [bundledPlaces, serverPlaces,hiddenPlaces]);
  const viewer = member ? { id: uid, name: member.displayName } : null;
  const regionOwner = uid || 'guest-device';
  const ragPreference = useAccountVenuePreference(isLocalBackend() && account.status === 'READY' ? uid : '');
  const localRepository = useMemo(() => createTogetherRepository(uid, member?.displayName ?? '', places, undefined, {
    window, document, receiveBackgroundUpdates: () => readGroupBrowserNotificationStatus(uid).enabled,
  }), [uid, member?.displayName]);
  const cloudGroups = useMemo(() => moiminCloudEnabled() ? createMoiminCloudRepository(localRepository, uid) : undefined, [localRepository, uid]);
  const repository = cloudGroups ?? localRepository;
  const state = useSyncExternalStore(repository.subscribe, repository.getSnapshot, repository.getSnapshot);
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    if (!cloudGroups || account.status !== 'READY') return;
    const groupId = /^group(?:chat|board|album|summary)?-(?!invite-)([a-z0-9_-]+)$/i.exec(route)?.[1];
    const activityId = /^activity(?:chat|summary|settlement)?-([a-z0-9_-]+)$/i.exec(route)?.[1];
    let stream: EventSource | undefined;
    let debounce: number | undefined;
    let initial: number | undefined;
    let pending: GroupChange | undefined;
    let ended = false;
    const refresh = () => {
      window.clearTimeout(initial);
      if (!ended && document.visibilityState === 'visible') {
        void cloudGroups.refresh(groupId, activityId);
        window.dispatchEvent(new Event('moimin-place-catalog-updated'));
        window.dispatchEvent(new Event('moimin-alert-feed-updated'));
      }
    };
    const onMessage = (event: MessageEvent<string>) => {
      if (ended) return;
      let change: GroupChange;
      try { change = JSON.parse(event.data); } catch { return; }
      if (!change || typeof change.kind !== 'string' || change.kind === 'connected') return;
      if (change.kind === 'signed-out') {
        ended = true;
        stream?.close();
        window.clearTimeout(debounce);
        void cloudGroups.invalidate(change);
        window.dispatchEvent(new Event('moimin-session-changed'));
        return;
      }
      if (change.kind === 'alert-read') {
        window.dispatchEvent(new Event('moimin-alert-reads-updated'));
        return;
      }
      if (change.kind === 'support-updated') {
        window.dispatchEvent(new Event('moimin-support-updated'));
        return;
      }
      if (change.kind === 'moderation') window.dispatchEvent(new CustomEvent('moimin-content-moderated', { detail: change.groupId }));
      // Collapse bursts into a single delta. Mixed changes need one fresh window.
      if (pending) {
        if (pending.kind !== change.kind || pending.groupId !== change.groupId || pending.activityId !== change.activityId) pending = {};
        return;
      }
      pending = change;
      debounce = window.setTimeout(() => {
        const next = pending;
        pending = undefined;
        if (!ended && next) {
          void cloudGroups.invalidate(next);
          if (!next.kind || ['create-appointment','create-standalone','edit-appointment','activity-place','group-place','approve','join','leave','block','refresh','account-deleted'].includes(next.kind)) window.dispatchEvent(new Event('moimin-place-catalog-updated'));
          if (!next.kind || ['send','post','delete-message','delete-post','approve','decline','block','leave','refresh','moderation','account-deleted'].includes(next.kind)) {
            window.dispatchEvent(new Event('moimin-alert-feed-updated'));
          }
        }
      }, 180);
    };
    const connect = () => {
      if (ended || document.visibilityState !== 'visible') return;
      if (!uid || !isLocalBackend() || typeof EventSource === 'undefined') { refresh(); return; }
      if (stream && stream.readyState !== EventSource.CLOSED) return;
      const params = new URLSearchParams({ actorId: uid });
      if (groupId) params.set('groupId', groupId);
      if (activityId) params.set('activityId', activityId);
      stream = new EventSource('/api/events?' + params);
      let resumable = false;
      stream.addEventListener('checkpoint', () => { resumable = true; });
      stream.onmessage = onMessage;
      // The cloud checkpoint covers reconnect gaps. Local streams need a fresh snapshot.
      stream.onopen = () => { if (!resumable) refresh(); };
      stream.onerror = () => {
        if (stream?.readyState === EventSource.CLOSED) refresh();
      };
      initial = window.setTimeout(refresh, 1200);
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') connect();
      else {
        stream?.close();
        stream = undefined;
        window.clearTimeout(initial);
        window.clearTimeout(debounce);
        pending = undefined;
      }
    };
    connect();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', connect);
    return () => {
      ended = true;
      stream?.close();
      window.clearTimeout(initial);
      window.clearTimeout(debounce);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', connect);
    };
  }, [cloudGroups, route, uid, account.status]);
  const [homeAppointmentView, setHomeAppointmentView] = useState(initialHomeAppointmentView);
  const content = useRef<HTMLElement>(null);
  const [filters, setFilters] = useState<GroupDiscoveryFilters>({ useMyRegion: true });
  const [savedRegion, setSavedRegion] = useState(() => readMyRegions(storage(), regionOwner).state);
  const [regionOpen, setRegionOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [share, setShare] = useState<{ id: string; name: string } | null>(null);
  const [temporary, setTemporary] = useState<{ input: TemporaryRoomInput; venueId?: string } | null>(null);
  const oneOffRequest = useRef<{ fingerprint: string; groupId: string; activityId: string; payload: Record<string, unknown> } | null>(null);
  const [detail, setDetail] = useState<Place | null>(null);
  const [usingSavedPlace, setUsingSavedPlace] = useState<Place | null>(null);
  const [venueCreationRequest, setVenueCreationRequest] = useState<{ id: string; actorId: string; groupId: string; place: Place } | null>(null);
  const bookmarkController = useAccountBookmarks(account.status === 'READY' ? uid : '', isLocalBackend(), storage);
  const bookmarks = bookmarkController.ids;
  const [savedKind, setSavedKind] = useState<PlaceDisplayKind | 'ALL'>('ALL');
  const [inbox, setInbox] = useState(() => createConversationInboxView(uid));
  const [alertRead, setAlertRead] = useState(() => ({ actor: uid, ids: readAlertIds(uid) }));
  const pendingAlertReads = useRef({ actor: uid, ids: new Set<string>(), sending:false });
  const alertOpenRequest = useRef<AbortController | null>(null);
  const [serverAlertFeed, setServerAlertFeed] = useState<{ actor: string; items: ConversationNotification[] }>({ actor: uid, items:[] });
  const [alertTarget, setAlertTarget] = useState<{ nonce: string; actorId: string; route: string; id: string } | null>(null);
  const [browserSettings, setBrowserSettings] = useState(() => readGroupBrowserNotificationStatus(uid));
  const [browserBusy, setBrowserBusy] = useState(false);
  const browserRequest = useRef<AbortController | null>(null);
  const seenAlerts = useRef<{ actor: string; since: number; ids: Set<string> } | null>(null);
  const [toast, setToast] = useState('');
  const notificationItems = useMemo(() => {
    const local = selectConversationNotifications(state,uid);
    if (!isLocalBackend() || serverAlertFeed.actor !== uid) return local;
    const sharedGroups = new Set(state.groups.filter(group => group.sourceKind === 'SERVER').map(group => group.id));
    return [...serverAlertFeed.items, ...local.filter(item => !sharedGroups.has(item.groupId))]
      .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).slice(0,100);
  }, [state, uid, serverAlertFeed]);
  const currentReadIds = alertRead.actor === uid ? alertRead.ids : emptyAlertReadIds;
  const unreadAlerts = notificationItems.filter(item => !currentReadIds.has(item.id)).length;

  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener('popstate', update);
    window.addEventListener('hashchange', update);
    return () => { window.removeEventListener('popstate', update); window.removeEventListener('hashchange', update); };
  }, []);
  useLayoutEffect(() => { content.current?.scrollTo(0, route === 'chats' && inbox.actorId === uid ? inbox.scrollTop : 0); }, [route]);
  useEffect(() => {
    setSavedRegion(readMyRegions(storage(), regionOwner).state);
    setHomeAppointmentView(initialHomeAppointmentView);
    setSavedKind('ALL');
    setInbox(createConversationInboxView(uid));
    setAlertRead({ actor: uid, ids: readAlertIds(uid) });
    pendingAlertReads.current = { actor: uid, ids: new Set(), sending:false };
    alertOpenRequest.current?.abort(); alertOpenRequest.current = null;
    setServerAlertFeed({ actor:uid, items:[] });
    setAlertTarget(null);
    setBrowserSettings(readGroupBrowserNotificationStatus(uid));
    browserRequest.current?.abort(); browserRequest.current = null;
    setBrowserBusy(false);
    oneOffRequest.current = null;
    setRegionOpen(false); setTemporary(null); setDetail(null); setUsingSavedPlace(null); setVenueCreationRequest(null); setShare(null); setToast('');
  }, [regionOwner, uid]);
  useEffect(() => {
    const scopedKey = (key: string) => reportDataMode ? reportSampleStorageKey(key) : key;
    const regionKey = scopedKey(myRegionStorageKey(regionOwner));
    const alertsKey = uid ? scopedKey(alertReadKey(uid)) : null;
    const syncStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      if (event.key === null || event.key === regionKey) {
        const next = readMyRegions(storage(), regionOwner);
        if (next.status === 'ready') setSavedRegion(next.state);
      }
      if (uid && (event.key === null || event.key === alertsKey)) setAlertRead({ actor: uid, ids: readAlertIds(uid) });
      if (event.key === null || event.key.startsWith('spotlog.groups.browser-notifications.') || event.key.startsWith('spotlog.moimin.web-push.')) {
        setBrowserSettings(readGroupBrowserNotificationStatus(uid));
      }
    };
    let active = true;
    const syncPermission = () => { void refreshGroupBrowserNotificationStatus(uid).then(status => { if (active) setBrowserSettings(status); }); };
    syncPermission();
    window.addEventListener('storage', syncStorage);
    window.addEventListener('focus', syncPermission);
    return () => { active = false; window.removeEventListener('storage', syncStorage); window.removeEventListener('focus', syncPermission); };
  }, [regionOwner, uid]);
  const viewingAlerts = route === 'chat-alerts';
  useEffect(() => {
    if (!uid || !isLocalBackend()) return;
    const request = new AbortController();
    let refreshing = false;
    let loadingFeed = false;
    let reloadFeed = false;
    const refreshFeed = async () => {
      if (loadingFeed) { reloadFeed = true; return; }
      loadingFeed = true;
      try {
        const items = await loadLocalAlertFeed(uid,request.signal);
        if (!request.signal.aborted && items) setServerAlertFeed({ actor:uid,items });
      } finally {
        loadingFeed = false;
        if (reloadFeed && !request.signal.aborted) { reloadFeed = false; void refreshFeed(); }
      }
    };
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        await flushAlertReads(uid);
        const ids = await loadLocalAlertReads(uid, request.signal);
        if (!request.signal.aborted && ids) storeAlertReads(uid, ids);
      } finally { refreshing = false; }
    };
    const refreshAll = () => { void refresh(); void refreshFeed(); };
    refreshAll();
    window.addEventListener('focus', refreshAll);
    window.addEventListener('online', refreshAll);
    window.addEventListener('moimin-alert-reads-updated', refresh);
    window.addEventListener('moimin-alert-feed-updated', refreshFeed);
    return () => {
      request.abort();
      window.removeEventListener('focus', refreshAll);
      window.removeEventListener('online', refreshAll);
      window.removeEventListener('moimin-alert-reads-updated', refresh);
      window.removeEventListener('moimin-alert-feed-updated', refreshFeed);
    };
  }, [uid, viewingAlerts]);
  useEffect(() => {
    const current = seenAlerts.current;
    if (!current || current.actor !== uid) {
      seenAlerts.current = { actor: uid, since: Date.now(), ids: new Set(notificationItems.map(item => item.id)) };
      return;
    }
    const newlyReceived = notificationItems.some(item => !current.ids.has(item.id) && Date.parse(item.createdAt) >= current.since
      && !currentReadIds.has(item.id) && !state.mutedRooms.includes(item.roomId));
    current.ids = new Set(notificationItems.map(item => item.id));
    if (uid && newlyReceived && !browserSettings.remotePushConnected && document.visibilityState === 'hidden') {
      const controller = new AbortController();
      void showGroupBrowserNotification(uid, { signal: controller.signal });
      return () => controller.abort();
    }
  }, [uid, notificationItems, currentReadIds, state.mutedRooms, browserSettings.remotePushConnected]);
  useEffect(() => subscribeGroupBrowserNotificationClicks(destination => navigate(destination)), [route, repository, uid]);
  useEffect(() => {
    if (!uid || !browserSettings.remotePushConnected) return;
    let active = true;
    const sync = () => { void syncMoiminPushMutedRooms(uid, state.mutedRooms).then(ok => {
      if (!ok && active) setToast('서버 알림 설정을 동기화하지 못했어요. 연결을 확인해 주세요.');
    }); };
    sync();
    window.addEventListener('online', sync);
    return () => { active = false; window.removeEventListener('online', sync); };
  }, [uid, browserSettings.remotePushConnected, state.mutedRooms]);
  useEffect(() => {
    if (!uid) return;
    const currentStorage = storage();
    if (!currentStorage) return;
    try { reconcileVisitGuidePublicStore(state, places, createVisitGuidePublicStore(currentStorage)); }
    catch { setToast('방문 안내 링크를 갱신하지 못했어요. 공유 상태를 다시 확인해 주세요.'); }
  }, [state, places, uid]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const localRegion = savedRegion.owner === regionOwner ? activeRegion(savedRegion) : null;
  const regionLabel = localRegion ? [localRegion.region, localRegion.district, localRegion.neighborhood].filter(Boolean).join(' ') : '';
  const effectiveFilters = filters.useMyRegion ? { ...filters, region: localRegion?.region, district: localRegion?.district, neighborhood: localRegion?.neighborhood } : filters;
  const homeAppointments = route === 'home' ? selectHomeAppointments(state, uid) : [];
  const savedPlaces = route === 'saved' && viewer ? places.filter(place => bookmarks.includes(place.id) && !place.personal) : [];
  const visibleSavedPlaces = savedKind==='ALL'?savedPlaces:savedPlaces.filter(place=>placeDisplayKind(place)===savedKind);
  const savedPlaceOptions = usingSavedPlace ? state.activities.flatMap(activity => {
    try {
      const { group, canEdit } = getActivityPlacesContext(state, uid, { groupId: activity.groupId, activityId: activity.id });
      return canEdit ? [{ activity, groupName: group.name }] : [];
    } catch { return []; }
  }).sort((a, b) => publicActivityTimeKey(a.activity.date, a.activity.startTime).localeCompare(publicActivityTimeKey(b.activity.date, b.activity.startTime))) : [];

  function navigate(target: string, nextFilters?: GroupDiscoveryFilters, replace = false) {
    if (!siteRoute.test(target)) return;
    if (nextFilters) setFilters(nextFilters);
    setMenu(false);
    if (target === route) return;
    const url = new URL(window.location.href);
    url.hash = target;
    url.searchParams.delete('share');
    if (replaceBottomSheetHistoryEntry({ groupSite: true }, url)) {
      setRoute(target);
      return;
    }
    if (replace || isTogetherWorkspaceSwitch(repository.getSnapshot(), uid, route, target)) {
      window.history.replaceState(window.history.state, '', url);
    } else {
      window.history.pushState({ groupSite: true }, '', url);
    }
    setRoute(target);
  }
  function back(fallback: string) {
    if (window.history.state?.groupSite) window.history.back();
    else navigate(siteRoute.test(fallback) ? fallback : 'together', undefined, true);
  }
  function storeAlertReads(actor: string, ids: string[]) {
    const local = readAlertIds(actor);
    const next = new Set([...new Set([...local, ...ids])].slice(-300));
    try { storage()?.setItem(alertReadKey(actor), JSON.stringify([...next])); } catch { /* Current view still reflects the selection. */ }
    setAlertRead(previous => ({ actor, ids: new Set([...new Set([
      ...(previous.actor === actor ? previous.ids : []), ...next,
    ])].slice(-300)) }));
  }
  async function flushAlertReads(actor: string) {
    const pending = pendingAlertReads.current;
    if (pending.actor !== actor || pending.sending || !pending.ids.size) return;
    pending.sending = true;
    try {
      while (pending === pendingAlertReads.current && pending.ids.size) {
        const batch = [...pending.ids].slice(0,100);
        if (!await saveLocalAlertReads(actor,batch)) break;
        batch.forEach(id => pending.ids.delete(id));
      }
    } finally { pending.sending = false; }
  }
  function markAlertsRead(ids: string[]) {
    if (!uid || !ids.length) return;
    storeAlertReads(uid, ids);
    if (!isLocalBackend() || pendingAlertReads.current.actor !== uid) return;
    for (const id of ids) pendingAlertReads.current.ids.add(id);
    void flushAlertReads(uid);
  }
  async function openAlert(id: string) {
    const request = new AbortController();
    alertOpenRequest.current?.abort();
    alertOpenRequest.current = request;
    try {
      let notification = resolveConversationNotification(repository.getSnapshot(),uid,id);
      if (isLocalBackend() && cloudGroups && serverAlertFeed.items.some(item => item.id === id)) {
        notification = (await loadLocalAlertFeed(uid,request.signal))?.find(item => item.id === id) ?? null;
        if (notification && !request.signal.aborted && !await cloudGroups.refresh(notification.groupId,notification.activityId)) notification = null;
      }
      if (request.signal.aborted || readRoute() !== 'chat-alerts') return;
      if (!notification) { setToast('현재 볼 수 있는 알림인지 다시 확인해 주세요.'); return; }
      markAlertsRead([id]);
      setAlertTarget({ nonce: crypto.randomUUID(), actorId: uid, route: notification.route, id });
      navigate(notification.route);
    } finally {
      if (alertOpenRequest.current === request) alertOpenRequest.current = null;
    }
  }
  async function changeBrowserNotifications(upgrade = false) {
    if (!uid || browserRequest.current) return;
    const controller = new AbortController();
    browserRequest.current = controller;
    setBrowserBusy(true);
    try {
      const next = browserSettings.enabled && !upgrade ? await disableGroupBrowserNotifications(uid)
        : await enableGroupBrowserNotifications(uid, { signal: controller.signal, mutedRooms: state.mutedRooms });
      if (!controller.signal.aborted) {
        setBrowserSettings(next.status);
        if (next.message) setToast(next.message);
      }
    } catch {
      if (!controller.signal.aborted) setToast('브라우저 알림 설정을 다시 확인해 주세요.');
    } finally {
      if (browserRequest.current === controller) { browserRequest.current = null; setBrowserBusy(false); }
    }
  }
  async function writeBookmark(placeId: string, toggle = false) {
    if (!account.requireMember('로그인하면 저장한 장소를 다시 볼 수 있어요.')) { setDetail(null); return; }
    if (!places.some(place => place.id === placeId && !place.personal)) {
      setToast('이 장소를 저장할 수 없어요.');
      return;
    }
    try {
      const remove = await bookmarkController.save(placeId, toggle);
      if (catalogActor.current === uid) {
        setToast(remove ? '저장한 장소에서 뺐어요.' : '마이의 저장한 장소에 담았어요.');
        ragPreference?.track({action:remove ? 'UNSAVE' : 'SAVE', placeId});
      }
    } catch { if (catalogActor.current === uid) setToast('저장 상태를 바꾸지 못했어요. 연결을 확인해 주세요.'); }
  }
  async function saveRegisteredBusiness(place: Place) {
    if (catalogActor.current !== uid || place.source !== 'KAKAO') throw new Error('현재 계정의 장소를 다시 확인해 주세요.');
    await bookmarkController.save(place.id, false);
    if (catalogActor.current !== uid) throw new Error('현재 계정의 장소를 다시 확인해 주세요.');
    setToast('마이의 저장한 장소에 담았어요.');
    ragPreference?.track({action:'SAVE',placeId:place.id});
  }
  function useSavedPlace(place: Place) {
    if (!account.requireMember('로그인한 뒤 약속에 장소를 사용할 수 있어요.')) return;
    setDetail(null);
    setUsingSavedPlace(place);
  }
  async function applySavedPlace(place: Place, activity: TogetherActivity) {
    if (!places.some(item => item.id === place.id && !item.personal)) throw new Error('현재 공개된 장소를 다시 선택해 주세요.');
    const action = { groupId: activity.groupId, activityId: activity.id, expectedRevision: activity.revision, type: 'SET_VENUE' as const, placeId: place.id };
    const usePlace = (draft: typeof state) => applyActivityPlaceAction(draft, uid, action, places);
    if (isLocalBackend() && cloudGroups?.isSharedActivity(activity.id)) {
      await cloudGroups.workspace(activity.groupId, 'activity-place', action);
    } else if (cloudGroups?.isSharedActivity(activity.id)) {
      if (!await cloudGroups.refresh(activity.groupId, activity.id)) throw new Error('약속을 다시 불러온 뒤 장소를 선택해 주세요.');
      const draft = structuredClone(repository.getSnapshot());
      usePlace(draft);
      const next = draft.activities.find(item => item.id === activity.id)!;
      await cloudGroups.workspace(next.groupId, 'edit-appointment', { activityId: next.id, revision: activity.revision,
        title: next.title, date: next.date, endDate: next.endDate, startTime: next.startTime, endTime: next.endTime,
        meetingPoint: next.meetingPoint, venuePlaceId: next.venuePlaceId, description: next.description, capacity: next.capacity,
        cover: next.cover, editorIds: next.editorIds });
    } else if (!repository.update(usePlace)) throw new Error(repository.getError() || '장소를 반영하지 못했어요.');
    setUsingSavedPlace(null); setToast(`${place.name}을 만나는 장소로 정했어요.`); navigate(`activity-${activity.id}`);
  }
  const login = () => account.openAccount('login', '로그인하면 모임에 참여하고 약속과 대화를 이어갈 수 있어요.');
  const manageRegion = () => setRegionOpen(true);
  const startGroup = () => navigate('together-plan-group');
  const findGroups = (next?: GroupDiscoveryFilters) => navigate('together-find', next);
  const openPublicGroup = (id: string, activityId?: string) => navigate(`group-${id}`, {
    ...filters, publicActivityIntent: activityId ? createPublicActivityIntent(state, id, activityId) : undefined,
  });
  const startTemporary = () => { if (account.requireMember('로그인하고 일회성 모임을 만들어 주세요.')) setTemporary({ input: { title: '', purpose: 'DINNER', region: regionLabel } }); };
  const signedInAction = (target: string) => { if (account.requireMember('로그인하고 내 모임 자료를 확인해 주세요.')) navigate(target); };
  const createLabel = planningAiAvailable ? 'AI로 모임 만들기' : '모임 만들기';
  const showTabs = rootRoutes.has(route);
  const activeTab = route === 'together-oneoff' ? 'together' : route === 'chat-alerts' ? 'chats' : route;
  const isGroupRoute = !['home', 'profile', 'support', 'partners', 'saved', 'chats', 'chat-alerts', 'ai-places', 'business-search'].includes(route);
  const backgroundAvailable = moiminWebPushConfigured() && moiminWebPushSupported();
  const browserDescription = !browserSettings.supported ? '이 브라우저에서는 시스템 알림을 사용할 수 없어요.'
    : browserSettings.permission === 'denied' ? '알림 권한이 차단되어 있어요. 브라우저 사이트 설정에서 변경할 수 있어요.'
    : browserSettings.remotePushConnected ? '앱을 닫아도 모임과 약속의 새 대화를 알림으로 받아요.'
    : browserSettings.enabled ? '사이트가 열린 상태에서 받은 새 알림을 이 기기에 표시해요.'
    : backgroundAvailable ? '알림을 켜면 앱을 닫아도 이 기기에서 모임과 약속의 새 대화를 받아요.'
    : '사이트가 열린 상태에서 받은 새 알림을 이 기기에 표시해요.';

  return <KakaoBusinessRegistrationContext.Provider value={isLocalBackend() && uid ? { userId: uid, savedPlaceIds: bookmarks, register: registerBusiness, save: saveRegisteredBusiness } : null}>
  <VenuePreferenceContext.Provider value={ragPreference}><AppMenuContext.Provider value={() => setMenu(true)}>
    <main className={`app-shell group-site group-site-shell${showTabs ? '' : ' detail-open'}`}>
      <section className="content" ref={content}>
        {route === 'home' && <div className="group-site-home">
          <ScreenHeader title="스팟인모임" actions={<><button type="button" className="screen-header__text-action" onClick={manageRegion}><MapPin size={17}/>{localRegion?.neighborhood || localRegion?.district || localRegion?.region || '내 동네'}</button><AppMenuButton/></>}/>
          {reportSampleMode && <p className="group-site-demo-note">데모 체험 · 입력한 내용은 이 브라우저에만 저장돼요.</p>}
          <HomeAppointments items={homeAppointments} signedIn={Boolean(uid)} view={homeAppointmentView} onViewChange={setHomeAppointmentView}
            onOpen={id => navigate(`activity-${id}`)} onCalendar={() => navigate('together-calendar')} onNewOneOff={startTemporary} onLogin={login}/>
          <div className="group-site-hero-actions" role="group" aria-label="모임 만들기와 찾기">
            <button type="button" onClick={startGroup}>{planningAiAvailable ? <Sparkles size={16}/> : <Plus size={16}/>} {createLabel}</button>
            <button type="button" onClick={() => findGroups()}>모임 찾기 <ArrowRight size={16}/></button>
          </div>
          <div className="group-site-discovery"><PublicGroupHome compactLocality title="공개 모임 추천" state={state} filters={effectiveFilters} onFiltersChange={setFilters} onExplore={findGroups} onOpenGroup={openPublicGroup}/></div>
          {isLocalBackend()&&<div className="group-site-link-list"><button type="button" onClick={()=>navigate('partners')}><Store size={19}/><span>홍보·가이드 투어</span><ChevronRight size={17}/></button></div>}
        </div>}
        {route === 'ai-places' && <>
          <ScreenHeader title={placeActionLabel} variant="detail" leading={<button type="button" aria-label="뒤로" onClick={() => back('home')}><ArrowLeft size={20}/></button>}/>
          <div className="group-site-place-search"><button type="button" className="group-site-saved-explore" onClick={() => navigate('business-search')}>카카오 업체 검색 <ArrowRight size={16}/></button><Suspense fallback={<p role="status">장소 추천을 여는 중…</p>}>
            <PlaceAssistant inline active={!detail && !usingSavedPlace && !temporary} places={places} initialRegion={localRegion?.region}
              initialPrompt="부산 기장에서 바다가 보이는 카페" savedIds={bookmarks} onToggleSave={id => writeBookmark(id, true)}
              savedPlaceHint="마음에 드는 곳을 저장해 약속에 사용할 수 있어요." onRegisteredPlace={useSavedPlace} onOpenPlace={setDetail} onClose={() => back('home')}/>
          </Suspense></div>
        </>}
        {route === 'business-search' && <><ScreenHeader title="카카오 업체 검색" variant="detail" leading={<button type="button" aria-label="뒤로" onClick={() => back('home')}><ArrowLeft size={20}/></button>}/><KakaoBusinessSearch key={uid || 'guest'} userId={uid} onLogin={login} onUsePlace={useSavedPlace}/></>}
        {route === 'together' && !viewer && <><ScreenHeader title="내 모임" actions={<AppMenuButton/>}/><div className="group-site-guest"><Users size={27}/><h2>가입한 모임을 한곳에서</h2><p>로그인하면 내 모임의 약속과 대화를 볼 수 있어요.</p><button className="tg-primary" type="button" onClick={login}>로그인</button><button type="button" onClick={() => findGroups()}>모임 찾기</button></div></>}
        {route === 'chats' && <ConversationInbox state={state} userId={uid} view={inbox} onViewChange={setInbox} onOpen={navigate} onLogin={login} onFindGroups={() => findGroups()} alerts={{ unread: unreadAlerts, onOpen: () => navigate('chat-alerts') }}/>}
        {route === 'chat-alerts' && <GroupNotificationsView key={uid || 'guest'} items={notificationItems} readIds={currentReadIds} signedIn={Boolean(uid)} onOpen={openAlert}
          onReadAll={() => markAlertsRead(notificationItems.map(item => item.id))} onShowChats={() => navigate('chats')} onLogin={login}
          browserControls={{ enabled: browserSettings.enabled, busy: browserBusy, description: browserDescription,
            action: browserSettings.supported && browserSettings.permission !== 'denied' ? () => void changeBrowserNotifications() : undefined,
            upgrade: backgroundAvailable && browserSettings.enabled && !browserSettings.remotePushConnected ? () => void changeBrowserNotifications(true) : undefined }}/>}
        {route === 'profile' && <><ScreenHeader title="마이" actions={<AppMenuButton/>}/><div className="group-site-profile">
          <div className="group-site-member"><CircleUserRound size={28}/><div><strong>{member?.displayName || '내 계정'}</strong>{regionLabel && <small>{regionLabel}</small>}</div><button type="button" onClick={viewer ? () => account.openAccount('manage') : login}>{viewer ? '계정 관리' : '로그인'}</button></div>
          <VenuePreferenceControls places={places}/>
          <div className="group-site-link-list"><button type="button" onClick={manageRegion}><MapPin size={19}/><span>내 동네 설정</span><ChevronRight size={17}/></button>{isLocalBackend() && <button type="button" onClick={() => navigate('support')}><LifeBuoy size={19}/><span>고객지원</span><ChevronRight size={17}/></button>}{shortcuts.map(({ route, label, Icon }) => <button type="button" key={route} onClick={() => route === 'ai-places' ? navigate(route) : signedInAction(route)}><Icon size={19}/><span>{label}</span><ChevronRight size={17}/></button>)}</div>
        </div></>}
        {route === 'support' && <Suspense fallback={<p className="group-site-guest" role="status">고객지원을 여는 중…</p>}>
          <MemberSupport key={uid || 'guest'} actorId={uid} available={isLocalBackend()} onBack={() => back('profile')}
            onLogin={() => account.openAccount('login', '로그인하면 내 문의와 신고 결과를 확인할 수 있어요.')}/>
        </Suspense>}
        {route==='partners'&&<Suspense fallback={<p className="group-site-guest" role="status">홍보·투어를 여는 중…</p>}>
          <PartnerCommerce key={uid||'guest'} uid={uid} available={isLocalBackend()} onBack={()=>back('home')} onLogin={login}
            groups={state.groups.filter(group=>group.ownerId===uid&&group.promotionPublished&&!group.archived)} places={places.filter(place=>place.source==='KAKAO')}
            openGroup={id=>navigate(`group-${id}`)} openPlace={id=>{const item=places.find(place=>place.id===id);if(item)setDetail(item);}}/>
        </Suspense>}
        {route === 'saved' && <><ScreenHeader title="저장한 장소" variant="detail" leading={<button type="button" aria-label="뒤로" onClick={() => back('profile')}><ArrowLeft size={20}/></button>}/><div className="group-site-saved">
          {viewer && savedPlaces.length>0 && <label className="saved-place-kind">장소 종류<select aria-label="저장한 장소 종류" value={savedKind} onChange={event=>setSavedKind(event.target.value as PlaceDisplayKind|'ALL')}><option value="ALL">전체 · {savedPlaces.length}곳</option>{placeDisplayKinds.map(kind=><option key={kind} value={kind}>{placeDisplayKindLabels[kind]} · {savedPlaces.filter(place=>placeDisplayKind(place)===kind).length}곳</option>)}</select></label>}
          {visibleSavedPlaces.map(place => <div className="saved-place-row" key={place.id}>
            <button type="button" className="saved-place-row-open" onClick={() => setDetail(place)}><MapPin size={19} aria-hidden="true"/><span>{place.name}<small>{placeDisplayLabel(place)} · {place.area}</small></span></button>
            <button type="button" aria-label={`${place.name} 약속에 사용`} onClick={() => useSavedPlace(place)}>약속에 사용</button>
          </div>)}
          {viewer && savedPlaces.length>0 && visibleSavedPlaces.length===0 && <p>이 종류로 저장한 장소가 아직 없어요.</p>}
          {viewer && bookmarkController.error && <p role="alert">{bookmarkController.error} <button type="button" onClick={bookmarkController.refresh}>다시 조회</button></p>}
          {viewer && !bookmarkController.ready && !bookmarkController.error && <p role="status">저장한 장소를 불러오는 중…</p>}
          {!viewer ? <button type="button" onClick={login}>로그인하고 저장한 장소 보기</button> : bookmarkController.ready && savedPlaces.length === 0 && <>
            <p>약속에서 다시 보고 싶은 장소를 저장해 보세요.</p>
            <button type="button" className="group-site-saved-explore" onClick={() => navigate('ai-places')}><MapPin size={16} aria-hidden="true"/>장소 찾기</button>
          </>}
        </div></>}
        {isGroupRoute && (route !== 'together' || viewer) && <Suspense fallback={<p className="group-site-guest" role="status">모임 화면을 여는 중…</p>}>
          <TogetherApp key={uid || 'guest'} repository={repository} cloudGroups={cloudGroups} showDirectoryTabs={false} route={route} onNavigate={navigate} onBack={back} viewer={viewer} onLogin={login}
            conversationAlert={alertTarget?.route === route && alertTarget.actorId === uid ? alertTarget : undefined} onConversationAlertHandled={nonce => setAlertTarget(current => current?.nonce === nonce ? null : current)}
            venueCreationRequest={venueCreationRequest} onVenueCreationRequestHandled={id => setVenueCreationRequest(current => current?.id === id ? null : current)}
            places={places} journeys={noPersonalJourneys} onSavePlace={place => writeBookmark(place.id)} onSharePublicGroup={(id, name) => setShare({ id, name })}
            discoveryFilters={effectiveFilters} onDiscoveryFiltersChange={setFilters} onManageMyRegions={manageRegion} myRegionLabel={regionLabel}
            onUseMyRegion={() => setFilters(current => ({ ...current, region: undefined, district: undefined, neighborhood: undefined, useMyRegion: true }))} onCreateTemporaryRoom={startTemporary}/>
        </Suspense>}
      </section>
      {showTabs && <nav className="tabbar group-site-tabbar" aria-label="하단 메뉴">{tabs.map(({ route, label, Icon }) => <button type="button" key={route} className={route === activeTab ? 'active' : ''} aria-current={route === activeTab ? 'page' : undefined} onClick={() => navigate(route)}><Icon size={22} aria-hidden="true"/><span>{label}</span>{route === 'chats' && unreadAlerts > 0 && <span className="group-notifications__badge" aria-hidden="true">{unreadAlerts > 99 ? '99+' : unreadAlerts}</span>}</button>)}</nav>}
      {toast && <div className="group-site-toast" role="status">{toast}</div>}
    </main>
    {menu && <BottomSheet title="모임 메뉴" onClose={() => setMenu(false)}><div className="group-site"><div className="group-site-link-list"><button type="button" onClick={() => { setMenu(false); manageRegion(); }}><MapPin size={19}/><span>내 동네 설정</span><ChevronRight size={17}/></button>{shortcuts.map(({ route, label, Icon }) => <button type="button" key={route} onClick={() => { setMenu(false); if (route === 'ai-places') navigate(route); else signedInAction(route); }}><Icon size={19}/><span>{label}</span><ChevronRight size={17}/></button>)}</div></div></BottomSheet>}
    {regionOpen && <MyRegionSheet ownerId={regionOwner} onClose={() => setRegionOpen(false)} onSaved={next => { setSavedRegion(next); setRegionOpen(false); setFilters(current => ({ ...current, useMyRegion: true })); }}/>}
    {share && <BottomSheet title="모임 소개 공유" onClose={() => setShare(null)}><ShareLinkActions title={share.name} url={new URL(`#group-${share.id}`, window.location.href.split(/[?#]/)[0]).href}/></BottomSheet>}
    {temporary && viewer && <BottomSheet title="일회성 모임 만들기" onClose={() => setTemporary(null)}>
      {temporary.venueId && <div className="saved-place-venue"><MapPin size={19} aria-hidden="true"/><div><small>만나는 장소</small><strong>{places.find(place => place.id === temporary.venueId)?.name || '장소를 다시 선택해 주세요'}</strong></div></div>}
      <TemporaryRoomForm draft={temporary.input} onChange={input => setTemporary({ ...temporary, input })} onCreate={async input => {
        const venue = temporary.venueId ? places.find(place => place.id === temporary.venueId && !place.personal) : undefined;
        if (temporary.venueId && !venue) throw new Error('현재 공개된 장소를 다시 선택해 주세요.');
        if (isLocalBackend() && cloudGroups) {
          const fingerprint = JSON.stringify([uid, input, venue?.id]);
          if (oneOffRequest.current?.fingerprint !== fingerprint) {
            const draft = structuredClone(repository.getSnapshot());
            const { groupId, activityId } = createTemporaryRoom(draft, uid, input);
            const appointment = draft.activities.find(item => item.id === activityId)!;
            oneOffRequest.current = { fingerprint, groupId, activityId, payload: {
              temporary: input, region: input.region, appointment: { id: activityId, title: appointment.title,
                date: appointment.date, endDate: appointment.endDate, startTime: appointment.startTime,
                meetingPoint: venue?.name || '', venuePlaceId: venue?.id, kind: appointment.kind, description: appointment.description },
            } };
          }
          const request = oneOffRequest.current;
          await cloudGroups.workspace(request.groupId, 'create-standalone', request.payload);
          if (!await cloudGroups.refresh(request.groupId, request.activityId)) throw new Error('만든 일회성 모임을 불러오지 못했어요. 다시 시도해 주세요.');
          if (oneOffRequest.current === request) {
            oneOffRequest.current = null; setTemporary(null); navigate(`activity-${request.activityId}`);
          }
          return true;
        }
        let activityId = '';
        const saved = repository.update(draft => {
          const created = createTemporaryRoom(draft, uid, input);
          if (venue) applyActivityPlaceAction(draft, uid, { ...created, expectedRevision: 1, type: 'SET_VENUE', placeId: venue.id }, places);
          activityId = created.activityId;
        });
        if (!saved) throw new Error(repository.getError() || '일회성 모임을 저장하지 못했어요.');
        setTemporary(null); navigate(`activity-${activityId}`); return true;
      }}/>
    </BottomSheet>}
    {usingSavedPlace && viewer && <BottomSheet title="약속에 장소 사용" onClose={() => setUsingSavedPlace(null)}>
      <SavedPlaceAppointmentPicker place={usingSavedPlace} options={savedPlaceOptions}
        groups={state.groups.filter(group => group.spaceType !== 'ACTIVITY' && !group.archived && isMember(state, uid, group.id) && !group.blockedMemberIds?.includes(uid)).map(group => ({ id: group.id, name: group.name }))}
        onCreateGroup={groupId => { setVenueCreationRequest({ id: crypto.randomUUID(), actorId: uid, groupId, place: usingSavedPlace }); setUsingSavedPlace(null); navigate(`group-${groupId}`); }} onApply={activity => applySavedPlace(usingSavedPlace, activity)} onCreate={() => {
        setTemporary({ input: { title: '', purpose: 'GATHERING', region: usingSavedPlace.area }, venueId: usingSavedPlace.id });
        setUsingSavedPlace(null);
      }}/>
    </BottomSheet>}
    {detail && <BottomSheet title={detail.name} onClose={() => setDetail(null)}><Suspense fallback={<p role="status">장소를 불러오는 중…</p>}>
      <PlaceDetail place={detail}/>
      <div className="saved-place-detail-actions">
        <button type="button" aria-pressed={bookmarks.includes(detail.id)} onClick={() => writeBookmark(detail.id, true)}>
          <Bookmark size={17} aria-hidden="true"/>{bookmarks.includes(detail.id) ? '저장 해제' : '저장한 장소에 담기'}
        </button>
        {bookmarks.includes(detail.id) && <button type="button" onClick={() => useSavedPlace(detail)}>약속에 사용</button>}
        <VenueVisitControl placeId={detail.id}/>
      </div>
    </Suspense></BottomSheet>}
  </AppMenuContext.Provider></VenuePreferenceContext.Provider></KakaoBusinessRegistrationContext.Provider>;
}
