import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { requestJson } from '../serviceRequest';
import { adminPost, operationError } from './admin-api';
import { Busy } from './admin-operations';

type Place = { id: string; name: string; kind: string; area: string; address: string; state: string; replacementId: string | null; revision: number; source: string; locationVerified: boolean };
type Review = { id: string; title: string; group: string; createdAt: string; hidden: boolean; excerpt?: string };
type Row = Place | Review;
type Page = { items: Row[]; next: string | null };
const kindNames = { LANDMARK: '명소', FOOD: '음식점', CAFE: '카페', STAY: '숙소', SHOP: '쇼핑', LEISURE: '문화·레저' };
const stateNames: Record<string,string> = { ACTIVE:'노출 가능', CLOSED:'폐업·운영 종료', DUPLICATE:'중복 장소' };
const isPlace = (row: Row): row is Place => 'revision' in row;

export function CatalogDesk({ checkAccess }: {checkAccess: (error: unknown) => boolean}) {
  const [tab,setTab]=useState<'places'|'public-reviews'>('places');
  const [query,setQuery]=useState('');
  const [needle,setNeedle]=useState('');
  const [page,setPage]=useState<Page>({items:[],next:null});
  const [selection,setSelection]=useState<Row|null>(null);
  const [selected,setSelected]=useState('');
  const [note,setNote]=useState('');
  const [banner,setBanner]=useState('');
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const [detailLoading,setDetailLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const queueTask=useRef<AbortController|null>(null);
  const detailTask=useRef<AbortController|null>(null);
  const saveTask=useRef<AbortController|null>(null);
  const endpoint='/api/admin/'+tab;
  function showError(reason: unknown,message: string) {
    if(!checkAccess(reason))setError(operationError(reason,message));
  }
  function readList(after?: string) {
    queueTask.current?.abort();const request=new AbortController();queueTask.current=request;
    setLoading(true);setError('');
    const params=new URLSearchParams(needle?{q:needle}:{});if(after)params.set('after',after);
    void requestJson(endpoint+'?'+params,{signal:request.signal}).then(value=>{
      if(request.signal.aborted)return;
      const result=value as Page;
      if(!Array.isArray(result?.items))throw new Error('목록 응답을 확인하지 못했습니다.');
      setPage(current=>({items:after?[...current.items,...result.items]:result.items,next:result.next}));
    }).catch(reason=>{if(!request.signal.aborted)showError(reason,'목록을 불러오지 못했습니다.');})
      .finally(()=>{if(!request.signal.aborted)setLoading(false);});
  }
  useEffect(()=>{readList();return()=>queueTask.current?.abort();},[endpoint,needle,refresh]);
  useEffect(()=>()=>{detailTask.current?.abort();saveTask.current?.abort();},[]);

  function select(id: string) {
    detailTask.current?.abort();const request=new AbortController();detailTask.current=request;
    setSelected(id);setSelection(null);setNote('');setBanner('');setError('');setDetailLoading(true);
    void requestJson(endpoint+'/'+encodeURIComponent(id),{signal:request.signal}).then(value=>{
      if(request.signal.aborted)return;
      const result=value as {place?:Place;review?:Review};
      const row=result.place??result.review;
      if(row?.id!==id)throw new Error('상세 응답을 확인하지 못했습니다.');
      setSelection(row);
    }).catch(reason=>{if(!request.signal.aborted)showError(reason,'상세를 불러오지 못했습니다.');})
      .finally(()=>{if(!request.signal.aborted)setDetailLoading(false);});
  }
  function updatePlace(patch: Partial<Place>) {
    setSelection(value=>value&&isPlace(value)?{...value,...patch}:value);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if(!selection||saving||!note.trim())return;
    saveTask.current?.abort();const request=new AbortController();saveTask.current=request;
    setSaving(true);setError('');setBanner('');
    try {
      const payload:Record<string,string|number|boolean|null>=isPlace(selection)?{ name:selection.name,kind:selection.kind,area:selection.area,address:selection.address,state:selection.state,
        replacementId:selection.state==='DUPLICATE'?selection.replacementId:null,revision:selection.revision,note:note.trim() }
        :{hidden:!selection.hidden,note:note.trim()};
      const value=await adminPost(endpoint+'/'+encodeURIComponent(selection.id),payload,request.signal) as {place?:Place;review?:Review};
      if(request.signal.aborted)return;
      const row=value.place??value.review;if(row?.id!==selection.id)throw new Error('변경 결과를 확인하지 못했습니다.');
      setSelection(row);setBanner('변경을 저장했습니다.');setNote('');setRefresh(version=>version+1);
    } catch(reason) {if(!request.signal.aborted)showError(reason,'저장하지 못했습니다. 최신 상세를 확인한 후 다시 시도해 주세요.');}
    finally {if(!request.signal.aborted)setSaving(false);}
  }
  function switchTab(next: typeof tab) {
    if(next===tab||saving)return;
    detailTask.current?.abort();setSelection(null);setSelected('');setTab(next);setQuery('');setNeedle('');setBanner('');setDetailLoading(false);setPage({items:[],next:null});
  }

  return <>
    <nav className="admin-status-nav" aria-label="장소·후기 관리">
      <button type="button" className="admin-status-button" aria-pressed={tab==='places'} onClick={()=>switchTab('places')}>장소 정보</button>
      <button type="button" className="admin-status-button" aria-pressed={tab==='public-reviews'} onClick={()=>switchTab('public-reviews')}>공개 후기</button>
    </nav>
    <form className="admin-search" role="search" onSubmit={event=>{event.preventDefault();setNeedle(query.trim());setRefresh(n=>n+1);}}>
      <label><Search size={16} aria-hidden="true"/><input type="search" aria-label={tab==='places'?'장소 검색':'후기 검색'} value={query} onChange={event=>setQuery(event.target.value)} maxLength={100}
        placeholder={tab==='places'?'장소 이름, 지역 또는 ID':'후기 제목, 모임 이름'} /></label>
      <button className="admin-button admin-primary" type="submit">검색</button>
    </form>
    {error&&<p className="admin-error" role="alert">{error}</p>}
    {banner&&<p className="admin-notice" role="status">{banner}</p>}
    <div className="admin-workspace">
      <section className="admin-queue" aria-label="검토 목록" aria-busy={loading}>
        <div className="admin-queue-heading"><h2>{tab==='places'?'장소 목록':'공개 후기 목록'}</h2></div>
        {loading&&!page.items.length&&<div className="admin-queue-state"><Busy>불러오는 중</Busy></div>}
        {!loading&&!page.items.length&&<p className="admin-queue-state admin-muted">해당하는 항목이 없습니다.</p>}
        <ul className="admin-report-list">{page.items.map(item=><li key={item.id}><button className="admin-report-row" type="button" aria-current={selected===item.id||undefined} disabled={saving} onClick={()=>select(item.id)}>
          <span><strong>{isPlace(item)?item.name:item.title}</strong><span className="admin-row-reason">{isPlace(item)?`${item.area} · ${stateNames[item.state]}`:`${item.group} · ${item.hidden?'숨김':'공개'}`}</span></span><ChevronRight size={17} aria-hidden="true"/>
        </button></li>)}</ul>
        {page.next&&<div className="admin-load-more"><button type="button" className="admin-button" disabled={loading} onClick={()=>readList(page.next!)}>더 보기</button></div>}
      </section>
      <section className="admin-detail" aria-label="장소·후기 상세" aria-busy={detailLoading||saving}>
        {detailLoading&&<div className="admin-detail-empty"><Busy>상세를 불러오는 중</Busy></div>}
        {!detailLoading&&!selection&&<div className="admin-detail-empty"><h2>상세 정보</h2><p>목록에서 항목을 선택해 주세요.</p></div>}
        {selection&&<div className="admin-detail-content">
          <h2>{isPlace(selection)?selection.name:selection.title}</h2>
          <form className="admin-edit-form" aria-label={isPlace(selection)?'장소 정보 수정':'공개 후기 노출 관리'} onSubmit={event=>void save(event)}>
            {isPlace(selection)?<>
              <p className="admin-muted">{selection.id} · {selection.source==='KAKAO'?'카카오 등록 장소':'기본 장소 목록'}</p>
              <label>장소 이름<input required maxLength={120} value={selection.name} onChange={event=>updatePlace({name:event.target.value})}/></label>
              <label>종류<select aria-label="장소 종류" value={selection.kind} onChange={event=>updatePlace({kind:event.target.value})}>{Object.entries(kindNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
              <label>지역<input maxLength={100} value={selection.area} onChange={event=>updatePlace({area:event.target.value})}/></label>
              <label>주소<input maxLength={300} value={selection.address} onChange={event=>updatePlace({address:event.target.value})}/></label>
              <p className="admin-muted">주소가 변경되면 기존 좌표를 확인 필요 상태로 표시합니다.</p>
              <label>노출 상태<select aria-label="노출 상태" value={selection.state} onChange={event=>updatePlace({state:event.target.value})}>{Object.entries(stateNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
              {selection.state==='DUPLICATE'&&<label>대표 장소 ID<input required value={selection.replacementId??''} onChange={event=>updatePlace({replacementId:event.target.value})}/></label>}
            </>:<><p className="admin-muted">{selection.group} · {selection.hidden?'숨김':'공개'}</p><p className="admin-prewrap">{selection.excerpt}</p><p className="admin-muted">공개 소개에 표시되는 후기의 노출을 관리합니다.</p></>}
            <label>변경 사유<input required value={note} onChange={event=>setNote(event.target.value)} maxLength={500}/></label>
            <div className="admin-inline admin-form-actions"><button type="submit" className="admin-button admin-primary" disabled={saving||!note.trim()}>{saving?'저장 중':isPlace(selection)?'장소 변경 저장':selection.hidden?'공개 후기 복원':'공개 후기 숨김'}</button></div>
          </form>
        </div>}
      </section>
    </div>
  </>;
}
