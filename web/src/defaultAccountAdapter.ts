import { selectAccountAdapterMode } from './accountEntry.ts';
import { createReviewAccountAdapter } from './reviewAccountService.ts';
import { createSocialAccountAdapter } from './socialAccountService.ts';
import { createSupabaseAccountAdapter } from './supabaseAccountService.ts';
import { getSpotlogSupabase, hasSpotlogSupabaseSettings } from './supabaseClient.ts';
import { reportDataMode } from './reportSample.ts';

const endpoint = import.meta.env?.VITE_ACCOUNT_ENDPOINT ?? '';
const mode = selectAccountAdapterMode({ endpoint, development: Boolean(import.meta.env?.DEV), reviewMode: import.meta.env?.VITE_ACCOUNT_REVIEW_MODE,
  supabaseRequested: hasSpotlogSupabaseSettings(), reportSample: reportDataMode });
// Explicit server settings never fall back to review after an error. Only the
// existing, explicitly requested report/places/tours sample stays isolated.
export const defaultAccountAdapter = mode === 'SERVICE' ? createSocialAccountAdapter(endpoint)
  : mode === 'SUPABASE' ? createSupabaseAccountAdapter(getSpotlogSupabase(), true)
  : (import.meta.env?.DEV || import.meta.env?.VITE_ACCOUNT_REVIEW_MODE === '1') && mode === 'REVIEW' ? createReviewAccountAdapter()
  : createSocialAccountAdapter('');
