import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

const groupId = 'moderation-visibility-room';
const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function fixture(t,{cover=''}={}) {
  const directory = mkdtempSync(join(tmpdir(), 'moimin-moderation-visibility-'));
  const api = createLocalApi({directory});
  await listenLoopback(api.server);
  t.after(async () => { await api.close(); rmSync(directory,{recursive:true,force:true}); });
  const origin = 'http://127.0.0.1:' + api.server.address().port;
  const password = 'visibility-test-' + randomUUID();
  async function account(name) {
    const email = `${name}@example.test`;
    const user = await api.auth.provision({email,password,displayName:name});
    const result = await fetch(origin + '/api/account/email/sign-in', {method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog'},body:JSON.stringify({email,password})});
    assert.equal(result.status,200);
    return {...user,cookie:result.headers.get('set-cookie').split(';')[0]};
  }
  const owner = await account('owner');
  const member = await account('member');
  const command = (actor,action,data={}) => api.groups.command(actor,{p_group_id:groupId,p_action:action,p_data:{...data}});
  await command(owner,'publish',{revision:0,name:'운영 조치 검수 모임',kind:'HOBBY',region:'서울',introduction:'회원·모임 접근 확인',cover,publicActivities:[],
    discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  const joinRoom = actor => command(actor,'join',{revision:1,joinMode:'APPROVAL',nickname:actor.displayName});
  await joinRoom(member);
  await command(owner,'approve',{userId:member.id});
  function hide(kind,targetId) {
    const actionId=randomUUID(), targetType=kind==='GROUP'?'GROUP':kind;
    let reportId=null;
    if (kind!=='GROUP') {
      api.groups.report(owner.id,{groupId,targetType,targetId,reason:'부적절한 사진·내용'});
      reportId=api.db.prepare('SELECT id FROM reports WHERE gid=? AND kind=? AND target=?').get(groupId,targetType,targetId).id;
    }
    api.db.prepare(`INSERT INTO operator_actions(id,kind,target_type,target_id,group_id,report_id,note,operator_id,created_at)
      VALUES(?,?,?,?,?,?,'검수 조치',?,?)`).run(actionId,kind==='GROUP'?'HIDE_GROUP':'HIDE_CONTENT',targetType,targetId,groupId,reportId,owner.id,new Date().toISOString());
    return () => api.db.prepare('UPDATE operator_actions SET restored_at=? WHERE id=?').run(new Date().toISOString(),actionId);
  }
  const read=(actor,name,query={})=>api.groups.read(name,{p_group_id:groupId,...query},actor?.id ?? '');
  const get=(path,actor)=>fetch(origin+path,{headers:actor ? {Cookie:actor.cookie} : {}});
  async function knowledge(actor,question) {
    const result=await fetch(origin+'/api/room-knowledge',{method:'POST',headers:{Origin:origin,Cookie:actor.cookie,'Content-Type':'application/json','X-Requested-With':'Spotlog'},
      body:JSON.stringify({groupId,question,mode:'retrieve'})});
    assert.equal(result.status,200,await result.clone().text());
    return (await result.json()).evidence;
  }
  return {...api,owner,member,command,joinRoom,hide,read,get,knowledge,account};
}

test('hidden posts, comments, messages and media disappear from member routes without deleting data', async t => {
  const {owner,member,command,hide,read,get,knowledge,db}=await fixture(t);
  const postId='review-with-photo', commentId='comment-to-hide', replyComment='comment-reply';
  const messageId=randomUUID(), replyId=randomUUID(), fileMessage=randomUUID();
  const question='보온가방 준비 여부';
  await command(member,'post',{id:postId,title:'보온가방 후기',body:'보온가방을 가져와야 해요.',category:'REVIEW',publicExcerpt:'보온가방을 써봤어요.',attachments:[{id:'test-photo',caption:'검수 사진',url:photo}]});
  await command(member,'comment',{id:commentId,postId,body:'댓글 숨김 확인'});
  await command(owner,'comment',{id:replyComment,postId,parentId:commentId,body:'답글 숨김 확인'});
  await command(member,'send',{id:messageId,body:'보온가방이 필요해요.'});
  await command(owner,'send',{id:replyId,body:'확인했어요.',replyTo:messageId});
  await command(member,'send',{id:fileMessage,attachmentUpload:{name:'비공개 첨부.pdf',mime:'application/pdf',data:Buffer.from('%PDF-1.4\n%%EOF').toString('base64')}});
  const board=()=>read(owner,'moimin_workspace_feed').posts[0];
  const messages=()=>read(owner,'moimin_group_feed')[0].messages;
  const group=()=>read(owner,'moimin_group_feed')[0];
  const imageUrl=board().previewPhoto.url;
  const fileUrl=messages().find(message=>message.id===fileMessage).attachment.url;
  assert.equal((await get(imageUrl,owner)).status,200);
  assert.equal((await get(fileUrl,owner)).status,200);
  assert.equal(board().comments.length,2);
  assert.equal(group().publicReviews.length,1);
  assert.ok(messages().find(message=>message.id===replyId).replyPreview);
  assert.deepEqual(new Set((await knowledge(owner,question)).map(row=>row.id)),new Set([messageId,postId]));

  const restoreComment=hide('COMMENT',commentId);
  const restoreMessage=hide('MESSAGE',messageId);
  const restoreFile=hide('MEDIA',fileUrl.slice(11));
  assert.deepEqual(board().comments,[]);
  assert.ok(!messages().some(message=>message.id===messageId));
  assert.equal(messages().find(message=>message.id===replyId).replyPreview,undefined);
  assert.equal(messages().find(message=>message.id===fileMessage).attachment,undefined);
  assert.equal((await get(fileUrl,owner)).status,404);
  assert.deepEqual((await knowledge(owner,question)).map(row=>row.id),[postId]);

  const restorePost=hide('POST',postId);
  assert.equal(board(),undefined);
  assert.deepEqual(group().publicReviews,[]);
  assert.throws(()=>read(owner,'moimin_board_photos',{p_post_id:postId}),{status:404});
  assert.equal((await get(imageUrl,owner)).status,404);
  assert.deepEqual(await knowledge(owner,question),[]);
  assert.equal(db.prepare('SELECT count(*) n FROM entries WHERE gid=?').get(groupId).n,4);
  assert.equal(db.prepare('SELECT count(*) n FROM media WHERE gid=?').get(groupId).n,2);

  for (const restore of [restoreComment,restoreMessage,restoreFile,restorePost]) restore();
  assert.equal(board().comments.length,2);
  assert.equal(group().publicReviews.length,1);
  assert.ok(messages().find(message=>message.id===replyId).replyPreview);
  assert.equal((await get(imageUrl,owner)).status,200);
  assert.equal((await get(fileUrl,owner)).status,200);
  assert.deepEqual(new Set((await knowledge(owner,question)).map(row=>row.id)),new Set([messageId,postId]));
});

test('hidden public groups close discovery and admissions while existing appointment access survives', async t => {
  const {account,owner,member,command,joinRoom,read,hide,get,db}=await fixture(t,{cover:photo});
  const pending=await account('pending'), outsider=await account('outsider');
  await joinRoom(pending);
  const token=randomBytes(32).toString('hex');
  await command(owner,'create-invite',{token});
  const activityId='moderation-test-activity';
  const place={id:'visit-spot',name:'모이는 장소',kind:'LANDMARK',area:'서울',address:'서울 중구',lat:37.55,lng:126.97,image:'',description:'',duration:'30분',note:''};
  db.prepare('INSERT INTO sample_catalog VALUES (?,?)').run('places',JSON.stringify([place]));
  await command(owner,'create-appointment',{id:activityId,kind:'MEETUP',title:'계속 이용할 약속',date:new Date(Date.now()+172800000).toISOString().slice(0,10),meetingPoint:place.name,venuePlaceId:place.id});
  const guide=()=>read(owner,'moimin_activity_extras',{p_activity_id:activityId}).guide;
  const preview=guide();
  await command(owner,'visit-guide-publish',{activityId,input:{title:'공개 집결 안내',meetingText:'입구에서 만나기',entry:'북문',parking:'',preparations:'',
    selectedStopKeys:[preview.sourceStops[0].key],expectedActivityRevision:preview.activity.revision,expectedGuideRevision:0,validityHours:24}});
  const guidePath='/api/visit-guide?token='+guide().guide.publication.token;
  const coverUrl=read(null,'moimin_group_feed')[0].cover;
  assert.equal(read(null,'moimin_group_feed').length,1);
  assert.equal(read(outsider,'moimin_group_invite',{p_token:token}).groupId,groupId);
  assert.equal((await get(guidePath)).status,200);
  assert.equal((await get(coverUrl)).status,200);

  const restore=hide('GROUP',groupId);
  assert.deepEqual(read(null,'moimin_group_feed'),[]);
  assert.deepEqual(read(outsider,'moimin_group_feed'),[]);
  assert.equal(read(member,'moimin_group_feed')[0].published,false);
  assert.equal(read(member,'moimin_group_feed')[0].operatorHidden,true);
  assert.equal(read(member,'moimin_workspace_feed',{p_activity_id:activityId}).activities[0].id,activityId);
  assert.equal(db.prepare('SELECT published FROM clubs WHERE id=?').get(groupId).published,1);
  assert.throws(()=>read(outsider,'moimin_group_invite',{p_token:token}),{status:404});
  await assert.rejects(async()=>command(outsider,'accept-invite',{token}),{status:404});
  await assert.rejects(async()=>joinRoom(outsider),{status:403});
  await assert.rejects(async()=>command(owner,'approve',{userId:pending.id}),{status:403});
  assert.equal((await get(guidePath)).status,404);
  assert.equal((await get(coverUrl)).status,404);
  assert.equal((await get(coverUrl,member)).status,200);

  restore();
  assert.equal(read(null,'moimin_group_feed')[0].published,true);
  await command(owner,'approve',{userId:pending.id});
  await command(outsider,'accept-invite',{token});
  assert.equal(read(outsider,'moimin_workspace_feed',{p_activity_id:activityId}).activities[0].id,activityId);
  assert.equal((await get(guidePath)).status,200);
  assert.equal((await get(coverUrl)).status,200);
});
