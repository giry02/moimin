import type { AuditEvent } from './admin-api';

const reportFragment = /^#report=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const objectId = /^[A-Za-z0-9_-]{1,128}$/;

export type AdminDetailTarget =
  | { kind: 'report' | 'member'; id: string }
  | { kind: 'post'; id: string; reportId: string };

function validObjectId(id: string) {
  return objectId.exec(id)?.[0] === id && !['__proto__', 'constructor', 'prototype'].includes(id);
}

export function reportIdFromHash(hash: string): string | null {
  const match = reportFragment.exec(hash);
  return match && match[0] === hash ? match[1].toLowerCase() : null;
}

export function adminDetailFromHash(hash: string): AdminDetailTarget | null {
  const reportId = reportIdFromHash(hash);
  if (reportId) return { kind: 'report', id: reportId };

  if (hash.startsWith('#member=')) {
    const id = hash.slice('#member='.length);
    return validObjectId(id) ? { kind: 'member', id } : null;
  }

  if (hash.startsWith('#post=')) {
    const [post, report, ...extra] = hash.split('&');
    const id = post.slice('#post='.length);
    const scopedReportId = reportIdFromHash(`#${report ?? ''}`);
    if (!extra.length && validObjectId(id) && scopedReportId) return { kind: 'post', id, reportId: scopedReportId };
  }
  return null;
}

export function auditDetailHref({ event, entityType, entityId, reportId }: Pick<AuditEvent, 'event' | 'entityType' | 'entityId' | 'reportId'>): string | null {
  if (event === 'VIEW_REPORT' && entityType === 'REPORT' && reportId === entityId) {
    const id = reportIdFromHash(`#report=${entityId}`);
    return id ? `#report=${id}` : null;
  }
  if (entityType === 'ACCOUNT' && (event === 'RESTRICT_ACCOUNT' || event === 'RESTORE_RESTRICT_ACCOUNT')) {
    return validObjectId(entityId) ? `#member=${entityId}` : null;
  }
  if (entityType === 'POST' && (event === 'HIDE_CONTENT' || event === 'RESTORE_HIDE_CONTENT')) {
    const id = reportIdFromHash(`#report=${reportId}`);
    return validObjectId(entityId) && id ? `#post=${entityId}&report=${id}` : null;
  }
  return null;
}
