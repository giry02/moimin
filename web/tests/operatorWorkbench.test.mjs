import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

test('workbench groups repeat reports and limits settlement and diagnostics to authorized operations', async t=>{
  const directory=mkdtempSync(join(tmpdir(),'moimin-workbench-'));
  const password='workbench-test-'+randomUUID();
  const names=['operator','support','owner','party','other','outside'];
  let api,origin;
  t.after(async()=>{await api?.close();rmSync(directory,{recursive:true,force:true});});
  async function start(operatorIds){
    api=createLocalApi({directory,operatorIds});
    await listenLoopback(api.server);origin='http://127.0.0.1:'+api.server.address().port;
  }
  function request(cookie,path,body){
    return fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{
      ...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog'})},
    body:body===undefined?undefined:JSON.stringify(body)});
  }
  async function call(cookie,path,body){
    const response=await request(cookie,path,body);
    assert.equal(response.status,200,path+' '+await response.clone().text());
    return response.json();
  }
  await start([]);
  const users={};
  for(const name of names)users[name]=await api.auth.provision({email:`${name}@example.test`,password,displayName:name});
  await api.close();await start([users.operator.id]);
  const cookie={};
  for(const name of names){
    const response=await request('', 'account/email/sign-in',{email:`${name}@example.test`,password});
    assert.equal(response.status,200);
    cookie[name]=response.headers.get('set-cookie').split(';')[0];
  }
  await call(cookie.operator,`admin/operators/${users.support.id}`,{role:'SUPPORT',note:'정산 문의 검수 권한'});
  const gid='workbench-example';
  const command=(who,action,data)=>call(cookie[who],'rpc/moimin_group_command',{p_group_id:gid,p_action:action,p_data:data});
  await command('owner','publish',{revision:0,name:'반복 신고와 정산 모임',kind:'HOBBY',region:'서울',introduction:'접수 검수',cover:'',publicActivities:[],
    discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  for(const who of ['party','other']){
    await command(who,'join',{revision:1,joinMode:'APPROVAL',nickname:who});
    await command('owner','approve',{userId:users[who].id});
  }
  const targetId=randomUUID();
  await command('owner','send',{id:targetId,body:'신고한 비공개 내용'});
  for(const who of ['party','other'])await call(cookie[who],'reports',{groupId:gid,targetType:'MESSAGE',targetId,reason:'광고·도배'});
  const work='admin/workbench/';
  assert.equal((await request(cookie.support,work+'reports')).status,403);
  const grouped=(await call(cookie.operator,work+'reports')).items;
  assert.equal(grouped.length,1);assert.equal(grouped[0].total,2);assert.equal(grouped[0].pending,2);
  assert.deepEqual(Object.keys(grouped[0]).sort(),['dismissed','firstAt','groupId','groupName','kind','latestAt','pending','resolved','targetId','total']);
  const groupedCases=(await call(cookie.operator,work+'report-cases?'+new URLSearchParams({groupId:gid,kind:'MESSAGE',targetId}))).items;
  assert.equal(groupedCases.length,2);
  assert.doesNotMatch(JSON.stringify(groupedCases),/reporter|비공개 내용/);
  await call(cookie.operator,'admin/reports/'+groupedCases[0].id,{decision:'RESOLVED',note:'원래 신고에서 처리'});
  assert.equal((await call(cookie.operator,work+'reports')).items[0].pending,1);

  const dates=new Date(Date.now()+86400000).toISOString().slice(0,10);
  const aid='workbench-appointment';
  await command('owner','create-appointment',{id:aid,kind:'MEETUP',title:'정산 지원 약속',date:dates,meetingPoint:'시청'});
  await command('party','rsvp',{activityId:aid,status:'JOINED'});
  const scopeMutation=(activityId,revision,change)=>command('owner','settlement',{activityId,revision,change});
  await scopeMutation(aid,0,{type:'settings',budget:50000,depositTarget:0});
  await scopeMutation(aid,1,{type:'expense',expense:{id:'qa-expense',title:'운영자에게 공개하지 않는 지출명',
    amount:20000,date:dates,payerId:users.owner.id,participantIds:[users.owner.id,users.party.id]}});
  await scopeMutation(aid,2,{type:'finalize'});
  const openInquiry=async who=>(await call(cookie[who],'support',{kind:'INQUIRY',title:'정산 내역 문의',body:'그룹 정산을 같이 확인해 주세요.'})).ticket.id;
  const ticketId=await openInquiry('party'), outsideTicket=await openInquiry('outside'), otherTicket=await openInquiry('other');
  const readShares=id=>`support/${id}/settlement-scopes`;
  const changeShares=id=>`support/${id}/settlement-scope`;
  const lookup=work+'settlement?'+new URLSearchParams({ticketId});
  assert.equal((await request(cookie.support,lookup)).status,404);
  assert.equal((await request(cookie.outside,readShares(ticketId))).status,404);
  assert.deepEqual((await call(cookie.other,readShares(otherTicket))).items,[]);
  assert.deepEqual((await call(cookie.outside,readShares(outsideTicket))).items,[]);
  const consent={groupId:gid,appointmentId:aid};
  assert.equal((await request(cookie.outside,changeShares(outsideTicket),consent)).status,404);
  assert.equal((await request(cookie.other,changeShares(otherTicket),consent)).status,404);
  assert.equal((await call(cookie.party,readShares(ticketId))).items[0].appointmentId,aid);
  assert.equal((await call(cookie.party,changeShares(ticketId),consent)).scope.appointmentId,aid);
  const settlement=await call(cookie.support,lookup);
  assert.equal(settlement.summary.state,'FINALIZED');
  assert.equal(settlement.summary.budget,50000);assert.equal(settlement.summary.spent,20000);
  assert.equal(settlement.summary.participants,2);assert.equal(settlement.summary.transfers,1);
  assert.doesNotMatch(JSON.stringify(settlement),/공개하지 않는|participantIds|receipt|payer|@example\.test/);
  assert.ok((await call(cookie.operator,'admin/audit?entityType=SUPPORT')).items.some(item=>item.event==='VIEW_SETTLEMENT_SUPPORT'));
  await call(cookie.party,changeShares(ticketId),{revoke:true});
  assert.equal((await request(cookie.support,lookup)).status,404);
  assert.equal((await request(cookie.party,changeShares(ticketId),consent)).status,409);

  const today=Math.floor((Date.now()+9*3600_000)/86400_000);
  api.db.prepare('INSERT INTO route_daily(uid,day,requests) VALUES(?,?,?)').run(users.party.id,today,3);
  const badSignup=await request('','account/email/signup',{email:'invalid-address'});
  assert.ok([400,412,503].includes(badSignup.status));
  assert.equal((await request(cookie.support,work+'diagnostics')).status,403);
  const monitoring=await call(cookie.operator,work+'diagnostics?days=7');
  assert.equal(monitoring.quotas.map.used,3);
  assert.equal(monitoring.quotas.map.accounts,1);
  assert.equal(monitoring.quotas.map.perAccount,60);
  assert.equal(monitoring.quotas.map.dailyLimit,null);
  assert.ok(monitoring.events.some(item=>item.channel==='SIGNUP'&&['FAILED','BLOCKED'].includes(item.outcome)));
  assert.doesNotMatch(JSON.stringify(monitoring),/invalid-address/);
  assert.doesNotMatch(JSON.stringify(monitoring),/endpoint|@example\.test/);
});
