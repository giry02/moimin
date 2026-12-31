import test from 'node:test';
import assert from 'node:assert/strict';
import { adminDetailFromHash, auditDetailHref, reportIdFromHash } from '../src/group-site/admin-report-link.ts';

const report = '49e57d83-1a53-4ea1-ab98-53277f198eb8';

test('admin report links resolve the exact canonical report UUID', () => {
  assert.equal(reportIdFromHash(`#report=${report}`), report);
  assert.equal(reportIdFromHash(`#report=${report.toUpperCase()}`), report);
});

test('admin report links ignore malformed fragments and extra instructions', () => {
  for (const hash of ['', '#report=', '#report=../../members', '#report=%2f%2fother.example',
    `#report=${report}&report=${report}`, `#report=${report}/hide`, `#report=${report}%0A`, `#report=${report}\n`]) {
    assert.equal(reportIdFromHash(hash), null, hash);
  }
});

test('member restrictions with or without a report link directly to the same account', () => {
  const member = 'account-QA_1';
  for (const event of ['RESTRICT_ACCOUNT', 'RESTORE_RESTRICT_ACCOUNT']) {
    for (const reportId of [null, report]) {
      const hash = auditDetailHref({ event, entityType: 'ACCOUNT', entityId: member, reportId });
      assert.equal(hash, `#member=${member}`);
      assert.deepEqual(adminDetailFromHash(hash), { kind: 'member', id: member });
    }
  }
});

test('operator role grants, changes, and removals open the affected member', () => {
  const member = 'account-QA_2';
  for (const event of ['SET_ROLE', 'REMOVE_ROLE']) {
    const hash = auditDetailHref({ event, entityType: 'ACCOUNT', entityId: member, reportId: null });
    assert.equal(hash, `#member=${member}`);
    assert.deepEqual(adminDetailFromHash(hash), { kind: 'member', id: member });
  }
});

test('group hide and restore records open the affected group even without a report', () => {
  const group = 'group-QA_1';
  for (const event of ['HIDE_GROUP', 'RESTORE_HIDE_GROUP']) {
    for (const reportId of [null, report]) {
      const hash = auditDetailHref({ event, entityType: 'GROUP', entityId: group, reportId });
      assert.equal(hash, `#group=${group}`);
      assert.deepEqual(adminDetailFromHash(hash), { kind: 'group', id: group });
    }
  }
});

test('post hide and restore links keep both the exact post and its related report', () => {
  const post = 'post-QA_1';
  for (const event of ['HIDE_CONTENT', 'RESTORE_HIDE_CONTENT']) {
    const hash = auditDetailHref({ event, entityType: 'POST', entityId: post, reportId: report });
    assert.equal(hash, `#post=${post}&report=${report}`);
    assert.deepEqual(adminDetailFromHash(hash), { kind: 'post', id: post, reportId: report });
  }
  const reportLink = auditDetailHref({ event: 'VIEW_REPORT', entityType: 'REPORT', entityId: report, reportId: report });
  assert.deepEqual(adminDetailFromHash(reportLink), { kind: 'report', id: report });
});

test('unrelated or malformed moderation records have no detail link', () => {
  for (const action of [
    { event: 'HIDE_CONTENT', entityType: 'MESSAGE', entityId: 'message-1', reportId: report },
    { event: 'RESTORE_HIDE_CONTENT', entityType: 'POST', entityId: 'post-1', reportId: null },
    { event: 'RESTRICT_ACCOUNT', entityType: 'POST', entityId: 'post-1', reportId: report },
    { event: 'SET_ROLE', entityType: 'GROUP', entityId: 'group-1', reportId: null },
    { event: 'REMOVE_ROLE', entityType: 'ACCOUNT', entityId: 'member-1&group=group-1', reportId: null },
    { event: 'HIDE_GROUP', entityType: 'ACCOUNT', entityId: 'member-1', reportId: null },
    { event: 'RESTORE_HIDE_GROUP', entityType: 'GROUP', entityId: 'prototype', reportId: null },
    { event: 'VIEW_REPORT', entityType: 'REPORT', entityId: report, reportId: null },
  ]) assert.equal(auditDetailHref(action), null);

  for (const hash of ['#member=constructor', '#member=../../member', '#member=m-1\n', '#member=m-1&other=1',
    `#member=${'a'.repeat(129)}`, '#group=', '#group=..%2Fgroup-1', '#group=group-1&member=m-1',
    '#post=post-1', `#post=post-1&report=${report}&report=${report}`, `#post=%2f&report=${report}`]) {
    assert.equal(adminDetailFromHash(hash), null, hash);
  }
});
