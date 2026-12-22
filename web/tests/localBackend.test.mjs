import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { reviewReports } from '../server/local/moderate.mjs';
import { createLocalApi } from '../server/local/server.mjs';

const password = 'local-test-' + randomUUID();
const pic='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const club={revision:0,name:'퇴근 후 책 모임',kind:'HOBBY',region:'부산',introduction:'한 달에 한 권 함께 읽어요.',cover:pic,publicActivities:[],
  discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}};
const gid='reading-001',aid='book-day';
const box=(type,body)=>{const header=Buffer.alloc(8);header.writeUInt32BE(8+body.length);header.write(type,4,'ascii');return Buffer.concat([header,body]);};
const mp4=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42')),box('moov',box('trak',box('mdia',box('hdlr',Buffer.from('\0\0\0\0\0\0\0\0vide'))))),box('mdat',Buffer.from('test'))]);
async function fixture(t,{separatePhotos=false,...opts}={}) {
  const errors=[];
  const directory=mkdtempSync(join(tmpdir(),'moimin-local-'));
  const mediaDirectory=join(directory,separatePhotos?'photo-store':'objects');
  const api=createLocalApi({directory,mediaDirectory,onError:error=>errors.push(error),...opts});
  await listenLoopback(api.server);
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

test('private binary video, idempotent combined place review and scoped album comments',async t=>{
  const {command,make,call,db,rpc,origin,mediaDirectory}=await fixture(t);
  const owner=await make('video-owner'),stranger=await make('video-stranger');
  await command(owner,'publish',club);
  await command(owner,'create-appointment',{id:aid,title:'검수 약속',date:new Date(Date.now()+86400000).toISOString().slice(0,10),meetingPoint:'부산',kind:'MEETUP'});
  const scope={p_group_id:gid,p_activity_id:aid};
  const uploadId=randomUUID();
  async function upload(session,bytes=mp4,caption='검수 영상',type='video/mp4',id=uploadId){
    return fetch(origin+'/api/album/video?'+new URLSearchParams({groupId:gid,activityId:aid,uploadId:id}),{
      method:'POST',headers:{Origin:origin,'X-Requested-With':'Spotlog',Cookie:session.cookie,'Content-Type':type,'X-Moimin-Caption':Buffer.from(caption).toString('base64url')},body:bytes});
  }
  assert.equal((await upload(stranger)).status,403);
  assert.equal((await upload(owner,Buffer.from('bad video'))).status,400);
  assert.equal((await upload(owner,mp4,'검수','image/png')).status,415);
  assert.equal((await upload(owner,Buffer.alloc(4*1024*1024+1))).status,413);
  await command(owner,'album-video',{activityId:aid,uploadId,bytes:{type:'Buffer',data:[1,2,3]}},400);
  assert.equal((await upload(owner)).status,200);
  assert.equal((await upload(owner)).status,200);
  assert.equal((await upload(owner,mp4,'변경된 설명')).status,409);
  const feed=await rpc('workspace_feed',scope,owner);
  assert.equal(feed.media.length,1);const [video]=feed.media;
  assert.equal(video.kind,'VIDEO');assert.equal(video.caption,'검수 영상');assert.ok(!('uploadDigest' in video));
  const response=await call(video.url.slice(5),undefined,owner);
  assert.equal(response.headers.get('content-type'),'video/mp4');assert.deepEqual(Buffer.from(await response.arrayBuffer()),mp4);
  const range=await call(video.url.slice(5),undefined,owner,206,{Range:'bytes=0-11'});
  assert.equal(range.headers.get('content-range'),`bytes 0-11/${mp4.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()),mp4.subarray(0,12));
  await call(video.url.slice(5),undefined,owner,416,{Range:'bytes=99999-'});
  await call(video.url.slice(5),undefined,stranger,404);
  await command(owner,'album-comment',{id:'video-comment',postId:video.id,activityId:aid,body:'영상 댓글'});
  await command(owner,'album-comment',{id:'video-reply',postId:video.id,activityId:aid,parentId:'video-comment',body:'영상 답글'});
  assert.equal((await rpc('workspace_feed',scope,owner)).media[0].comments.length,2);
  db.prepare("INSERT OR REPLACE INTO sample_catalog VALUES('places',?)").run(JSON.stringify([{id:'review-cafe',name:'등록 카페',kind:'CAFE',area:'부산'}]));
  const post={id:'rated-photo',category:'REVIEW',title:'카페 후기',body:'사진과 별점',activityId:aid,
    attachments:[{id:'photo-1',caption:'카페',url:pic}],placeRatings:[{placeId:'review-cafe',placeName:'다른 이름',rating:4}]};
  await command(owner,'post',post);await command(owner,'post',post);
  await command(owner,'post',{...post,body:'중복 시도'},409);
  await command(owner,'post',{...post,id:'rated-fake',placeRatings:[{placeId:'not-in-catalog',placeName:'가짜',rating:5}]},403);
  const saved=await rpc('workspace_feed',scope,owner);
  assert.equal(saved.posts.length,1);assert.equal(saved.posts[0].photoCount,1);
  assert.deepEqual(saved.posts[0].placeRatings,[{placeId:'review-cafe',placeName:'등록 카페',rating:4}]);
  assert.ok(!('requestDigest' in saved.posts[0]));
  const assessment=await call('rag/assessment?'+new URLSearchParams({groupId:gid,activityId:aid,placeId:'review-cafe'}),undefined,owner);
  assert.equal((await assessment.json()).boardReviews[0].rating,4);
  for(const {payload} of db.prepare('SELECT payload FROM entries').all())assert.doesNotMatch(payload,/base64|data:video/);
  assert.equal(readdirSync(mediaDirectory).length,3); // cover, video, review photo
  await call('account/delete',{confirmed:true,password,expectedUserId:owner.id},owner);
  assert.equal(readdirSync(mediaDirectory).length,0);
  await call(video.url.slice(5),undefined,stranger,404);
});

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
  assert.deepEqual(await rpc('room_profile_presets',{},guest),[{nickname:'avatarvisitor',avatar}]);
  assert.deepEqual(await rpc('room_profile_presets',{},owner),[{nickname:'avatarowner',avatar:''}]);
  await rpc('room_profile_presets',{},null,401);
  assert.equal((await rpc('group_feed',scope))[0].members.length,0);
  assert.equal((await call(avatar.slice(5),undefined,owner)).headers.get('content-type'),'image/png');
  await call(avatar.slice(5),undefined,null,404);
  await command(guest,'avatar',{url:''});
  await call(avatar.slice(5),undefined,owner,404);
  assert.deepEqual(await rpc('room_profile_presets',{},guest),[{nickname:'avatarvisitor',avatar:''}]);
  assert.deepEqual(db.prepare("SELECT id FROM media WHERE ref LIKE 'avatar:%'").all(),[]);
  assert.equal(readdirSync(mediaDirectory).length,1);

  await command(owner,'publish',{...club,kind:'FAMILY',nickname:'가족방 닉네임'},200,'family-avatar-check');
  await command(owner,'avatar',{url:pic},403,'family-avatar-check');
  [group]=await rpc('group_feed',{p_group_id:'family-avatar-check'},owner);
  assert.equal(group.members[0].name,'avatarowner');
});

test('owner appoints and revokes approved room managers; nickname and role persist across sessions',async t=>{
  const {command,make,signIn,rpc,db}=await fixture(t);
  const owner=await make('role-owner'), delegate=await make('role-delegate'), applicant=await make('role-applicant');
  const scope={p_group_id:gid};
  await command(owner,'publish',club);
  await command(delegate,'join',{revision:1,joinMode:'APPROVAL'});
  await command(owner,'set-role',{userId:delegate.id,role:'MANAGER'},403);
  await command(owner,'approve',{userId:delegate.id});
  await command(delegate,'set-role',{userId:owner.id,role:'MANAGER'},403);
  await command(owner,'set-role',{userId:delegate.id,role:'MANAGER'});
  let [group]=await rpc('group_feed',scope,await signIn(delegate.email));
  assert.deepEqual(group.managerIds,[delegate.id]);
  assert.deepEqual((await rpc('group_feed',scope))[0].managerIds,[]);
  await command(delegate,'avatar',{nickname:'새 닉네임'});
  [group]=await rpc('group_feed',scope,owner);
  assert.equal(group.members.find(person=>person.id===delegate.id).name,'새 닉네임');
  await command(delegate,'avatar',{nickname:'   '},400);
  await command(applicant,'join',{revision:group.revision,joinMode:'APPROVAL'});
  [group]=await rpc('group_feed',scope,delegate);
  assert.ok(group.applications.some(item=>item.userId===applicant.id && item.status==='PENDING'));
  await command(delegate,'approve',{userId:applicant.id});
  await command(delegate,'post',{id:'delegate-notice',category:'NOTICE',title:'공지',body:'운영진 공지입니다.'});
  await command(delegate,'transfer',{userId:applicant.id},403);
  await command(delegate,'set-role',{userId:applicant.id,role:'MANAGER'},403);
  await command(delegate,'block',{userId:owner.id},403);
  await command(owner,'set-role',{userId:delegate.id,role:'MEMBER'});
  await command(delegate,'post',{id:'revoked-notice',category:'NOTICE',title:'공지',body:'권한 해제 후 공지'},403);
  [group]=await rpc('group_feed',scope,await signIn(delegate.email));
  assert.deepEqual(group.managerIds,[]);
  assert.deepEqual(JSON.parse(db.prepare('SELECT profile FROM clubs WHERE id=?').get(gid).profile).managerIds,[]);
  assert.equal(db.prepare('SELECT nickname FROM people WHERE gid=? AND uid=?').get(gid,delegate.id).nickname,'새 닉네임');
});

test('only current approved managers may issue invitations, which expire on loss of authority',async t=>{
  const {command,make,signIn,rpc}=await fixture(t);
  const owner=await make('invite-owner'), delegate=await make('invite-manager'), guest=await make('invite-guest');
  const scope={p_group_id:gid};
  const token=()=>randomBytes(32).toString('hex');
  const preview=(s,value,status=200)=>rpc('group_invite',{...scope,p_token:value},s,status);
  await command(owner,'publish',club);
  await command(delegate,'join',{revision:1,joinMode:'APPROVAL'});
  await command(delegate,'create-invite',{token:token()},403);
  await command(owner,'set-role',{userId:delegate.id,role:'MANAGER'},403);
  await command(owner,'approve',{userId:delegate.id});
  await command(delegate,'create-invite',{token:token()},403);
  await command(owner,'set-role',{userId:delegate.id,role:'MANAGER'});

  const invitation=token();
  await command(delegate,'create-invite',{token:invitation});
  const guestSession=await signIn(guest.email);
  assert.equal((await preview(guestSession,invitation)).alreadyMember,false);
  await command(guestSession,'accept-invite',{token:invitation});
  const [group]=await rpc('group_feed',scope,guestSession);
  assert.equal(group.ownerId,owner.id);
  assert.deepEqual(group.managerIds,[delegate.id]);
  assert.ok(group.members.some(person=>person.id===guest.id));
  assert.equal((await preview(guestSession,invitation)).alreadyMember,true);

  // A manager cannot retain an active invitation after losing authority or
  // reactivate it simply by being reappointed.
  const revoked=token();
  await command(delegate,'create-invite',{token:revoked});
  await command(owner,'set-role',{userId:delegate.id,role:'MEMBER'});
  await preview(guestSession,revoked,404);
  await command(owner,'set-role',{userId:delegate.id,role:'MANAGER'});
  await preview(guestSession,revoked,404);
  await command(delegate,'transfer',{userId:guest.id},403);

  const transferred=token();
  await command(owner,'create-invite',{token:transferred});
  await preview(guestSession,transferred);
  await command(owner,'transfer',{userId:delegate.id});
  await preview(guestSession,transferred,404);
  await command(owner,'create-invite',{token:token()},403);
  const newOwnerInvitation=token();
  await command(delegate,'create-invite',{token:newOwnerInvitation});
  await preview(guestSession,newOwnerInvitation);
});

test('room games and photo challenges persist across accounts and respect room authority and withdrawal',async t=>{
  const {command,make,signIn,rpc,db,call,mediaDirectory}=await fixture(t,{separatePhotos:true});
  const owner=await make('participation-owner'), guest=await make('participation-guest'), stranger=await make('participation-stranger');
  const scope={p_group_id:gid};
  await command(owner,'publish',club);
  await command(guest,'join',{revision:1,joinMode:'APPROVAL',nickname:'게스트 별명'});
  await command(owner,'approve',{userId:guest.id});
  await command(guest,'avatar',{nickname:'게스트 별명'});
  const workspace=s=>rpc('workspace_feed',scope,s);
  const game={id:'shared-ladder',type:'LADDER',title:'준비 역할',memberIds:[owner.id,guest.id],options:['음료','간식']};
  const gameCommand={id:game.id,messageId:randomUUID(),input:game};
  await command(stranger,'create-game',gameCommand,403);
  await command(owner,'create-game',gameCommand);
  await command(owner,'create-game',gameCommand);
  const original=(await workspace(guest)).games[0];
  assert.equal(original.members.find(person=>person.id===guest.id).name,'게스트 별명');
  assert.equal(original.result.assignments.length,2);
  assert.deepEqual((await workspace(await signIn(guest.email))).games[0],original);
  assert.equal((await workspace(stranger)).games,undefined);
  const rerun={id:'second-ladder',previousId:game.id,messageId:randomUUID()};
  await command(guest,'rerun-game',rerun);
  await command(guest,'rerun-game',rerun);
  const games=(await workspace(owner)).games;
  assert.equal(games.length,2);
  assert.equal(games.find(item=>item.id===rerun.id).round,2);
  assert.deepEqual(games.find(item=>item.id===game.id),original);
  await command(owner,'create-appointment',{id:aid,title:'개별 약속',date:new Date(Date.now()+86400000).toISOString().slice(0,10),meetingPoint:'시청'});
  await command(owner,'rerun-game',{id:'wrong-scope',previousId:game.id,messageId:randomUUID(),activityId:aid},404);

  const activityScope={...scope,p_activity_id:aid};
  const activityFeed=(await rpc('workspace_feed',activityScope,owner));
  const eventGame={id:'event-draw',type:'DRAW',title:'이 약속의 진행자',memberIds:[owner.id,guest.id]};
  const eventGameCommand={id:eventGame.id,messageId:randomUUID(),input:eventGame,activityId:aid};
  await command(owner,'create-game',eventGameCommand);
  const eventDay=activityFeed.activities[0].date;
  const eventChallenge={id:'event-photo',template:'TRAVEL_PHOTO',title:'오늘의 사진',description:'이 약속의 인증',startDate:eventDay,endDate:eventDay,frequency:'WEEKLY',weeklyTarget:1};
  await command(owner,'create-challenge',{id:eventChallenge.id,messageId:randomUUID(),input:eventChallenge,activityId:aid});
  assert.equal((await rpc('workspace_feed',activityScope,guest)).games[0].id,eventGame.id);
  assert.equal((await rpc('workspace_feed',activityScope,guest)).challenges[0].id,eventChallenge.id);
  await command(owner,'appointment-status',{activityId:aid,revision:activityFeed.activities[0].revision,status:'CANCELLED'});
  await command(guest,'rerun-game',{id:'cancelled-draw',previousId:eventGame.id,messageId:randomUUID(),activityId:aid},403);
  await command(guest,'join-challenge',{id:eventChallenge.id,activityId:aid},403);
  assert.equal((await rpc('workspace_feed',activityScope,guest)).games[0].id,eventGame.id);
  assert.equal((await rpc('workspace_feed',activityScope,guest)).challenges[0].id,eventChallenge.id);

  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  const challenge={id:'shared-walk',template:'WALK',title:'같이 산책',description:'오늘의 인증',startDate:day,endDate:day,frequency:'WEEKLY',weeklyTarget:1};
  const challengeCommand={id:challenge.id,messageId:randomUUID(),input:challenge};
  await command(owner,'create-challenge',challengeCommand);
  await command(owner,'create-challenge',challengeCommand);
  await command(guest,'certify-challenge',{id:challenge.id,input:{text:'가입하지 않은 인증'}},400);
  await command(guest,'join-challenge',{id:challenge.id});
  await command(guest,'join-challenge',{id:challenge.id});
  const png={name:'walk.png',mime:'image/png',size:Buffer.from(pic.split(',')[1],'base64').length,dataUrl:pic};
  await command(guest,'certify-challenge',{id:challenge.id,input:{text:'공원 한 바퀴',photo:png}});
  await command(guest,'certify-challenge',{id:challenge.id,input:{text:'두 번째 인증'}},400);
  await command(guest,'close-challenge',{id:challenge.id},403);
  const record=(await workspace(owner)).challenges[0];
  assert.deepEqual(record.participantIds,[guest.id]);
  assert.equal(record.certifications[0].text,'공원 한 바퀴');
  const photoUrl=record.certifications[0].photo.dataUrl;
  assert.match(photoUrl,/^\/api\/media\//);
  assert.equal((await call(photoUrl.slice(5),undefined,owner)).headers.get('content-type'),'image/png');
  await call(photoUrl.slice(5),undefined,stranger,404);
  assert.ok(db.prepare('SELECT payload FROM room_participation WHERE id=?').get(challenge.id).payload.includes(photoUrl));
  assert.ok(!db.prepare('SELECT payload FROM room_participation WHERE id=?').get(challenge.id).payload.includes('base64'));
  const entities=db.prepare("SELECT payload FROM entries WHERE gid=? AND aid='' AND kind='messages'").all(gid).map(row=>JSON.parse(row.payload).entity).filter(Boolean);
  assert.deepEqual(entities.map(item=>item.type),['GAME','GAME','CHALLENGE']);
  await command(owner,'close-challenge',{id:challenge.id});
  assert.equal((await workspace(guest)).challenges[0].closed,true);
  await command(guest,'certify-challenge',{id:challenge.id,input:{text:'종료 뒤 인증'}},400);
  await call('account/delete',{confirmed:true,password,expectedUserId:guest.id},guest);
  const remaining=await workspace(owner);
  assert.equal(remaining.games.length,1);
  assert.ok(remaining.games[0].members.some(person=>person.name==='탈퇴 회원'));
  assert.ok(!JSON.stringify(remaining.games).includes(guest.id));
  assert.deepEqual(remaining.challenges[0].participantIds,[]);
  assert.deepEqual(remaining.challenges[0].certifications,[]);
  await call(photoUrl.slice(5),undefined,owner,404);
  assert.equal(readdirSync(mediaDirectory).length,1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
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

test('group and appointment list feeds batch reads and retain room-level projections and privacy',async t=>{
  const database=new DatabaseSync(':memory:');
  const prepare=database.prepare.bind(database);
  let reads=0;
  database.prepare=sql=>{
    const statement=prepare(sql);
    for(const method of ['get','all']) {
      const execute=statement[method].bind(statement);
      statement[method]=(...args)=>{reads++;return execute(...args);};
    }
    return statement;
  };
  const {command,make,groups,db}=await fixture(t,{db:database});
  const owner=await make('batch-owner'),member=await make('batch-member'),manager=await make('batch-manager'),pending=await make('batch-pending'),blocked=await make('batch-blocked');
  await command(owner,'publish',club);
  for(const applicant of [member,manager,pending,blocked]) await command(applicant,'join',{revision:1,joinMode:'APPROVAL'});
  for(const applicant of [member,manager,blocked]) await command(owner,'approve',{userId:applicant.id});
  await command(owner,'set-role',{userId:manager.id,role:'MANAGER'});
  await command(owner,'block',{userId:blocked.id});
  await command(member,'avatar',{nickname:'산책 친구',url:pic});
  await command(owner,'create-appointment',{id:aid,title:'동시 조회 약속',kind:'MEETUP'});
  const root=randomUUID(),reply=randomUUID(),eventRoot=randomUUID(),eventReply=randomUUID();
  await command(member,'send',{id:root,body:'모임의 원문'});
  await command(owner,'send',{id:reply,body:'모임의 답글',replyTo:root});
  await command(member,'message-reaction',{id:reply,emoji:'👍',selected:true});
  await command(member,'send',{id:eventRoot,body:'약속의 원문',activityId:aid});
  await command(owner,'send',{id:eventReply,body:'약속의 답글',replyTo:eventRoot,activityId:aid});
  await command(member,'message-reaction',{id:eventReply,activityId:aid,emoji:'👍',selected:true});
  const publicGroup='batch-public',privateGroup='batch-private';
  await command(owner,'publish',club,200,publicGroup);
  await command(owner,'publish',club,200,privateGroup);
  await command(owner,'unpublish',{},200,privateGroup);

  const read=(name,args,account)=>groups.read('moimin_'+name,args,account?.id || '');
  const measured=fn=>{reads=0;const value=fn();return {value,reads};};
  const profile=JSON.parse(db.prepare('SELECT profile FROM clubs WHERE id=?').get(gid).profile);
  const appointment=JSON.parse(db.prepare('SELECT payload FROM appointments WHERE id=?').get(aid).payload);
  const created='2026-01-01T00:00:00.000Z';
  const insertClub=db.prepare('INSERT INTO clubs VALUES(?,?,0,1,?,?)');
  const insertPerson=db.prepare("INSERT INTO people VALUES(?,?,'APPROVED',?,'','DIRECT',?)");
  const insertActivity=db.prepare('INSERT INTO appointments VALUES(?,?,?)');
  const insertMessage=db.prepare("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'messages',?,?)");
  function seedGroup(index){
    const groupId='batch-'+index,activityId='batch-activity-'+index;
    insertClub.run(groupId,owner.id,created,JSON.stringify({...profile,name:'모임 '+index,managerIds:[]}));
    insertPerson.run(groupId,owner.id,'',created);insertPerson.run(groupId,member.id,'',created);
    insertActivity.run(activityId,groupId,JSON.stringify({...appointment,id:activityId,groupId}));
    for(const roomId of ['',activityId]){
      const id=randomUUID();insertMessage.run(id,groupId,roomId,owner.id,JSON.stringify({id,roomId:roomId?'activity:'+roomId:'group:'+groupId,body:'최신 메시지',deleted:false,createdAt:created}));
    }
  }
  seedGroup(0);
  const smallGroups=measured(()=>read('group_feed',{},member));
  const smallWorkspace=measured(()=>read('workspace_feed',{},member));
  for(let index=1;index<60;index++) seedGroup(index);
  const largeGroups=measured(()=>read('group_feed',{},member));
  const largeWorkspace=measured(()=>read('workspace_feed',{},member));
  assert.equal(largeGroups.value.length-smallGroups.value.length,59);
  assert.equal(largeWorkspace.value.activities.length-smallWorkspace.value.activities.length,59);
  assert.equal(largeGroups.reads,smallGroups.reads,JSON.stringify({small:smallGroups.reads,large:largeGroups.reads}));
  assert.equal(largeWorkspace.reads,smallWorkspace.reads,JSON.stringify({small:smallWorkspace.reads,large:largeWorkspace.reads}));
  assert.ok(largeGroups.reads<=10 && largeWorkspace.reads<=7);
  t.diagnostic('group list '+largeGroups.value.length+' rows: '+largeGroups.reads+' SQL reads; workspace '+largeWorkspace.value.activities.length+' activities: '+largeWorkspace.reads+' SQL reads');

  const select=(rows,id)=>rows.find(row=>row.id===id);
  for(const viewer of [owner,manager,member]) {
    const list=select(read('group_feed',{},viewer),gid);
    const [detail]=read('group_feed',{p_group_id:gid},viewer);
    assert.deepEqual(list,{...detail,messages:detail.messages.slice(-1)});
    assert.deepEqual(list.messages[0].replyPreview,{authorId:member.id,text:'모임의 원문',deleted:false});
    assert.deepEqual(list.messages[0].reactions,{'👍':[member.id]});
    assert.equal(list.members.find(person=>person.id===member.id).name,'산책 친구');
    assert.match(list.members.find(person=>person.id===member.id).avatar,/^\/api\/media\//);
    assert.deepEqual(list.managerIds,[manager.id]);
    if(viewer===member){assert.deepEqual(list.applications.map(row=>row.userId),[member.id]);assert.equal(list.blockedMembers,undefined);}
    else {assert.ok(list.applications.some(row=>row.userId===pending.id&&row.status==='PENDING'));assert.deepEqual(list.blockedMemberIds,[blocked.id]);assert.equal(list.blockedMembers[0].id,blocked.id);}
  }
  const anonymous=read('group_feed',{},null);
  assert.deepEqual(new Set(anonymous.map(row=>row.id)),new Set([gid,publicGroup]));
  const publicRow=select(anonymous,gid);
  assert.deepEqual(publicRow.members,[]);assert.deepEqual(publicRow.applications,[]);assert.deepEqual(publicRow.messages,[]);
  assert.equal(publicRow.unread,undefined);assert.equal(publicRow.blockedMembers,undefined);
  assert.equal(select(read('group_feed',{},blocked),gid),undefined);
  assert.equal(select(read('group_feed',{},pending),gid).applications[0].userId,pending.id);
  assert.equal(select(largeGroups.value,privateGroup),undefined);
  const insertApplicant=db.prepare('INSERT INTO users(id,display_name,email,password_hash,salt,created_at) VALUES(?,?,?,?,?,0)');
  const insertPending=db.prepare("INSERT INTO people VALUES(?,?,'PENDING',?,'','APPROVAL',?)");
  const insertPost=db.prepare("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,'','posts',?,?)");
  const insertReview=db.prepare('INSERT INTO public_review_previews VALUES(?,?,?,?,?,?)');
  for(let index=0;index<302;index++) {
    const id='batch-applicant-'+String(index).padStart(3,'0');
    insertApplicant.run(id,id,id+'@example.test',Buffer.alloc(1),Buffer.alloc(1));
    for(const groupId of [gid,publicGroup]) insertPending.run(groupId,id,id,created);
  }
  for(const groupId of [gid,publicGroup]) for(let index=0;index<8;index++) {
    const id=randomUUID(),title='공개 후기 '+index;
    insertPost.run(id,groupId,owner.id,JSON.stringify({id,title}));
    insertReview.run(id,groupId,owner.id,title,'후기 내용','2026-01-0'+(index+1));
  }
  const ownerList=read('group_feed',{},owner);
  for(const groupId of [gid,publicGroup]) {
    const row=select(ownerList,groupId);
    const expectedApplications=db.prepare(`SELECT uid AS userId,nickname AS name,status,intro AS message,mode AS joinMode,created AS createdAt
      FROM people WHERE gid=? AND mode='APPROVAL' AND status IN ('PENDING','APPROVED','DECLINED')
      ORDER BY (status='PENDING') DESC,created DESC,uid LIMIT 300`).all(groupId)
      .map(a=>({...a,id:groupId+':'+a.userId,groupId}));
    const expectedReviews=db.prepare('SELECT title,excerpt,published_at AS publishedAt FROM public_review_previews WHERE gid=? ORDER BY published_at DESC LIMIT 6').all(groupId).map(row=>({...row}));
    assert.equal(row.applications.length,300);assert.deepEqual(row.applications,expectedApplications);
    assert.equal(row.publicReviews.length,6);assert.deepEqual(row.publicReviews,expectedReviews);
  }
  const listActivity=select(largeWorkspace.value.activities,aid),activityPreview=select(largeWorkspace.value.previews,eventReply);
  const scoped=read('workspace_feed',{p_group_id:gid,p_activity_id:aid},member);
  const {journey,...lightweight}=select(scoped.activities,aid);
  assert.deepEqual(listActivity,lightweight);
  assert.deepEqual(activityPreview,scoped.messages.at(-1));
  assert.deepEqual(activityPreview.replyPreview,{authorId:member.id,text:'약속의 원문',deleted:false});
  assert.deepEqual(activityPreview.reactions,{'👍':[member.id]});
  await command(member,'delete-message',{id:eventRoot,activityId:aid});
  assert.deepEqual(select(read('workspace_feed',{},member).previews,eventReply).replyPreview,{deleted:true});
  db.prepare("UPDATE entries SET payload=json_set(payload,'$.replyToMessageId',?) WHERE id=?").run(root,eventReply);
  assert.equal(select(read('workspace_feed',{},member).previews,eventReply).replyPreview,undefined);
  for(let index=0;index<102;index++){
    const id=randomUUID();insertMessage.run(id,gid,aid,owner.id,JSON.stringify({id,roomId:'activity:'+aid,body:'읽지 않은 대화',deleted:false,createdAt:created}));
  }
  assert.equal(select(read('workspace_feed',{},member).activities,aid).unread,100);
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
