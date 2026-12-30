import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

test('service operators alone can review a scoped report and record one decision', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-operator-'));
  const password = 'operator-test-' + randomUUID();
  const groupId = 'operator-example-room';
  const errors = [];
  let now = Date.parse('2026-12-29T03:00:00.000Z');
  let api;
  let origin;
  t.after(async () => {
    if (api) await api.close();
    rmSync(directory, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });

  async function start(operatorIds) {
    api = createLocalApi({ directory, operatorIds, now: () => now, onError: error => errors.push(error) });
    await listenLoopback(api.server);
    origin = 'http://127.0.0.1:' + api.server.address().port;
  }
  function request(path, { cookie, body, headers } = {}) {
    return fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' }),
        ...(cookie ? { Cookie: cookie } : {}), ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function signIn(name) {
    const response = await request('account/email/sign-in', { body: { email: name + '@example.test', password } });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function command(cookie, action, fields) {
    const response = await request('rpc/moimin_group_command', { cookie, body: {
      p_group_id: groupId, p_action: action, p_data: fields,
    } });
    if (response.status !== 200) assert.fail(action + ': ' + response.status + ' ' + await response.text());
  }

  await start([]);
  for (const name of ['operator', 'owner', 'member', 'staff']) {
    await api.auth.provision({ email: name + '@example.test', displayName: name, password });
  }
  const operatorId = api.db.prepare('SELECT id FROM users WHERE email=?').get('operator@example.test').id;
  const memberId = api.db.prepare('SELECT id FROM users WHERE email=?').get('member@example.test').id;
  const unconfigured = await signIn('operator');
  assert.equal((await request('admin/reports', { cookie: unconfigured })).status, 403);
  await api.close();

  await start([operatorId]);
  const [operator, owner, member] = await Promise.all(['operator', 'owner', 'member'].map(signIn));
  const listPath = 'admin/reports';
  assert.equal((await request(listPath)).status, 401);
  assert.equal((await request(listPath, { cookie: owner })).status, 403);
  assert.equal((await request(listPath, { cookie: member, headers: { 'X-Moimin-Actor': operatorId } })).status, 403);
  assert.equal((await request(listPath, { cookie: operator, headers: { 'X-Moimin-Actor': memberId } })).status, 401);
  const native = await request('account/email/sign-in', { body: { email: 'operator@example.test', password }, headers: {
    Origin: '', 'X-Moimin-Client': 'android',
  } });
  assert.equal(native.status, 200);
  const { token } = await native.json();
  assert.equal(typeof token, 'string');
  assert.equal((await request(listPath, { headers: { Authorization: 'Bearer ' + token, 'X-Moimin-Client': 'android' } })).status, 403);

  await command(owner, 'publish', {
    revision: 0, name: '운영자 검수 모임', kind: 'HOBBY', region: '서울', introduction: '검수용', cover: '', publicActivities: [],
    discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' },
  });
  await command(member, 'join', { revision: 1, joinMode: 'APPROVAL', nickname: '검수 참가자' });
  await command(owner, 'approve', { userId: memberId });
  await command(member, 'post', { id: 'reported-post', category: 'FREE', title: '신고 대상 제목',
    body: '검수용 신고 대상 내용 contact@example.test https://example.test/private' });
  await command(member, 'post', { id: 'private-unreported-post', category: 'FREE', title: '신고되지 않은 게시물', body: '별개 비공개 내용' });
  assert.equal((await request('reports', { cookie: owner, body: {
    groupId, targetType: 'POST', targetId: 'reported-post', reason: '광고·도배',
  } })).status, 200);
  const first = await request(listPath, { cookie: operator });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('cache-control'), /no-store/);
  const firstPage = await first.json();
  assert.deepEqual(firstPage.counts, { OPEN: 1, RESOLVED: 0, DISMISSED: 0 });
  assert.equal(firstPage.operator.displayName, 'operator');
  const [report] = firstPage.items;
  assert.equal(report.groupName, '운영자 검수 모임');
  assert.equal(report.reason, '광고·도배');
  assert.equal(report.targetId, 'reported-post');
  assert.doesNotMatch(JSON.stringify(firstPage), /@example\.test|reporter|검수용 신고 대상 내용|별개 비공개 내용/);

  const detailPath = listPath + '/' + report.id;
  assert.equal((await request(detailPath, { cookie: owner })).status, 403);
  const detail = await (await request(detailPath, { cookie: operator })).json();
  assert.deepEqual(detail.target, { available: true, title: '신고 대상 제목', body: '검수용 신고 대상 내용 [이메일 생략] [링크 생략]',
    account: { id: memberId, displayName: 'member' } });
  assert.equal(detail.review, null);
  assert.doesNotMatch(JSON.stringify(detail), /@example\.test|reporter|별개 비공개 내용/);

  const decision = { decision: 'RESOLVED', note: '운영 검수 완료' };
  assert.equal((await request(detailPath, { cookie: owner, body: decision })).status, 403);
  assert.equal((await request(detailPath, { cookie: operator, body: decision, headers: { Origin: 'https://other.example.test' } })).status, 403);
  assert.equal((await request(detailPath, { cookie: operator, body: { decision: 'DELETE', note: '검수' } })).status, 400);
  const results = await Promise.all([request(detailPath, { cookie: operator, body: decision }),
    request(detailPath, { cookie: operator, body: { decision: 'DISMISSED', note: '동시 요청' } })]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const saved = await results.find(response => response.status === 200).json();
  const accepted = await (await request(detailPath, { cookie: operator })).json();
  assert.equal(accepted.report.status, saved.status);
  assert.equal(accepted.review.reviewedAt, saved.reviewedAt);
  assert.ok(['운영 검수 완료', '동시 요청'].includes(accepted.review.note));
  assert.deepEqual(accepted.target, detail.target);
  assert.equal(api.db.prepare('SELECT COUNT(*) AS total FROM entries WHERE gid=?').get(groupId).total, 2);

  const oldReports = api.db.prepare('INSERT INTO reports(id,gid,kind,target,reason,created) VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < 26; i++) oldReports.run(randomUUID(), groupId, 'POST', 'reported-post', '기타', '2026-12-29T00:00:00.000Z');
  const one = await (await request(listPath + '?status=OPEN', { cookie: operator })).json();
  assert.equal(one.items.length, 25);
  assert.ok(one.nextCursor);
  const two = await (await request(listPath + '?status=OPEN&cursor=' + encodeURIComponent(one.nextCursor), { cookie: operator })).json();
  assert.equal(two.items.length, 1);
  assert.equal(two.nextCursor, null);
  assert.equal(new Set([...one.items, ...two.items].map(item => item.id)).size, 26);

  const [operatorSession, staff] = await Promise.all([request('admin/session', { cookie: operator }).then(response => response.json()), signIn('staff')]);
  assert.equal(operatorSession.operator.role, 'OWNER');
  const staffId = api.db.prepare('SELECT id FROM users WHERE email=?').get('staff@example.test').id;
  const staffPath = 'admin/operators/' + staffId;
  const forStaff = (path, body) => request(path, { cookie: staff, body });
  const asOperator = (path, body) => request(path, { cookie: operator, body });
  assert.equal((await forStaff('admin/members')).status, 403);
  assert.equal((await asOperator(staffPath, { role: 'OWNER', note: '부적절한 최상위 권한 부여' })).status, 400);
  assert.equal((await asOperator(staffPath, { role: 'SUPPORT', note: '고객지원 권한 부여' })).status, 200);
  assert.equal((await forStaff('admin/session').then(response => response.json())).operator.role, 'SUPPORT');
  assert.equal((await forStaff('admin/members?q=member%40example.test').then(response => response.json())).items[0].email, 'm•••@•••');
  assert.equal((await asOperator('admin/members/' + memberId).then(response => response.json())).member.email, 'member@example.test');
  assert.equal((await forStaff('admin/groups?q=' + encodeURIComponent('서울')).then(response => response.json())).items[0].id, groupId);
  assert.equal((await forStaff('admin/reports')).status, 403);
  assert.equal((await forStaff('admin/actions', { kind: 'HIDE_GROUP', targetId: groupId, note: '권한 미부여 검수' })).status, 403);
  assert.equal((await asOperator('admin/operators').then(response => response.json())).items.length, 2);
  assert.equal((await asOperator(staffPath, { role: 'MODERATOR', note: '신고 담당 권한 부여' })).status, 200);
  assert.equal((await forStaff(staffPath, { role: null, note: '운영자 권한 수정 금지' })).status, 403);
  assert.equal((await forStaff('admin/reports')).status, 200);

  const moderationReport = one.items[0];
  const moderationPath = 'admin/reports/' + moderationReport.id;
  assert.equal((await asOperator(moderationPath + '/assign', { assigneeId: memberId })).status, 400);
  assert.equal((await forStaff(moderationPath + '/assign', { assigneeId: staffId })).status, 200);
  const assigned = await asOperator(moderationPath).then(response => response.json());
  assert.deepEqual(assigned.assignee, { id: staffId, displayName: 'staff' });
  assert.equal(assigned.report.status, 'OPEN');
  assert.equal((await asOperator(moderationPath + '/assign', { assigneeId: null })).status, 200);
  const hideBody = { kind: 'HIDE_CONTENT', reportId: moderationReport.id, note: '게시물 노출 중단' };
  const visibility = path => request('rpc/' + path, { cookie: member, body: { p_group_id: groupId } }).then(response => response.json());
  const groupFeed = () => visibility('moimin_group_feed');
  const boardFeed = () => visibility('moimin_workspace_feed');
  const actions = await Promise.all([asOperator('admin/actions', hideBody), forStaff('admin/actions', hideBody)]);
  assert.deepEqual(actions.map(response => response.status).sort(), [200, 409]);
  const { action: hidden, reportStatus } = await actions.find(response => response.ok).json();
  assert.equal(reportStatus, 'RESOLVED');
  assert.deepEqual((await boardFeed()).posts.map(post => post.id), ['private-unreported-post']);
  assert.equal(api.db.prepare('SELECT COUNT(*) AS total FROM entries WHERE gid=?').get(groupId).total, 2);
  assert.equal((await asOperator('admin/actions/' + hidden.id + '/restore', { note: '게시물 노출 복원' })).status, 200);
  assert.equal((await boardFeed()).posts.length, 2);

  const restrict = { kind: 'RESTRICT_ACCOUNT', reportId: moderationReport.id, durationHours: 1, note: '한 시간 이용 제한' };
  const account = await asOperator('admin/actions', restrict).then(response => response.json());
  assert.equal(account.action.targetId, memberId);
  assert.equal((await groupFeed())[0].accountRestrictedUntil, account.action.expiresAt);
  const attemptedWrite = () => request('rpc/moimin_group_command', { cookie: member, body: { p_group_id: groupId, p_action: 'send', p_data: { id: randomUUID(), body: '검수 대화' } } });
  assert.deepEqual(await attemptedWrite().then(response => response.json()), { code: 'ACCOUNT_RESTRICTED' });
  assert.equal((await boardFeed()).posts.length, 2);
  assert.equal((await asOperator('admin/actions/' + account.action.id + '/restore', { note: '이용 제한 해제' })).status, 200);
  assert.equal((await attemptedWrite()).status, 200);
  assert.equal((await groupFeed())[0].accountRestrictedUntil, undefined);
  assert.equal((await asOperator('admin/actions', restrict)).status, 200);
  now += 3600001;
  assert.deepEqual(await request('account/restriction', { cookie: member }).then(response => response.json()), { restriction: null });
  assert.equal((await attemptedWrite()).status, 200);

  const groupHide = await asOperator('admin/actions', { kind: 'HIDE_GROUP', targetId: groupId, note: '모집과 공개 노출 임시 중단' }).then(response => response.json());
  const publicFeed = () => request('rpc/moimin_group_feed', { body: {} }).then(response => response.json());
  assert.deepEqual(await publicFeed(), []);
  assert.equal((await groupFeed())[0].operatorHidden, true);
  assert.equal((await boardFeed()).posts.length, 2);
  assert.equal((await asOperator('admin/actions/' + groupHide.action.id + '/restore', { note: '모집과 공개 노출 복원' })).status, 200);
  assert.ok((await publicFeed()).some(group => group.id === groupId));
  const overview = await asOperator('admin/overview').then(response => response.json());
  assert.equal(overview.counts.members, 4);
  assert.equal(overview.counts.activeActions, 0);
  assert.equal(typeof overview.signup.emailDeliveryConfigured, 'boolean');
  const audit = await asOperator('admin/audit').then(response => response.json());
  assert.ok(audit.items.some(event => event.event === 'RESTORE_HIDE_GROUP'));
  const reportAudit = await asOperator('admin/audit?entityType=REPORT').then(response => response.json());
  assert.ok(reportAudit.items.some(event => event.event === 'REPORT_ASSIGNED'));
  assert.ok(reportAudit.items.every(event => event.entityType === 'REPORT'));
  assert.equal((await asOperator(staffPath, { role: null, note: '신고 담당 권한 회수' })).status, 200);
  assert.equal((await forStaff('admin/session')).status, 403);
});
