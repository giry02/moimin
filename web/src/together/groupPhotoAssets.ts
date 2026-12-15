import { isSafeTogetherImageUrl } from './contentMedia.ts';
import type { TogetherActivity, TogetherGroup } from './model.ts';
import type { Place } from '../data';

/** Authored synthetic cover photography, never evidence of a real member or event. */
const groupPhotos: Record<string, string> = {
  'public-busan-food': 'friends-shared-meal',
  'public-busan-guide': 'coastal-walking',
  'discovery-gwangan-cafe': 'cafe-conversation',
  'discovery-yeongdo-photo': 'coastal-walking',
  'discovery-gijang-outdoor': 'coastal-walking',
  'discovery-seomyeon-culture': 'cafe-conversation',
  'discovery-seoul-forest': 'coastal-walking',
  'discovery-seoul-culture': 'cafe-conversation',
  'discovery-seoul-mangwon': 'friends-shared-meal',
  'discovery-jeju-slow': 'coastal-walking',
  'discovery-gangneung-photo': 'coastal-walking',
  'discovery-family-weekend': 'coastal-walking',
  'discovery-incheon-taste': 'friends-shared-meal',
  'discovery-busan-books': 'neighborhood-bookclub',
  'discovery-busan-boardgame': 'boardgame-friends',
  'discovery-busan-badminton': 'badminton-club',
  'discovery-busan-running': 'riverside-running',
  'discovery-busan-craft': 'cafe-handcraft',
  'discovery-busan-music': 'music-listening',
  'discovery-busan-language': 'cafe-conversation',
  'discovery-busan-pets': 'neighborhood-dog-walk',
  'family-busan': 'coastal-walking',
  'weekend-walk': 'neighborhood-bookclub',
};

const exampleActivityPhotos: Record<string, string> = {
  'public-busan-food-past': 'friends-shared-meal',
  'public-busan-guide-past': 'cafe-conversation',
  'family-next': 'coastal-walking',
  'family-past': 'coastal-walking',
  'family-undated': 'cafe-conversation',
  'friends-next': 'neighborhood-bookclub',
  'report-company-appointment': 'friends-shared-meal',
};
const publicActivityReferencePlaces: Record<string, string> = {
  'public-busan-food-next': 'public-busan-gukje',
  'public-busan-food-past': 'public-busan-jagalchi',
  'public-busan-guide-next': 'public-busan-dongbaek',
  'public-busan-guide-past': 'public-busan-haeundae',
};

function sceneUrl(photo?: string, base = import.meta.env?.BASE_URL ?? '/'): string {
  return photo ? `${base.replace(/\/?$/, '/')}media/groups/${photo}-20261109.jpg` : '';
}

export function exampleGroupPhoto(groupId: string, base?: string): string {
  return sceneUrl(Object.hasOwn(groupPhotos, groupId) ? groupPhotos[groupId] : undefined, base);
}

/** Public previews can only use the catalogue's artwork, never a member's appointment upload. */
export function publicExampleActivityPhoto(groupId: string, activityId: string, catalogue: readonly Pick<Place, 'id' | 'image' | 'personal'>[] = []): string {
  if (activityId !== `${groupId}-next` && activityId !== `${groupId}-past`) return '';
  const referenceId = Object.hasOwn(publicActivityReferencePlaces, activityId) ? publicActivityReferencePlaces[activityId] : '';
  const placePhoto = referenceId && catalogue.find(place => place.id === referenceId && !place.personal && isSafeTogetherImageUrl(place.image))?.image;
  if (placePhoto) return placePhoto;
  return sceneUrl(Object.hasOwn(exampleActivityPhotos, activityId) ? exampleActivityPhotos[activityId] : undefined) || exampleGroupPhoto(groupId);
}

export function memberActivityPhoto(group: Pick<TogetherGroup, 'id' | 'sourceKind'>, activity: Pick<TogetherActivity, 'id' | 'groupId' | 'cover' | 'journey'>) {
  if (activity.groupId !== group.id) return { image: '', reference: false };
  if (activity.cover && isSafeTogetherImageUrl(activity.cover)) return { image: activity.cover, reference: false };
  const knownPrivateExample = group.id === 'family-busan' && ['family-next', 'family-past', 'family-undated'].includes(activity.id)
    || group.sourceKind === 'EXAMPLE' && (group.id === 'weekend-walk' && activity.id === 'friends-next'
      || group.id === 'report-company-room' && activity.id === 'report-company-appointment');
  const reference = knownPrivateExample ? sceneUrl(exampleActivityPhotos[activity.id])
    : group.sourceKind === 'EXAMPLE' ? publicExampleActivityPhoto(group.id, activity.id) : '';
  if (reference) return { image: reference, reference: true };
  const journeyCover = activity.journey?.cover;
  return { image: journeyCover && isSafeTogetherImageUrl(journeyCover) ? journeyCover : '', reference: false };
}
