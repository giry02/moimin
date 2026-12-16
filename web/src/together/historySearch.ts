import { chatDigestDayKey } from './chatDigest.ts';
import type { ChatSearchFilters } from './chatSearch.ts';
import type { TogetherPost } from './model.ts';

const day = 86_400_000;
const recentStart = (now: number) => chatDigestDayKey(now - 89 * day);

// These filters operate on already loaded data. A search never fetches another page.
export function historyFilters(filters: ChatSearchFilters, now = Date.now()): ChatSearchFilters {
  if (filters.scope === 'all') return { ...filters, scope: 'date', from: recentStart(now), to: chatDigestDayKey(now) };
  if (filters.scope === 'date' && filters.from && filters.to && Date.parse(filters.to) - Date.parse(filters.from) >= 90 * day) {
    throw new Error('검색 기간은 한 번에 90일까지 지정할 수 있어요.');
  }
  return filters;
}

export function filterRecentPosts(posts: TogetherPost[], query: string, now = Date.now()): TogetherPost[] {
  const term = query.trim().slice(0, 100).normalize('NFKC').toLocaleLowerCase('ko-KR');
  if (!term) return posts;
  const from = Date.parse(recentStart(now) + 'T00:00:00+09:00');
  return posts.filter(post => {
    const at = Date.parse(post.createdAt);
    return at >= from && at <= now && (post.title + ' ' + post.body).normalize('NFKC').toLocaleLowerCase('ko-KR').includes(term);
  });
}
