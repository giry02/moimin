import { selectAccountAdapterMode, shouldStartReportDemo } from './accountEntry.ts';
import { createReviewAccountAdapter } from './reviewAccountService.ts';
import { createSocialAccountAdapter } from './socialAccountService.ts';
import { createSupabaseAccountAdapter } from './supabaseAccountService.ts';
import { getSpotlogSupabase, hasSpotlogSupabaseSettings } from './supabaseClient.ts';
import { reportDataMode, reportSampleMode, reportSampleStorageKey } from './reportSample.ts';

const endpoint = import.meta.env?.VITE_ACCOUNT_ENDPOINT ?? '';
const supabaseRequested = hasSpotlogSupabaseSettings();
const reviewMode = reportDataMode || (import.meta.env?.BASE_URL ?? '/') === '/' ? import.meta.env?.VITE_ACCOUNT_REVIEW_MODE : undefined;
const mode = selectAccountAdapterMode({ endpoint, development: Boolean(import.meta.env?.DEV), reviewMode,
  supabaseRequested, reportSample: reportDataMode });
// Explicit server settings never fall back to review after an error. Only the
// existing, explicitly requested report/places/tours sample stays isolated.
export const defaultAccountAdapter = mode === 'SERVICE' ? createSocialAccountAdapter(endpoint)
  : mode === 'SUPABASE' ? createSupabaseAccountAdapter(getSpotlogSupabase(), true)
  : mode === 'REVIEW' ? createReviewAccountAdapter(undefined, {
    initiallySignedIn: shouldStartReportDemo({ reportSample: reportSampleMode, development: Boolean(import.meta.env?.DEV), reviewMode: import.meta.env?.VITE_ACCOUNT_REVIEW_MODE, endpoint, supabaseRequested }),
    ...(reportDataMode ? { sessionKey: reportSampleStorageKey('spotlog.review.account.session.v1') } : {}),
  })
  : createSocialAccountAdapter('');
