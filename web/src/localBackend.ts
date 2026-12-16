import { reportDataMode } from './reportSample.ts';

// Product builds use the same-origin API. Demo and previous cloud builds require an explicit mode.
export function isLocalBackend() {
  const env = import.meta.env;
  return Boolean(env && env.MODE !== 'test' && !reportDataMode && env.VITE_MOIMIN_BACKEND !== 'legacy'
    && env.VITE_MOIMIN_BACKEND !== 'review' && (env.VITE_MOIMIN_BACKEND === 'local' || env.VITE_ACCOUNT_REVIEW_MODE !== '1'));
}
