import { roomEntryDocument, appointmentSemanticDocument } from './room-knowledge.mjs';
import { venuePlaceDocument, venueReviewDocument, venueMenuDocument } from './venue-knowledge.mjs';
import { isTogetherPlaceFeedback, isTogetherPlaceMenu } from '../../src/together/businessAssessments.ts';
import { visibleEntry } from './operator-visibility.mjs';
import { createOperatorSchema } from './operator-moderation.mjs';

const activeClub = "coalesce(json_extract(c.profile,'$.temporaryRoom.disposition'),'')<>'TRASH'";
const recognizedActivity = "(e.aid='' OR EXISTS (SELECT 1 FROM appointments a WHERE a.gid=e.gid AND a.id=e.aid))";
const activeAssessmentActivity = "(v.aid='' OR EXISTS (SELECT 1 FROM appointments a WHERE a.gid=v.gid AND a.id=v.aid AND json_extract(a.payload,'$.status')<>'CANCELLED'))";
const day=86_400_000;
const parsed = text => { try { return JSON.parse(text); } catch { return null; } };

/** The same canonical projections are used by live ranking, post-commit indexing
 * and the offline backfill. The reader is server/maintenance-only, never a client API. */
export function createRagIndexSourceReader(db, { now = Date.now } = {}) {
  createOperatorSchema(db);
  const exactEntry = db.prepare(`SELECT e.id,e.author,e.kind,e.gid,e.aid,e.payload FROM entries e JOIN clubs c ON c.id=e.gid
    WHERE e.id=? AND e.gid=? AND ${activeClub} AND ${recognizedActivity} AND ${visibleEntry('e')}`);
  const exactAppointment = db.prepare(`SELECT a.id,a.gid,a.payload FROM appointments a JOIN clubs c ON c.id=a.gid
    WHERE a.id=? AND a.gid=? AND ${activeClub}`);
  const assessmentSelect = (table, suffix) => `SELECT v.id,v.gid,v.aid,v.uid,v.place_id,v.payload,v.updated FROM ${table} v
    JOIN clubs c ON c.id=v.gid JOIN people p ON p.gid=v.gid AND p.uid=v.uid AND p.status='APPROVED'
    WHERE ${activeClub} AND ${activeAssessmentActivity} ${suffix}`;
  const exactReview = db.prepare(assessmentSelect('venue_feedback', 'AND v.id=? AND v.gid=? AND v.uid=?'));
  const exactMenu = db.prepare(assessmentSelect('venue_menus', 'AND v.id=? AND v.gid=? AND v.uid=?'));

  function entry(row) {
    return row ? roomEntryDocument({ id:row.id, author:row.author, kind:row.kind, groupId:row.gid, activityId:row.aid, payload:row.payload },now()) : null;
  }
  function appointment(row) {
    const payload = parsed(row?.payload);
    return payload && appointmentSemanticDocument(row.gid, {...payload,id:row.id});
  }
  function assessment(row, kind) {
    if (!row) return null;
    const value = parsed(row.payload);
    const wrote = Date.parse(value?.updatedAt);
    if (!(kind==='venue-review'?isTogetherPlaceFeedback(value):isTogetherPlaceMenu(value)) || value.withdrawnAt
      || value.id!==row.id || value.authorId!==row.uid || value.groupId!==row.gid || (value.activityId||'')!==row.aid
      || value.placeId!==row.place_id || !Number.isFinite(wrote) || wrote<now()-365*day || wrote>now()) return null;
    return kind==='venue-review'?venueReviewDocument(value):venueMenuDocument(value);
  }
  function place(row) {
    const value=parsed(row?.payload);
    return value?.id===row.id?venuePlaceDocument(value):null;
  }

  function afterCommand(change, input) {
    if (['send','post'].includes(change.kind) && change.entryId) {
      return [entry(exactEntry.get(change.entryId,change.groupId))].filter(Boolean);
    }
    if(change.kind==='repeat-appointment' && typeof input?.preview?.seriesId==='string'){
      const rows=db.prepare(`SELECT a.id,a.gid,a.payload FROM appointments a JOIN clubs c ON c.id=a.gid
        WHERE a.gid=? AND json_extract(a.payload,'$.repeat.seriesId')=? AND ${activeClub} LIMIT 9`).all(change.groupId,input.preview.seriesId);
      return rows.map(appointment).filter(Boolean);
    }
    if (['create-appointment','edit-appointment','appointment-status','activity-place','create-standalone','close-temporary','restore-temporary'].includes(change.kind) && change.activityId) {
      return [appointment(exactAppointment.get(change.activityId,change.groupId))].filter(Boolean);
    }
    return [];
  }
  function afterAssessment(uid,input,result) {
    if (input.action==='SAVE_FEEDBACK' && result.ownReview?.id) {
      return [assessment(exactReview.get(result.ownReview.id,input.scope.groupId,uid),'venue-review')].filter(Boolean);
    }
    if (input.action==='SAVE_MENU') {
      const menu=result.menus?.find(item=>item.authorId===uid&&(input.input?.id?item.id===input.input.id:item.name===input.input?.name?.trim()));
      return menu?[assessment(exactMenu.get(menu.id,input.scope.groupId,uid),'venue-menu')].filter(Boolean):[];
    }
    return [];
  }

  // Keyset pagination in bounded batches, including the pre-existing records.
  // The maintenance command is run against a stopped backend, avoiding concurrent
  // snapshot changes while rebuilding. No query, excerpt or vector is printed.
  function* documents(batchSize=128) {
    if(!Number.isInteger(batchSize)||batchSize<1||batchSize>512)throw new Error('Index batch size must be 1–512.');
    const cutoff=new Date(now()-30*day).toISOString();
    const current=new Date(now()).toISOString();
    const pageEntries=db.prepare(`SELECT e.id,e.seq,e.author,e.kind,e.gid,e.aid,e.payload FROM entries e JOIN clubs c ON c.id=e.gid
      WHERE e.seq>? AND e.kind IN ('messages','posts') AND e.author IS NOT NULL AND ${activeClub} AND ${recognizedActivity} AND ${visibleEntry('e')}
      AND json_extract(e.payload,'$.createdAt') BETWEEN ? AND ? ORDER BY e.seq LIMIT ?`);
    let cursor=0;
    while(true){const rows=pageEntries.all(cursor,cutoff,current,batchSize);if(!rows.length)break;cursor=rows.at(-1).seq;yield rows.map(entry).filter(Boolean);}
    const pages=[
      [db.prepare(`SELECT a.id,a.gid,a.payload FROM appointments a JOIN clubs c ON c.id=a.gid WHERE a.id>? AND ${activeClub} ORDER BY a.id LIMIT ?`),appointment,[]],
      [db.prepare(assessmentSelect('venue_feedback', 'AND v.id>? AND v.updated>=? ORDER BY v.id LIMIT ?')),row=>assessment(row,'venue-review'),[new Date(now()-365*day).toISOString().slice(0,10)]],
      [db.prepare(assessmentSelect('venue_menus', 'AND v.id>? AND v.updated>=? ORDER BY v.id LIMIT ?')),row=>assessment(row,'venue-menu'),[new Date(now()-365*day).toISOString().slice(0,10)]],
      [db.prepare('SELECT id,payload FROM registered_business_places WHERE id>? ORDER BY id LIMIT ?'),place,[]],
    ];
    for(const [page,project,args] of pages) {
      let last='';while(true){const rows=page.all(last,...args,batchSize);if(!rows.length)break;last=rows.at(-1).id;yield rows.map(project).filter(Boolean);}
    }
    const catalog=parsed(db.prepare("SELECT payload FROM sample_catalog WHERE section='places' AND length(payload)<=2000000").get()?.payload);
    if(Array.isArray(catalog)) for(let start=0;start<catalog.length;start+=batchSize)yield catalog.slice(start,start+batchSize).map(venuePlaceDocument).filter(Boolean);
  }
  return {afterCommand,afterAssessment,documents};
}
