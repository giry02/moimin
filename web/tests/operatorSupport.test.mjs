import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

test('members see their own support outcomes, submit appeals and read a scoped staff reply', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-support-'));
  const password = 'support-test-' + randomUUID();
  const names = ['operator','support','moderator','owner','member','unrelated'];
  let api, origin;
  t.after(async () => {
    await api?.close();
    rmSync(directory,{recursive:true,force:true});
  });
  async function start(operatorIds) {
    api=createLocalApi({directory,operatorIds});
    await listenLoopback(api.server);
    origin='http://127.0.0.1:'+api.server.address().port;
  }
  function request(path,cookie,body,heads={}) {
    return fetch(origin+'/api/'+path,{
      method:body===undefined?'GET':'POST',
      headers:{...(body===undefined?{}:{Origin:origin,'X-Requested-With':'Spotlog','Content-Type':'application/json'}),
        ...(cookie?{Cookie:cookie}:{}),...heads},
      body:body===undefined?undefined:JSON.stringify(body),
    });
  }
  async function valid(path,cookie,body) {
    const result=await request(path,cookie,body);
    assert.equal(result.status,200,path+': '+await result.clone().text());
    return result.json();
  }
  async function signIn(name) {
    const result=await request('account/email/sign-in','',{email:name+'@example.test',password});
    assert.equal(result.status,200);
    return result.headers.get('set-cookie').split(';')[0];
  }

  await start([]);
  const people={};
  for(const name of names) people[name]=await api.auth.provision({email:name+'@example.test',displayName:name,password});
  await api.close();
  await start([people.operator.id]);
  const cookies=[];
  for(const name of names) cookies.push(await signIn(name));
  const [operator,support,moderator,owner,member,unrelated]=cookies;
  await valid('admin/operators/'+people.support.id,operator,{role:'SUPPORT',note:'고객지원 배정'});
  await valid('admin/operators/'+people.moderator.id,operator,{role:'MODERATOR',note:'신고 담당 배정'});
  const groupId='support-test-group';
  const command=(cookie,action,data)=>valid('rpc/moimin_group_command',cookie,{p_group_id:groupId,p_action:action,p_data:data});
  await command(owner,'publish',{revision:0,name:'문의 검수 모임',kind:'HOBBY',region:'서울',introduction:'문의 검수',cover:'',publicActivities:[],
    discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  await command(member,'join',{revision:1,joinMode:'APPROVAL',nickname:'참가자'});
  await command(owner,'approve',{userId:people.member.id});
  const targetId=randomUUID();
  await command(owner,'send',{id:targetId,body:'문의 검수용 신고 대상'});
  await valid('reports',member,{groupId,targetType:'MESSAGE',targetId,reason:'광고·도배'});
  const [report]=(await valid('support',member)).reports;
  assert.equal(report.status,'OPEN');
  assert.equal((await request('support','')).status,401);
  assert.deepEqual((await valid('support',unrelated)).reports,[]);
  const appeal={kind:'REPORT_APPEAL',reportId:report.id,title:'신고 이의제기',body:'한 번 더 검토를 요청합니다.'};
  assert.equal((await request('support',member,appeal)).status,409);
  assert.equal((await request('support',unrelated,appeal)).status,404);

  await valid('admin/reports/'+report.id,moderator,{decision:'DISMISSED',note:'비공개 내부 판정 메모'});
  const result=await valid('support',member);
  assert.equal(result.reports[0].status,'DISMISSED');
  assert.equal(result.unreadCount,1);
  assert.doesNotMatch(JSON.stringify(result),/내부 판정|operator|reporter|담당자/);
  assert.equal((await request('support/outcome-read',unrelated,{kind:'REPORT',id:report.id})).status,404);
  await valid('support/outcome-read',member,{kind:'REPORT',id:report.id});
  assert.equal((await valid('support',member)).unreadCount,0);

  const appealIssued=(await valid('support',member,appeal)).ticket;
  assert.equal((await request('support',member,appeal)).status,409);
  const inquiry={kind:'INQUIRY',title:'가입 접수 문의',body:'다른 모임에 들어가기 전에 가입 조건을 알고 싶어요.',requestId:randomUUID()};
  const issued=(await valid('support',member,inquiry)).ticket;
  assert.equal((await valid('support',member,inquiry)).ticket.id,issued.id);
  assert.equal((await request('support',member,{...inquiry,body:'이전 요청과 다른 문의'})).status,409);
  assert.equal((await request('support',member,{...inquiry,title:'제목'.repeat(50)})).status,400);
  assert.equal((await request('support',member,inquiry,{Origin:'https://untrusted.example.test'})).status,403);
  assert.equal((await request('support/'+issued.id,unrelated)).status,404);
  assert.equal((await request('support/'+issued.id+'/read',unrelated,{})).status,404);
  assert.equal((await request('admin/support',owner)).status,403);
  const supportQueue=(await valid('admin/support',support)).items;
  assert.deepEqual(supportQueue.map(item=>item.id),[issued.id]);
  assert.equal(supportQueue[0].body,undefined);
  assert.equal(supportQueue[0].reply,undefined);
  assert.deepEqual((await valid('admin/support',moderator)).items.map(item=>item.id),[appealIssued.id]);
  assert.equal((await request('admin/support/'+appealIssued.id,support)).status,404);
  assert.equal((await request('admin/support/'+issued.id,moderator,{reply:'권한 없는 답변'})).status,404);
  assert.equal((await valid('admin/overview',operator)).counts.openSupport,2);

  const eventAbort=new AbortController();
  t.after(()=>eventAbort.abort());
  const stream=await fetch(origin+'/api/events?actorId='+people.member.id,{headers:{Cookie:member},signal:eventAbort.signal});
  const reader=stream.body.getReader();
  const firstFrame=new TextDecoder().decode((await reader.read()).value);
  assert.match(firstFrame,/connected/);
  eventAbort.signal.throwIfAborted();
  const timeout=setTimeout(()=>eventAbort.abort(),5000);
  try {
    const sameTicket=await Promise.all([request('admin/support/'+issued.id,support,{reply:'확인한 가입 조건을 안내해 드려요.'}),
      request('admin/support/'+issued.id,operator,{reply:'운영팀에서 확인한 답변입니다.'})]);
    assert.deepEqual(sameTicket.map(item=>item.status).sort(),[200,409]);
    assert.match(new TextDecoder().decode((await reader.read()).value),/"kind":"support-updated"/);
  } finally {clearTimeout(timeout);eventAbort.abort();}
  const answered=(await valid('support/'+issued.id,member)).ticket;
  assert.equal(answered.status,'ANSWERED');
  assert.equal(answered.requester,undefined);
  assert.equal((await valid('support',member)).unreadCount,1);
  assert.ok((await valid('support/'+issued.id+'/read',member,{})).ticket.userReadAt);
  assert.equal((await valid('support',member)).unreadCount,0);

  const restricted=(await valid('admin/actions',moderator,{kind:'RESTRICT_ACCOUNT',targetId:people.member.id,durationHours:2,note:'비공개 제한 근거'})).action;
  const actionView=(await valid('support',member)).actions[0];
  assert.equal(actionView.id,restricted.id);
  assert.equal(actionView.unread,true);
  assert.equal(actionView.active,true);
  assert.doesNotMatch(JSON.stringify(actionView),/비공개|targetId|operatorId/);
  const actionAppeal={kind:'ACTION_APPEAL',actionId:restricted.id,title:'제한 재검토',body:'계정 이용 제한을 검토해 주세요.'};
  assert.equal((await request('support',unrelated,actionAppeal)).status,404);
  assert.equal((await request('support',member,actionAppeal)).status,200);
  await valid('support/outcome-read',member,{kind:'ACTION',id:restricted.id,revision:actionView.revision});
  await valid('admin/actions/'+restricted.id+'/restore',moderator,{note:'검수용 복원'});
  const restored=(await valid('support',member)).actions[0];
  assert.equal(restored.active,false);
  assert.equal(restored.unread,true);
  await valid('support/outcome-read',member,{kind:'ACTION',id:restricted.id,revision:actionView.revision});
  assert.equal((await valid('support',member)).actions[0].unread,true);
  const audit=await valid('admin/audit?entityType=SUPPORT',operator);
  assert.equal(audit.items.filter(item=>item.event==='REPLY_SUPPORT').length,1);
  assert.doesNotMatch(JSON.stringify(audit),/가입 조건을 안내|확인한 답변/);
});
