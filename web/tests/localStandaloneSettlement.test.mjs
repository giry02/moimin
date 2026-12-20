import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createLocalApi } from '../server/local/server.mjs';
import { calculateSettlement } from '../src/settlementModel.ts';
import { settlementToday, isBudgetEvidence, isHistoryEntry } from '../src/settlementEstimate.ts';

const gid='private-meeting';
const aid='private-meeting-event';
const day=new Date(Date.now()+86400000).toISOString().slice(0,10);
const appointment={id:aid,title:'초대받은 두 사람의 약속',date:day,kind:'MEETUP',meetingPoint:'시청',description:'검수용 약속'};
const privateAppointment={appointment,kind:'FRIENDS',region:'서울',temporary:{title:appointment.title,purpose:'GATHERING',date:day}};
const photo=Buffer.from('UklGRioAAABXRUJQVlA4IB4AAABwAQCdASoEAAQAAUAmJZwCdAFAAAD+/HCbe/JZQAA=','base64');
const receiptData='data:image/webp;base64,'+photo.toString('base64');

async function fixture(t) {
  const root=realpathSync(tmpdir());
  const directory=mkdtempSync(join(root,'moimin-settlement-'));
  const mediaDirectory=join(directory,'photo-files');
  const errors=[];
  const api=createLocalApi({directory,mediaDirectory,key:'',onError:error=>errors.push(error)});
  await listenLoopback(api.server);
  const origin='http://127.0.0.1:'+api.server.address().port;
  t.after(async()=>{
    await api.close();
    assert.equal(dirname(realpathSync(directory)),root);
    assert.match(directory,/moimin-settlement-[a-zA-Z0-9]+$/);
    rmSync(directory,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  async function request(path,body,member,status=200){
    const response=await fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',
      headers:{Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog',...(member?{Cookie:member.cookie}: {})},
      body:JSON.stringify(body)});
    assert.equal(response.status,status,path + ' returned an unexpected status');
    return response;
  }
  async function createUser(name){
    const profile={email:name+'@moimin.test',displayName:name,password:randomUUID()};
    await api.auth.provision(profile);
    const signed=await request('account/email/sign-in',profile);
    return {...await signed.json(),cookie:signed.headers.get('set-cookie').split(';')[0]};
  }
  const [owner,guest]=await Promise.all(['qa-owner','qa-guest'].map(createUser));
  const rpc=async(name,body,member,status)=>(await request('rpc/moimin_'+name,body,member,status)).json();
  const command=(member,action,data,status,group=gid)=>rpc('workspace_command',{p_group_id:group,p_action:action,p_data:data},member,status);
  const group=(member,groupId=gid)=>rpc('group_feed',{p_group_id:groupId},member);
  const workspace=(member,groupId=gid,activityId=aid)=>rpc('workspace_feed',{p_group_id:groupId,p_activity_id:activityId},member);
  const ledger=(member,status)=>rpc('settlement_ledger',{p_group_id:gid,p_activity_id:aid},member,status);
  const adjust=(change,revision,member=owner,status)=>command(member,'settlement',{activityId:aid,revision,change},status);
  async function invite() {
    const token=randomBytes(32).toString('hex');
    await command(owner,'create-invite',{activityId:aid,token});
    return token;
  }
  return {...api,origin,mediaDirectory,owner,guest,request,rpc,group,command,workspace,ledger,adjust,invite};
}

test('standalone room supports invite, RSVPs, closed history, trash visibility and archived restoration',async t=>{
  const f=await fixture(t);
  await f.command(f.owner,'create-standalone',privateAppointment);
  await f.command(f.owner,'create-standalone',privateAppointment);
  await f.command(f.owner,'create-standalone',{...privateAppointment,region:'부산'},409);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM appointments WHERE gid=?').get(gid).n,1);
  assert.deepEqual(await f.group(f.guest),[]);
  assert.deepEqual((await f.workspace(f.guest)).activities,[]);
  const before=(await f.workspace(f.owner)).activities[0];
  assert.equal(before.meetingPoint,'시청');
  assert.equal(before.status,'PLANNED');
  assert.deepEqual(before.participants,{});

  const first=await f.invite();
  assert.notEqual(f.db.prepare('SELECT digest FROM group_invites WHERE gid=?').get(gid).digest,first);
  const replacement=await f.invite();
  await f.rpc('group_invite',{p_group_id:gid,p_token:first},f.guest,404);
  const preview=await f.rpc('group_invite',{p_group_id:gid,p_token:replacement},f.guest);
  assert.equal(preview.activityTitle,appointment.title);
  assert.equal(preview.alreadyMember,false);
  await f.command(f.guest,'accept-invite',{token:replacement});
  await f.command(f.guest,'accept-invite',{token:replacement});
  await f.command(f.guest,'rsvp',{activityId:aid,status:'JOINED'});
  assert.equal((await f.workspace(f.owner)).activities[0].participants[f.guest.id],'JOINED');
  const messageId=randomUUID();
  await f.command(f.guest,'send',{activityId:aid,id:messageId,body:'멤버만 볼 수 있는 대화'});
  const current=(await f.workspace(f.owner)).activities[0];
  await f.command(f.guest,'close-temporary',{activityId:aid,revision:current.revision,disposition:'TRASH'},403);
  await f.command(f.owner,'close-temporary',{activityId:aid,revision:current.revision-1,disposition:'ARCHIVE'},409);
  await f.command(f.owner,'close-temporary',{activityId:aid,revision:current.revision,disposition:'ARCHIVE'});
  await f.rpc('group_invite',{p_group_id:gid,p_token:replacement},f.guest,404);
  const archived=await f.workspace(f.guest);
  assert.equal(archived.activities[0].status,'COMPLETED');
  assert.equal(archived.messages[0].id,messageId);
  assert.equal((await f.group(f.guest))[0].temporaryRoom.disposition,'ARCHIVE');
  await f.command(f.guest,'send',{activityId:aid,id:randomUUID(),body:'종료된 대화에는 보낼 수 없어요'},403);

  await f.command(f.owner,'close-temporary',{activityId:aid,revision:archived.activities[0].revision,disposition:'TRASH'});
  assert.deepEqual(await f.group(f.guest),[]);
  assert.deepEqual((await f.workspace(f.guest)).messages,[]);
  assert.equal((await f.group(f.owner))[0].temporaryRoom.disposition,'TRASH');
  const trashed=(await f.workspace(f.owner)).activities[0];
  await f.command(f.guest,'restore-temporary',{activityId:aid,revision:trashed.revision},403);
  await f.command(f.owner,'restore-temporary',{activityId:aid,revision:trashed.revision});
  const restored=await f.workspace(f.guest);
  assert.equal(restored.activities[0].status,'COMPLETED');
  assert.equal(restored.messages[0].id,messageId);
  assert.equal((await f.group(f.guest))[0].temporaryRoom.disposition,'ARCHIVE');
  await f.rpc('group_invite',{p_group_id:gid,p_token:replacement},f.guest,404);
});

test('leaving a trashed temporary room removes attendance and assignments before restoration',async t=>{
  const f=await fixture(t);
  await f.command(f.owner,'create-standalone',privateAppointment);
  await f.command(f.guest,'accept-invite',{token:await f.invite()});
  await f.command(f.guest,'rsvp',{activityId:aid,status:'JOINED'});
  await f.command(f.owner,'create-task',{activityId:aid,id:randomUUID(),messageId:randomUUID(),title:'예약 확인',assigneeId:f.guest.id});
  let view=await f.workspace(f.owner);
  assert.equal(view.tasks[0].assigneeId,f.guest.id);
  assert.equal(view.activities[0].participants[f.guest.id],'JOINED');
  await f.command(f.owner,'close-temporary',{activityId:aid,revision:view.activities[0].revision,disposition:'TRASH'});
  await f.command(f.guest,'leave',{});
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM people WHERE gid=? AND uid=?').get(gid,f.guest.id).n,0);
  view=await f.workspace(f.owner);
  assert.equal(view.activities[0].participants[f.guest.id],undefined);
  assert.equal(view.tasks[0].assigneeId,undefined);
  await f.command(f.owner,'restore-temporary',{activityId:aid,revision:view.activities[0].revision});
  view=await f.workspace(f.owner);
  assert.equal(view.activities[0].participants[f.guest.id],undefined);
  assert.deepEqual((await f.workspace(f.guest)).activities,[]);
  assert.deepEqual(await f.group(f.guest),[]);
});

test('temporary-room deadlines archive the existing record and revoke unused invites exactly once',async t=>{
  const f=await fixture(t);
  const expiresAt=new Date(Date.now()+60000).toISOString();
  await f.command(f.owner,'create-standalone',{...privateAppointment,
    appointment:{...appointment,date:''},temporary:{...privateAppointment.temporary,date:'',expiresAt}});
  const token=await f.invite();
  assert.deepEqual(f.groups.closeDueTemporary(),[]);
  const expired=new Date(Date.now()-1000).toISOString();
  // Advance only the deadline inside this disposable database to exercise the scheduler without a timed wait.
  f.db.prepare("UPDATE clubs SET profile=json_set(profile,'$.temporaryRoom.expiresAt',?) WHERE id=?").run(expired,gid);
  assert.deepEqual(f.groups.closeDueTemporary(),[{groupId:gid,activityId:aid,kind:'expire-temporary'}]);
  assert.deepEqual(f.groups.closeDueTemporary(),[]);
  assert.equal((await f.group(f.owner))[0].temporaryRoom.closeReason,'EXPIRED');
  assert.equal((await f.workspace(f.owner)).activities[0].status,'COMPLETED');
  await f.rpc('group_invite',{p_group_id:gid,p_token:token},f.guest,404);
});

test('monthly settlement history and estimated budget use authorized same-club records',async t=>{
  const f=await fixture(t);
  const today=settlementToday(), month=today.slice(0,7);
  const old=new Date(Date.parse(month+'-01T00:00:00Z')-86400000).toISOString().slice(0,10);
  const nextEvent='next-meeting-event', outsider='other-club';
  const club={revision:0,name:'모임 정산',kind:'HOBBY',region:'서울',introduction:'검수용 모임',cover:'',publicActivities:[],
    discovery:{topics:['TRAVEL'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'DIRECT'}};
  await f.command(f.owner,'publish',club);
  const history=(actor,scope={},status=200)=>f.rpc('settlement_history',{p_group_id:gid,p_month:month,...scope},actor,status);
  const estimate=(actor,scope={},status=200)=>f.rpc('settlement_estimate',{p_group_id:gid,p_people:4,p_lines:[{id:'PORK'},{id:'FISH'}],p_reserve_percent:10,...scope},actor,status);
  await history(f.guest,{},403);
  await estimate(f.guest,{},403);
  await f.command(f.guest,'join',{revision:1,joinMode:'DIRECT',nickname:'참여자'});
  await f.command(f.owner,'create-appointment',{id:aid,title:'첫 모임',date:today,kind:'MEETUP',meetingPoint:'역'});
  await f.command(f.owner,'create-appointment',{id:nextEvent,title:'다음 모임',date:today,kind:'MEETUP',meetingPoint:'역'});
  await f.command(f.guest,'rsvp',{activityId:aid,status:'JOINED'});
  await f.command(f.guest,'rsvp',{activityId:nextEvent,status:'JOINED'});
  const pay=(title,amount,id,date=today)=>({id,title,amount,date,payerId:f.owner.id,participantIds:[f.owner.id,f.guest.id]});
  const save=(activityId,revision,change,group=gid)=>f.command(f.owner,'settlement',{activityId,revision,change},200,group);
  // First request fills the aggregate cache. Writes must invalidate it.
  let result=await estimate(f.guest);
  assert.equal(result.lines[0].source,'reference');
  await save(undefined,0,{type:'expense',expense:pay('[예시] 삼겹살',20000,'example')});
  result=await estimate(f.guest);
  assert.equal(result.lines[0].source,'history');
  assert.equal(result.lines[0].sample.examples,1);
  await save(aid,0,{type:'expense',expense:pay('삼겹살',60000,'meal')});
  await save(nextEvent,0,{type:'expense',expense:pay('돼지고기 구이',40000,'old-meal',old)});
  await save(aid,1,{type:'deposit',deposit:{id:'deposit',amount:5000,date:today,memberId:f.guest.id}});
  await save(aid,2,{type:'finalize'});
  let snapshot=await f.ledger(f.guest);
  assert.ok(isBudgetEvidence(snapshot.budgetEvidence));
  assert.deepEqual(snapshot.budgetEvidence.PORK,{low:20000,mid:25000,high:30000,count:2,people:4,receipts:0,examples:0});
  result=await estimate(f.guest,{p_activity_id:aid});
  assert.equal(result.lines[0].quantity,4);
  assert.deepEqual(result.lines[0].unitPrice,{low:20000,mid:25000,high:30000});
  assert.equal(result.lines[0].total.mid,100000);
  assert.equal(result.lines[1].source,'reference');
  assert.equal(result.total.mid,294800);
  assert.equal(result.perPerson.mid,73700);

  const monthView=await history(f.guest);
  assert.equal(monthView.month,month);
  assert.ok(monthView.entries.every(isHistoryEntry));
  assert.deepEqual(new Set(monthView.entries.map(row=>row.title)),new Set(['모임 정산','첫 모임']));
  assert.equal(monthView.entries.reduce((sum,row)=>sum+row.spent,0),80000);
  assert.equal(monthView.entries.reduce((sum,row)=>sum+row.depositTotal,0),5000);
  const eventView=await history(f.guest,{p_activity_id:aid});
  assert.ok(eventView.entries.every(row=>row.activityId===aid));
  assert.equal(eventView.entries[0].expenses[0].participantCount,2);
  assert.ok(eventView.entries.some(row=>row.batches.length===1));
  const prev=await history(f.guest,{p_month:old.slice(0,7)});
  assert.equal(prev.entries[0].activityId,nextEvent);
  assert.equal(prev.entries[0].spent,40000);
  await history(f.guest,{p_month:'2026-13'},400);
  await history(f.guest,{p_activity_id:'missing'},404);
  await estimate(f.guest,{p_people:0},400);
  await estimate(f.guest,{p_lines:[{id:'FAKE'}]},400);
  await estimate(f.guest,{p_lines:[{id:'PORK'},{id:'PORK'}]},400);

  // A distinct club's costs may not enter this club's historical averages.
  await f.command(f.owner,'publish',{...club,name:'비공개 비용 확인'},200,outsider);
  await save(undefined,0,{type:'expense',expense:{...pay('삼겹살',1000,'unrelated'),participantIds:[f.owner.id]}},outsider);
  result=await estimate(f.guest);
  assert.equal(result.lines[0].unitPrice.mid,25000);
  await history(f.guest,{p_group_id:outsider},403);
  await estimate(f.guest,{p_group_id:outsider},403);
  await save(aid,3,{type:'transfer-paid',id:snapshot.ledger.final.transfers[0].id,paid:true});
  await save(aid,4,{type:'reopen'});
  const settled=(await history(f.guest,{p_activity_id:aid})).entries.flatMap(row=>row.batches);
  assert.equal(settled.length,1);
  assert.equal(settled[0].paidCount,1);
  assert.ok(settled[0].paidAmount>0);
  assert.equal(settled[0].transfers[0].paid,true);
  await save(nextEvent,1,{type:'delete-expense',id:'old-meal'});
  snapshot=await f.ledger(f.guest);
  assert.equal(snapshot.budgetEvidence.PORK.mid,30000);
  assert.equal(snapshot.budgetEvidence.PORK.count,1);
});

test('shared settlement persists changes with revision control, private receipts and settled payment history',async t=>{
  const f=await fixture(t);
  await f.command(f.owner,'create-standalone',privateAppointment);
  await f.ledger(f.guest,403);
  await f.command(f.guest,'accept-invite',{token:await f.invite()});
  await f.command(f.guest,'rsvp',{activityId:aid,status:'JOINED'});
  assert.deepEqual(new Set((await f.ledger(f.guest)).ledger.members.map(m=>m.id)),new Set([f.owner.id,f.guest.id]));
  const stream=await fetch(f.origin+'/api/events?'+new URLSearchParams({actorId:f.guest.id,groupId:gid,activityId:aid}),
    {headers:{Cookie:f.guest.cookie},signal:AbortSignal.timeout(12000)});
  assert.equal(stream.status,200);
  const reader=stream.body.getReader();
  await f.adjust({type:'settings',budget:42000,depositTarget:5000},0);
  let incoming='';
  try {
    while(!incoming.includes('"kind":"settlement"')){
      const part=await reader.read();
      assert.ok(!part.done,'settlement event stream closed before updating the invited member');
      incoming+=Buffer.from(part.value).toString('utf8');
    }
  } finally { await reader.cancel(); }
  assert.equal((await f.ledger(f.guest)).ledger.budget,42000);
  await f.adjust({type:'settings',budget:50,depositTarget:0},1,f.guest,403);
  await f.adjust({type:'settings',budget:50,depositTarget:0},0,f.owner,409);

  const expense={id:'lunch',title:'점심',amount:10000,date:day,payerId:f.owner.id,participantIds:[f.owner.id,f.guest.id],
    receipt:{name:'점심 영수증',url:receiptData}};
  await f.adjust({type:'expense',expense},1);
  let snapshot=await f.ledger(f.guest);
  assert.equal(snapshot.canEdit,false);
  const saved=snapshot.ledger.expenses[0];
  const location=saved.receipt.url;
  assert.match(location,/^\/api\/media\/[0-9a-f-]+$/);
  assert.equal(f.db.prepare('SELECT payload FROM settlements WHERE gid=? AND aid=?').get(gid,aid).payload.includes('data:image'),false);
  assert.deepEqual(readdirSync(f.mediaDirectory),[location.split('/').at(-1)]);
  assert.equal((await fetch(f.origin+location)).status,404);
  const permission=await fetch(f.origin+location,{headers:{Cookie:f.guest.cookie}});
  assert.equal(permission.status,200);
  assert.equal(permission.headers.get('content-type'),'image/webp');
  assert.deepEqual(Buffer.from(await permission.arrayBuffer()),photo);
  await f.adjust({type:'expense',expense:{...saved,id:'other-meal'}},2,f.owner,403);
  assert.equal((await f.ledger(f.owner)).revision,2);
  await f.adjust({type:'expense',expense:{...saved,amount:12000}},2);
  await f.adjust({type:'deposit',deposit:{id:'deposit-1',amount:3000,date:day,memberId:f.guest.id}},3);
  await f.adjust({type:'deposit',deposit:{id:'deposit-1',amount:3500,date:day,memberId:f.guest.id}},4);
  snapshot=await f.ledger(f.guest);
  assert.equal(snapshot.ledger.expenses[0].receipt.url,location);
  const totals=calculateSettlement(snapshot.ledger);
  assert.equal(totals.spent,12000);
  assert.equal(totals.budgetRemaining,30000);
  assert.equal(totals.depositTotal,3500);

  const current=(await f.workspace(f.owner)).activities[0];
  await f.command(f.owner,'close-temporary',{activityId:aid,revision:current.revision,disposition:'TRASH'});
  await f.ledger(f.guest,403);
  assert.equal((await fetch(f.origin+location,{headers:{Cookie:f.guest.cookie}})).status,404);
  assert.equal((await f.ledger(f.owner)).canEdit,false);
  assert.equal((await fetch(f.origin+location,{headers:{Cookie:f.owner.cookie}})).status,200);
  const trashed=(await f.workspace(f.owner)).activities[0];
  await f.command(f.owner,'restore-temporary',{activityId:aid,revision:trashed.revision});
  assert.equal((await f.ledger(f.guest)).ledger.expenses[0].receipt.url,location);

  await f.adjust({type:'finalize'},5);
  snapshot=await f.ledger(f.guest);
  assert.ok(snapshot.ledger.final.transfers.length);
  await f.adjust({type:'delete-expense',id:'lunch'},6,f.owner,400);
  await f.adjust({type:'transfer-paid',id:snapshot.ledger.final.transfers[0].id,paid:true},6);
  assert.ok((await f.ledger(f.guest)).ledger.final.transfers[0].paid);
  await f.adjust({type:'reopen'},7);
  assert.equal((await f.ledger(f.guest)).ledger.history[0].transfers.length,1);
  await f.adjust({type:'delete-deposit',id:'deposit-1'},8);
  await f.adjust({type:'delete-expense',id:'lunch'},9);
  snapshot=await f.ledger(f.guest);
  assert.equal(snapshot.revision,10);
  assert.deepEqual(snapshot.ledger.expenses,[]);
  assert.deepEqual(snapshot.ledger.deposits,[]);
  assert.equal((await fetch(f.origin+location,{headers:{Cookie:f.guest.cookie}})).status,404);
  assert.deepEqual(readdirSync(f.mediaDirectory),[]);
});

test('two room accounts share assigned tasks and anonymous poll results after the room closes',async t=>{
  const f=await fixture(t);
  await f.command(f.owner,'create-standalone',privateAppointment);
  await f.command(f.guest,'accept-invite',{token:await f.invite()});
  const taskId=randomUUID(),pollId=randomUUID();
  const command=(member,action,data,status)=>f.command(member,action,{activityId:aid,...data},status);
  await command(f.owner,'create-task',{id:taskId,messageId:randomUUID(),title:'영수증 챙기기',assigneeId:f.guest.id});
  await command(f.owner,'create-poll',{id:pollId,messageId:randomUUID(),input:{
    question:'만나는 시간',kind:'TEXT',options:[{label:'낮'},{label:'저녁'}],multiple:false,anonymous:true,
  }});
  const initial=await f.workspace(f.guest);
  assert.equal(initial.tasks[0].assigneeId,f.guest.id);
  const optionId=initial.polls[0].options[1].id;
  await command(f.guest,'task-completion',{id:taskId,completed:true});
  await command(f.guest,'vote-poll',{id:pollId,optionId,selected:true});
  await command(f.guest,'vote-poll',{id:pollId,optionId,selected:true});
  const ownerView=await f.workspace(f.owner);
  assert.equal(ownerView.tasks[0].completed,true);
  assert.equal(ownerView.polls[0].options[1].voteCount,1);
  assert.deepEqual(ownerView.polls[0].options[1].voterIds,[]);
  await command(f.owner,'close-poll',{id:pollId});
  await command(f.owner,'confirm-poll',{id:pollId,optionId});
  await command(f.owner,'close-temporary',{revision:ownerView.activities[0].revision,disposition:'ARCHIVE'});
  await command(f.guest,'task-completion',{id:taskId,completed:false},403);
  await command(f.guest,'vote-poll',{id:pollId,optionId:null},403);
  const archived=await f.workspace(f.guest);
  assert.equal(archived.tasks[0].completed,true);
  assert.equal(archived.polls[0].confirmedOptionId,optionId);
});
