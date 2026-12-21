import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createVenueEvidence } from '../server/local/venue-evidence.mjs';

const publicPlace = { id:'public-fish', kind:'FOOD', name:'횟집', area:'부산 해운대구' };
const privatePlace = { id:'kakao-12345', kind:'FOOD', name:'비공개 모임 식당', area:'부산 해운대구', source:'KAKAO', providerId:'12345', locationVerified:true };
const secondPlace = { id:'kakao-999', kind:'CAFE', name:'다른 모임 카페', area:'서울 마포구' };
const feedback = { rating:5, recommended:true, note:'넓고 조용한 단체 식당', purposes:['TEAM_DINNER'], experienceTags:['QUIET','GROUP_FRIENDLY'] };
const scope = { groupId:'group-a', placeId:publicPlace.id };
const day = '2026-12-20';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  const counts = { db:0, membership:0 };
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE clubs(id TEXT PRIMARY KEY,owner TEXT,profile TEXT);
    CREATE TABLE people(gid TEXT,uid TEXT,status TEXT,PRIMARY KEY(gid,uid));
    CREATE TABLE appointments(id TEXT PRIMARY KEY,gid TEXT,payload TEXT);
    CREATE TABLE entries(seq INTEGER PRIMARY KEY,id TEXT,gid TEXT,aid TEXT,kind TEXT,author TEXT,payload TEXT);
    CREATE TABLE media(id TEXT PRIMARY KEY,gid TEXT,uid TEXT,ref TEXT,mime TEXT,caption TEXT);
    CREATE TABLE sample_catalog(section TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE registered_business_places(id TEXT PRIMARY KEY,payload TEXT);
    CREATE TABLE registered_business_users(uid TEXT,place_id TEXT);
    CREATE TABLE registered_business_groups(gid TEXT,place_id TEXT);`);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  for (const uid of ['alice','bob','cara','dina','outside']) run('INSERT INTO users VALUES(?)',uid);
  for (const gid of ['group-a','group-b']) run('INSERT INTO clubs VALUES(?,?,?)',gid,'alice',JSON.stringify({name:gid,archived:false}));
  for (const uid of ['alice','bob','cara','dina']) run("INSERT INTO people VALUES('group-a',?,'APPROVED')",uid);
  for (const uid of ['alice','outside']) run("INSERT INTO people VALUES('group-b',?,'APPROVED')",uid);
  run('INSERT INTO sample_catalog VALUES(?,?)','places',JSON.stringify([publicPlace]));
  for (const place of [privatePlace,secondPlace]) run('INSERT INTO registered_business_places VALUES(?,?)',place.id,JSON.stringify(place));
  run('INSERT INTO registered_business_groups VALUES(?,?)','group-a',privatePlace.id);
  run('INSERT INTO registered_business_groups VALUES(?,?)','group-b',secondPlace.id);
  const groups = { member:(gid,uid)=>{ counts.membership++; return !!db.prepare("SELECT 1 FROM people WHERE gid=? AND uid=? AND status='APPROVED'").get(gid,uid); } };
  const measured = { exec:sql=>db.exec(sql), prepare:sql=>{ counts.db++; return db.prepare(sql); } };
  const service = createVenueEvidence(measured,groups,{now:()=>Date.parse(day+'T04:00:00Z')});
  t.after(()=>db.close());
  return { service,run,db,counts };
}

const save = (service,uid,where=scope,input=feedback) => service.writeAssessment(uid,{action:'SAVE_FEEDBACK',scope:where,input});
const publish = (service,uid,where=scope,expectedRevision=1) => service.writeAssessment(uid,{action:'PUBLISH_PUBLIC_RATING',scope:where,expectedRevision});

test('venue assessment uses canonical group scope, revisions, ownership and shared validator', t=>{
  const { service } = fixture(t);
  assert.throws(()=>service.readAssessment('outside',scope),{code:'VENUE_ROOM_ACCESS_DENIED'});
  assert.throws(()=>save(service,'alice',{...scope,placeId:secondPlace.id}),{code:'VENUE_PLACE_NOT_AVAILABLE'});
  assert.throws(()=>save(service,'alice',{...scope,placeId:'fake-place'}),{code:'VENUE_PLACE_NOT_AVAILABLE'});
  assert.throws(()=>save(service,'alice',scope,{...feedback,rating:6}),{code:'INVALID_ASSESSMENT_INPUT'});
  assert.throws(()=>save(service,'alice',scope,{...feedback,photos:[{id:'x',url:'https://example.com/file.jpg',caption:''}]}),{code:'VENUE_ASSESSMENT_PHOTOS_UNSUPPORTED'});
  assert.equal(save(service,'alice').ownReview.revision,1);
  const viewed = service.readAssessment('bob',scope);
  assert.equal(viewed.ownReview,undefined);
  assert.deepEqual(viewed.reviews[0].experienceTags,feedback.experienceTags);
  assert.equal(viewed.summary.averageRating,5);
  assert.throws(()=>save(service,'alice'),{code:'VENUE_ASSESSMENT_CONFLICT'});
  assert.throws(()=>service.writeAssessment('bob',{action:'WITHDRAW_FEEDBACK',scope,expectedRevision:1}),{code:'VENUE_ASSESSMENT_AUTHOR_ONLY'});
  assert.equal(save(service,'alice',scope,{...feedback,rating:4,expectedRevision:1}).ownReview.revision,2);
  const menu = service.writeAssessment('alice',{action:'SAVE_MENU',scope,input:{name:'모둠회',priceText:'4만원',note:'직접 방문 확인',checkedOn:day}}).menus[0];
  assert.equal(menu.priceText,'4만원');
  assert.throws(()=>service.writeAssessment('alice',{action:'SAVE_MENU',scope,input:{name:'모둠회',priceText:'4만원',note:''}}),{code:'INVALID_ASSESSMENT_INPUT'});
  assert.throws(()=>service.writeAssessment('bob',{action:'WITHDRAW_MENU',scope,menuId:menu.id,expectedRevision:1}),{code:'VENUE_ASSESSMENT_AUTHOR_ONLY'});
  assert.equal(service.writeAssessment('alice',{action:'WITHDRAW_MENU',scope,menuId:menu.id,expectedRevision:1}).menus.length,0);
  assert.equal(service.writeAssessment('alice',{action:'WITHDRAW_FEEDBACK',scope,expectedRevision:2}).reviews.length,0);
  assert.equal(service.forRanking('bob',{groupId:'group-a'}).reviews.length,0);
});

test('public review aggregate requires three distinct explicit current publications and hides their details', t=>{
  const { service,run } = fixture(t);
  save(service,'alice'); save(service,'bob',scope,{...feedback,rating:3}); save(service,'cara',scope,{...feedback,rating:4});
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  publish(service,'alice'); publish(service,'bob');
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  publish(service,'cara');
  const aggregate = service.forRanking('outside').publicRatings;
  assert.deepEqual(aggregate.map(row=>({...row})),[{placeId:publicPlace.id,average:4,count:3}]);
  assert.deepEqual(service.forRanking('outside').reviews,[]);
  assert.deepEqual(service.readPreferences('alice').publicRatingPlaceIds,[publicPlace.id]);
  const otherScope={groupId:'group-b',placeId:publicPlace.id};
  save(service,'alice',otherScope,{...feedback,rating:1}); publish(service,'alice',otherScope);
  assert.equal(service.forRanking('outside').publicRatings[0].count,3);
  assert.throws(()=>publish(service,'dina'),{code:'VENUE_ASSESSMENT_AUTHOR_ONLY'});
  save(service,'alice',{...otherScope,placeId:secondPlace.id});
  assert.throws(()=>publish(service,'alice',{...otherScope,placeId:secondPlace.id}),{code:'VENUE_PUBLIC_RATING_UNAVAILABLE'});
  save(service,'cara',scope,{...feedback,expectedRevision:1});
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  publish(service,'cara',scope,2);
  run("UPDATE people SET status='BLOCKED' WHERE gid='group-a' AND uid='bob'");
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  run("UPDATE people SET status='APPROVED' WHERE gid='group-a' AND uid='bob'");
  assert.equal(service.forRanking('outside').publicRatings[0].count,3);
  service.writePreference('alice',{action:'WITHDRAW_PUBLIC_RATING',placeId:publicPlace.id});
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  run("UPDATE clubs SET profile=? WHERE id='group-a'",JSON.stringify({name:'예시 모임',sampleSourceId:'sample-a'}));
  assert.equal(service.readAssessment('alice',scope).canPublishPublicRating,false);
  assert.throws(()=>publish(service,'alice'),{code:'VENUE_PUBLIC_RATING_UNAVAILABLE'});
});

test('verified Kakao public rating aggregates never expose venues to someone without independent access', t=>{
  const { service,run }=fixture(t);
  const registeredScope={...scope,placeId:privatePlace.id};
  for (const uid of ['alice','bob','cara']) { save(service,uid,registeredScope); publish(service,uid,registeredScope); }
  assert.deepEqual(service.forRanking('outside').publicRatings,[]);
  assert.equal(service.forRanking('outside').places.some(place=>place.id===privatePlace.id),false);
  assert.equal(service.forRanking('outside',{groupId:'group-b'}).places.some(place=>place.id===privatePlace.id),false);
  assert.deepEqual(service.forRanking('bob',{groupId:'group-a'}).publicRatings.map(row=>({...row})),[{placeId:privatePlace.id,average:5,count:3}]);
  run('INSERT INTO registered_business_users VALUES(?,?)','outside',privatePlace.id);
  assert.deepEqual(service.forRanking('outside').publicRatings.map(row=>({...row})),[{placeId:privatePlace.id,average:5,count:3}]);
  assert.deepEqual(service.forRanking('outside').reviews,[]);
  assert.deepEqual(service.forRanking('outside',{groupId:'group-b'}).publicRatings,[]);
  run('INSERT INTO registered_business_groups VALUES(?,?)','group-b',privatePlace.id);
  assert.deepEqual(service.forRanking('outside',{groupId:'group-b'}).publicRatings.map(row=>({...row})),[{placeId:privatePlace.id,average:5,count:3}]);
  assert.deepEqual(service.forRanking('outside',{groupId:'group-b'}).reviews,[]);
});

test('personal preferences are opt-in, retain only coarse signals, deduplicate and erase', t=>{
  const { service,db,run } = fixture(t);
  const events = (body)=>service.writePreference('alice',body);
  assert.equal(events({action:'SEARCH',region:'부산',category:'FOOD',cuisine:'FISH'}).searches.length,0);
  assert.equal(events({action:'SAVE',placeId:publicPlace.id}).enabled,false);
  assert.deepEqual(events({action:'SAVE',placeId:publicPlace.id}).savedPlaceIds,[publicPlace.id]);
  events({action:'SET_TRACKING',enabled:true});
  const search={action:'SEARCH',region:'부산 해운대구 송정동',category:'FOOD',cuisine:'FISH'};
  events(search); events(search);
  const stored=events({action:'VISIT',placeId:publicPlace.id});
  assert.equal(stored.searches[0].region,'부산 해운대구');
  assert.equal(stored.searches[0].count,2);
  assert.deepEqual(events({action:'VISIT',placeId:publicPlace.id}).visits,[{placeId:publicPlace.id,day,source:'SELF_CONFIRMED'}]);
  assert.throws(()=>events({...search,rawQuery:'비공개 검색어'}),{code:'INVALID_VENUE_PREFERENCE'});
  assert.throws(()=>events({...search,region:'35.2,129.1'}),{code:'INVALID_PREFERENCE_REGION'});
  assert.throws(()=>events({action:'VISIT',placeId:publicPlace.id,date:'2027-01-01'}),{code:'INVALID_VENUE_VISIT_DATE'});
  assert.equal(service.readPreferences('bob').savedPlaceIds.length,0);
  assert.equal(service.forRanking('alice',{groupId:'group-a'}).preferences,undefined);
  assert.equal(service.forRanking('alice',{groupId:'group-a'}).places.some(place=>place.id===secondPlace.id),false);
  const activity={id:'arrival-a',groupId:'group-a',venuePlaceId:publicPlace.id,date:day,status:'PLANNED',participants:{alice:'JOINED'},arrivedIds:['alice']};
  run('INSERT INTO appointments VALUES(?,?,?)',activity.id,activity.groupId,JSON.stringify(activity));
  assert.equal(service.recordArrival('alice','group-a',activity.id),true);
  assert.equal(service.recordArrival('alice','group-a',activity.id),false);
  assert.deepEqual(new Set(service.readPreferences('alice').visits.map(row=>row.source)),new Set(['ARRIVAL','SELF_CONFIRMED']));
  run('UPDATE appointments SET payload=? WHERE id=?',JSON.stringify({...activity,status:'CANCELLED'}),activity.id);
  assert.deepEqual(service.readPreferences('alice').visits,[{placeId:publicPlace.id,day,source:'SELF_CONFIRMED'}]);
  const off=events({action:'SET_TRACKING',enabled:false});
  assert.deepEqual(off.searches,[]); assert.deepEqual(off.visits,[]); assert.deepEqual(off.savedPlaceIds,[publicPlace.id]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM venue_search_counts').get().n,0);
  assert.equal(service.recordArrival('alice','group-a',activity.id),false);
  assert.deepEqual(events({action:'CLEAR'}).savedPlaceIds,[]);
  events({action:'SAVE',placeId:publicPlace.id});
  save(service,'alice'); publish(service,'alice');
  run("DELETE FROM users WHERE id='alice'");
  assert.equal(db.prepare('SELECT count(*) AS n FROM venue_saved_places').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM venue_public_ratings').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM venue_feedback').get().n,0);
});

test('legacy ratings and completed appointments are bounded to the correct group and verified catalog', t=>{
  const { service,run }=fixture(t);
  const post=(id,gid,aid,author,ratings)=>run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'posts',?,?)",id,gid,aid,author,
    JSON.stringify({category:'REVIEW',createdAt:day+'T02:00:00Z',placeRatings:ratings}));
  post('a','group-a','','alice',[{placeId:publicPlace.id,rating:4},{placeId:secondPlace.id,rating:5},{placeId:'invented',rating:5}]);
  post('b','group-b','','outside',[{placeId:publicPlace.id,rating:1}]);
  const activity={id:'complete',groupId:'group-a',venuePlaceId:publicPlace.id,date:'2026-12-19',status:'COMPLETED',participants:{alice:'JOINED',bob:'MAYBE'},arrivedIds:[]};
  run('INSERT INTO appointments VALUES(?,?,?)',activity.id,activity.groupId,JSON.stringify(activity));
  const future={...activity,id:'future',date:'2026-12-25',status:'PLANNED',capacity:20,participants:{alice:'JOINED',bob:'MAYBE',cara:'JOINED',dina:'DECLINED',outside:'JOINED'}};
  run('INSERT INTO appointments VALUES(?,?,?)',future.id,future.groupId,JSON.stringify(future));
  save(service,'alice',{...scope,activityId:activity.id});
  const result=service.forRanking('bob',{groupId:'group-a'});
  assert.deepEqual(result.postRatings.map(row=>[row.id,row.rating]),[['a',4]]);
  assert.deepEqual(result.completedAppointments,[{id:'complete',placeIds:[publicPlace.id],completedAt:'2026-12-19',participantCount:1}]);
  const futureContext=service.forRanking('bob',{groupId:'group-a',activityId:future.id});
  assert.equal(futureContext.reviews[0].activityId,activity.id);
  assert.equal(futureContext.reviews[0].note,undefined);
  assert.equal(futureContext.activityPeople,2);
  assert.equal(result.activityPeople,undefined);
  run("UPDATE people SET status='BLOCKED' WHERE gid='group-a' AND uid='cara'");
  assert.equal(service.forRanking('bob',{groupId:'group-a',activityId:future.id}).activityPeople,1);
  run('UPDATE appointments SET payload=? WHERE id=?',JSON.stringify({...future,status:'CANCELLED'}),future.id);
  assert.equal(service.forRanking('bob',{groupId:'group-a',activityId:future.id}).activityPeople,undefined);
  run('UPDATE appointments SET payload=? WHERE id=?',JSON.stringify(future),future.id);
  assert.deepEqual(futureContext.completedAppointments,result.completedAppointments);
  assert.equal(service.readAssessment('bob',{...scope,activityId:future.id}).reviews.length,0);
  assert.throws(()=>service.forRanking('bob',{groupId:'group-b',activityId:future.id}),{code:'VENUE_ROOM_ACCESS_DENIED'});
  assert.throws(()=>service.forRanking('outside',{groupId:'group-a'}),{code:'VENUE_ROOM_ACCESS_DENIED'});
  run("UPDATE clubs SET profile=? WHERE id='group-a'",JSON.stringify({name:'예시 모임',sampleSourceId:'sample-a'}));
  assert.deepEqual(service.forRanking('bob',{groupId:'group-a'}).postRatings,[]);
  assert.deepEqual(service.forRanking('bob',{groupId:'group-a'}).completedAppointments,[]);
  assert.equal(service.forRanking('bob',{groupId:'group-a',activityId:future.id}).activityPeople,undefined);
});

test('ranking query count remains bounded with hundreds of distinct sources and current permissions', t=>{
  const { service,run,counts }=fixture(t);
  const stamp=day+'T01:00:00Z';
  for (let index=0;index<250;index++) {
    const aid='activity-'+index, recordId='feedback-'+index;
    run('INSERT INTO appointments VALUES(?,?,?)',aid,'group-a',JSON.stringify({id:aid,date:day,status:'COMPLETED'}));
    const record={...feedback,id:recordId,groupId:'group-a',activityId:aid,placeId:publicPlace.id,authorId:'alice',photos:[],revision:1,createdAt:stamp,updatedAt:stamp};
    run('INSERT INTO venue_feedback VALUES(?,?,?,?,?,?,?)',recordId,'group-a',aid,publicPlace.id,'alice',stamp,JSON.stringify(record));
    run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'posts',?,?)",'post-'+index,'group-a',aid,'alice',
      JSON.stringify({category:'REVIEW',createdAt:stamp,placeRatings:[{placeId:publicPlace.id,rating:4}]}));
  }
  counts.db=0; counts.membership=0;
  const group=service.forRanking('bob',{groupId:'group-a'});
  assert.equal(group.reviews.length,250); assert.equal(group.postRatings.length,250);
  assert.ok(counts.db<20,`group SQL count=${counts.db}`);
  assert.equal(counts.membership,2);
  counts.db=0; counts.membership=0;
  const personal=service.forRanking('alice');
  assert.equal(personal.reviews.length,250); assert.equal(personal.postRatings.length,250);
  assert.ok(counts.db<20,`personal SQL count=${counts.db}`);
  assert.equal(counts.membership,0);
  run("UPDATE people SET status='BLOCKED' WHERE gid='group-a' AND uid='alice'");
  assert.equal(service.forRanking('bob',{groupId:'group-a'}).reviews.length,0);
  assert.equal(service.forRanking('alice').postRatings.length,0);
});
