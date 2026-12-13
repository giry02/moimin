import { koreaDay, shiftDay } from '../together/discovery.ts';

export const REPORT_ENTERPRISE_RECORD_KEY = 'spotlog.enterprise-event.v1:report';
type StorageAccess = Pick<Storage, 'getItem'>;

function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T12:00:00+09:00');
  return Number.isFinite(date.getTime()) && koreaDay(date) === value;
}

/** Reuse this report's saved event day without changing either workspace on read. */
export function getReportEnterpriseDate(now: Date, storage?: StorageAccess, existingAppointmentDate?: string): string {
  try {
    const record = storage?.getItem(REPORT_ENTERPRISE_RECORD_KEY);
    const stored: unknown = record ? JSON.parse(record)?.plan?.conditions?.date : undefined;
    if (validDate(stored)) return stored;
  } catch { /* The enterprise repository handles its own data recovery. */ }
  if (validDate(existingAppointmentDate)) return existingAppointmentDate;
  return shiftDay(koreaDay(now), 7);
}
