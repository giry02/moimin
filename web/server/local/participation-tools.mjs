import { createRoomGame, rerunRoomGame, isTogetherGame } from '../../src/together/roomGames.ts';
import { createRoomChallenge, joinRoomChallenge, leaveRoomChallenge, certifyRoomChallenge, closeRoomChallenge, challengeCanClose, isTogetherChallenge, isChallengePhoto } from '../../src/together/challenges.ts';
import { isSafeTogetherImageUrl } from '../../src/together/contentMedia.ts';
import { roomIdForGroup, roomIdForActivity } from '../../src/together/model.ts';

export const participationActions = new Set([
  'create-game', 'rerun-game', 'create-challenge', 'join-challenge', 'leave-challenge', 'certify-challenge', 'close-challenge',
]);

export function createParticipationTools(db, {check, allowed, current, id, uuid, encode, scope, photo}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_participation (
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, aid TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('game','challenge')), author TEXT REFERENCES users ON DELETE SET NULL,
      share TEXT NOT NULL UNIQUE, original TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS room_participation_scope ON room_participation(gid,aid,kind);
  `);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const read=row=>JSON.parse(row.payload);
  const kindOf=action=>action.endsWith('-game')?'game':'challenge';

  function feed(gid,aid,access) {
    const records=kind=>access ? all('SELECT payload FROM room_participation WHERE gid=? AND aid=? AND kind=? ORDER BY rowid DESC LIMIT 200',gid,aid,kind).reverse().map(read) : [];
    return {games:records('game'),challenges:records('challenge')};
  }

  function store(gid,aid,uid,kind,d,payload,original) {
    check(kind==='game'?isTogetherGame(payload):isTogetherChallenge(payload));
    if (original===undefined) {
      run('UPDATE room_participation SET payload=? WHERE id=?',encode(payload,100000),d.id);
      return;
    }
    current(!one('SELECT 1 FROM room_participation WHERE id=? OR share=?',d.id,d.messageId));
    current(!one('SELECT 1 FROM entries WHERE id=?',d.messageId));
    run('INSERT INTO room_participation VALUES(?,?,?,?,?,?,?,?)',d.id,gid,aid,kind,uid,d.messageId,original,encode(payload,100000));
    const message={id:d.messageId,roomId:aid?roomIdForActivity(aid):roomIdForGroup(gid),
      body:kind==='game'?'함께 놀기 결과를 올렸어요.':'함께할 챌린지를 올렸어요.',deleted:false,createdAt:new Date().toISOString(),
      entity:{type:kind==='game'?'GAME':'CHALLENGE',id:d.id}};
    run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'messages',?,?)",d.messageId,gid,aid,uid,encode(message));
  }

  function command(g,uid,action,d) {
    const gid=g.id, aid=d.activityId ?? '', at=new Date();
    check((!aid || id(aid)) && id(d.id));
    const {state}=scope(g,uid,aid,at);
    const room={groupId:gid,...(aid?{activityId:aid}:{})};
    const kind=kindOf(action), creating=['create-game','rerun-game','create-challenge'].includes(action);
    const previous=one('SELECT * FROM room_participation WHERE id=? AND gid=? AND aid=? AND kind=?',d.id,gid,aid,kind);
    if (creating) {
      check(uuid(d.messageId));
      if (action==='rerun-game') check(id(d.previousId) && d.previousId!==d.id);
      else check(d.input && typeof d.input==='object' && !Array.isArray(d.input) && d.input.id===d.id);
      const original=encode(action==='rerun-game'?{previousId:d.previousId}:d.input,16000);
      if (previous) { current(previous.author===uid && previous.share===d.messageId && previous.original===original); return; }
      current(one('SELECT count(*) n FROM room_participation WHERE gid=? AND aid=? AND kind=?',gid,aid,kind).n<200);
      let result;
      if (action==='rerun-game') {
        const source=one("SELECT payload FROM room_participation WHERE gid=? AND aid=? AND id=? AND kind='game'",gid,aid,d.previousId);
        check(source,404,'P0002');
        state.games=[read(source)];
      }
      try {
        if (action==='create-game') result=createRoomGame(state,uid,room,d.input,at);
        else if (action==='rerun-game') result=rerunRoomGame(state,uid,d.previousId,at,undefined,d.id);
        else { createRoomChallenge(state,uid,room,d.input,at); result=state.challenges[0]; }
      } catch { check(false); }
      store(gid,aid,uid,kind,d,result,original);
      return;
    }
    check(previous,404,'P0002');
    const challenge=read(previous);
    state.challenges=[challenge];
    if (action==='close-challenge') allowed(challengeCanClose(state,uid,challenge));
    const revision=challenge.revision;
    let certificationId;
    if (action==='certify-challenge' && d.input?.photo!==undefined) {
      check(isChallengePhoto(d.input.photo) && isSafeTogetherImageUrl(d.input.photo.dataUrl) && d.input.photo.dataUrl.startsWith('data:'));
    }
    try {
      if (action==='join-challenge') joinRoomChallenge(state,uid,room,d.id,at);
      else if (action==='leave-challenge') leaveRoomChallenge(state,uid,room,d.id,at);
      else if (action==='close-challenge') closeRoomChallenge(state,uid,room,d.id,at);
      else certificationId=certifyRoomChallenge(state,uid,room,d.id,d.input,at);
    } catch { check(false); }
    if(certificationId && d.input.photo) {
      const certification=challenge.certifications.find(item=>item.id===certificationId);
      certification.photo.dataUrl=photo(gid,uid,'challenge:'+d.id,certification.photo.dataUrl);
    }
    if (challenge.revision!==revision) store(gid,aid,uid,kind,d,challenge);
  }

  function removeMember(gid,uid) {
    for(const row of all("SELECT * FROM room_participation WHERE gid=? AND kind='challenge' AND EXISTS(SELECT 1 FROM json_each(payload,'$.participantIds') WHERE value=?)",gid,uid)) {
      const challenge=read(row);
      challenge.participantIds=challenge.participantIds.filter(member=>member!==uid);
      challenge.revision++;
      run('UPDATE room_participation SET payload=? WHERE id=?',encode(challenge,100000),row.id);
    }
  }

  function removeAuthor(uid) {
    const rows=all(`SELECT * FROM room_participation WHERE author=? OR
      (kind='game' AND EXISTS(SELECT 1 FROM json_each(payload,'$.members') WHERE json_extract(value,'$.id')=?)) OR
      (kind='challenge' AND (EXISTS(SELECT 1 FROM json_each(payload,'$.participantIds') WHERE value=?) OR
        EXISTS(SELECT 1 FROM json_each(payload,'$.certifications') WHERE json_extract(value,'$.userId')=?)))`,uid,uid,uid,uid);
    for(const row of rows) {
      if(row.author===uid) {
        if(row.kind==='challenge') run('DELETE FROM media WHERE gid=? AND ref=?',row.gid,'challenge:'+row.id);
        run('DELETE FROM room_participation WHERE id=?',row.id);
        continue;
      }
      const item=read(row);
      if(row.kind==='challenge') {
        item.participantIds=item.participantIds.filter(member=>member!==uid);
        item.certifications=item.certifications.filter(cert=>cert.userId!==uid);
        item.revision++;
      } else {
        const index=item.members.findIndex(person=>person.id===uid);
        const replacement='former-player-'+(index+1);
        item.members[index]={id:replacement,name:'탈퇴 회원'};
        if(item.type==='DRAW' && item.result.memberId===uid) item.result.memberId=replacement;
        if(item.type==='WHEEL' && item.source==='MEMBERS') item.options[index].label='탈퇴 회원';
        if(item.type==='LADDER') for(const assignment of item.result.assignments) if(assignment.memberId===uid) assignment.memberId=replacement;
      }
      check(row.kind==='game'?isTogetherGame(item):isTogetherChallenge(item));
      run('UPDATE room_participation SET payload=?,original=? WHERE id=?',encode(item,100000),encode({}),row.id);
    }
    return [...new Set(rows.map(row=>row.gid))].map(gid=>({gid}));
  }
  return {feed,command,removeMember,removeAuthor};
}
