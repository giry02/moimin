const basePath = import.meta.env?.BASE_URL ?? '/';
const reportKeyPrefix = basePath === '/' ? 'spotlog.report-data.v1:' : 'moimin.report-data.v1:';

const sampleDataAllowed = typeof window !== 'undefined'
  && Boolean(import.meta.env?.DEV || import.meta.env?.VITE_ACCOUNT_REVIEW_MODE === '1')
  && !import.meta.env?.VITE_ACCOUNT_ENDPOINT?.trim();
const sampleKind = sampleDataAllowed ? new URLSearchParams(window.location.search).get('demo') : null;
export const reportLoginMode = sampleKind === 'login';
export const reportSampleMode = sampleKind === 'report' || reportLoginMode;
export const reportDataMode = reportSampleMode || sampleKind === 'places' || sampleKind === 'tours';
export const reportLoginHref = sampleDataAllowed && !reportDataMode ? '?demo=login#profile' : undefined;

export const reportSampleStorageKey = (key: string) => `${reportKeyPrefix}${key}`;

const reportSampleStorage: Storage = {
  get length() { return sampleKeys().length; },
  key: index => sampleKeys()[index]?.slice(reportKeyPrefix.length) ?? null,
  getItem: key => window.localStorage.getItem(reportSampleStorageKey(key)),
  setItem: (key, value) => window.localStorage.setItem(reportSampleStorageKey(key), value),
  removeItem: key => window.localStorage.removeItem(reportSampleStorageKey(key)),
  clear: () => sampleKeys().forEach(key => window.localStorage.removeItem(key)),
};

function sampleKeys() {
  return Object.keys(window.localStorage).filter(key => key.startsWith(reportKeyPrefix));
}

export function customerStorage(): Storage {
  return reportDataMode ? reportSampleStorage : window.localStorage;
}
