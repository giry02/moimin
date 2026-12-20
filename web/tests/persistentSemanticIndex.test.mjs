import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Database from 'libsql';
import { compatibleLibsqlDatabase } from '../server/cloud/database.mjs';
import { createSemanticKnowledge, semanticMatchThreshold } from '../server/local/semantic-knowledge.mjs';
import { createPersistentSemanticIndex, entryVectorStamp, appointmentVectorStamp, assessmentVectorStamp, placeVectorStamp } from '../server/local/persistent-semantic-index.mjs';

const model=createSemanticKnowledge();
const question='바닷가에서 사진 찍고 싶어요';
const related='해안 풍경을 카메라로 담는 산책';
const unrelated='독립 영화 보고 감상 나누기';
const D=86_400_000;
function fixture(db) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE clubs(id TEXT PRIMARY KEY,profile TEXT NOT NULL);
    CREATE TABLE people(gid TEXT,uid TEXT,status TEXT,PRIMARY KEY(gid,uid));
    CREATE TABLE appointments(id TEXT PRIMARY KEY,gid TEXT,payload TEXT);
    CREATE TABLE entries(id TEXT PRIMARY KEY,gid TEXT,aid TEXT,kind TEXT,author TEXT,payload TEXT);
    CREATE TABLE venue_feedback(id TEXT PRIMARY KEY,gid TEXT,aid TEXT,uid TEXT,updated TEXT,payload TEXT);
    CREATE TABLE venue_menus(id TEXT PRIMARY KEY,gid TEXT,aid TEXT,uid TEXT,updated TEXT,payload TEXT);
    CREATE TABLE registered_business_places(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE sample_catalog(section TEXT PRIMARY KEY,payload TEXT);`);
  db.prepare('INSERT INTO clubs VALUES(?,?)').run('g1','{}');
  db.prepare('INSERT INTO clubs VALUES(?,?)').run('g2','{}');
  db.prepare('INSERT INTO people VALUES(?,?,?)').run('g1','u1','APPROVED');
  db.prepare('INSERT INTO appointments VALUES(?,?,?)').run('a1','g1',JSON.stringify({title:'여행 산책',status:'PLANNED'}));
}
function entry(db,id,body,groupId='g1',activityId='',kind='messages',title) {
  const record={body,...(title?{title,category:kind==='posts'?'NOTICE':undefined}:{}),deleted:false};
  db.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?)').run(id,groupId,activityId,kind,'u1',JSON.stringify(record));
  return {kind:kind==='posts'?'notice':'message',id,groupId,activityId,text:title?`${title} · ${body}`:body,sourceStamp:entryVectorStamp(record)};
}
function reopenFixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'moimin-persistent-vectors-'));
  const file=join(directory,'vectors.sqlite');
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return file;
}
const count=db=>db.prepare('SELECT count(*) n FROM rag_vector_documents').get().n;

test('real vectors survive SQLite process restart and reuse without re-embedding authorized records', t=>{
  const file=reopenFixture(t); let db=new DatabaseSync(file); fixture(db);
  const a=entry(db,'r1',related), b=entry(db,'r2',unrelated), other=entry(db,'r3',related,'g2');
  const index=createPersistentSemanticIndex(db,{semanticKnowledge:model});
  let q=index.forQuery(question,{documents:[a,b]});
  const best=q.match(a.text,a); assert.ok(best.similarity>=semanticMatchThreshold);assert.equal(best.excerpt,related);
  assert.ok(best.similarity>q.similarity(b.text,b)+0.1);
  assert.deepEqual(q.match(other.text,other),{similarity:0,excerpt:''});
  assert.deepEqual(q.match('틀린 원문',a),{similarity:0,excerpt:''});
  const initial=index.stats();assert.equal(initial.documents,2);assert.equal(initial.embedded,2);assert.equal(initial.persisted,2);
  const stored=db.prepare('SELECT * FROM rag_vector_documents WHERE source_id=?').get('r1');
  assert.equal(stored.vectors.byteLength,256);assert.equal(stored.content_hash.length,64);assert.equal(stored.vector_hash.length,64);
  assert(!Object.hasOwn(stored,'text')&&!Object.hasOwn(stored,'source_stamp'));
  db.close();db=new DatabaseSync(file);
  const reopened=createPersistentSemanticIndex(db,{semanticKnowledge:{...model,available:true,embedDocument(){throw new Error('unchanged documents must not be embedded again');}}});
  q=reopened.forQuery(question,{documents:[a,b]});
  assert.ok(q);assert.equal(q.match(a.text,a).similarity,best.similarity);
  assert.equal(reopened.stats().embedded,0);assert.equal(reopened.stats().reused,2);
  const warm=db.prepare('SELECT * FROM rag_vector_documents WHERE source_id=?').get('r1');
  assert.equal(warm.indexed_at,stored.indexed_at);assert.deepEqual(warm.vectors,stored.vectors);
  db.close();
});

test('entry edits, redaction, activity deletion, club trash and deletion invalidate only the correct vector scope',()=>{
  const db=new DatabaseSync(':memory:');fixture(db);
  const a=entry(db,'r1',related), other=entry(db,'r2',related,'g2'), child=entry(db,'r3',related,'g1','a1');
  const index=createPersistentSemanticIndex(db,{semanticKnowledge:model});
  assert.equal(index.syncDocuments([a,other,child]).persisted,3);
  const updated={body:unrelated,deleted:false};db.prepare('UPDATE entries SET payload=? WHERE id=?').run(JSON.stringify(updated),a.id);
  assert.equal(count(db),2);assert.equal(index.syncDocuments([a]).discarded,1);
  const current={...a,text:unrelated,sourceStamp:entryVectorStamp(updated)};
  assert.equal(index.syncDocuments([current]).persisted,1);assert.equal(count(db),3);
  db.prepare('UPDATE entries SET payload=?,author=NULL WHERE id=?').run(JSON.stringify({body:'',deleted:true}),a.id);
  assert.equal(count(db),2);assert.equal(index.syncDocuments([current]).discarded,1);
  db.prepare('DELETE FROM appointments WHERE id=?').run('a1');assert.equal(count(db),1);
  assert.equal(index.syncDocuments([child]).discarded,1);
  db.prepare('UPDATE clubs SET profile=? WHERE id=?').run(JSON.stringify({temporaryRoom:{disposition:'TRASH'}}),'g2');
  assert.equal(count(db),0);assert.equal(index.syncDocuments([other]).discarded,1);
  db.prepare('UPDATE clubs SET profile=? WHERE id=?').run('{}','g2');assert.equal(index.syncDocuments([other]).persisted,1);
  db.prepare('DELETE FROM clubs WHERE id=?').run('g2');assert.equal(count(db),0);
  db.close();
});

test('guarded upsert refuses a source concurrently edited or deleted during embedding', t=>{
  const file=reopenFixture(t);const writer=new DatabaseSync(file);fixture(writer);
  const a=entry(writer,'r1',related), b=entry(writer,'r2',related);
  const another=new DatabaseSync(file);
  const index=createPersistentSemanticIndex(writer,{semanticKnowledge:{...model,available:true,embedDocument(text) {
    another.prepare('UPDATE entries SET payload=? WHERE id=?').run(JSON.stringify({body:unrelated,deleted:false}),a.id);
    another.prepare('DELETE FROM entries WHERE id=?').run(b.id);
    return model.embedDocument(text);
  }}});
  const result=index.syncDocuments([a,b]);
  assert.equal(result.embedded,2);assert.equal(result.persisted,0);assert.equal(result.discarded,2);assert.equal(result.entries.size,0);assert.equal(count(writer),0);
  another.close();writer.close();
});

test('appointment, public and registered catalog, structured review/menu versions are guarded and invalidate on mutation',()=>{
  const db=new DatabaseSync(':memory:');fixture(db);const index=createPersistentSemanticIndex(db,{semanticKnowledge:model});
  const appointment={title:'여행 산책',status:'PLANNED'};
  const a={kind:'appointment',id:'a1',groupId:'g1',activityId:'a1',text:'여행 산책 · 상태 예정',sourceStamp:appointmentVectorStamp(appointment)};
  const pub={id:'p1',name:'바다 카페',description:'해안 풍경',tags:['여행']};
  const reg={id:'kakao-77',name:'카페',hook:'전망',tags:['휴식']};
  db.prepare('INSERT INTO sample_catalog VALUES(?,?)').run('places',JSON.stringify([pub]));
  db.prepare('INSERT INTO registered_business_places VALUES(?,?)').run(reg.id,JSON.stringify(reg));
  const placeDoc=place=>({kind:'place',id:place.id,text:[place.name,place.hook,place.description,...(place.tags||[])].filter(Boolean).join(' '),sourceStamp:placeVectorStamp(place)});
  const r={revision:1,updatedAt:'2026-12-20T10:00:00.000Z'};
  db.prepare('INSERT INTO venue_feedback VALUES(?,?,?,?,?,?)').run('v1','g1','a1','u1',r.updatedAt,JSON.stringify(r));
  db.prepare('INSERT INTO venue_menus VALUES(?,?,?,?,?,?)').run('m1','g1','a1','u1',r.updatedAt,JSON.stringify(r));
  const feedback={kind:'venue-review',id:'v1',groupId:'g1',activityId:'a1',text:'가족 이용 5점',sourceStamp:assessmentVectorStamp(r)};
  const menu={kind:'venue-menu',id:'m1',groupId:'g1',activityId:'a1',text:'삼겹살 35,000원',sourceStamp:assessmentVectorStamp(r)};
  assert.equal(index.syncDocuments([a,placeDoc(pub),placeDoc(reg),feedback,menu]).persisted,5);
  db.prepare('UPDATE people SET status=? WHERE gid=? AND uid=?').run('BLOCKED','g1','u1');
  assert.equal(count(db),3);assert.equal(index.syncDocuments([feedback,menu]).discarded,2);
  db.prepare('UPDATE people SET status=? WHERE gid=? AND uid=?').run('APPROVED','g1','u1');
  assert.equal(index.syncDocuments([feedback,menu]).persisted,2);
  db.prepare('DELETE FROM people WHERE gid=? AND uid=?').run('g1','u1');
  assert.equal(count(db),3);assert.equal(index.syncDocuments([feedback,menu]).discarded,2);
  db.prepare('INSERT INTO people VALUES(?,?,?)').run('g1','u1','APPROVED');
  assert.equal(index.syncDocuments([feedback,menu]).persisted,2);
  const edited={...r,revision:2,withdrawnAt:'2026-12-20T11:00:00.000Z'};
  db.prepare('UPDATE venue_feedback SET payload=? WHERE id=?').run(JSON.stringify(edited),'v1');
  assert.equal(index.syncDocuments([feedback,{...feedback,sourceStamp:assessmentVectorStamp(edited)}]).persisted,0);
  db.prepare('UPDATE appointments SET payload=? WHERE id=?').run(JSON.stringify({...appointment,status:'CANCELLED'}),'a1');
  assert.equal(index.syncDocuments([menu]).discarded,1);
  db.prepare('DELETE FROM registered_business_places WHERE id=?').run(reg.id);
  assert.equal(index.syncDocuments([placeDoc(reg)]).discarded,1);
  db.prepare('UPDATE sample_catalog SET payload=? WHERE section=?').run(JSON.stringify([{...pub,description:'다른 정보'}]),'places');
  assert.equal(index.syncDocuments([placeDoc(pub)]).discarded,1);
  assert.equal(count(db),0);db.close();
});

test('invalid hash, obsolete model and format, retention and reset safely rebuild or clear only derived vectors',()=>{
  let at=100*D;const db=new DatabaseSync(':memory:');fixture(db);const doc=entry(db,'r1',related);
  const index=createPersistentSemanticIndex(db,{semanticKnowledge:model,now:()=>at,retentionDays:90});
  assert.equal(index.syncDocuments([doc]).persisted,1);
  db.prepare('UPDATE rag_vector_documents SET vectors=?').run(Buffer.alloc(256,255));
  assert.equal(index.syncDocuments([doc]).embedded,1);
  db.prepare('UPDATE rag_vector_documents SET model_revision=?').run('obsolete');
  assert.equal(index.syncDocuments([doc]).embedded,1);
  db.prepare('UPDATE rag_vector_documents SET format_revision=99').run();
  assert.equal(index.syncDocuments([doc]).embedded,1);
  at+=91*D;assert.equal(index.prune(),1);assert.equal(count(db),0);
  assert.equal(index.syncDocuments([doc]).persisted,1);assert.equal(index.reset(),1);assert.equal(count(db),0);
  assert.equal(db.prepare('SELECT count(*) n FROM entries').get().n,1);db.close();
});

test('compatible libSQL database supports guarded blob batches, cached lookup and invalidation',()=>{
  const db=compatibleLibsqlDatabase(new Database(':memory:'));fixture(db);const doc=entry(db,'r1',related);
  const index=createPersistentSemanticIndex(db,{semanticKnowledge:model});
  assert.ok(index.forQuery(question,{documents:[doc]}).match(doc.text,doc).similarity>=semanticMatchThreshold);
  assert.equal(index.stats().persisted,1);assert.equal(index.syncDocuments([doc]).reused,1);
  db.prepare('DELETE FROM entries WHERE id=?').run(doc.id);assert.equal(index.stats().documents,0); db.close();
});
