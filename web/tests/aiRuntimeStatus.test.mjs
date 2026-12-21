import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenLoopback } from './helpers/listen-loopback.mjs';
import { createLocalApi } from '../server/local/server.mjs';
import { parseAiRuntimeCapabilities } from '../src/aiRuntimeStatus.ts';

async function fixture(t, ai) {
  const directory=mkdtempSync(join(tmpdir(),'moimin-ai-status-'));
  const api=createLocalApi({directory,ai});
  await listenLoopback(api.server);
  t.after(async()=>{await api.close();rmSync(directory,{recursive:true,force:true});});
  return 'http://127.0.0.1:'+api.server.address().port;
}

test('an unconfigured AI account server discloses only capability flags and keeps record retrieval available',async t=>{
  const origin=await fixture(t,{modelUrl:''});
  const response=await fetch(origin+'/api/ai/status');
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data,{planningConfigured:false,chatConfigured:false,roomAnswerConfigured:false,venueAnswerConfigured:false,recordSearchAvailable:true});
  assert.deepEqual(parseAiRuntimeCapabilities(data),data);
  assert.equal((await fetch(origin+'/api/ai/status',{headers:{Origin:'https://untrusted.example'}})).status,403);
  assert.equal(parseAiRuntimeCapabilities({...data,planningConfigured:'true'}),null);
});

test('configured planning, private chat, and grounded record answers are reported independently without calling a provider',async t=>{
  let calls=0;
  const catalog=[{id:'qa-cafe',name:'검수 카페',kind:'CAFE',area:'서울',address:'서울 성동구 검수로 1',lat:37.54,lng:127.04}];
  const origin=await fixture(t,{modelUrl:'http://127.0.0.1:9988/v1/chat/completions',model:'qa-model',catalog,enableRoom:true,enableChat:false,fetchImpl:async()=>{calls++;throw Error('status must not reach model');}});
  const response=await fetch(origin+'/api/ai/status');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{planningConfigured:true,chatConfigured:false,roomAnswerConfigured:true,venueAnswerConfigured:true,recordSearchAvailable:true});
  assert.equal(calls,0);
  assert.equal(parseAiRuntimeCapabilities({recordSearchAvailable:true}),null);
});
