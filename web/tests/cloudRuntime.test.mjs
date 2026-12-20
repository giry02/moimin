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

test('separate cloud API instances deliver permission-filtered events and session revocation', async t => {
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
  const abort=new AbortController();
  t.after(async()=>{
    abort.abort();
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

  async function stream(session) {
    const response=await fetch(urls[1]+'/api/events?'+new URLSearchParams({actorId:session.id,groupId}),{
      headers:{Cookie:session.cookie},signal:abort.signal,
    });
    assert.equal(response.status,200);
    return response.body.getReader();
  }
  async function until(reader,pattern) {
    let text='';
    while (!pattern.test(text)) {
      const {done,value}=await reader.read();
      assert.equal(done,false,'unexpected stream end');
      text+=Buffer.from(value).toString('utf8');
    }
    return text;
  }
  const ownReader=await stream(member),otherReader=await stream(stranger);
  const initial=await Promise.all([until(ownReader,/"kind":"connected"/),until(otherReader,/"kind":"connected"/)]);
  assert.equal(initial.length,2);
  await command(0,owner,'send',{id:randomUUID(),body:'비공개 대화'});
  const [received,unrelated]=await Promise.all([until(ownReader,/"kind":"send"/),until(otherReader,/: alive/)]);
  assert.match(received,/"groupId":"cloud-check"/);
  assert.doesNotMatch(received,/비공개 대화/);
  assert.doesNotMatch(unrelated,/"kind":"send"|cloud-check|비공개 대화/);
  await call(0,'account/sign-out',{},member);
  assert.match(await until(ownReader,/"kind":"signed-out"/),/"kind":"signed-out"/);
  await Promise.allSettled([ownReader.cancel(),otherReader.cancel()]);
});