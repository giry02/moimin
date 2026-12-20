import { listenLoopback } from './helpers/listen-loopback.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalApi } from '../server/local/server.mjs';

test('bookmarks persist across sessions, respect place permissions, and migrate legacy rows only once',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'moimin-bookmarks-'));
  const publicCatalogFile=join(directory,'catalog.json');
  const cafe={id:'cafe',name:'카페',kind:'CAFE',area:'부산',address:'부산 해운대구 1',lat:35.16,lng:129.18,locationVerified:true};
  writeFileSync(publicCatalogFile,JSON.stringify([cafe,{...cafe,id:'food',kind:'FOOD'},{...cafe,id:'private',personal:true}]));
  const origin='http://127.0.0.1:5217';
  const api=createLocalApi({directory,origin,publicCatalogFile});
  await listenLoopback(api.server);
  t.after(async()=>{await api.close();rmSync(directory,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+api.server.address().port;
  const call=(path,body,cookie,actor)=>fetch(base+'/api/'+path,{method:body?'POST':'GET',
    headers:{Origin:origin,'Content-Type':'application/json','X-Requested-With':'Spotlog',...(cookie&&{Cookie:cookie}),...(actor&&{'X-Moimin-Actor':actor})},
    ...(body&&{body:JSON.stringify(body)})});
  const password='MoiminQa-'+randomUUID();
  async function create(name) { return api.auth.provision({email:name+'@example.test',displayName:name,password}); }
  async function login(name) {const r=await call('account/email/sign-in',{email:name+'@example.test',password});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];}
  const owner=await create('book-owner');const outsider=await create('book-other');const legacy=await create('book-legacy');
  const first=await login('book-owner'),second=await login('book-owner'),other=await login('book-other'),old=await login('book-legacy');
  const path='places/bookmarks';
  async function ids(cookie,body) {const r=await call(path,body,cookie);assert.equal(r.status,200);return (await r.json()).placeIds;}
  assert.equal((await call(path)).status,401);
  assert.equal((await call(path,undefined,first,outsider.id)).status,401);
  assert.deepEqual(await ids(first),[]);
  assert.deepEqual(await ids(first,{action:'SAVE',placeId:'cafe'}),['cafe']);
  assert.deepEqual(await ids(second),['cafe']);
  assert.deepEqual(await ids(other),[]);
  assert.deepEqual(await ids(second,{action:'UNSAVE',placeId:'cafe'}),[]);
  assert.deepEqual(await ids(first),[]);
  assert.deepEqual(await ids(first,{action:'MIGRATE',placeIds:['cafe','food']}),[]);
  assert.deepEqual(await ids(old,{action:'MIGRATE',placeIds:['cafe','private','food','unavailable']}),['cafe','food']);
  assert.deepEqual(await ids(old,{action:'UNSAVE',placeId:'food'}),['cafe']);
  assert.deepEqual(await ids(old,{action:'MIGRATE',placeIds:['food']}),['cafe']);
  assert.equal((await call(path,{action:'SAVE',placeId:'private'},first)).status,404);
  api.db.prepare('INSERT INTO registered_business_places VALUES(?,?,?)').run('kakao-qa','2026-12-20',JSON.stringify({...cafe,id:'kakao-qa'}));
  api.db.prepare('INSERT INTO registered_business_users VALUES(?,?)').run(owner.id,'kakao-qa');
  assert.equal((await call(path,{action:'SAVE',placeId:'kakao-qa'},other)).status,404);
  assert.deepEqual(await ids(first,{action:'SAVE',placeId:'kakao-qa'}),['kakao-qa']);
  const preferences=await (await call('rag/preferences',undefined,first)).json();
  assert.deepEqual(preferences.savedPlaceIds,[]);
  assert.equal(api.db.prepare('SELECT count(*) AS n FROM place_bookmarks WHERE uid=?').get(legacy.id).n,1);
});
