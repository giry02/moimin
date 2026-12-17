import { selectAccountAdapterMode, shouldStartReportDemo } from './accountEntry.ts';
import { createReviewAccountAdapter } from './reviewAccountService.ts';
import { createSocialAccountAdapter } from './socialAccountService.ts';
import { createSupabaseAccountAdapter } from './supabaseAccountService.ts';
import { getSpotlogSupabase, hasSpotlogSupabaseSettings, parseSpotlogSupabasePublicSettings } from './supabaseClient.ts';
import { clearMoiminPushBeforeSignOut } from './group-site/moiminWebPush.ts';
import { reportDataMode, reportLoginMode, reportSampleMode, reportSampleStorageKey } from './reportSample.ts';
import { isLocalBackend } from './localBackend.ts';
import { createLocalAccountAdapter } from './localAccountService.ts';

const reviewOnly = import.meta.env?.VITE_MOIMIN_BACKEND === 'review';
const endpoint = reviewOnly ? '' : import.meta.env?.VITE_ACCOUNT_ENDPOINT ?? '';
const supabaseRequested = !reviewOnly && hasSpotlogSupabaseSettings();
const isolatedMoiminDemo = reportSampleMode && import.meta.env?.VITE_MOIMIN_CLOUD_GROUPS === '1';
const reviewMode = reviewOnly ? '1' : reportDataMode || (import.meta.env?.BASE_URL ?? '/') === '/' ? import.meta.env?.VITE_ACCOUNT_REVIEW_MODE : undefined;
const mode = selectAccountAdapterMode({ endpoint, development: Boolean(import.meta.env?.DEV), reviewMode,
  supabaseRequested, reportSample: reportDataMode });
// Explicit server settings never fall back to review after an error. Only the
// existing, explicitly requested report/places/tours sample stays isolated.
export const defaultAccountAdapter = isLocalBackend() ? createLocalAccountAdapter({ clearNotificationSubscription: clearMoiminPushBeforeSignOut })
  : mode === 'SERVICE' ? createSocialAccountAdapter(endpoint)
  : mode === 'SUPABASE' ? createSupabaseAccountAdapter(getSpotlogSupabase(), true, {
    projectOrigin: import.meta.env?.VITE_MOIMIN_AUTH_ENROLLMENT === '1'
      ? parseSpotlogSupabasePublicSettings(import.meta.env.VITE_SUPABASE_URL ?? '', import.meta.env.VITE_SUPABASE_ANON_KEY ?? '')?.url : undefined,
    clearNotificationSubscription: clearMoiminPushBeforeSignOut,
  })
  : mode === 'REVIEW' ? createReviewAccountAdapter(undefined, {
    initiallySignedIn: shouldStartReportDemo({ reportSample: reportSampleMode && !reportLoginMode, development: Boolean(import.meta.env?.DEV), reviewMode: import.meta.env?.VITE_ACCOUNT_REVIEW_MODE, endpoint, supabaseRequested: supabaseRequested && !isolatedMoiminDemo }),
    ...(reportDataMode ? { sessionKey: reportSampleStorageKey(reportLoginMode ? 'spotlog.review.explicit-login.session.v1' : 'spotlog.review.account.session.v1') } : {}),
  })
  : createSocialAccountAdapter('');
