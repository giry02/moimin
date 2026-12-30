import { createMeetingDecision, submitDecisionResponse, applyMeetingDecision, previewMeetingDecisionApplication, selectMeetingDecision } from '../../src/together/meetingDecision.ts';
import { acknowledgePersonalRoute, previewPersonalRouteAcknowledgement, removePersonalRoute, savePersonalRoute, selectPersonalRoutes } from '../../src/together/personalRoutes.ts';
import { publishVisitGuide, previewVisitGuide, readVisitGuide, revokeVisitGuide, saveVisitGuide, selectVisitGuide } from '../../src/together/visitGuides.ts';
import { shareMemberJournal } from '../../src/together/memberRecords.ts';
import { activityPlaceById } from '../../src/together/activityPlaces.ts';
import { visibleGroup } from './operator-visibility.mjs';

const fields=['decisions','personalRoutes','visitGuides','sharedJournals'];
export const activityExtraActions = new Set(['decision-create','decision-respond','decision-apply','personal-route-save','personal-route-remove','personal-route-acknowledge','visit-guide-save','visit-guide-publish','visit-guide-revoke','journal-share','journal-withdraw']);

export function createSharedActivityExtras(db,{check,allowed,current,encode,validate,member,setVenueCoordinates,catalogPlaces,shareBusinessPlace,participationState,photo}) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity_extras(gid TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE, aid TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(gid,aid)) STRICT;
    CREATE TABLE IF NOT EXISTS visit_guide_tokens(token TEXT PRIMARY KEY, gid TEXT NOT NULL, aid TEXT NOT NULL, creator TEXT NOT NULL, FOREIGN KEY(gid,aid) REFERENCES activity_extras(gid,aid) ON DELETE CASCADE) STRICT;
    CREATE INDEX IF NOT EXISTS visit_guide_token_scope ON visit_guide_tokens(gid,aid);`);
  const get=(gid,aid)=>db.prepare('SELECT payload FROM activity_extras WHERE gid=? AND aid=?').get(gid,aid);
  const parse=row=>row?JSON.parse(row.payload):{};
  function feed(gid,aid) {
    const rows=aid?[get(gid,aid)].filter(Boolean):db.prepare('SELECT payload FROM activity_extras WHERE gid=? LIMIT 151').all(gid);
    const result=Object.fromEntries(fields.map(field=>[field,[]]));
    for(const row of rows) for(const field of fields)result[field].push(...(parse(row)[field]??[]));
    return result;
  }
  function context(g,uid,aid) {
    allowed(member(g.id,uid));
    const row=aid&&db.prepare('SELECT payload FROM appointments WHERE gid=? AND id=?').get(g.id,aid);
    check(!aid||row,404,'P0002');
    const activity=row?JSON.parse(row.payload):undefined;
    const state=participationState(g,activity?[activity]:[]);
    Object.assign(state.groups[0],JSON.parse(g.profile),{id:g.id,ownerId:g.owner,memberIds:state.members.map(m=>m.id),managerIds:state.groups[0].managerIds});
    const stored=parse(get(g.id,aid));
    for(const field of fields)state[field]=stored[field]??[];
    const placeList=catalogPlaces(uid);
    return {state,activity,scope:{groupId:g.id,activityId:aid},placeList};
  }
  function read(g,uid,aid) {
    const {state,activity,scope,placeList}=context(g,uid,aid);
    if(!activity)return {sharedJournals:feed(g.id,'').sharedJournals};
    return {personal:selectPersonalRoutes(state,uid,scope,placeList),guide:selectVisitGuide(state,uid,scope,placeList),decision:selectMeetingDecision(state,uid,scope,placeList),sharedJournals:state.sharedJournals};
  }
  function command(g,uid,action,d) {
    const aid=d.activityId||'', {state,activity,scope,placeList}=context(g,uid,aid);
    check(activity||action==='journal-share'||action==='journal-withdraw');
    allowed(!state.groups[0].archived);
    const input=d.input??{};
    try {
      switch(action){
        case 'decision-create':
          createMeetingDecision(state,uid,scope,input,placeList);
          for(const candidate of input.candidates)shareBusinessPlace(uid,g.id,candidate.placeId);
          break;
        case 'decision-respond':
          submitDecisionResponse(state,uid,scope,d.id,input,placeList);
          if(input.originPlaceId)shareBusinessPlace(uid,g.id,input.originPlaceId);
          break;
        case 'decision-apply': {
          const preview=previewMeetingDecisionApplication(state,uid,scope,d.id,input.selection??input,placeList);
          if(input.key!==undefined && preview.key!==input.key)throw new Error('비교 결과가 변경됐어요.');
          applyMeetingDecision(state,uid,preview,placeList);
          const next=state.activities[0];
          setVenueCoordinates(next,activityPlaceById(next,placeList,next.venuePlaceId));
          validate('activities',next);
          db.prepare('UPDATE appointments SET payload=? WHERE gid=? AND id=?').run(encode(next),g.id,aid);
          db.prepare('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?').run(encode(Object.assign(JSON.parse(g.profile),{publicActivities:(state.groups[0].publicActivities??[]).filter(a=>a.id!==aid)}),65000),g.id);
          break;
        }
        case 'personal-route-save':savePersonalRoute(state,uid,scope,input,placeList);if(input.originPlaceId)shareBusinessPlace(uid,g.id,input.originPlaceId);break;
        case 'personal-route-remove':removePersonalRoute(state,uid,scope,input,placeList);break;
        case 'personal-route-acknowledge': {
          const preview=previewPersonalRouteAcknowledgement(state,uid,scope,placeList);
          if(input.key!==undefined&&input.key!==preview.key)throw new Error('구간이 변경됐어요.');
          acknowledgePersonalRoute(state,uid,preview,placeList);break;
        }
        case 'visit-guide-save':saveVisitGuide(state,uid,scope,input,placeList);break;
        case 'visit-guide-publish':publishVisitGuide(state,uid,previewVisitGuide(state,uid,scope,input,placeList),placeList);break;
        case 'visit-guide-revoke':revokeVisitGuide(state,uid,scope,d.id,input.expectedRevision);break;
        case 'journal-share': {
          const source=structuredClone(input.journey??activity?.journey);
          check(source && typeof source.id==='string'&&typeof source.title==='string'&&Array.isArray(source.days)&&source.days.length<=31);
          source.isMine=true;source.purpose='JOURNAL';source.status='PUBLISHED';source.visibility='PRIVATE';source.trash=undefined;
          if(typeof input.title==='string'&&input.title.trim())source.title=input.title.trim().slice(0,180);
          if(typeof input.story==='string'){source.story=input.story.slice(0,12000);source.summary=input.story.slice(0,240);}
          const key=shareMemberJournal(state,uid,g.id,source,aid||undefined);
          const journal=state.sharedJournals.find(row=>row.id===key).journey;
          // A journal snapshot may include user photos. Only local raster uploads and catalog URLs are accepted.
          const clean=value=>typeof value==='string'&&value.startsWith('data:image/')?photo(g.id,uid,'journal:'+key,value):typeof value==='string'&&!value.startsWith('/api/media/')?value:undefined;
          journal.cover=clean(journal.cover)||'';
          for(const day of journal.days)for(const block of day.blocks){if(block.image)block.image=clean(block.image);if(block.images)block.images=block.images.flatMap(image=>{const url=clean(image.image);return url?[{...image,image:url}]:[];});}
          validate('sharedJournals',state.sharedJournals.find(row=>row.id===key));break;
        }
        case 'journal-withdraw': {
          const journal=state.sharedJournals.find(row=>row.id===d.id);
          check(journal,404,'P0002');allowed(journal.authorId===uid||g.owner===uid||state.groups[0].managerIds.includes(uid));
          state.sharedJournals=state.sharedJournals.filter(row=>row.id!==d.id);
          db.prepare('DELETE FROM media WHERE gid=? AND ref=?').run(g.id,'journal:'+d.id);break;
        }
      }
    }catch(error){if(error?.status||error?.constructor!==Error)throw error;current(false);}
    const payload=Object.fromEntries(fields.map(field=>[field,state[field]]));
    db.prepare('INSERT INTO activity_extras VALUES(?,?,?) ON CONFLICT(gid,aid) DO UPDATE SET payload=excluded.payload').run(g.id,aid,encode(payload,900000));
    if(action.startsWith('visit-guide-')){
      db.prepare('DELETE FROM visit_guide_tokens WHERE gid=? AND aid=?').run(g.id,aid);
      for(const guide of state.visitGuides)if(guide.publication&&!guide.publication.revoked)db.prepare('INSERT INTO visit_guide_tokens VALUES(?,?,?,?)').run(guide.publication.token,g.id,aid,guide.creatorId);
    }
  }
  function publicGuide(token) {
    check(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token),404);
    const row=db.prepare(`SELECT t.gid,t.aid,t.creator FROM visit_guide_tokens t WHERE t.token=? AND ${visibleGroup('t.gid')}`).get(token);
    check(row,404);
    const g=db.prepare('SELECT * FROM clubs WHERE id=?').get(row.gid);
    try{const {state,placeList}=context(g,row.creator,row.aid);return readVisitGuide(state,token,placeList);}catch{check(false,404);}
  }
  function onDelete(uid) {
    db.prepare('DELETE FROM visit_guide_tokens WHERE creator=?').run(uid);
    for(const row of db.prepare('SELECT gid,aid,payload FROM activity_extras WHERE instr(payload,?)>0').all(uid)){
      const payload=parse(row);
      payload.personalRoutes=(payload.personalRoutes??[]).filter(route=>route.userId!==uid);
      payload.sharedJournals=(payload.sharedJournals??[]).filter(journal=>journal.authorId!==uid);
      payload.visitGuides=(payload.visitGuides??[]).filter(guide=>guide.creatorId!==uid);
      payload.decisions=(payload.decisions??[]).filter(decision=>decision.creatorId!==uid).map(decision=>({...decision,expectedMemberIds:decision.expectedMemberIds.filter(id=>id!==uid),responses:decision.responses.filter(response=>response.userId!==uid),...(decision.applied?{applied:{...decision.applied,actorId:decision.applied.actorId===uid?'former-member':decision.applied.actorId,acknowledgedMissingMemberIds:decision.applied.acknowledgedMissingMemberIds.filter(id=>id!==uid)}}:{})})).filter(decision=>decision.expectedMemberIds.length);
      db.prepare('UPDATE activity_extras SET payload=? WHERE gid=? AND aid=?').run(encode(payload,900000),row.gid,row.aid);
    }
  }
  return {feed,read,command,publicGuide,onDelete};
}
