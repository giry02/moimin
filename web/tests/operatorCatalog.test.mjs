import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalApi } from '../server/local/server.mjs';
import { listenLoopback } from './helpers/listen-loopback.mjs';

test('place controls update the app catalog and public reviews without rewriting source records',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'moimin-catalog-'));
  const password='CatalogTest90205';
  let api=createLocalApi({directory});
  t.after(async()=>{await api?.close();rmSync(directory,{recursive:true,force:true});});
  const operator=await api.auth.provision({email:'op@catalog.test',displayName:'운영자',password});
  const member=await api.auth.provision({email:'member@catalog.test',displayName:'모임장',password});
  const base=[{id:'place-a',name:'서울 작은 카페',kind:'CAFE',area:'서울 성동구',address:'서울 원래 주소',lat:37.5,lng:127.1,locationVerified:true},
    {id:'place-b',name:'또 다른 카페',kind:'CAFE',area:'서울 성동구',address:'서울 다른 주소',lat:37.6,lng:127.2,locationVerified:true}];
  api.db.prepare("INSERT INTO sample_catalog(section,payload) VALUES('places',?)").run(JSON.stringify(base));
  await api.close();
  api=createLocalApi({directory,operatorIds:[operator.id]});
  await listenLoopback(api.server);
  const origin='http://127.0.0.1:'+api.server.address().port;
  async function call(path,cookie,body,expected=200) {
    const response=await fetch(origin+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),
      ...(body===undefined?{}:{Origin:origin,'X-Requested-With':'Spotlog','Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal(response.status,expected,`${path}: ${await response.clone().text()}`);
    return response;
  }
  const json=(...args)=>call(...args).then(response=>response.json());
  const login=async email=>(await call('account/email/sign-in','',{email,password})).headers.get('set-cookie').split(';')[0];
  const moderator=await login(operator.email),owner=await login(member.email);
  await call('admin/places',owner,undefined,403);
  assert.equal((await json('admin/places?q='+encodeURIComponent('성동'),moderator)).items.length,2);
  const active={name:'정정된 카페',kind:'CAFE',area:'서울 성동구',address:'서울 새 주소',state:'ACTIVE',replacementId:null,revision:0,note:'운영자 검수'};
  await json('admin/places/place-a',moderator,active);
  const updated=(await json('catalog/places')).find(item=>item.id==='place-a');
  assert.equal(updated.name,'정정된 카페');
  assert.equal(updated.locationVerified,false);
  assert.equal(updated.address,'서울 새 주소');
  await call('admin/places/place-a',moderator,active,409);
  await json('admin/places/place-a',moderator,{...active,revision:1,state:'DUPLICATE',replacementId:'place-b'});
  assert.deepEqual((await json('catalog/places')).map(item=>item.id),['place-b']);
  assert.deepEqual((await json('catalog/place-controls')).hiddenIds,['place-a']);
  await call('places/bookmarks',owner,{action:'SAVE',placeId:'place-a'},404);
  await call('admin/places/place-b',moderator,{...active,state:'CLOSED'},409);
  await json('admin/places/place-a',moderator,{...active,revision:2});
  assert.deepEqual((await json('catalog/place-controls')).hiddenIds,[]);

  const groupId='catalog-review-group';
  const command=(action,data)=>json('rpc/moimin_group_command',owner,{p_group_id:groupId,p_action:action,p_data:data});
  await command('publish',{revision:0,name:'후기 운영 검수 모임',kind:'HOBBY',region:'서울',introduction:'검수',cover:'',publicActivities:[],
    discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'APPROVAL'}});
  const postId='public-catalog-review';
  await command('post',{id:postId,category:'REVIEW',title:'공개 후기 검수',body:'멤버가 남긴 원문을 그대로 보관합니다.',publicExcerpt:'공개용 후기 문구'});
  const group=()=>json('rpc/moimin_group_feed','',{p_group_id:groupId}).then(rows=>rows[0]);
  assert.equal((await group()).publicReviews.length,1);
  assert.equal((await json('admin/public-reviews',moderator)).items[0].id,postId);
  await json('admin/public-reviews/'+postId,moderator,{hidden:true,note:'노출 확인'});
  assert.deepEqual((await group()).publicReviews,[]);
  assert.equal((await json('rpc/moimin_workspace_feed',owner,{p_group_id:groupId})).posts[0].body,'멤버가 남긴 원문을 그대로 보관합니다.');
  await json('admin/public-reviews/'+postId,moderator,{hidden:false,note:'복원 확인'});
  assert.equal((await group()).publicReviews.length,1);
  assert.ok((await json('admin/audit?entityType=CATALOG',moderator)).items.some(event=>event.event==='RESTORE_PUBLIC_REVIEW'));
  assert.deepEqual(JSON.parse(api.db.prepare("SELECT payload FROM sample_catalog WHERE section='places'").get().payload),base);
});
