import { createContext, useContext } from 'react';
import type { Place } from '../data';

/** Active only for an authenticated account in the shared group service. */
export interface KakaoBusinessRegistration {
  userId: string;
  savedPlaceIds: readonly string[];
  register: (selectionToken: string, signal: AbortSignal) => Promise<Place>;
  save: (place: Place) => Promise<void>;
}

export const KakaoBusinessRegistrationContext = createContext<KakaoBusinessRegistration | null>(null);
export const useKakaoBusinessRegistration = () => useContext(KakaoBusinessRegistrationContext);

export function isKakaoPlaceUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/place\.map\.kakao\.com\/\d{1,30}$/.test(value);
}
