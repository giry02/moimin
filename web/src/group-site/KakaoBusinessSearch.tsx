import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MapPin, Search } from 'lucide-react';
import { isLocalBackend } from '../localBackend';
import GoogleDirectionsButton from '../GoogleDirectionsButton';
import './kakao-business-search.css';

const categories = [
  ['', '전체'], ['FD6', '음식점'], ['CE7', '카페'], ['AD5', '숙소'], ['AT4', '명소'],
  ['CT1', '문화시설'], ['PK6', '주차장'], ['MT1', '마트'], ['CS2', '편의점'],
] as const;
type Business = {
  providerId: string; name: string; category: string; categoryCode: string; address: string;
  phone: string; lat: number; lng: number; url: string; distanceMeters?: number;
};
type SearchResult = { source: 'KAKAO'; results: Business[]; page: number; hasMore: boolean; totalCount: number };

export default function KakaoBusinessSearch({ userId, onLogin }: { userId: string; onLogin: () => void }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof categories)[number][0]>('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [searched, setSearched] = useState({ query: '', category: '', page: 1 });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  if (!isLocalBackend()) return <section className="kakao-business-search"><p>실시간 업체 검색은 클라우드 계정 서비스에서 이용할 수 있어요.</p><a className="business-link" href="https://spotinmoim-cloud.vercel.app/#business-search">클라우드 업체 검색 열기</a></section>;
  if (!userId) return <section className="kakao-business-search"><p>로그인하면 카카오맵에서 실제 업체를 검색할 수 있어요.</p><button className="business-primary" type="button" onClick={onLogin}>로그인</button></section>;

  async function run(value: string, code: string, page = 1) {
    const trimmed = value.trim();
    if (!trimmed) { setMessage('업체명이나 지역을 입력해 주세요.'); return; }
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setSearched({ query: trimmed, category: code, page });
    setLoading(true);
    setMessage('');
    setResult(null);
    try {
      const response = await fetch('/api/business/search', {
        method: 'POST', credentials: 'same-origin', signal: request.signal,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog', 'X-Moimin-Actor': userId },
        body: JSON.stringify({ query: trimmed, category: code, page }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json() as SearchResult;
      if (data.source !== 'KAKAO' || !Array.isArray(data.results)) throw new Error('invalid');
      if (!request.signal.aborted) setResult(data);
    } catch (error) {
      if (!request.signal.aborted) {
        const status = error instanceof Error ? error.message : '';
        setMessage(status === '429' ? '검색 요청이 많아요. 잠시 뒤 다시 시도해 주세요.' : status === '401' ? '로그인 상태를 확인해 주세요.' : '업체를 불러오지 못했어요. 연결을 확인해 주세요.');
      }
    } finally {
      if (pending.current === request && !request.signal.aborted) setLoading(false);
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); void run(query, category); }

  return <section className="kakao-business-search" aria-label="카카오 업체 검색">
    <form onSubmit={submit} className="business-form">
      <label htmlFor="business-query">업체명 또는 지역·업종</label>
      <div className="business-input-row"><input id="business-query" type="search" placeholder="예: 성수동 카페" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} required/>
        <button className="business-primary" type="submit" disabled={loading}><Search size={17} aria-hidden="true"/>검색</button></div>
      <label htmlFor="business-category">업체 종류</label><select id="business-category" value={category} onChange={event => setCategory(event.target.value as typeof category)}>
        {categories.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select>
    </form>
    {loading && <p className="business-status" role="status"><span className="business-spinner" aria-hidden="true"/>카카오에서 업체를 찾고 있어요…</p>}
    {message && <div className="business-error" role="alert"><p>{message}</p>{searched.query && <button type="button" onClick={() => void run(searched.query, searched.category, searched.page)}>다시 검색</button>}</div>}
    {result && <>
      <header className="business-result-heading"><h3>검색 결과 {result.results.length}곳</h3><small>카카오맵 · 정확도순</small></header>
      {!result.results.length && <p className="business-status">검색 결과가 없어요. 지역이나 업종을 바꿔 보세요.</p>}
      <ul className="business-results">{result.results.map(place => <li key={place.providerId}>
        <div className="business-row"><span className="business-marker"><MapPin size={23} aria-hidden="true"/></span><div className="business-facts"><small>{place.category}</small><strong>{place.name}</strong><span>{place.address}</span>{place.phone && <a href={`tel:${place.phone}`}>{place.phone}</a>}</div></div>
        <div className="business-actions"><GoogleDirectionsButton place={{ name: place.name, address: place.address, lat: place.lat, lng: place.lng }} label="길찾기"/>
          <a href={place.url} target="_blank" rel="noopener noreferrer">카카오맵 상세·후기</a></div>
      </li>)}</ul>
      {(result.page > 1 || result.hasMore) && <nav className="business-pagination" aria-label="검색 결과 페이지"><button type="button" disabled={result.page <= 1 || loading} onClick={() => void run(searched.query, searched.category, result.page - 1)}>이전</button><span>{result.page} 페이지</span><button type="button" disabled={!result.hasMore || loading} onClick={() => void run(searched.query, searched.category, result.page + 1)}>다음</button></nav>}
    </>}
  </section>;
}
