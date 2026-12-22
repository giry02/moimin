import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createGroups } from '../server/local/groups.mjs';
import { createAuth } from '../server/local/auth.mjs';
import { createVercelMediaStorage } from '../server/cloud/media.mjs';

test('chat PDF files remain private and must have a valid PDF header',async()=>{
  const id=randomUUID(),pdf=Buffer.from('%PDF-1.4\n%%EOF');let stored;
  const storage=createVercelMediaStorage({token:'test-only-token',client:{
    async put(path,bytes,options){assert.equal(options.access,'private');assert.equal(options.contentType,'application/pdf');stored=Buffer.from(bytes);return {pathname:path};},
    async get(){return {statusCode:200,blob:{size:stored.length,contentType:'application/pdf'},stream:new Response(stored).body};},
  }});
  await assert.rejects(storage.put(id,Buffer.from('<html>'),'application/pdf'),/Invalid media object/);
  await storage.put(id,pdf,'application/pdf');assert.deepEqual(await storage.read(id),pdf);
});

const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const bytes=Buffer.from(photo.split(',')[1],'base64');
const gid='cloud-media-test';
const group={revision:0,name:'동네 책방',kind:'HOBBY',region:'부산',introduction:'책을 같이 읽어요.',cover:photo,publicActivities:[],
  discovery:{topics:['BOOK'],district:'',style:'NEIGHBORHOOD',recruitment:'OPEN',welcome:'',joinGuide:'',joinMode:'DIRECT'}};

test('private cloud media accepts short MP4 video tracks but rejects oversized or disguised objects',async()=>{
  const box=(type,body)=>{const header=Buffer.alloc(8);header.writeUInt32BE(8+body.length);header.write(type,4,'ascii');return Buffer.concat([header,body]);};
  const video=Buffer.concat([box('ftyp',Buffer.from('isom\0\0\0\0mp42')),
    box('moov',box('trak',box('mdia',box('hdlr',Buffer.from('\0\0\0\0\0\0\0\0vide'))))),box('mdat',Buffer.from('bytes'))]);
  const id=randomUUID();let stored=null;
  const client={async put(path,data,options){assert.equal(options.access,'private');assert.equal(options.contentType,'video/mp4');stored=Buffer.from(data);return {pathname:path};},
    async get(){return {statusCode:200,blob:{size:stored.length,contentType:'video/mp4'},stream:new Response(stored).body};},
    async del(){stored=null;}};
  const storage=createVercelMediaStorage({token:'test-only-token',client});
  await assert.rejects(storage.put(id,bytes,'video/mp4'),/Invalid media object/);
  await assert.rejects(storage.put(id,Buffer.alloc(4*1024*1024+1),'video/mp4'),/Invalid media object/);
  await storage.put(id,video,'video/mp4');assert.deepEqual(await storage.read(id),video);
  await storage.remove(id);assert.equal(stored,null);
});

test('cloud media operations use only immutable private object IDs and never disclose provider errors', async ()=>{
  const id=randomUUID();
  const calls=[];
  const client={
    async put(path,data,options) {
      calls.push({type:'put',path,access:options.access,overwrite:options.allowOverwrite,suffix:options.addRandomSuffix});
      assert.deepEqual(Buffer.from(data),bytes);
      return {pathname:path};
    },
    async get(path,options) {
      calls.push({type:'get',path,access:options.access});
      return {statusCode:200,stream:new Response(bytes).body,blob:{size:bytes.length,contentType:'image/png'}};
    },
    async del(path) { calls.push({type:'del',path}); },
    async list(options) {
      calls.push({type:'list',prefix:options.prefix});
      return {blobs:[{pathname:'objects/'+id,uploadedAt:new Date(0)}],hasMore:false};
    },
  };
  const storage=createVercelMediaStorage({token:'test-only-token',client});
  await storage.put(id,bytes,'image/png');
  assert.deepEqual(await storage.read(id),bytes);
  assert.deepEqual(await storage.list(),{cursor:undefined,objects:[{key:id,uploadedAt:0}]});
  await storage.remove(id);
  await storage.removeMany([id]);
  assert.deepEqual(calls,[
    {type:'put',path:'objects/'+id,access:'private',overwrite:false,suffix:false},
    {type:'get',path:'objects/'+id,access:'private'},
    {type:'list',prefix:'objects/'},
    {type:'del',path:'objects/'+id},
    {type:'del',path:['objects/'+id]},
  ]);
  await assert.rejects(storage.read('../private'),/Invalid media object ID/);
  client.get=async()=>{ throw new Error('provider error including credentials'); };
  await assert.rejects(storage.read(id),{status:503,message:'MEDIA_STORAGE_UNAVAILABLE'});
  client.get=async()=>null;
  assert.equal(await storage.read(id),null);
});

test('cloud group photos are authorized, metadata rolls back on failed uploads and durable garbage is reclaimed', async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const auth=createAuth(db);
  const objects=new Map();
  let reads=0, writes=0, failAt=0;
  const storage={
    async put(id,data,mime) {
      assert.equal(mime,'image/png');
      objects.set(id,Buffer.from(data));
      if (++writes===failAt) throw Object.assign(new Error('interrupted'),{status:503});
    },
    async read(id) { reads++; return objects.get(id) ?? null; },
    async remove(id) { objects.delete(id); },
    async list() {
      return {objects:[...objects].map(([key])=>({key,uploadedAt:0}))};
    },
  };
  db.exec('CREATE TABLE change_log(kind TEXT NOT NULL)');
  const groups=createGroups(db,undefined,{storage,onChange:change=>db.prepare('INSERT INTO change_log VALUES(?)').run(change.kind)});
  const accounts=await Promise.all(['owner','member','outsider'].map(displayName=>auth.provision({
    email:displayName+'@example.test',password:'sample-'+randomUUID(),displayName,
  })));
  const [owner,member,outsider]=accounts;
  const act=(actor,p_action,p_data)=>groups.command(actor,{p_group_id:gid,p_action,p_data});
  await act(owner,'publish',group);
  await act(member,'join',{revision:1,joinMode:'DIRECT'});
  const cover=db.prepare("SELECT id FROM media WHERE ref='cover'").get().id;
  assert.deepEqual(await groups.media(cover),{mime:'image/png',data:bytes});
  const privatePost={id:'private-review',title:'책방 후기',body:'책 잘 읽었어요',category:'REVIEW',
    attachments:[{id:'a',url:photo,caption:''},{id:'b',url:photo,caption:''}]};
  const before=db.prepare('SELECT count(*) n FROM change_log').get().n;
  // A denied write must not reach the remote store.
  await assert.rejects(act(outsider,'post',privatePost),{status:403});
  assert.equal(writes,1);
  // The second upload completes remotely but throws locally.
  failAt=writes+2;
  await assert.rejects(act(owner,'post',privatePost),{status:503});
  assert.equal(db.prepare("SELECT count(*) n FROM entries WHERE id=?").get(privatePost.id).n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM media WHERE ref='post:' || ?").get(privatePost.id).n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM change_log').get().n,before);
  assert.equal(db.prepare('SELECT count(*) n FROM garbage').get().n,2);
  assert.equal(objects.size,3);
  await groups.collect();
  assert.equal(objects.size,1);
  assert.equal(db.prepare('SELECT count(*) n FROM garbage').get().n,0);
  failAt=0;
  await act(owner,'post',privatePost);
  const key=db.prepare("SELECT id FROM media WHERE ref=? ORDER BY rowid").get('post:'+privatePost.id).id;
  assert.deepEqual(await groups.media(key,member.id),{mime:'image/png',data:bytes});
  const readsBefore=reads;
  await assert.rejects(groups.media(key,outsider.id),{status:404});
  await assert.rejects(groups.media(key),{status:404});
  assert.equal(reads,readsBefore);
  assert.equal(db.prepare('SELECT count(*) n FROM change_log').get().n,before+1);
  const orphan=randomUUID();
  objects.set(orphan,bytes);
  await groups.reconcileOrphans();
  await groups.collect();
  assert.equal(objects.has(orphan),false);
  assert.equal(objects.has(key),true);
  assert.equal(objects.has(cover),true);
});
