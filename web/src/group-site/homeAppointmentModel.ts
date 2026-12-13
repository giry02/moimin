import { calendarRange, type CalendarRange } from '../together/calendarPlans.ts';
import { koreaDay, publicActivityTimeKey, validPublicStartTime } from '../together/discovery.ts';
import { isMember, type TogetherGroup, type TogetherState } from '../together/model.ts';
import { temporaryRoomPurposeLabel } from '../together/temporaryRooms.ts';

export const homeAppointmentLabels = {
  FAMILY: '가족', FRIENDS: '친구', GROUP: '모임', PERSONAL: '개인', ONE_OFF: '일회성',
} as const;
export type HomeAppointmentKind = keyof typeof homeAppointmentLabels;
export interface HomeAppointment {
  id: string;
  title: string;
  kind: HomeAppointmentKind;
  context: string;
  status: '참석' | '참석 미정' | '내가 잡은 약속' | '응답 전';
  range: CalendarRange | null;
  isToday: boolean;
  startTime?: string;
}

function appointmentKind(group: TogetherGroup): HomeAppointmentKind {
  if (group.spaceType === 'ACTIVITY') return group.temporaryRoom ? 'ONE_OFF' : 'PERSONAL';
  return group.kind === 'FAMILY' || group.kind === 'FRIENDS' ? group.kind : 'GROUP';
}

/** A settled group membership permits viewing its schedule; it never counts as an RSVP. */
export function selectHomeAppointments(state: TogetherState, viewerId: string, at = new Date()): HomeAppointment[] {
  if (!viewerId || !state.members.some(member => member.id === viewerId) || !Number.isFinite(at.getTime())) return [];
  const today = koreaDay(at);
  const groups = new Map(state.groups.filter(group =>
    isMember(state, viewerId, group.id) && !group.archived && !group.blockedMemberIds?.includes(viewerId)
      && !group.temporaryRoom?.closedAt
      && !(group.temporaryRoom?.expiresAt && Date.parse(group.temporaryRoom.expiresAt) <= at.getTime()),
  ).map(group => [group.id, group]));

  const appointments: HomeAppointment[] = [];
  for (const activity of state.activities) {
    const group = groups.get(activity.groupId);
    const attendance = activity.participants[viewerId];
    if (!group || activity.status !== 'PLANNED' || attendance === 'DECLINED') continue;
    const range = calendarRange(activity.date, activity.endDate);
    if (range && range.endDate < today) continue;

    const kind = appointmentKind(group);
    const owner = activity.leadId === viewerId;
    const purpose = kind === 'ONE_OFF' ? group.temporaryRoom?.purpose : undefined;
    const context = group.spaceType === 'ACTIVITY'
      ? purpose ? temporaryRoomPurposeLabel(purpose) : ''
      : group.name;
    appointments.push({
      id: activity.id, title: activity.title, kind, context,
      status: attendance === 'JOINED' ? '참석' : attendance === 'MAYBE' ? '참석 미정' : owner ? '내가 잡은 약속' : '응답 전',
      range, isToday: Boolean(range && range.startDate <= today && today <= range.endDate),
      startTime: range && validPublicStartTime(activity.startTime) ? activity.startTime : undefined,
    });
  }
  return appointments.sort((left, right) =>
    publicActivityTimeKey(left.range?.startDate || '', left.startTime).localeCompare(
      publicActivityTimeKey(right.range?.startDate || '', right.startTime),
    ) || left.id.localeCompare(right.id));
}
