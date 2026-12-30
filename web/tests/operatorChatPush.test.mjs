import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'libsql';
import test from 'node:test';
import { compatibleLibsqlDatabase } from '../server/cloud/database.mjs';
import { createAuth } from '../server/local/auth.mjs';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

const publicId = 'operator-push-public';
const privateId = 'operator-push-private';
const project = 'moimin-operator-push-test';
const flaggedText = '야한 이야기 하자.';
const publish = {
  revision:0,name:'운영 알림 검수 모임',kind:'HOBBY',region:'서울',introduction:'자동 감지 알림 검수',publicActivities:[],
  discovery:{ topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'PAUSED',welcome:'',joinGuide:'',joinMode:'APPROVAL' },
};

test('moderation pushes require opt-in, current role and a live Android session and carry only the exact report id', async t => {
  const directory=mkdtempSync(join(tmpdir(),'moimin-operator-push-'));
  const db=compatibleLibsqlDatabase(new Database(':memory:'),{remote:true});
  const auth=createAuth(db);
  const password='fixture-'+randomUUID();
  const accounts={};
  for (const name of ['owner','moderator','support','author']) {
    const email=`${name}@example.test`;
    accounts[name]={ ...await auth.provision({email,password,displayName:name}),email };
  }

  let clock=Date.now()+5000;
  const deferred=[], packets=[], errors=[];
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const api=createLocalApi({directory,db,cloud:true,operatorIds:accounts.owner.id,
    defer:task=>deferred.push(task),onError:error=>errors.push(error),
    mediaStorage:{async put(){},async read(){return null;},async remove(){}},
    notifications:{now:()=>clock,fcm:{serviceAccount:{type:'service_account',project_id:project,
      client_email:`qa@${project}.iam.gserviceaccount.com`,private_key_id:'abc123def456',private_key:privateKey.export({format:'pem',type:'pkcs8'})},
      fetcher:async (url,init)=>{
        if(url==='https://oauth2.googleapis.com/token') return Response.json({access_token:'fixture-operator-fcm-token',expires_in:3600});
        assert.equal(url,`https://fcm.googleapis.com/v1/projects/${project}/messages:send`);
        packets.push(JSON.parse(init.body).message);
        return Response.json({name:'projects/fixture/messages/one'});
      },
    }},
  });
  await listenLoopback(api.server);
  async function drain() { while(deferred.length) await Promise.all(deferred.splice(0)); }
  t.after(async()=>{await drain();await api.close();rmSync(directory,{recursive:true,force:true});});
  db.prepare('INSERT INTO operator_roles VALUES(?,?,?)').run(accounts.moderator.id,'MODERATOR',new Date().toISOString());
  db.prepare('INSERT INTO operator_roles VALUES(?,?,?)').run(accounts.support.id,'SUPPORT',new Date().toISOString());
  const origin='http://127.0.0.1:'+api.server.address().port;
  const request=(path,data,account)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json','X-Moimin-Client':'android',
    ...(account?.token ? {Authorization:'Bearer '+account.token,'X-Moimin-Actor':account.id} : {}),},body:JSON.stringify(data)});
  async function login(account) {
    const response=await request('/api/account/email/sign-in',{email:account.email,password});
    assert.equal(response.status,200);
    return { ...account,token:(await response.json()).token };
  }
  const owner=await login(accounts.owner), moderator=await login(accounts.moderator);
  const support=await login(accounts.support), author=await login(accounts.author);
  const device=(name,install=randomUUID())=>({p_project:project,p_installation_id:install,p_token:`fcm-token-fixture:${name}`});
  const ownerDevice=device('operator-owner');
  const silentDevice=device('operator-other-device');
  const moderatorDevice=device('operator-moderator');
  const register=(account,deviceConfig,enabled)=>request('/api/rpc/moimin_android_push_register',{
    ...deviceConfig,...(enabled===undefined?{}:{p_operator_alerts:enabled}),
  },account);
  const status=(account,deviceConfig)=>request('/api/rpc/moimin_android_push_status',deviceConfig,account).then(response=>response.json());
  assert.deepEqual(await status(owner,ownerDevice),{available:true,enabled:false,operatorAlertsAvailable:true,operatorAlertsEnabled:false});
  assert.deepEqual(await status(support,device('support-client')),{available:true,enabled:false});
  for (const account of [author,support]) {
    const unauthorized=await register(account,device('unauthorized-'+account.displayName),true);
    assert.equal(unauthorized.status,403);
    assert.deepEqual(await unauthorized.json(),{code:'OPERATOR_PUSH_FORBIDDEN'});
  }
  assert.deepEqual(await (await register(owner,ownerDevice,true)).json(),{ok:true,operatorAlertsEnabled:true});
  assert.deepEqual(await (await register(owner,ownerDevice)).json(),{ok:true},'older builds retain the opt-in on the same installation');
  assert.deepEqual(await (await register(owner,silentDevice)).json(),{ok:true});
  assert.deepEqual(await (await register(moderator,moderatorDevice,true)).json(),{ok:true,operatorAlertsEnabled:true});
  assert.deepEqual(await status(owner,ownerDevice),{available:true,enabled:true,operatorAlertsAvailable:true,operatorAlertsEnabled:true});

  await api.groups.command(author,{ p_group_id:publicId,p_action:'publish',p_data:publish });
  await api.groups.command(author,{ p_group_id:privateId,p_action:'create-group',p_data:{...publish,kind:'FRIENDS'} });
  async function send(body,groupId=publicId,id=randomUUID()) {
    const response=await request('/api/rpc/moimin_group_command',{p_group_id:groupId,p_action:'send',p_data:{id,body}},author);
    assert.equal(response.status,200);
    await drain();
    return id;
  }
  await send('오늘 모임은 세 시입니다.');
  await send(flaggedText,privateId);
  assert.deepEqual(packets,[]);
  const entry=await send(flaggedText);
  const report=db.prepare("SELECT id FROM reports WHERE gid=? AND kind='MESSAGE' AND target=?").get(publicId,entry).id;
  assert.deepEqual(packets.map(packet=>packet.token).sort(),[ownerDevice.p_token,moderatorDevice.p_token].sort());
  for (const packet of packets) {
    assert.deepEqual(packet.data,{type:'MOIMIN_OPERATOR_CHAT',target:report});
    assert.equal(packet.notification,undefined);
    assert.equal(packet.android.collapse_key,undefined,'waiting alerts must not replace a different report');
    assert.ok(!JSON.stringify(packet).includes(flaggedText));
  }
  await send(flaggedText,publicId,entry);
  assert.equal(packets.length,2,'an idempotent resend must not generate a second alert');

  db.prepare('DELETE FROM operator_roles WHERE user_id=?').run(moderator.id);
  assert.deepEqual(await status(moderator,moderatorDevice),{available:true,enabled:true});
  const movedDevice={...ownerDevice,p_installation_id:randomUUID()};
  assert.deepEqual(await (await register(owner,movedDevice)).json(),{ok:true});
  assert.equal((await status(owner,movedDevice)).operatorAlertsEnabled,false,'a moved token must not carry an old opt-in');
  await send(flaggedText);
  assert.equal(packets.length,2);

  assert.deepEqual(await (await register(owner,movedDevice,true)).json(),{ok:true,operatorAlertsEnabled:true});
  assert.deepEqual(await (await register(owner,movedDevice,false)).json(),{ok:true,operatorAlertsEnabled:false});
  await send(flaggedText);
  assert.equal(packets.length,2,'opting out leaves inbox pushes but prevents moderation delivery');
  await register(owner,movedDevice,true);
  assert.equal((await request('/api/account/sign-out',{},owner)).status,200);
  assert.equal((await status(owner,movedDevice)).code,'ACCOUNT_CHANGED');
  clock+=1000;
  await send(flaggedText);
  assert.equal(packets.length,2,'a revoked native session cannot receive moderation pushes');
  assert.equal(db.prepare('SELECT count(*) n FROM moimin_operator_push_devices').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM moimin_operator_push_jobs').get().n,0);
  assert.deepEqual(errors,[]);
});
