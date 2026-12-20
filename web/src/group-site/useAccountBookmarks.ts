import { useEffect, useRef, useState } from 'react';
import { withRequestDeadline } from '../requestDeadline';

export const bookmarkKey = (actor: string) => `spotlog.groups.places.v1:${encodeURIComponent(actor)}`;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/u.test(value);
export function readBookmarks(storage: () => Storage | null, actor: string): string[] {
  try {
    const value: unknown = JSON.parse(storage()?.getItem(bookmarkKey(actor)) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter(validId))].slice(0, 1000) : [];
  } catch { return []; }
}

type BookmarkAction = { action: 'SAVE' | 'UNSAVE'; placeId: string } | { action: 'MIGRATE'; placeIds: string[] };
async function requestBookmarks(actor: string, signal: AbortSignal, body?: BookmarkAction): Promise<string[]> {
  return withRequestDeadline(async requestSignal => {
    const response = await fetch('/api/places/bookmarks', {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: requestSignal,
      headers: { 'X-Moimin-Actor': actor, ...(body && {'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog'}) },
      ...(body && {body: JSON.stringify(body)}),
    });
    if (!response.ok) throw new Error('저장한 장소를 서버에서 확인하지 못했어요.');
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('placeIds' in data) || !Array.isArray(data.placeIds)
      || data.placeIds.length > 1000 || !data.placeIds.every(validId)) throw new Error('저장한 장소 응답을 확인하지 못했어요.');
    return [...new Set(data.placeIds)];
  }, signal);
}

type Scope = { actor: string; server: boolean; controller: AbortController; ids: string[]; ready: boolean; queue: Promise<unknown>; refreshing: boolean };

/** Serialize refresh, one-time legacy migration, and mutations for the signed-in account. */
export function useAccountBookmarks(actor: string, server: boolean, storage: () => Storage | null) {
  const [snapshot, setSnapshot] = useState({ actor:'', server, ids:[] as string[], ready:false, error:'' });
  const scopeRef = useRef<Scope | null>(null);
  const current = useRef({actor,server}); current.current = {actor,server};
  const active = (scope: Scope) => scopeRef.current === scope && !scope.controller.signal.aborted
    && current.current.actor === scope.actor && current.current.server === scope.server;
  const show = (scope: Scope, error = '') => {
    if (active(scope)) setSnapshot({actor:scope.actor,server:scope.server,ids:scope.ids,ready:scope.ready,error});
  };

  async function load(scope: Scope) {
    if (!active(scope)) return;
    if (!scope.server) { scope.ids = scope.actor ? readBookmarks(storage,scope.actor) : []; scope.ready = true; show(scope); return; }
    if (!scope.actor) { scope.ready = true; show(scope); return; }
    const legacy = scope.ready ? [] : readBookmarks(storage,scope.actor);
    const ids = await requestBookmarks(scope.actor,scope.controller.signal,legacy.length ? {action:'MIGRATE',placeIds:legacy} : undefined);
    if (!active(scope)) return;
    if (legacy.length) { try { storage()?.removeItem(bookmarkKey(scope.actor)); } catch { /* Server migration is idempotent. */ } }
    scope.ids = ids; scope.ready = true; show(scope);
  }

  function refresh(scope = scopeRef.current) {
    if (!scope || !active(scope) || scope.refreshing) return;
    scope.refreshing = true;
    scope.queue = scope.queue.catch(()=>{}).then(()=>load(scope)).catch(() => {
      show(scope, '저장한 장소를 불러오지 못했어요. 연결 상태를 확인해 주세요.');
    }).finally(() => { scope.refreshing = false; });
  }

  useEffect(() => {
    const scope: Scope = { actor, server, controller:new AbortController(), ids:[], ready:false, queue:Promise.resolve(), refreshing:false };
    scopeRef.current = scope; show(scope); refresh(scope);
    const onFocus = () => refresh(scope);
    const onStorage = (event: StorageEvent) => { if (!server && event.key === bookmarkKey(actor)) refresh(scope); };
    window.addEventListener('focus',onFocus); window.addEventListener('storage',onStorage);
    return () => { scope.controller.abort(); window.removeEventListener('focus',onFocus); window.removeEventListener('storage',onStorage); };
  },[actor,server]);

  async function save(placeId: string, toggle: boolean) {
    const scope = scopeRef.current;
    if (!scope || !scope.actor || !active(scope) || !validId(placeId)) throw new Error('현재 계정을 확인해 주세요.');
    const operation = scope.queue.catch(()=>{}).then(async () => {
      if (!scope.ready) await load(scope);
      if (!active(scope)) throw new Error('현재 계정을 확인해 주세요.');
      const previous = scope.ids;
      const remove = toggle && previous.includes(placeId);
      const next = remove ? previous.filter(id=>id!==placeId) : [...new Set([...previous, placeId])];
      if (next.length > 1000) throw new Error('저장한 장소는 최대 1,000곳이에요.');
      if (scope.server) {
        scope.ids = next; show(scope);
        try {
          const ids = await requestBookmarks(scope.actor,scope.controller.signal,{action:remove?'UNSAVE':'SAVE',placeId});
          if (!active(scope)) throw new Error('현재 계정을 확인해 주세요.');
          scope.ids = ids; show(scope);
        } catch (error) {
          scope.ids = previous; show(scope,'저장 상태를 바꾸지 못했어요.');
          throw error;
        }
      } else {
        const target = storage();
        if (!target) throw new Error('저장 상태를 바꾸지 못했어요.');
        target.setItem(bookmarkKey(scope.actor),JSON.stringify(next)); scope.ids = next; show(scope);
      }
      return remove;
    });
    scope.queue = operation;
    return operation;
  }

  const owned = snapshot.actor === actor && snapshot.server === server;
  return { ids:owned ? snapshot.ids : [], ready:owned && snapshot.ready, error:owned ? snapshot.error : '', save, refresh:() => refresh() };
}
