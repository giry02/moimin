import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

test('public group chat alerts let operators review context, hide messages, and restrict accounts', async t => {
  const temporaryRoot = fileURLToPath(new URL('../../.local/', import.meta.url));
  mkdirSync(temporaryRoot, { recursive: true });
  const directory = mkdtempSync(join(temporaryRoot, 'operator-chat-moderation-'));
  const serverErrors = [];
  const password = 'chat-moderation-' + randomUUID();
  const groupId = 'operator-public-chat';
  const reportsPath = 'admin/reports';
  const alertsPath = `${reportsPath}/alerts`;
  const threat = '신고하면 죽여버릴 거야.';
  let api;
  let origin;
  let now = Date.parse('2026-12-29T03:00:00.000Z');

  t.after(async () => {
    await api?.close();
    rmSync(directory, { recursive: true, force: true });
    assert.deepEqual(serverErrors, []);
  });

  async function start(operatorIds) {
    api = createLocalApi({
      directory,
      mediaDirectory: join(directory, 'objects'),
      operatorIds,
      operatorMfa: { required: false },
      now: () => now,
      onError: error => serverErrors.push(error),
    });
    await listenLoopback(api.server);
    origin = `http://127.0.0.1:${api.server.address().port}`;
  }

  async function request(path, { cookie, data, headers, status = 200 } = {}) {
    const response = await fetch(`${origin}/api/${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: {
        ...(data === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'Spotlog' }),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = await response.json();
    assert.equal(response.status, status, `${path} returned ${JSON.stringify(body)}`);
    return { response, body };
  }

  async function signIn(name) {
    const { response } = await request('account/email/sign-in', { data: { email: `${name}@example.test`, password } });
    return response.headers.get('set-cookie').split(';')[0];
  }

  const command = (cookie, action, fields, status = 200) => request('rpc/moimin_group_command', {
    cookie, status, data: { p_group_id: groupId, p_action: action, p_data: fields },
  });
  const messages = async cookie => {
    const { body: [group] } = await request('rpc/moimin_group_feed', { cookie, data: { p_group_id: groupId } });
    return group.messages;
  };
  const send = async (cookie, body, extra = {}) => {
    now += 1_000;
    const id = randomUUID();
    await command(cookie, 'send', { id, body, ...extra });
    return id;
  };

  await start([]);
  const accounts = new Map();
  for (const name of ['operator', 'owner', 'member', 'support']) {
    const account = await api.auth.provision({ email: `${name}@example.test`, displayName: name, password });
    accounts.set(name, account.id);
  }
  await api.close();
  await start([accounts.get('operator')]);
  const [operator, owner, member, support] = await Promise.all(['operator', 'owner', 'member', 'support'].map(signIn));
  const asOperator = (path, data, status) => request(path, { cookie: operator, data, status });
  await asOperator(`admin/operators/${accounts.get('support')}`, { role: 'SUPPORT', note: '지원 역할 권한 검수' });

  const roomName = '공개 대화 검수 모임';
  const group = {
    revision: 0, name: roomName, kind: 'HOBBY', region: '서울', introduction: '공개 대화 검수용',
    cover: '', publicActivities: [],
    discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'DIRECT' },
  };
  await command(owner, 'create-group', group);
  const privateBefore = await send(owner, threat);
  assert.equal((await asOperator(alertsPath)).body.count, 0);

  await command(owner, 'publish', { ...group, revision: 1 });
  await command(member, 'join', { revision: 2, joinMode: 'DIRECT', nickname: '검수 참가자' });
  const activityId = 'operator-activity-chat';
  await command(owner, 'create-appointment', { id: activityId, title: '검수 약속', kind: 'MEETUP' });
  const activityMessage = await send(owner, threat, { activityId });
  const beforeBody = '일정 확정됐어요. 토요일 열 시에 만나요.';
  const before = await send(owner, beforeBody);
  assert.deepEqual((await asOperator(alertsPath)).body, { count: 0, roomCount: 0, latest: null });

  const messageId = await send(member, threat);
  const afterBody = '이 대화는 여기서 멈춰 주세요. 예약 문의는 010-0000-0000이에요.';
  const after = await send(owner, afterBody);
  await command(member, 'send', { id: messageId, body: threat });

  const { body: alert, response: alertResponse } = await asOperator(alertsPath);
  assert.match(alertResponse.headers.get('cache-control'), /no-store/);
  assert.equal(alert.count, 1);
  assert.equal(alert.roomCount, 1);
  assert.equal(alert.latest.groupName, roomName);
  assert.equal(alert.latest.riskLevel, 'URGENT');
  assert.ok(alert.latest.reason);
  assert.ok(!JSON.stringify(alert).includes(threat));
  for (const cookie of [owner, member, support]) await request(alertsPath, { cookie, status: 403 });
  await request(alertsPath, { status: 401 });

  const { body: list } = await asOperator(`${reportsPath}?source=AUTOMATIC_CHAT`);
  assert.equal(list.summary.autoChatAlerts, 1);
  assert.equal(list.items.length, 1);
  const [report] = list.items;
  assert.equal(report.id, alert.latest.id);
  assert.equal(report.targetId, messageId);
  assert.equal(report.source, 'AUTOMATIC_CHAT');
  assert.equal(report.riskLevel, 'URGENT');
  assert.ok(report.detectionCategories.includes('threat'));
  assert.ok(!JSON.stringify(list).includes(threat));
  const publicMessage = (await messages(owner)).find(message => message.id === messageId);
  assert.equal(publicMessage?.body, threat);
  assert.ok(!Object.hasOwn(publicMessage, 'riskLevel'));

  const secondBody = '야한 이야기 하자.';
  const secondId = await send(member, secondBody);
  const { body: grouped } = await asOperator(alertsPath);
  assert.equal(grouped.count, 2);
  assert.equal(grouped.roomCount, 1);
  const detailPath = `${reportsPath}/${report.id}`;
  for (const cookie of [owner, member, support]) await request(detailPath, { cookie, status: 403 });
  const { body: native } = await request('account/email/sign-in', {
    data: { email: 'operator@example.test', password },
    headers: { Origin: '', 'X-Moimin-Client': 'android' },
  });
  await request(detailPath, { headers: { Authorization: `Bearer ${native.token}`, 'X-Moimin-Client': 'android' }, status: 403 });

  await command(owner, 'unpublish', {});
  const privateAfter = await send(owner, threat);
  await api.close();
  await start([accounts.get('operator')]);
  assert.equal((await asOperator(alertsPath)).body.count, 2);
  const { body: detail, response: detailResponse } = await asOperator(detailPath);
  assert.match(detailResponse.headers.get('cache-control'), /no-store/);
  assert.equal(detail.target.account.id, accounts.get('member'));
  const context = detail.report.chatContext;
  assert.equal(context.roomName, roomName);
  const visibleIds = context.messages.map(message => message.id);
  assert.deepEqual(visibleIds, [before, messageId, after, secondId]);
  for (const id of [activityMessage, privateBefore, privateAfter]) assert.ok(!visibleIds.includes(id));
  assert.deepEqual(context.messages.map(message => message.body), [
    beforeBody, threat, afterBody.replace('010-0000-0000', '[전화번호 생략]'), secondBody,
  ]);
  assert.deepEqual(context.messages.filter(message => message.isTarget).map(message => message.id), [messageId]);
  assert.ok(context.messages.every(message => message.authorName && Number.isFinite(Date.parse(message.createdAt))));

  const hide = await asOperator('admin/actions', { kind: 'HIDE_CONTENT', reportId: report.id, note: '공개 대화 숨김 검수' });
  assert.equal(hide.body.action.targetId, messageId);
  assert.equal(hide.body.reportStatus, 'RESOLVED');
  assert.ok(!(await messages(owner)).some(message => message.id === messageId));
  assert.equal((await asOperator(alertsPath)).body.count, 1);

  const limit = await asOperator('admin/actions', {
    kind: 'RESTRICT_ACCOUNT', reportId: report.id, durationHours: 1, note: '채팅 이용 제한 검수',
  });
  assert.equal(limit.body.action.targetId, accounts.get('member'));
  const rejected = await command(member, 'send', { id: randomUUID(), body: '검수 답장' }, 403);
  assert.equal(rejected.body.code, 'ACCOUNT_RESTRICTED');
  await asOperator(`admin/actions/${limit.body.action.id}/restore`, { note: '검수 이용 제한 해제' });
  await asOperator(`admin/actions/${hide.body.action.id}/restore`, { note: '검수 대화 복원' });
  assert.ok((await messages(owner)).some(message => message.id === messageId));
  const restoredReply = await send(member, '제한 해제 후 전송 확인');
  assert.ok((await messages(owner)).some(message => message.id === restoredReply));

  const remaining = (await asOperator(`${reportsPath}?source=AUTOMATIC_CHAT`)).body.items;
  assert.deepEqual(remaining.map(item => item.targetId), [secondId]);
  assert.equal(remaining[0].riskLevel, 'REVIEW');
  assert.ok(remaining[0].detectionCategories.includes('sexual-content'));
  await asOperator(`${reportsPath}/${remaining[0].id}`, { decision: 'DISMISSED', note: '검수 알림 처리 완료' });
  assert.deepEqual((await asOperator(alertsPath)).body, { count: 0, roomCount: 0, latest: null });
});
