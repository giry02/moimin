import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { reviewReports } from '../server/local/moderate.mjs';
import { createLocalApi } from '../server/local/server.mjs';

const password = 'local-test-' + randomUUID();
const pic='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const club={revision:0,name:'퇴근 후 책 모임',kind:'HOBBY',region:'부산',introduction:'한 달에 한 권 함께 읽어요.',cover:pic,publicActivities:[],
  discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}};
const gid='reading-001',aid='book-day';
async function fixture(t,{separatePhotos=false,...opts}={}) {
  const errors=[];
  const directory=mkdtempSync(join(tmpdir(),'moimin-local-'));
  const mediaDirectory=join(directory,separatePhotos?'photo-store':'objects');
  const api=createLocalApi({directory,mediaDirectory,onError:error=>errors.push(error),...opts});
  await new Promise(done=>api.server.listen(0,'127.0.0.1',done));
  const origin='http://127.0.0.1:'+api.server.address().port;
  t.after(async()=>{await api.close(); rmSync(directory,{recursive:true,force:true}); assert.deepEqual(errors,[]);});
  async function call(path,body,session,expect=200,headers={}) {
    const response=await fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',
      headers:{Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog',...(session?{Cookie:session.cookie}:{}),...headers},
      body:JSON.stringify(body)});
    if(response.status!==expect) assert.fail(path+' returned '+response.status+' '+await response.text()+' expected '+expect);
    return response;
  }
  const signIn=async email=>{
    const res=await call('account/email/sign-in',{email,password});
    return {...await res.json(),cookie:res.headers.get('set-cookie').split(';')[0]};
  };
  const make=async name=>{
    const email=name+'@example.test';
    await api.auth.provision({email,password,displayName:name});
    return signIn(email);
  };
  const rpc=async(name,data,s,code)=> (await call('rpc/moimin_'+name,data,s,code)).json();
  const command=(s,action,d={},code=200,group=gid)=>rpc('group_command',{p_group_id:group,p_action:action,p_data:d},s,code);
  return {...api,call,origin,rpc,command,make,signIn,directory,mediaDirectory};
}

test('two users: approval, event, shared photo, reply, report, ownership and full withdrawal across sessions',async t=>{
  const {command,make,signIn,call,db,rpc,origin,directory,mediaDirectory}=await fixture(t,{separatePhotos:true});
  const owner=await make('owner'),guest=await make('guest'), otherDevice=await signIn(guest.email);
  await command(owner,'publish',club);
  const scope={p_group_id:gid};
  let [group]=await rpc('group_feed',scope);
  assert.deepEqual(group.members,[]); assert.equal(group.memberCount,1);
  assert.match(group.cover,/^\/api\/media\//);
  await command(guest,'join',{revision:1,joinMode:'APPROVAL',nickname:'토리'});
  await command(guest,'send',{id:randomUUID(),body:'가입 전'},403);
  await command(guest,'approve',{userId:guest.id},403);
  await command(owner,'approve',{userId:guest.id});
  await command(owner,'create-appointment',{id:aid,title:'12월 독서',date:new Date(Date.now()+86400000).toISOString().slice(0,10),meetingPoint:'서면',kind:'MEETUP',cover:pic});
  await command(guest,'rsvp',{activityId:aid,status:'JOINED'});
  const stream=await fetch(origin+'/api/events?actorId='+owner.id+'&groupId='+gid,{headers:{cookie:owner.cookie},signal:AbortSignal.timeout(5000)});
  assert.equal(stream.status,200);
  const reader=stream.body.getReader();
  await reader.read();
  const msg=randomUUID();
  await command(guest,'send',{id:msg,activityId:aid,body:'어디서 봐요?'});
  const event=new TextDecoder().decode((await reader.read()).value);
  assert.match(event,/"kind":"send"/); assert.ok(!event.includes('어디서'));
  await reader.cancel();
  await command(owner,'send',{id:randomUUID(),body:'다른 방에 답장',replyTo:msg},403);
  await command(owner,'send',{id:randomUUID(),activityId:aid,body:'서면역 1번 출구',replyTo:msg});
  await command(guest,'post',{id:'post-1',category:'REVIEW',title:'이달의 독서 모임',body:'재미있었어요.',attachments:[{id:'photo-1',caption:'독서',url:pic}]});
  await command(owner,'comment',{id:'comment-1',postId:'post-1',body:'다음 달에 또 봐요.'});
  await command(guest,'comment',{id:'comment-2',parentId:'comment-1',postId:'post-1',body:'좋아요.'});
  const photoArgs={...scope,p_post_id:'post-1'};
  const [photo]=await rpc('board_photos',photoArgs,owner);
  assert.equal((await call(photo.url.slice(5),undefined,owner)).headers.get('content-type'),'image/png');
  await call(photo.url.slice(5),undefined,null,404);
  assert.deepEqual((await rpc('workspace_feed',scope,owner)).posts[0].previewPhoto,photo);
  assert.equal(readdirSync(mediaDirectory).length,3);
  assert.ok(!readdirSync(directory).includes('objects'));
  for(const {payload} of db.prepare('SELECT payload FROM entries UNION ALL SELECT payload FROM appointments UNION ALL SELECT profile AS payload FROM clubs').all()) assert.doesNotMatch(payload,/base64/);
  await command(guest,'album-photo',{url:pic,caption:'모임 사진'});
  const [album]=(await rpc('workspace_feed',scope,owner)).media;
  assert.equal(album.caption,'모임 사진');
  await command(owner,'album-comment',{id:'album-reply',postId:album.id,body:'사진 고마워요.'});
  assert.equal((await rpc('workspace_feed',scope,guest)).media[0].comments[0].body,'사진 고마워요.');
  await call('reports',{groupId:gid,targetType:'MEDIA',targetId:album.id,reason:'기타'},owner);
  const report={groupId:gid,targetType:'POST',targetId:'post-1',reason:'광고·도배'};
  await call('reports',report,guest,403);
  await call('reports',report,owner); await call('reports',report,owner);
  assert.equal(db.prepare('SELECT count(*) n FROM reports').get().n,2);
  const queue=reviewReports(db);
  assert.equal(queue.length,2);
  assert.equal('reporter' in queue[0],false);
  assert.throws(()=>reviewReports(db,'delete',queue[0].id));
  assert.equal(reviewReports(db,'resolve',queue[0].id)[0].status,'RESOLVED');
  assert.throws(()=>reviewReports(db,'dismiss',queue[0].id));
  assert.equal(reviewReports(db).length,1);
  const remove=(s,code,pass=password)=>call('account/delete',{confirmed:true,password:pass,expectedUserId:s.id},s,code);
  await remove(owner,409);
  assert.equal((await rpc('group_feed',scope,owner))[0].ownerId,owner.id);
  await remove(guest,403,'invalid-password');
  await remove(guest,200);
  await rpc('workspace_feed',scope,otherDevice,401);
  await call('account/email/sign-in',{email:guest.email,password},null,401);
  await call(photo.url.slice(5),undefined,owner,404);
  assert.equal(readdirSync(mediaDirectory).length,2);
  const after=await rpc('workspace_feed',{...scope,p_activity_id:aid},owner);
  assert.equal(after.messages[0].body,''); assert.equal(after.messages[0].authorId,'former-member');
  assert.equal(after.messages[1].body,'서면역 1번 출구');
  assert.deepEqual(after.messages[1].replyPreview,{deleted:true});
  assert.equal(after.activities[0].participants[guest.id],undefined);
  const board=await rpc('workspace_feed',scope,owner);
  assert.equal(board.posts[0].comments[0].body,'다음 달에 또 봐요.');
  assert.equal(board.posts[0].comments[1].body,'삭제된 댓글입니다.');
  assert.equal(board.posts[0].photoCount,0);
  assert.equal(board.posts[0].previewPhoto,undefined);
  assert.equal(board.media.length,0);
  await remove(owner,200);
  assert.deepEqual(await rpc('group_feed',scope),[]);
  assert.equal(readdirSync(mediaDirectory).length,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('a group profile photo is confined to its approved members and is removed from storage when cleared', async t => {
  const {command,make,rpc,call,db,mediaDirectory}=await fixture(t,{separatePhotos:true});
  const owner=await make('avatarowner'), guest=await make('avatarvisitor');
  await command(owner,'publish',club);
  const scope={p_group_id:gid};
  await command(guest,'avatar',{url:pic},403);
  await command(guest,'join',{revision:1,joinMode:'APPROVAL'});
  await command(owner,'approve',{userId:guest.id});
  await command(guest,'avatar',{url:pic});
  let [group]=await rpc('group_feed',scope,owner);
  const avatar=group.members.find(person=>person.id===guest.id).avatar;
  assert.match(avatar,/^\/api\/media\//);
  assert.equal(group.members.find(person=>person.id===owner.id).avatar,undefined);
  assert.equal((await rpc('group_feed',scope))[0].members.length,0);
  assert.equal((await call(avatar.slice(5),undefined,owner)).headers.get('content-type'),'image/png');
  await call(avatar.slice(5),undefined,null,404);
  await command(guest,'avatar',{url:''});
  await call(avatar.slice(5),undefined,owner,404);
  assert.deepEqual(db.prepare("SELECT id FROM media WHERE ref LIKE 'avatar:%'").all(),[]);
  assert.equal(readdirSync(mediaDirectory).length,1);

  await command(owner,'publish',{...club,kind:'FAMILY',nickname:'가족방 닉네임'},200,'family-avatar-check');
  await command(owner,'avatar',{url:pic},403,'family-avatar-check');
  [group]=await rpc('group_feed',{p_group_id:'family-avatar-check'},owner);
  assert.equal(group.members[0].name,'avatarowner');
});

test('approved requests remain in the private application history for the owner and applicant',async t=>{
  const {command,make,signIn,rpc}=await fixture(t);
  const owner=await make('history-owner');
  const applicant=await make('history-applicant');
  const declined=await make('history-declined');
  const direct=await make('history-direct');
  const scope={p_group_id:gid};
  const applications=async session=>(await rpc('group_feed',scope,session))[0].applications;
  await command(owner,'publish',club);
  await command(applicant,'join',{revision:1,joinMode:'APPROVAL',nickname:'신청자',message:'승인 신청 인사'});
  await command(declined,'join',{revision:1,joinMode:'APPROVAL',nickname:'다른 신청자',message:'다른 사람에게 비공개'});
  const [pending]=await applications(applicant);
  assert.equal(pending.status,'PENDING');

  await command(owner,'approve',{userId:applicant.id});
  await command(owner,'decline',{userId:declined.id});
  await command(owner,'publish',{...club,revision:1,discovery:{...club.discovery,joinMode:'DIRECT'}});
  await command(direct,'join',{revision:2,joinMode:'DIRECT'});

  const ownerRecords=await applications(await signIn(owner.email));
  const [approved]=await applications(applicant);
  assert.deepEqual(approved,{...pending,status:'APPROVED'});
  assert.equal(approved.message,'승인 신청 인사');
  assert.equal(ownerRecords.length,2);
  assert.deepEqual(ownerRecords.find(item=>item.userId===applicant.id),approved);
  assert.equal(ownerRecords.find(item=>item.userId===declined.id).status,'DECLINED');
  assert.deepEqual(await applications(direct),[]);
  assert.deepEqual(await applications(null),[]);
  assert.deepEqual((await applications(declined)).map(item=>item.userId),[declined.id]);
  assert.deepEqual((await rpc('group_feed',{},owner))[0].applications,ownerRecords);
});

test('membership summary keeps received and sent requests private after recruitment ends',async t=>{
  const {command,make,rpc,db}=await fixture(t);
  const owner=await make('summary-owner'), applicant=await make('summary-applicant'), pending=await make('summary-pending');
  const outsider=await make('summary-outsider');
  const summary=account=>rpc('membership_requests',{},account);
  await rpc('membership_requests',{},null,401);
  await rpc('membership_requests',{p_group_id:gid},owner,400);
  await command(owner,'publish',club);
  await command(applicant,'join',{revision:1,joinMode:'APPROVAL',message:'private'});
  await command(pending,'join',{revision:1,joinMode:'APPROVAL'});
  await command(owner,'approve',{userId:applicant.id});
  await command(owner,'unpublish');
  db.prepare("UPDATE clubs SET profile=json_set(profile, '$.name', ?) WHERE id=?").run('비공개 이름',gid);
  const {created}=db.prepare('SELECT created FROM people WHERE gid=? AND uid=?').get(gid,pending.id);
  assert.deepEqual(await summary(owner),{received:[{groupId:gid,name:'비공개 이름',pending:1,processed:1}],sent:[]});
  assert.deepEqual(await summary(pending),{received:[],sent:[{groupId:gid,name:'공개가 종료된 모임',status:'PENDING',createdAt:created,openable:false}]});
  assert.deepEqual(await summary(outsider),{received:[],sent:[]});
  const {sent}=await summary(applicant);
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0],{groupId:gid,name:'비공개 이름',status:'APPROVED',createdAt:sent[0].createdAt,openable:true});
  await command(pending,'withdraw');
  assert.deepEqual(await summary(pending),{received:[],sent:[]});
  assert.deepEqual((await summary(owner)).received,[{groupId:gid,name:'비공개 이름',pending:0,processed:1}]);
});

test('inbox unread follows actual per-room messages and a private monotonic account cursor',async t=>{
  const {command,make,rpc,signIn,origin}=await fixture(t);
  const owner=await make('inbox-owner'), member=await make('inbox-member'), outsider=await make('inbox-outsider');
  await command(owner,'publish',{...club,discovery:{...club.discovery,joinMode:'DIRECT'}});
  await command(member,'join',{revision:1,joinMode:'DIRECT'});
  await command(owner,'create-appointment',{id:aid,title:'약속 대화방',kind:'MEETUP'});
  const first=randomUUID(), last=randomUUID(), appointmentMessage=randomUUID(), deleted=randomUUID();
  await command(owner,'send',{id:first,body:'첫 모임 대화'});
  await command(member,'send',{id:randomUUID(),body:'본인 답장'});
  await command(owner,'send',{id:deleted,body:'삭제할 대화'});
  await command(owner,'delete-message',{id:deleted});
  await command(owner,'send',{id:last,body:'최신 모임 대화'});
  await command(owner,'send',{id:appointmentMessage,activityId:aid,body:'약속 대화'});
  const groups=async account=>(await rpc('group_feed',{},account))[0];
  const workspace=account=>rpc('workspace_feed',{},account);
  assert.equal((await groups(outsider)).unread,undefined);
  assert.deepEqual(await workspace(outsider),{activities:[],previews:[],media:[],posts:[],messages:[]});
  assert.equal((await groups(owner)).unread,1);
  assert.equal((await groups(member)).unread,2);
  assert.deepEqual((await groups(member)).messages.map(message=>message.id),[last]);
  const initial=await workspace(member);
  assert.equal(initial.activities[0].unread,1);
  assert.deepEqual(initial.previews.map(message=>message.id),[appointmentMessage]);
  await command(outsider,'mark-read',{messageId:last},403);
  await command(member,'mark-read',{activityId:aid,messageId:last},404);
  await command(member,'mark-read',{messageId:appointmentMessage},404);
  await command(member,'mark-read',{messageId:first});
  assert.equal((await groups(member)).unread,1);
  assert.equal((await workspace(member)).activities[0].unread,1);
  const stream=await fetch(origin+'/api/events?actorId='+owner.id+'&groupId='+gid,{headers:{cookie:owner.cookie},signal:AbortSignal.timeout(5000)});
  const reader=stream.body.getReader();
  await reader.read();
  await command(member,'mark-read',{messageId:last});
  await command(member,'mark-read',{messageId:first});
  await command(member,'mark-read',{activityId:aid,messageId:appointmentMessage});
  const otherDevice=await signIn(member.email);
  assert.equal((await groups(otherDevice)).unread,0);
  assert.equal((await workspace(otherDevice)).activities[0].unread,0);
  assert.equal((await groups(owner)).unread,1);
  await command(owner,'send',{id:randomUUID(),body:'새 대화'});
  const event=new TextDecoder().decode((await reader.read()).value);
  assert.match(event,/"kind":"send"/);
  assert.doesNotMatch(event,/mark-read/);
  await reader.cancel();
  assert.equal((await groups(otherDevice)).unread,1);
});

test('withdrawal masks repeated tagged names, rebases remaining UTF-16 spans and keeps long messages valid',async t=>{
  const {command,make,call,rpc,db}=await fixture(t);
  const owner=await make('owner'), guest=await make('guest'), other=await make('other');
  await command(owner,'publish',{...club,discovery:{...club.discovery,joinMode:'DIRECT'}});
  await command(guest,'join',{revision:1,joinMode:'DIRECT',nickname:'별'});
  await command(other,'join',{revision:1,joinMode:'DIRECT',nickname:'봄🌸'});
  const scope={p_group_id:gid};
  const roomId='group:'+gid;
  const body='📖 @별 오늘 @별 그리고 @봄🌸 함께해요';
  const tag=(user,text,start)=>({groupId:gid,roomId,userId:user.id,text,start,end:start+text.length});
  const id=randomUUID();
  await command(owner,'send',{id,body,mentions:[
    tag(guest,'@별',body.indexOf('@별')),tag(guest,'@별',body.lastIndexOf('@별')),tag(other,'@봄🌸',body.indexOf('@봄🌸')),
  ]});
  const long='@별 '+'가'.repeat(3997);
  await command(owner,'send',{id:randomUUID(),body:long,mentions:[tag(guest,'@별',0)]});
  await call('account/delete',{confirmed:true,password},guest);
  const [message,full]=(await rpc('group_feed',scope,owner))[0].messages;
  assert.equal(message.body,'📖 @탈퇴회원 오늘 @탈퇴회원 그리고 @봄🌸 함께해요');
  assert.deepEqual(message.mentions,[tag(other,'@봄🌸',message.body.indexOf('@봄🌸'))]);
  assert.equal(full.body,'탈퇴 '+long.slice(3));
  assert.equal(full.mentions,undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM mention_refs WHERE uid=?').get(guest.id).n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM mention_refs WHERE uid=?').get(other.id).n,1);
  await call('account/delete',{confirmed:true,password},other);
  const [after]=(await rpc('group_feed',scope,owner))[0].messages;
  assert.equal(after.body,'📖 @탈퇴회원 오늘 @탈퇴회원 그리고 @탈퇴회원 함께해요');
  assert.equal(after.mentions,undefined);
  assert.equal(db.prepare('SELECT count(*) AS n FROM mention_refs').get().n,0);
});

test('reply previews follow the current original across pages and stay in the same room',async t=>{
  const {command,make,rpc,db}=await fixture(t);
  const owner=await make('reply-owner'), guest=await make('reply-guest');
  await command(owner,'publish',{...club,discovery:{...club.discovery,joinMode:'DIRECT'}});
  await command(guest,'join',{revision:1,joinMode:'DIRECT'});
  const original=randomUUID(), sticker=randomUUID(), answer=randomUUID(), stickerReply=randomUUID();
  const prefix=('약속 장소 '+'가'.repeat(240)).slice(0,239);
  await command(guest,'send',{id:original,body:prefix.replace(' ',' \n  ')+'🌸 뒷부분'});
  await command(guest,'send',{id:sticker,body:'',stickerId:'redcap-thumbs-up'});
  for(let i=0;i<30;i++) await command(owner,'send',{id:randomUUID(),body:'메시지 '+i});
  await command(owner,'send',{id:answer,body:'네',replyTo:original});
  await command(owner,'send',{id:stickerReply,body:'고마워요',replyTo:sticker});
  const scope={p_group_id:gid};
  const read=async ()=>(await rpc('group_feed',scope,owner))[0].messages;
  const newest=await read();
  assert.equal(newest.length,30);
  assert.ok(!newest.some(row=>row.id===original||row.id===sticker));
  assert.deepEqual(newest.at(-2).replyPreview,{authorId:guest.id,text:prefix,deleted:false});
  assert.deepEqual(newest.at(-1).replyPreview,{authorId:guest.id,text:'이모티콘',deleted:false});
  const delta=await rpc('history',{...scope,p_kind:'messages',p_after:newest.at(-3).id,p_limit:2},owner);
  assert.deepEqual(delta.items.map(row=>row.replyPreview),newest.slice(-2).map(row=>row.replyPreview));
  assert.equal(JSON.parse(db.prepare('SELECT payload FROM entries WHERE id=?').get(answer).payload).replyPreview,undefined);

  await command(guest,'delete-message',{id:original});
  assert.deepEqual((await read()).at(-2).replyPreview,{deleted:true});

  const otherGroup='other-reading', otherRoomMessage=randomUUID(), otherGroupMessage=randomUUID(), post=randomUUID();
  await command(owner,'create-appointment',{id:aid,title:'다른 대화방',kind:'MEETUP'});
  await command(owner,'send',{id:otherRoomMessage,activityId:aid,body:'약속방 원문'});
  await command(guest,'publish',club,200,otherGroup);
  await command(guest,'send',{id:otherGroupMessage,body:'다른 모임 원문'},200,otherGroup);
  await command(owner,'post',{id:post,category:'FREE',title:'게시글',body:'게시판 글 본문'});
  const replaceParent=db.prepare("UPDATE entries SET payload=json_set(payload,'$.replyToMessageId',?) WHERE id=?");
  for(const invalidParent of [otherRoomMessage,otherGroupMessage,post,randomUUID()]) {
    await command(owner,'send',{id:randomUUID(),body:'잘못된 원문',replyTo:invalidParent},403);
    // Check serialization also handles an inconsistent imported or old reference.
    replaceParent.run(invalidParent,answer);
    assert.equal((await read()).at(-2).replyPreview,undefined);
  }
});

test('cursor pages are scoped, bounded and rate limited; deleted, blocked and unrelated accounts lose access',async t=>{
  const {command,make,call,rpc,db}=await fixture(t);
  const a=await make('alice'), b=await make('bob');
  await command(a,'publish',{...club,discovery:{...club.discovery,joinMode:'DIRECT'}});
  await command(b,'join',{revision:1,joinMode:'DIRECT'});
  const ids=Array.from({length:36},()=>randomUUID());
  for(const [i,id] of ids.entries()) await command(a,'send',{id,body:'게시 '+i});
  const scope={p_group_id:gid};
  const [g]=await rpc('group_feed',scope,b);
  assert.deepEqual(g.messages.map(x=>x.id),ids.slice(-30));
  assert.equal((await rpc('group_feed',{},b))[0].messages.length,1);
  const page={...scope,p_kind:'messages',p_before:ids[6],p_limit:30};
  assert.deepEqual((await rpc('history',page,b)).items.map(x=>x.id),ids.slice(0,6));
  assert.deepEqual((await rpc('history',{...page,p_before:null,p_after:ids[33]},b)).items.map(x=>x.id),ids.slice(34));
  await rpc('history',{...page,p_before:null},b,400);
  await rpc('history',{...page,p_limit:999},b,400);
  await rpc('history',{...page,p_activity_id:'other'},b,409);
  await call('rpc/moimin_group_feed',scope,b,401,{'X-Moimin-Actor':a.id});
  for(let i=0;i<25;i++) await rpc('history',page,b);
  await rpc('history',page,b,429);
  await command(a,'create-appointment',{id:aid,title:'참여 확인',kind:'MEETUP',capacity:2});
  await command(b,'rsvp',{activityId:aid,status:'JOINED'});
  await command(b,'arrival',{activityId:aid},400);
  await command(a,'block',{userId:b.id});
  const summary=await rpc('workspace_feed',scope,a);
  assert.equal(summary.activities[0].participants[b.id],undefined);
  await command(a,'appointment-status',{activityId:aid,revision:summary.activities[0].revision,status:'CANCELLED'});
  await command(a,'send',{id:randomUUID(),activityId:aid,body:'취소된 약속'},403);
  await command(b,'send',{id:randomUUID(),body:'권한 없음'},403);
  assert.deepEqual((await rpc('group_feed',scope,b)),[]);
  await command(a,'transfer',{userId:b.id},403);
  await command(a,'unblock',{userId:b.id});
  await command(b,'join',{revision:1,joinMode:'DIRECT'});
  await command(a,'transfer',{userId:b.id});
  await call('account/delete',{confirmed:true,password},a);
  assert.equal((await rpc('group_feed',scope,b))[0].ownerId,b.id);
  assert.equal(db.prepare('SELECT count(*) n FROM users').get().n,1);
});

test('route authentication and per-account budgets are enforced before any provider request',async t=>{
  let hits=0;
  const {make,call,db}=await fixture(t,{key:'qa-key',fetcher:async()=>{hits++;return new Response('',{status:503});}});
  const body={stops:[{id:'start',lat:35.15,lng:129.13},{id:'end',lat:35.17,lng:129.17}]};
  for(const name of ['routes/day','routes/directions','place-directions']) await call(name,body,null,401);
  assert.equal(hits,0);
  const user=await make('route');
  await call('routes/day',body,user,403,{Origin:'https://invalid.example'});
  await call('routes/day',body,user,403,{'X-Requested-With':''});
  for(let i=0;i<8;i++) await call('routes/day',body,user,502);
  await call('routes/day',body,user,429);
  assert.equal(hits,8);
  const second=await make('route2');
  const kstDay=Math.floor((Date.now()+9*3600000)/86400000);
  db.prepare('INSERT INTO route_daily VALUES(?,?,60)').run(second.id,kstDay);
  const limited=await call('routes/directions',body,second,429);
  assert.equal((await limited.json()).code,'DAILY_ROUTE_LIMIT');
  assert.equal(hits,8);
  db.prepare('UPDATE route_daily SET day=day-1 WHERE uid=?').run(second.id);
  await call('routes/day',body,second,502);
  assert.equal(db.prepare('SELECT requests FROM route_daily WHERE uid=?').get(second.id).requests,1);
  assert.equal(hits,9);
});
