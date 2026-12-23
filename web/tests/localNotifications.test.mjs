import { listenLoopback } from './helpers/listen-loopback.mjs';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAuth } from '../server/local/auth.mjs';
import { createGroups } from '../server/local/groups.mjs';
import { createLocalNotifications } from '../server/local/notifications.mjs';
import { publicAndroidConfig } from '../server/local/fcmDelivery.mjs';

test('Android runtime configuration exposes only the matching public Firebase client',()=>{
  const config={project_info:{project_id:'moimin-test',project_number:'123456789'},client:[{client_info:{android_client_info:{package_name:'kr.moimin.android.account'},mobilesdk_app_id:'1:123456789:android:0123456789abcdef'},api_key:[{current_key:'AIza'+ 'a'.repeat(35)}]}],private_key:'must never be returned'};
  const result=publicAndroidConfig({project:'moimin-test'},config);
  assert.equal(result.projectId,'moimin-test');assert.equal(result.packageName,'kr.moimin.android.account');
  assert.equal(result.senderId,'123456789');assert.equal(result.appId,config.client[0].client_info.mobilesdk_app_id);
  assert(!JSON.stringify(result).includes('private_key'));
  assert.equal(publicAndroidConfig({project:'other-project'},config),null);
  assert.equal(publicAndroidConfig(null,config),null);
  assert.equal(publicAndroidConfig({project:'moimin-test'},{...config,client:[]}),null);
});
import { createLocalApi } from '../server/local/server.mjs';
import { createEmptyState } from '../src/together/model.ts';
import { selectConversationNotifications } from '../src/together/conversationNotifications.ts';
import { selectRoomResources } from '../src/together/roomResources.ts';
import { selectGroupHomeDashboard } from '../src/together/groupHomeDashboardModel.ts';
import { selectChatChromeContext } from '../src/together/chatChrome.ts';

const gid = 'after-work-reading';
const aid = 'december-reading';
const group = { revision: 0, name: '동네 책방', kind: 'HOBBY', region: '부산', introduction: '한 달에 한 번 만나 읽어요.', cover: '', publicActivities: [],
  discovery: { topics: ['BOOK'], district: '', style: 'NEIGHBORHOOD', recruitment: 'OPEN', welcome: '', joinGuide: '', joinMode: 'APPROVAL' } };
const room = 'group:' + gid;
const noticeRoom = 'activity:' + aid;
const alertId = (uid, type, channel, id) => 'group-notification:v1:' + JSON.stringify([uid,type,channel,id]);

async function setup(t, options = {}, notificationDatabase = db => db) {
  const root = realpathSync(tmpdir());
  const directory = mkdtempSync(join(root,'moimin-notify-'));
  const db = new DatabaseSync(join(directory,'data.sqlite'));
  db.exec('PRAGMA foreign_keys=ON');
  const auth = createAuth(db);
  const groups = createGroups(db,join(directory,'photos'));
  const errors = [];
  const notifications = createLocalNotifications(notificationDatabase(db), { onError: error => errors.push(error.message), ...options });
  t.after(() => {
    notifications.close();
    db.close();
    assert.equal(dirname(realpathSync(directory)), root);
    assert.match(basename(directory), /^moimin-notify-[a-zA-Z0-9]{6}$/);
    rmSync(directory,{recursive:true});
    assert.deepEqual(errors,[]);
  });
  const add = (displayName) => auth.provision({ email: displayName + '@example.test', password: 'sample-' + randomUUID(), displayName });
  const [owner, member, pending] = await Promise.all(['owner','member','pending'].map(add));
  const action = (actor, p_action, p_data = {}) => groups.command(actor, { p_group_id: gid, p_action, p_data });
  action(owner,'publish',group);
  action(member,'join',{ revision:1,joinMode:'APPROVAL' });
  action(pending,'join',{ revision:1,joinMode:'APPROVAL' });
  action(owner,'approve',{ userId:member.id });
  action(owner,'create-appointment',{ id:aid,title:'12월 책 모임',date:new Date(Date.now()+86400000).toISOString().slice(0,10),meetingPoint:'서면' });
  return { db, notifications, owner, member, pending, action };
}

test('local push validates providers, scopes devices, mutes per room and never sends private payloads', async t => {
  const { privateKey } = generateKeyPairSync('ec',{ namedCurve:'prime256v1' });
  const sent = [];
  let now = Date.now() + 60_000;
  let status = 201;
  const { db, notifications, owner, member, pending, action } = await setup(t, {
    vapidJwk: privateKey.export({ format:'jwk' }), subject: 'mailto:notify@example.test', now: () => now,
    fetcher: async (url, init) => {
      sent.push({ endpoint:url.href, method:init.method, redirect:init.redirect, body:init.body, headers:init.headers });
      return new Response(null,{status});
    },
  });
  assert.match(notifications.config().publicKey,/^[\w-]{87}$/);
  const register = (user, token, muted = []) => notifications.request('moimin_push_register',
    { p_endpoint:'https://fcm.googleapis.com/fcm/send/' + token, p_muted_rooms:muted },user.id);
  assert.throws(() => notifications.request('moimin_push_register',{ p_endpoint:'https://internal.example/wpush/1' }, member.id), { status:400 });
  assert.throws(() => notifications.request('moimin_push_register',{ p_endpoint:'https://fcm.googleapis.com@other.example/fcm/send/xyz' }, member.id), { status:400 });
  assert.throws(() => register(member,'bad-mute',['wrong:'+gid]), { status:400 });
  register(owner,'not-the-sender');
  register(pending,'pending-user');
  const memberDevice = register(member,'member-inbox',[room]);
  assert.equal(register(member,'member-inbox',[room]),memberDevice);
  const otherMemberDevice = register(member,'member-mobile',[room]);
  assert.throws(() => register(pending,'member-inbox'), { status:403 });
  assert.throws(() => notifications.request('moimin_push_sync_muted',{ p_subscription_id:memberDevice,p_room_ids:[] },pending.id), { status:404 });
  notifications.request('moimin_push_remove',{ p_subscription_id:memberDevice },pending.id);
  action(owner,'send',{ id:randomUUID(),body:'모임 전체 대화는 음소거'});
  await notifications.kick();
  assert.equal(sent.length,0);
  action(owner,'post',{ id:'notice-1',activityId:aid,title:'모이는 시간',body:'비공개 공지',category:'NOTICE'});
  action(owner,'send',{ id:randomUUID(),activityId:aid,body:'비공개 내용'});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM moimin_push_jobs').get().n,2,'a burst coalesces per device and exact room');
  await notifications.kick();
  assert.deepEqual(sent.map(row=>new URL(row.endpoint).pathname).sort(),['/fcm/send/member-inbox','/fcm/send/member-mobile']);
  for(const row of sent){
    assert.equal(row.method,'POST');
    assert.equal(row.redirect,'error');
    assert.equal(row.body,'');
    assert.match(row.headers.Authorization,/^vapid t=/);
    assert.ok(!JSON.stringify(row).includes('비공개'));
  }
  status=503;
  action(owner,'send',{ id:randomUUID(),activityId:aid,body:'retry' });
  await notifications.kick();
  assert.equal(db.prepare('SELECT max(attempts) n FROM moimin_push_jobs').get().n,1);
  const attempts=sent.length;
  await notifications.kick();
  assert.equal(sent.length,attempts);
  now+=20_000;
  status=410;
  await notifications.kick();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM moimin_push_devices WHERE uid=?').get(member.id).n,0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM moimin_push_jobs').get().n,0);
  register(member,'after-expiry');
  action(owner,'send',{ id:randomUUID(),activityId:aid,body:'삭제한 계정에는 보내지 않아요.' });
  notifications.revokeAccount(member.id);
  await notifications.kick();
  assert.equal(sent.length,attempts+2);

  const grant = register(member,'about-to-leave');
  action(owner,'send',{ id:randomUUID(),activityId:aid,body:'멤버 확인 뒤 보내요.' });
  action(member,'leave');
  const beforeLeave=sent.length;
  await notifications.kick();
  assert.equal(sent.length,beforeLeave);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM moimin_push_jobs WHERE device=?').get(grant).n,0);
});

test('alert reads survive a service restart, are owned by the recipient, and hide revoked rooms', async t => {
  const { db, notifications, owner, member, pending, action } = await setup(t);
  const msg=randomUUID();
  action(owner,'send',{ id:msg,activityId:aid,body:'약속방에서 확인해요.' });
  action(owner,'post',{ id:'notice-2',title:'새 공지',body:'모임 전체 공지예요.',category:'NOTICE' });
  const replySource=randomUUID(), reply=randomUUID(), mention=randomUUID();
  action(member,'send',{ id:replySource,activityId:aid,body:'일정 확인해 주세요.' });
  action(owner,'send',{ id:reply,activityId:aid,body:'네, 확인했어요.',replyTo:replySource });
  action(owner,'send',{ id:mention,activityId:aid,body:'@member 시간 변경',replyTo:replySource,mentions:[
    { groupId:gid,roomId:noticeRoom,userId:member.id,start:0,end:7,text:'@member' },
  ] });
  const revived=notifications.request('moimin_alert_feed',{},member.id);
  assert.deepEqual(revived.map(item=>item.type),['MENTION','REPLY','NOTICE']);
  assert.equal(revived[0].messageId,mention);
  assert.equal(revived[0].route,'activitychat-'+aid);
  assert.equal(revived[2].noticeId,'notice-2');
  assert.deepEqual(notifications.request('moimin_alert_feed',{},pending.id),[]);
  const meeting=alertId(member.id,'message',noticeRoom,msg);
  const notice=alertId(member.id,'notice',room,'notice-2');
  assert.throws(() => notifications.request('moimin_alert_mark_read',{ p_alert_ids:[meeting] },pending.id),{status:400});
  notifications.request('moimin_alert_mark_read',{ p_alert_ids:[alertId(member.id,'message',room,msg),alertId(member.id,'notice',noticeRoom,'notice-2')] },member.id);
  assert.deepEqual(notifications.request('moimin_alert_reads',{},member.id),[]);
  notifications.request('moimin_alert_mark_read',{ p_alert_ids:[meeting,notice] },member.id);
  const restarted=createLocalNotifications(db);
  t.after(()=>restarted.close());
  assert.deepEqual(restarted.request('moimin_alert_reads',{},member.id).sort(),[meeting,notice].sort());
  assert.deepEqual(restarted.request('moimin_alert_reads',{},owner.id),[]);
  assert.deepEqual(restarted.request('moimin_alert_reads',{},pending.id),[]);
  action(member,'leave');
  assert.deepEqual(restarted.request('moimin_alert_reads',{},member.id),[]);
  assert.deepEqual(restarted.request('moimin_alert_feed',{},member.id),[]);
});

test('a scoped server notice appears for a recipient and opens the exact room resource', () => {
  const state=createEmptyState('member','멤버');
  state.members.push({ id:'owner',name:'운영자' });
  state.groups.push({ id:gid,name:'동네 책방',ownerId:'owner',managerIds:[],memberIds:['owner','member'],sourceKind:'SERVER',kind:'HOBBY',region:'서울',introduction:'',createdAt:new Date().toISOString(),visibility:'PRIVATE' });
  state.posts.push({ id:'post-2',groupId:gid,authorId:'owner',title:'모임 안내',body:'정해진 시간에 만나요.',category:'NOTICE',createdAt:new Date(Date.now()-1000).toISOString(),likes:[],comments:[] });
  const [notice]=selectConversationNotifications(state,'member');
  assert.equal(notice.type,'NOTICE');
  assert.equal(notice.noticeId,'post-2');
  assert.equal(notice.roomId,room);
  assert.equal(selectRoomResources(state,'member',gid).notices[0].title,'모임 안내');
  assert.deepEqual(selectGroupHomeDashboard(state,'member',gid,[]).notice,{id:'post-2',title:'모임 안내'});
  assert.equal(selectChatChromeContext(state,'member',gid).notices[0].title,'모임 안내');
  assert.equal(selectGroupHomeDashboard(state,'outsider',gid,[]),null);
  assert.deepEqual(selectConversationNotifications(state,'owner'),[]);
});


test('local notification RPCs require matching sessions and signal only the reader’s other sessions', async t => {
  const root=realpathSync(tmpdir());
  const directory=mkdtempSync(join(root,'moimin-notify-'));
  const api=createLocalApi({ directory, notifications:{ vapidJwk:'',subject:'' } });
  await listenLoopback(api.server);
  const origin='http://127.0.0.1:'+api.server.address().port;
  t.after(async()=>{
    await api.close();
    assert.equal(dirname(realpathSync(directory)),root);
    assert.match(basename(directory),/^moimin-notify-[a-zA-Z0-9]{6}$/);
    rmSync(directory,{recursive:true});
  });
  const send=(path,data,cookie,actor)=>{
    const headers={ Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog' };
    if(cookie) headers.Cookie=cookie;
    if(actor) headers['X-Moimin-Actor']=actor;
    return fetch(origin+'/api/'+path,{ method:'POST',headers,body:JSON.stringify(data) });
  };
  async function login(user) {
    const response=await send('account/email/sign-in',{ email:user.email,password:user.password });
    assert.equal(response.status,200);
    return { ...user, cookie:response.headers.get('set-cookie').split(';')[0] };
  }
  async function user(name) {
    const password='sample-'+randomUUID();
    return { ...await api.auth.provision({ email:name+'@example.test', password, displayName:name }),password };
  }
  const [owner,member]=await Promise.all(['owner','member'].map(user));
  const sender=await login(owner), reader=await login(member), otherDevice=await login(member);
  assert.deepEqual(await (await fetch(origin+'/api/push/config')).json(),{publicKey:''});
  const disabled=await send('rpc/moimin_push_register',{ p_endpoint:'https://fcm.googleapis.com/fcm/send/fixture',p_muted_rooms:[] },reader.cookie,reader.id);
  assert.equal(disabled.status,503);
  const command=(actor,p_action,p_data)=>api.groups.command(actor,{ p_group_id:gid,p_action,p_data });
  command(owner,'publish',group);
  command(member,'join',{ revision:1,joinMode:'APPROVAL' });
  command(owner,'approve',{ userId:member.id });
  const message=randomUUID();
  command(owner,'send',{ id:message,body:'모임에서 만나기로 했어요.' });
  const notice='push-read-notice',device=randomUUID(),pointer=randomUUID(),installation=randomUUID();
  command(owner,'post',{id:notice,category:'NOTICE',title:'모임 공지',body:'확인해 주세요.'});
  api.db.prepare('INSERT INTO moimin_push_devices(id,uid,endpoint,public_key,muted,updated,provider,installation) VALUES(?,?,?,?,?,?,?,?)')
    .run(device,member.id,'fixture-push-endpoint','fixture-project','[]',Date.now(),'ANDROID',installation);
  api.db.prepare('INSERT INTO moimin_android_push_targets VALUES(?,?,?,?)').run(pointer,device,notice,Date.now()+60_000);
  const marker=alertId(member.id,'message',room,message);
  const mark={ p_alert_ids:[marker] };
  assert.equal((await send('rpc/moimin_alert_mark_read',mark)).status,401);
  assert.equal((await send('rpc/moimin_alert_mark_read',mark,sender.cookie,reader.id)).status,401);
  const streams=await Promise.all([otherDevice,sender].map(actor=>fetch(origin+'/api/events?actorId='+actor.id,{
    headers:{Cookie:actor.cookie},signal:AbortSignal.timeout(5000),
  })));
  for(const stream of streams) assert.equal(stream.status,200);
  const [sameAccount,otherAccount]=streams.map(stream=>stream.body.getReader());
  await Promise.all([sameAccount.read(),otherAccount.read()]);
  try {
    const marked=await send('rpc/moimin_alert_mark_read',mark,reader.cookie,reader.id);
    assert.equal(marked.status,200);
    assert.match(new TextDecoder().decode((await sameAccount.read()).value),/"kind":"alert-read"/);
    const listed=await send('rpc/moimin_alert_reads',{},otherDevice.cookie,reader.id);
    assert.deepEqual(await listed.json(),[marker]);
    const opened=await send('rpc/moimin_android_push_open',{p_installation_id:installation,p_target:pointer},reader.cookie,reader.id);
    assert.equal(opened.status,200);
    assert.deepEqual(await opened.json(),{groupId:gid,activityId:'',entryId:notice,notice:true,title:'모임 공지',body:'확인해 주세요.'});
    assert.match(new TextDecoder().decode((await sameAccount.read()).value),/"kind":"alert-read"/);
    const denied=await Promise.race([otherAccount.read().then(()=>false),new Promise(resolve=>setTimeout(()=>resolve(true),30))]);
    assert.equal(denied,true);
    const afterPush=await send('rpc/moimin_alert_reads',{},otherDevice.cookie,reader.id);
    assert.deepEqual(new Set(await afterPush.json()),new Set([marker,alertId(member.id,'notice',room,notice)]));
  } finally {
    await Promise.all([sameAccount.cancel(),otherAccount.cancel()]);
  }
});


test('FCM sends per-install generic data, ACL checks the opaque exact-room target, and revokes registration', async t => {
  const { publicKey,privateKey } = generateKeyPairSync('rsa',{ modulusLength:2048 });
  const project='moimin-notification-fixture';
  const email='moimin-sender@moimin-notification-fixture.iam.gserviceaccount.com';
  const serviceAccount={ type:'service_account', project_id:project, client_email:email,
    private_key_id:'ab123456cd123456',
    private_key:privateKey.export({ format:'pem',type:'pkcs8' }),
    token_uri:'https://ignored.example/token',
  };
  const calls=[];
  const responses=[];
  const { db,notifications,owner,member,pending,action } = await setup(t,{
    now:()=>Date.now()+1000,
    fcm:{ serviceAccount,fetcher:async (url,request)=>{
      assert.equal(request.redirect,'error');
      if (url==='https://oauth2.googleapis.com/token') {
        const [header,claims,sig]=request.body.get('assertion').split('.');
        assert.equal(verify('RSA-SHA256',Buffer.from(header+'.'+claims),publicKey,Buffer.from(sig,'base64url')),true);
        assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{alg:'RS256',typ:'JWT',kid:serviceAccount.private_key_id});
        const jwt=JSON.parse(Buffer.from(claims,'base64url'));
        assert.equal(jwt.iss,email);
        assert.equal(jwt.aud,url);
        assert.equal(jwt.scope,'https://www.googleapis.com/auth/firebase.messaging');
        assert.equal(jwt.exp-jwt.iat,3600);
        calls.push('authorize');
        return Response.json({access_token:'fixture-fcm-credential',expires_in:3600});
      }
      assert.equal(url,'https://fcm.googleapis.com/v1/projects/'+project+'/messages:send');
      assert.equal(request.headers.Authorization,'Bearer fixture-fcm-credential');
      const body=JSON.parse(request.body);
      calls.push('send');
      responses.push(body.message);
      if (responses.length>2) return Response.json({error:{details:[
        {'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'},
      ]}},{status:404});
      return Response.json({name:'projects/fixture/messages/1'});
    }},
  });
  const install=randomUUID();
  const registration=(token,id=install,p=project)=>({p_installation_id:id,p_project:p,p_token:token});
  const token='fcm-fake:android-notification-token';
  assert.throws(()=>notifications.request('moimin_android_push_register',registration(token,install,'other-project'),member.id),{status:400});
  assert.throws(()=>notifications.request('moimin_android_push_register',registration('https://untrusted.example/token'),member.id),{status:400});
  assert.deepEqual(notifications.request('moimin_android_push_status',registration(token),member.id),{available:true,enabled:false});
  assert.deepEqual(notifications.request('moimin_android_push_register',registration(token),member.id),{ok:true});
  assert.deepEqual(notifications.request('moimin_android_push_status',registration(token),member.id),{available:true,enabled:true});
  assert.throws(()=>notifications.request('moimin_android_push_register',registration(token,randomUUID()),pending.id),{status:403});
  const first=randomUUID();
  action(owner,'send',{id:first,activityId:aid,body:'실제 비공개 대화 내용'});
  await notifications.kick();
  assert.deepEqual(calls,['authorize','send']);
  const popup=responses[0];
  assert.equal(popup.token,token);
  assert.equal(popup.notification,undefined);
  assert.deepEqual(Object.keys(popup.data).sort(),['target','type']);
  assert.equal(popup.data.type,'MOIMIN_INBOX');
  assert.notEqual(popup.data.target,first);
  assert.ok(!JSON.stringify(popup).includes('실제 비공개 대화'));
  const open={p_installation_id:install,p_target:popup.data.target};
  assert.deepEqual(notifications.request('moimin_android_push_open',open,member.id),{
    groupId:gid,activityId:aid,entryId:first,notice:false,
  });
  assert.deepEqual(notifications.request('moimin_alert_reads',{},member.id),[]);
  assert.throws(()=>notifications.request('moimin_android_push_open',open,owner.id),{status:404});
  assert.throws(()=>notifications.request('moimin_android_push_open',{...open,p_installation_id:randomUUID()},member.id),{status:404});
  const notice={id:'private-fcm-notice',activityId:aid,title:'독서실',body:'비공개 공지예요.',category:'NOTICE'};
  action(owner,'post',notice);
  await notifications.kick();
  assert.deepEqual(calls,['authorize','send','send']);
  assert.deepEqual(notifications.request('moimin_android_push_open',{...open,p_target:responses[1].data.target},member.id),{
    groupId:gid,activityId:aid,entryId:notice.id,notice:true,title:notice.title,body:notice.body,alertRead:true,
  });
  assert.deepEqual(notifications.request('moimin_alert_reads',{},member.id),[alertId(member.id,'notice',noticeRoom,notice.id)]);
  const discarded=randomUUID();
  action(owner,'send',{id:discarded,activityId:aid,body:'휴지통 이동 후에는 전달 금지'});
  db.prepare("UPDATE clubs SET profile=json_set(profile,'$.temporaryRoom.disposition','TRASH') WHERE id=?").run(gid);
  assert.throws(()=>notifications.request('moimin_android_push_open',open,member.id),{status:404});
  assert.deepEqual(notifications.request('moimin_alert_feed',{},member.id),[]);
  await notifications.kick();
  assert.equal(responses.length,2);
  db.prepare("UPDATE clubs SET profile=json_remove(profile,'$.temporaryRoom') WHERE id=?").run(gid);
  action(owner,'send',{id:randomUUID(),body:'만료된 등록'});
  await notifications.kick();
  assert.equal(db.prepare("SELECT count(*) n FROM moimin_push_devices WHERE provider='ANDROID'").get().n,0);
  assert.throws(()=>notifications.request('moimin_android_push_open',open,member.id),{status:404});
  notifications.request('moimin_android_push_register',registration(token),member.id);
  notifications.request('moimin_android_push_register',registration(token+'-rotated'),member.id);
  assert.equal(db.prepare("SELECT count(*) n FROM moimin_push_devices WHERE provider='ANDROID'").get().n,1);
  notifications.request('moimin_android_push_remove',{p_installation_id:install},member.id);
  assert.equal(db.prepare("SELECT count(*) n FROM moimin_push_devices WHERE provider='ANDROID'").get().n,0);
});

test('cloud FCM recovers an unavailable target row and a failed target read without stranding the job lease', async t => {
  const { privateKey } = generateKeyPairSync('rsa',{ modulusLength:2048 });
  const project='moimin-notification-fixture';
  const errors=[], sends=[];
  let now=Date.now()+1000;
  let targetReads=0;
  const { db,notifications,owner,member,action }=await setup(t,{
    cloud:true,now:()=>now,onError:error=>errors.push(error.code),
    fcm:{ serviceAccount:{ type:'service_account',project_id:project,
      client_email:'moimin-sender@moimin-notification-fixture.iam.gserviceaccount.com',private_key_id:'ab123456cd123456',
      private_key:privateKey.export({format:'pem',type:'pkcs8'}) },
    fetcher:async (url,request)=>{
      if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fixture-fcm-credential',expires_in:3600});
      sends.push(JSON.parse(request.body).message);
      return Response.json({name:'projects/fixture/messages/1'});
    } },
  }, database=>({
    exec:sql=>database.exec(sql),
    prepare(sql) {
      const stmt=database.prepare(sql);
      if(sql.startsWith('INSERT INTO moimin_android_push_targets')) {
        // A remote upsert can commit even if its RETURNING row is unavailable.
        return { run:(...args)=>stmt.run(...args), get:(...args)=>{stmt.get(...args); return undefined;} };
      }
      if(sql.startsWith('SELECT id FROM moimin_android_push_targets WHERE device=? AND entry=?')) {
        return { get:(...args)=>{
          targetReads++;
          if(targetReads===1)return undefined;
          if(targetReads===2)throw new Error('Fixture target read failure');
          return stmt.get(...args);
        } };
      }
      return stmt;
    },
  }));
  const installation=randomUUID();
  notifications.request('moimin_android_push_register',{p_installation_id:installation,p_project:project,
    p_token:'fcm-fake:android-notification-token'},member.id);
  const entry=randomUUID();
  now=Date.now()+1000;
  action(owner,'send',{id:entry,activityId:aid,body:'재시도 검수'});

  await notifications.kick();
  const pointer=db.prepare('SELECT id FROM moimin_android_push_targets WHERE entry=?').get(entry).id;
  assert.deepEqual({...db.prepare('SELECT attempts,ready FROM moimin_push_jobs').get()},{attempts:1,ready:now+15_000});
  assert.equal(sends.length,0);
  await notifications.kick();
  assert.equal(targetReads,1,'a retry must wait for its backoff');

  now+=15_000;
  await notifications.kick();
  assert.deepEqual({...db.prepare('SELECT attempts,ready FROM moimin_push_jobs').get()},{attempts:2,ready:now+30_000});
  assert.deepEqual(errors,['PUSH_TARGET']);
  assert.equal(sends.length,0);

  now+=30_000;
  await notifications.kick();
  assert.equal(sends.length,1);
  assert.equal(sends[0].data.target,pointer,'the existing delivery pointer must survive retries');
  assert.equal(db.prepare('SELECT count(*) n FROM moimin_push_jobs').get().n,0);
  assert.deepEqual(notifications.request('moimin_android_push_open',{p_installation_id:installation,p_target:pointer},member.id),{
    groupId:gid,activityId:aid,entryId:entry,notice:false,
  });
});

test('cloud FCM open retries one unexpected target read, retaining installation, expiry and authorization checks',async t=>{
  let now=Date.now(),reads=0,failures=0,authFailure=false,advanceClock=false;
  const errors=[];
  const {db,notifications,owner,member,action}=await setup(t,{cloud:true,now:()=>now,onError:error=>errors.push({code:error.code,message:error.message})},database=>({
    exec:sql=>database.exec(sql),
    prepare(sql){
      const statement=database.prepare(sql);
      if(!sql.includes('FROM moimin_android_push_targets t JOIN moimin_push_devices')) return statement;
      return {get(...args){
        reads++;
        if(authFailure) throw Object.assign(new Error('Fixture authorization error'),{status:403});
        if(failures>0){failures--;if(advanceClock)now+=2;throw new Error('Private database fault detail');}
        return statement.get(...args);
      }};
    },
  }));
  const entry=randomUUID(),device=randomUUID(),pointer=randomUUID(),installation=randomUUID();
  action(owner,'send',{id:entry,activityId:aid,body:'푸시 비공개 원문'});
  db.prepare('INSERT INTO moimin_push_devices(id,uid,endpoint,public_key,muted,updated,provider,installation) VALUES(?,?,?,?,?,?,?,?)')
    .run(device,member.id,'fixture-private-device','fixture-project','[]',now,'ANDROID',installation);
  db.prepare('INSERT INTO moimin_android_push_targets VALUES(?,?,?,?)').run(pointer,device,entry,now+60_000);
  const open={p_installation_id:installation,p_target:pointer};
  failures=1;
  assert.deepEqual(notifications.request('moimin_android_push_open',open,member.id),{groupId:gid,activityId:aid,entryId:entry,notice:false});
  assert.equal(reads,2);
  assert.deepEqual(errors,[{code:'PUSH_OPEN_READ',message:'Moimin notification open lookup failed.'}]);
  for(const [input,actor] of [[{...open,p_target:randomUUID()},member.id],[{...open,p_installation_id:randomUUID()},member.id],[open,owner.id]]){
    const before=reads;
    assert.throws(()=>notifications.request('moimin_android_push_open',input,actor),{status:404});
    assert.equal(reads,before+1,'normal missing/unauthorized target has no retry');
  }
  const before=reads;
  assert.throws(()=>notifications.request('moimin_android_push_open',open,''),{status:401});
  assert.throws(()=>notifications.request('moimin_android_push_open',{...open,p_target:'invalid'},member.id),{status:400});
  assert.equal(reads,before);
  authFailure=true;
  assert.throws(()=>notifications.request('moimin_android_push_open',open,member.id),{status:403});
  assert.equal(reads,before+1);
  authFailure=false;failures=2;
  assert.throws(()=>notifications.request('moimin_android_push_open',open,member.id),{code:'PUSH_OPEN_READ',message:'Moimin notification open lookup failed.'});
  assert.equal(reads,before+3,'repeated failures make at most two reads');
  assert.equal(errors.length,2);
  db.prepare('UPDATE moimin_android_push_targets SET expires=? WHERE id=?').run(now+1,pointer);
  advanceClock=true;failures=1;
  assert.throws(()=>notifications.request('moimin_android_push_open',open,member.id),{status:404});
  assert.equal(reads,before+5,'expiry is checked again at the retry clock');
  assert.equal(errors.length,3);
  assert.ok(errors.every(row=>row.code==='PUSH_OPEN_READ'&&!row.message.includes('Private database fault detail')));
});

test('Android push open marks only feed-eligible notice, mention and same-room reply, atomically and without blocking navigation',async t=>{
  let failTrim=false;
  const errors=[];
  const {db,notifications,owner,member,pending,action}=await setup(t,{onError:error=>errors.push({code:error.code,message:error.message})},database=>({
    exec:sql=>database.exec(sql),
    prepare(sql){
      const statement=database.prepare(sql);
      if(!sql.startsWith('DELETE FROM moimin_alert_reads WHERE uid=? AND entry IN(')) return statement;
      return {run(...args){if(failTrim)throw new Error('private read-write failure');return statement.run(...args);}};
    },
  }));
  const normal=randomUUID(),mention=randomUUID(),original=randomUUID(),reply=randomUUID(),crossOriginal=randomUUID(),crossReply=randomUUID(),blocked=randomUUID(),old=randomUUID(),notice='read-notice';
  const tag='@member';
  const tagged=(id,activityId)=>({id,body:tag+' 확인',...(activityId?{activityId}:{}),mentions:[{groupId:gid,roomId:activityId?noticeRoom:room,userId:member.id,text:tag,start:0,end:tag.length}]});
  await action(owner,'send',{id:normal,body:'일반 모임 대화'});
  await action(owner,'send',tagged(mention));
  await action(member,'send',{id:original,activityId:aid,body:'약속 원문'});
  await action(owner,'send',{id:reply,activityId:aid,body:'약속 답장',replyTo:original});
  await action(owner,'post',{id:notice,category:'NOTICE',title:'공지',body:'준비물 확인',activityId:aid});
  await action(member,'send',{id:crossOriginal,body:'모임 원문'});
  await action(owner,'send',{id:crossReply,activityId:aid,body:'다른 방의 일반 대화'});
  db.prepare("UPDATE entries SET payload=json_set(payload,'$.replyToMessageId',?) WHERE id=?").run(crossOriginal,crossReply);
  await action(owner,'approve',{userId:pending.id});
  await action(pending,'send',tagged(blocked));
  await action(owner,'block',{userId:pending.id});
  await action(owner,'send',tagged(old));
  db.prepare("UPDATE entries SET payload=json_set(payload,'$.createdAt',?) WHERE id=?").run(new Date(Date.now()-91*86400000).toISOString(),old);
  const device=randomUUID(),installation=randomUUID(),pointers=new Map();
  db.prepare('INSERT INTO moimin_push_devices(id,uid,endpoint,public_key,muted,updated,provider,installation) VALUES(?,?,?,?,?,?,?,?)')
    .run(device,member.id,'fixture-private-device','fixture-project','[]',Date.now(),'ANDROID',installation);
  for(const id of [normal,mention,reply,notice,crossReply,blocked,old]){
    const pointer=randomUUID();pointers.set(id,pointer);
    db.prepare('INSERT INTO moimin_android_push_targets VALUES(?,?,?,?)').run(pointer,device,id,Date.now()+60_000);
  }
  const open=(id,actor=member.id,install=installation)=>notifications.request('moimin_android_push_open',{p_installation_id:install,p_target:pointers.get(id)},actor);
  const reads=()=>notifications.request('moimin_alert_reads',{},member.id);
  assert.throws(()=>open(mention,owner.id),{status:404});assert.throws(()=>open(mention,member.id,randomUUID()),{status:404});
  const present=new Set(notifications.request('moimin_alert_feed',{},member.id).map(item=>item.messageId||item.noticeId));
  assert.ok([mention,reply,notice].every(id=>present.has(id)));assert.ok([normal,crossReply,blocked,old].every(id=>!present.has(id)));
  assert.deepEqual(reads(),[]);
  for(const id of [normal,crossReply,blocked,old]){assert.equal(open(id).entryId,id);assert.equal(open(id).alertRead,undefined);}
  assert.deepEqual(reads(),[]);
  failTrim=true;
  assert.deepEqual(open(mention),{groupId:gid,activityId:'',entryId:mention,notice:false});
  assert.deepEqual(reads(),[],'mark and trim commit atomically');
  assert.deepEqual(errors,[{code:'PUSH_OPEN_MARK',message:'Moimin notification open read marking failed.'}]);
  failTrim=false;
  assert.equal(open(mention).alertRead,true);assert.equal(open(mention).alertRead,true);
  assert.equal(open(reply).alertRead,true);assert.equal(open(notice).alertRead,true);
  assert.deepEqual(new Set(reads()),new Set([alertId(member.id,'message',room,mention),alertId(member.id,'message',noticeRoom,reply),alertId(member.id,'notice',noticeRoom,notice)]));
  assert.equal(db.prepare('SELECT count(*) n FROM moimin_alert_reads WHERE uid=?').get(member.id).n,3);
});

test('cloud push open preserves a successful destination if publishing its read event temporarily fails',async t=>{
  const root=realpathSync(tmpdir()),directory=mkdtempSync(join(root,'moimin-notify-'));
  const db=new DatabaseSync(join(directory,'data.sqlite'));
  const prepare=db.prepare.bind(db);let failEvent=false;
  db.prepare=sql=>{
    const statement=prepare(sql);
    if(!sql.startsWith('INSERT INTO cloud_change_journal(')) return statement;
    const run=statement.run.bind(statement);
    statement.run=(...args)=>{if(failEvent)throw new Error('private event fault');return run(...args);};
    return statement;
  };
  const errors=[],assets=new Map();
  const api=createLocalApi({cloud:true,db,directory,mediaStorage:{async put(id,bytes){assets.set(id,Buffer.from(bytes));},async read(id){return assets.get(id)??null;},async remove(id){assets.delete(id);}},onError:error=>errors.push({code:error.code,message:error.message})});
  await listenLoopback(api.server);
  t.after(async()=>{await api.close();assert.equal(dirname(realpathSync(directory)),root);rmSync(directory,{recursive:true});});
  const origin='http://127.0.0.1:'+api.server.address().port,password='sample-'+randomUUID();
  async function provision(name){return api.auth.provision({email:name+'@example.test',password,displayName:name});}
  const [owner,member]=await Promise.all(['event-owner','event-member'].map(provision));
  const action=(actor,p_action,p_data)=>api.groups.command(actor,{p_group_id:gid,p_action,p_data});
  await action(owner,'publish',group);await action(member,'join',{revision:1,joinMode:'APPROVAL'});await action(owner,'approve',{userId:member.id});
  const notice='event-read-notice',device=randomUUID(),installation=randomUUID(),pointer=randomUUID();
  await action(owner,'post',{id:notice,category:'NOTICE',title:'공지',body:'읽어 주세요.'});
  db.prepare('INSERT INTO moimin_push_devices(id,uid,endpoint,public_key,muted,updated,provider,installation) VALUES(?,?,?,?,?,?,?,?)').run(device,member.id,'fixture-event-device','fixture-project','[]',Date.now(),'ANDROID',installation);
  db.prepare('INSERT INTO moimin_android_push_targets VALUES(?,?,?,?)').run(pointer,device,notice,Date.now()+60_000);
  const basic={Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog'};
  const login=await fetch(origin+'/api/account/email/sign-in',{method:'POST',headers:basic,body:JSON.stringify({email:'event-member@example.test',password})});
  assert.equal(login.status,200);
  const headers={...basic,Cookie:login.headers.get('set-cookie').split(';')[0]};
  const open=()=>fetch(origin+'/api/rpc/moimin_android_push_open',{method:'POST',headers,body:JSON.stringify({p_installation_id:installation,p_target:pointer})});
  failEvent=true;
  const first=await open();assert.equal(first.status,200);assert.deepEqual(await first.json(),{groupId:gid,activityId:'',entryId:notice,notice:true,title:'공지',body:'읽어 주세요.'});
  assert.ok(db.prepare('SELECT 1 FROM moimin_alert_reads WHERE uid=? AND entry=?').get(member.id,notice));
  assert.deepEqual(errors,[{code:'PUSH_OPEN_EVENT',message:'Moimin notification open read event failed.'}]);
  failEvent=false;
  const second=await open();assert.equal(second.status,200);await second.json();
  const event=db.prepare("SELECT recipient FROM cloud_change_journal WHERE json_extract(payload,'$.kind')='alert-read' ORDER BY seq DESC LIMIT 1").get();
  assert.equal(event.recipient,member.id);
  assert.equal(db.prepare('SELECT count(*) n FROM moimin_alert_reads WHERE uid=? AND entry=?').get(member.id,notice).n,1);
});
