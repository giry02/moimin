import { listenLoopback } from './helpers/listen-loopback.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createLocalApi } from '../server/local/server.mjs';
import { createCloudRuntimeState } from '../server/cloud/runtime-state.mjs';

test('cloud rate window, event cursor and maintenance lease are durable across connections', t => {
  const directory=mkdtempSync(join(tmpdir(),'moimin-cloud-state-'));
  const file=join(directory,'state.sqlite');
  const db1=new DatabaseSync(file),db2=new DatabaseSync(file);
  t.after(()=>{db1.close();db2.close();rmSync(directory,{recursive:true,force:true});});
  let time=100_000;
  const one=createCloudRuntimeState(db1,()=>time),two=createCloudRuntimeState(db2,()=>time);
  one.consume('user:private-identifier',2);
  two.consume('user:private-identifier',2);
  assert.throws(()=>one.consume('user:private-identifier',2),{status:429});
  assert.doesNotMatch(db1.prepare('SELECT id FROM cloud_request_windows').get().id,/private-identifier/);
  const cursor=one.cursor();
  two.record({kind:'alert-read'},'u1');
  assert.deepEqual(one.read(cursor),{cursor:cursor+1,missed:false,events:[{recipient:'u1',change:{kind:'alert-read'}}]});
  assert.deepEqual(one.read(cursor+100),{cursor:cursor+1,missed:true,events:[]});
  assert.equal(one.acquireMaintenance(),true);
  assert.equal(two.acquireMaintenance(),false);
  time+=60_000;
  two.consume('user:private-identifier',2);
  assert.equal(two.acquireMaintenance(),true);
  // Bounded catch-up never exposes old private payloads when a stream falls behind.
  for(let i=0;i<65;i++)two.record({kind:'send',groupId:'room'});
  const behind=one.read(cursor);
  assert.equal(behind.missed,true);
  assert.deepEqual(behind.events,[]);
  assert.equal(behind.cursor,two.cursor());
});

test('separate cloud API instances finish event pages, resume checkpoints, and revoke access', async t => {
  const directory=mkdtempSync(join(tmpdir(),'moimin-cloud-api-'));
  const file=join(directory,'moimin.sqlite');
  const assets=new Map();
  const storage={
    async put(id,bytes){assets.set(id,Buffer.from(bytes));},
    async read(id){return assets.get(id)??null;},
    async remove(id){assets.delete(id);},
  };
  const errors=[];
  const makeApi=()=>createLocalApi({
    cloud:true,db:new DatabaseSync(file),mediaStorage:storage,onError:error=>errors.push(error),
    notifications:{vapidJwk:'',subject:''},directory,
  });
  const apis=[makeApi(),makeApi()];
  await Promise.all(apis.map(api=>listenLoopback(api.server)));
  const urls=apis.map(api=>'http://127.0.0.1:'+api.server.address().port);
  t.after(async()=>{
    await Promise.all(apis.map(api=>api.close()));
    rmSync(directory,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  const password='test-'+randomUUID();
  async function call(server,path,body,session,expected=200) {
    const response=await fetch(urls[server]+'/api/'+path,{
      method:body===undefined?'GET':'POST',
      headers:{Origin:urls[server],'Content-Type':'application/json','X-Requested-With':'Spotlog',
        ...(session?{Cookie:session.cookie}:{})},
      body:body===undefined?undefined:JSON.stringify(body),
    });
    if(response.status!==expected) assert.fail(path+' '+response.status+' '+await response.text());
    return response;
  }
  async function user(name) {
    const account={email:name+'@example.test',displayName:name,password};
    await apis[0].auth.provision(account);
    const response=await call(0,'account/email/sign-in',{email:account.email,password});
    return {...await response.json(),cookie:response.headers.get('set-cookie').split(';')[0]};
  }
  const owner=await user('owner'),member=await user('member'),stranger=await user('stranger');
  const groupId='cloud-check';
  const command=(server,session,action,data)=>call(server,'rpc/moimin_group_command',
    {p_group_id:groupId,p_action:action,p_data:data},session);
  await command(0,owner,'publish',{revision:0,name:'클라우드 검수',kind:'HOBBY',region:'부산',
    introduction:'테스트 모임',cover:'',publicActivities:[],discovery:{topics:['BOOK'],district:'',
      style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  await command(1,member,'join',{revision:1,joinMode:'APPROVAL',nickname:'회원'});
  await command(0,owner,'approve',{userId:member.id});

  const eventPage=(headers,actorId=member.id)=>fetch(urls[1]+'/api/events?'+new URLSearchParams({actorId,groupId}),{
    headers,signal:AbortSignal.timeout(4000),
  });
  const checkpoint=page=>{
    const cursor=/^id: (\d+)\nevent: checkpoint\ndata: \{\}$/m.exec(page)?.[1];
    assert.ok(cursor);
    return cursor;
  };
  const initial=await eventPage({Cookie:member.cookie});
  assert.equal(initial.status,200);
  assert.match(initial.headers.get('content-type'),/^text\/event-stream/);
  const baseline=await initial.text();
  assert.match(baseline,/^retry: 12000/m);
  const cursor=checkpoint(baseline);
  await command(0,owner,'send',{id:randomUUID(),body:'비공개 대화'});
  const [received,unrelated]=await Promise.all([
    eventPage({Cookie:member.cookie,'Last-Event-ID':cursor}).then(response=>response.text()),
    eventPage({Cookie:stranger.cookie,'Last-Event-ID':cursor},stranger.id).then(response=>response.text()),
  ]);
  assert.match(received,/"kind":"send"/);
  assert.match(received,/"groupId":"cloud-check"/);
  assert.doesNotMatch(received,/비공개 대화/);
  assert.doesNotMatch(unrelated,/"kind":"send"|cloud-check|비공개 대화/);
  const next=checkpoint(received);
  assert.ok(Number(next)>Number(cursor));
  assert.equal(checkpoint(unrelated),next);
  const quiet=await eventPage({Cookie:member.cookie,'Last-Event-ID':next});
  const noChanges=await quiet.text();
  assert.equal(checkpoint(noChanges),next);
  assert.doesNotMatch(noChanges,/"kind"/u);
  const future=await eventPage({Cookie:member.cookie,'Last-Event-ID':String(Number(next)+1000)});
  const refreshed=await future.text();
  assert.match(refreshed,/"kind":"refresh"/);
  assert.equal(checkpoint(refreshed),next);
  const wrongActor=await eventPage({Cookie:member.cookie},stranger.id);
  assert.equal(wrongActor.status,403);

  const nativeSignIn=await fetch(urls[0]+'/api/account/email/sign-in',{
    method:'POST',headers:{'X-Moimin-Client':'android','Content-Type':'application/json'},
    body:JSON.stringify({email:'member@example.test',password}),
  });
  assert.equal(nativeSignIn.status,200);
  const {token}=await nativeSignIn.json();
  assert.equal(typeof token,'string');
  const legacy=await eventPage({'X-Moimin-Client':'android',Authorization:'Bearer '+token});
  assert.equal(legacy.status,200);
  assert.match(legacy.headers.get('content-type'),/^text\/event-stream/);
  assert.equal(await legacy.text(),'retry: 12000\n: connected\n\n');
  await call(0,'account/sign-out',{},member);
  const revoked=await eventPage({Cookie:member.cookie,'Last-Event-ID':next});
  assert.equal(revoked.status,401);
});
