import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import Database from 'libsql';
import { compatibleLibsqlDatabase, createCloudDatabase } from '../server/cloud/database.mjs';
import { migrateSqlite, migrateMedia } from '../server/cloud/migrate.mjs';

function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'moimin-cloud-test-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const path=join(directory,'sample.sqlite');
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY, hash BLOB NOT NULL) STRICT;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, uid TEXT REFERENCES users(id) ON DELETE CASCADE) STRICT;
    CREATE TABLE oauth_recent_auth(id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE) STRICT;
    CREATE TABLE moimin_operator_push_devices(device TEXT PRIMARY KEY, session_digest TEXT REFERENCES sessions(id) ON DELETE CASCADE) STRICT;
    CREATE TABLE moimin_operator_push_jobs(device TEXT PRIMARY KEY REFERENCES moimin_operator_push_devices(device) ON DELETE CASCADE) STRICT;
    CREATE TABLE appointments(seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT REFERENCES users(id), payload TEXT NOT NULL) STRICT;
    CREATE TABLE media(id TEXT PRIMARY KEY, mime TEXT NOT NULL) STRICT;
    CREATE TABLE log(seq INTEGER PRIMARY KEY, count INTEGER NOT NULL) STRICT;
    CREATE TRIGGER appointment_log AFTER INSERT ON appointments BEGIN INSERT INTO log VALUES(new.seq,1); END;
    CREATE INDEX appointment_owner ON appointments(owner);
    INSERT INTO users VALUES('u',X'0001FF');
    INSERT INTO sessions VALUES('session','u');
    INSERT INTO oauth_recent_auth VALUES('session');
    INSERT INTO moimin_operator_push_devices VALUES('device','session');
    INSERT INTO moimin_operator_push_jobs VALUES('device');
    INSERT INTO appointments(seq,owner,payload) VALUES(3,'u','{"title":"가족 여행"}'),(7,'u','{"title":"삭제 기록"}');
    DELETE FROM appointments WHERE seq=7;
    DELETE FROM log WHERE seq=7;
    INSERT INTO media(rowid,id,mime) VALUES(8,'a1af3a4d-19ce-40ee-9cb6-4f67134913a1','image/jpeg'),
      (18,'b1af3a4d-19ce-40ee-9cb6-4f67134913a1','image/png');`);
  db.close();
  return {directory,path};
}

test('libsql adapter preserves positional, numbered, named, binary and transaction behavior',()=>{
  const db=compatibleLibsqlDatabase(new Database(':memory:'));
  try {
    db.exec('CREATE TABLE entries(seq INTEGER PRIMARY KEY, body TEXT, content BLOB) STRICT');
    const insert=db.prepare('INSERT INTO entries VALUES (:n,:body,:content)');
    const get=db.prepare('SELECT content, body AS label FROM entries WHERE seq=?');
    db.exec('BEGIN IMMEDIATE');
    assert.equal(insert.run({n:8,body:'한글',content:Buffer.from([0,1,255])}).changes,1);
    assert.deepEqual({...get.get(8)},{content:Buffer.from([0,1,255]),label:'한글'});
    db.exec('ROLLBACK');
    assert.equal(get.get(8),undefined);
    db.exec('BEGIN IMMEDIATE');
    insert.run({':n':8,':body':'한글',':content':new Uint8Array([0,1,255])});
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT content FROM entries').all()[0].content,Buffer.from([0,1,255]));
    assert.deepEqual([...db.prepare('SELECT content FROM entries').iterate()][0].content,Buffer.from([0,1,255]));
    assert.equal(db.prepare("SELECT ?2 AS v, ?1 AS w, ':text ?5' AS literal /* @ignored */").get(1,2).v,2);
    assert.equal(db.prepare('SELECT :name AS first, :name AS again').get({name:'같은 값'}).again,'같은 값');
    assert.throws(()=>db.prepare('SELECT :name').get({other:'x'}),/Unknown or ambiguous/);
    assert.equal(db.prepare('SELECT ? AS value').get(null).value,null);
    const big=db.prepare('SELECT 9223372036854775807 AS v');
    big.setReadBigInts(true);
    assert.equal(big.get().v,9223372036854775807n);
  } finally { db.close(); }
});

test('migration preserves rows, IDs, JSON, file metadata, triggers and autoincrement without old sessions',t=>{
  const {path}=fixture(t);
  const destination=compatibleLibsqlDatabase(new Database(':memory:'));
  t.after(()=>destination.close());
  destination.exec('PRAGMA foreign_keys=ON');
  const report=migrateSqlite(path,destination);
  assert.equal(report.find(row=>row.table==='appointments').rows,1);
  assert.equal(report.find(row=>row.table==='sessions').excluded,1);
  assert.equal(report.find(row=>row.table==='oauth_recent_auth').excluded,1);
  assert.equal(report.find(row=>row.table==='moimin_operator_push_devices').excluded,1);
  assert.equal(report.find(row=>row.table==='moimin_operator_push_jobs').excluded,1);
  assert.deepEqual(migrateSqlite(path,destination,{verifyOnly:true}),report);
  assert.equal(destination.prepare('SELECT seq FROM appointments').get().seq,3);
  assert.equal(destination.prepare('SELECT payload FROM appointments').get().payload,'{"title":"가족 여행"}');
  assert.deepEqual(destination.prepare('SELECT hash FROM users').get().hash,Buffer.from([0,1,255]));
  assert.deepEqual(destination.prepare('SELECT rowid AS id FROM media ORDER BY rowid').all().map(row=>row.id),[8,18]);
  assert.equal(destination.prepare('SELECT count(*) AS n FROM log').get().n,1);
  assert.equal(destination.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get('appointments').seq,7);
  assert.throws(()=>migrateSqlite(path,destination),/already contains a schema/);
  destination.prepare('INSERT INTO appointments(owner,payload) VALUES(?,?)').run('u','{}');
  assert.equal(destination.prepare('SELECT max(seq) AS max FROM appointments').get().max,8);
  assert.equal(destination.prepare('SELECT count(*) AS n FROM log').get().n,2);
  assert.throws(()=>destination.prepare('INSERT INTO appointments(owner,payload) VALUES(?,?)').run('missing','{}'));
});

test('migration rejects corrupted foreign-key data before target changes',t=>{
  const {path}=fixture(t);
  const broken=new DatabaseSync(path);
  broken.exec("PRAGMA foreign_keys=OFF; INSERT INTO appointments(owner,payload) VALUES('missing','{}')");
  broken.close();
  const destination=compatibleLibsqlDatabase(new Database(':memory:'));
  t.after(()=>destination.close());
  assert.throws(()=>migrateSqlite(path,destination),/Foreign key verification failed/);
  assert.equal(destination.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get().n,0);
});

test('media migration is idempotent and checks byte integrity on every recorded ID',async t=>{
  const {directory,path}=fixture(t);
  const photos=join(directory,'photos');mkdirSync(photos);
  const ids=['a1af3a4d-19ce-40ee-9cb6-4f67134913a1','b1af3a4d-19ce-40ee-9cb6-4f67134913a1'];
  writeFileSync(join(photos,ids[0]),Buffer.from([1,2,3]));
  writeFileSync(join(photos,ids[1]),Buffer.from([5,4,3,2]));
  const objects=new Map();
  const store={async read(key){return objects.get(key)??null;},async put(key,value){assert(!objects.has(key));objects.set(key,Buffer.from(value));}};
  assert.deepEqual(await migrateMedia(path,photos,store),{files:2,totalBytes:7,copied:2,retained:0});
  assert.deepEqual(await migrateMedia(path,photos,store,{verifyOnly:true}),{files:2,totalBytes:7,copied:0,retained:2});
  assert.deepEqual(await migrateMedia(path,photos,store),{files:2,totalBytes:7,copied:0,retained:2});
  objects.set(ids[0],Buffer.from([0,0,0]));
  await assert.rejects(migrateMedia(path,photos,store,{verifyOnly:true}),/checksum does not match/);
});

test('unconfigured or insecure remote DB connection fails closed',()=>{
  assert.throws(()=>createCloudDatabase({url:'http://example.invalid',authToken:'secret'}),/authenticated Turso/);
  assert.throws(()=>createCloudDatabase({url:'libsql://example.invalid',authToken:''}),/authenticated Turso/);
});
