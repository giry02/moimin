import type { AccountEntry, AccountView } from './accountContext';

export type AccountAdapterMode = 'SERVICE' | 'SUPABASE' | 'REVIEW' | 'UNCONNECTED';

/** An explicit endpoint never falls back to a review identity. */
export function selectAccountAdapterMode({ endpoint, development, reviewMode, supabaseRequested = false, reportSample = false }: { endpoint: string; development: boolean; reviewMode?: string; supabaseRequested?: boolean; reportSample?: boolean }): AccountAdapterMode {
  if (endpoint) return 'SERVICE';
  if (supabaseRequested && !(reportSample && (development || reviewMode === '1'))) return 'SUPABASE';
  return development || reviewMode === '1' ? 'REVIEW' : 'UNCONNECTED';
}

/** A direct demo link may start only an explicitly enabled, isolated review identity. */
export function shouldStartReportDemo({ reportSample, development, reviewMode, endpoint = '', supabaseRequested = false }: {
  reportSample: boolean; development: boolean; reviewMode?: string; endpoint?: string; supabaseRequested?: boolean;
}): boolean {
  return reportSample && (development || reviewMode === '1') && !endpoint.trim() && !supabaseRequested;
}

/** Only review-login entries receive the public pair; service passwords stay empty. */
export function initialEmailLoginCredentials({ initialView, initialEntry, reviewAccount, memberEmail }: {
  initialView: AccountView;
  initialEntry?: AccountEntry;
  reviewAccount?: { email: string; password: string };
  memberEmail?: string | null;
}): { email: string; password: string } {
  if (initialEntry === 'reset') return { email: memberEmail ?? '', password: '' };
  if (initialView !== 'login' || (initialEntry && initialEntry !== 'email')) return { email: '', password: '' };
  return { email: reviewAccount?.email ?? '', password: reviewAccount?.password ?? '' };
}
