import { createRoomPoll, editRoomPoll, closeRoomPoll, confirmRoomPoll, voteRoomPoll, isPollClosed } from '../../src/together/polls.ts';
import { applyPollActivityApplication, previewPollActivityApplication } from '../../src/together/pollActivityApplication.ts';
import { activityPlaceById, resolveScopedPollPlace } from '../../src/together/activityPlaces.ts';
import { readRoomTask } from '../../src/together/chatEntities.ts';
import { assistantSourceVersion } from '../../src/together/activityAssistant.ts';
import { canEditActivity, roomIdForActivity, roomIdForGroup } from '../../src/together/model.ts';
import { validCalendarDay } from '../../src/together/calendarPlans.ts';
import { createParticipationTools, participationActions } from './participation-tools.mjs';
import { visibleEntry } from './operator-visibility.mjs';

export const workspaceToolActions = new Set([
  'create-poll', 'edit-poll', 'vote-poll', 'close-poll', 'confirm-poll', 'apply-poll', 'create-task', 'task-completion', ...participationActions,
]);

// The caller owns the transaction and publishes its change to the live session feed.
export function createWorkspaceTools(db, { check, allowed, current, id, uuid, text, encode, validate, active, member, setVenueCoordinates, catalogPlaces, shareBusinessPlace, photo }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_tools (
      id TEXT PRIMARY KEY, gid TEXT NOT NULL REFERENCES clubs ON DELETE CASCADE, aid TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('poll','task')), author TEXT REFERENCES users ON DELETE SET NULL,
      assignee TEXT REFERENCES users ON DELETE SET NULL, share TEXT NOT NULL UNIQUE,
      original TEXT NOT NULL, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS workspace_tool_room ON workspace_tools(gid,aid,kind);
    CREATE INDEX IF NOT EXISTS workspace_tool_author ON workspace_tools(author);
    CREATE INDEX IF NOT EXISTS workspace_task_assignee ON workspace_tools(assignee,gid) WHERE kind='task';
  `);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const participation=createParticipationTools(db,{check,allowed,current,id,uuid,encode,scope,photo});
  const read = row => ({ ...JSON.parse(row.payload),
    ...(row.kind === 'poll' && row.author ? { creatorId: row.author } : {}),
    ...(row.kind === 'task' && row.assignee ? { assigneeId: row.assignee } : {}),
  });

  function feed(gid, aid, actorId, access) {
    const scopedRows = access
      ? all("SELECT * FROM workspace_tools WHERE gid=? AND aid=? ORDER BY rowid DESC LIMIT 200", gid, aid)
      : [];
    const assigned = !gid && !aid
      ? all(`SELECT w.* FROM workspace_tools w JOIN people p ON p.gid=w.gid AND p.uid=w.assignee
        JOIN clubs c ON c.id=w.gid WHERE w.kind='task' AND w.assignee=? AND p.status='APPROVED'
        AND json_extract(c.profile,'$.temporaryRoom.trashedAt') IS NULL ORDER BY w.rowid DESC LIMIT 200`, actorId).filter(row=>member(row.gid,actorId))
      : [];
    const tasks = [...scopedRows, ...assigned].filter(row => row.kind === 'task').reverse().map(read);
    const polls = scopedRows.filter(row => row.kind === 'poll').reverse().map(row => {
      const poll = read(row);
      if (!poll.anonymous) return poll;
      // Send aggregates and the viewer's own choices without disclosing any other voter IDs.
      return { ...poll, participantCount: new Set(poll.options.flatMap(option => option.voterIds)).size,
        options: poll.options.map(option => ({ ...option, voteCount: option.voterIds.length,
          voterIds: option.voterIds.filter(uid => uid === actorId) })) };
    });
    return { tasks, polls, ...participation.feed(gid,aid,access) };
  }

  function scope(g, uid, aid, at) {
    const profile = JSON.parse(g.profile);
    const temporary = profile.temporaryRoom;
    const expires = temporary?.expiresAt ? Date.parse(temporary.expiresAt) : Infinity;
    allowed(!profile.archived && !temporary?.closedAt && !temporary?.trashedAt && !(expires <= at.getTime()));
    const row = aid && one('SELECT payload FROM appointments WHERE gid=? AND id=?', g.id, aid);
    if (aid) check(row, 404, 'P0002');
    const activity = row ? JSON.parse(row.payload) : undefined;
    allowed(profile.spaceType !== 'ACTIVITY' || activity);
    if (activity) allowed(active(activity));
    const members = all("SELECT p.uid AS id,u.display_name AS name,p.nickname FROM people p JOIN users u ON u.id=p.uid WHERE p.gid=? AND p.status='APPROVED'", g.id);
    const group = { ...profile, id:g.id, ownerId:g.owner, managerIds:(profile.managerIds ?? []).filter(id=>members.some(person=>person.id===id)), memberIds:members.map(person => person.id),
      memberPresentations:Object.fromEntries(members.map(person=>[person.id,{nickname:person.nickname||person.name,introduction:''}])), sourceKind:'SERVER',
      promotionActivitySnapshots:profile.publicActivities ?? [] };
    return { group, activity, state: { groups:[group], members, activities:activity ? [activity] : [], tasks:[], polls:[] },
      roomId: aid ? roomIdForActivity(aid) : roomIdForGroup(g.id), manager: group.ownerId === uid || group.managerIds.includes(uid) };
  }

  function refs(gid, aid, sources, versions) {
    if (sources === undefined) return undefined;
    check(Array.isArray(sources) && sources.length <= 12 && new Set(sources).size === sources.length && sources.every(uuid));
    for (const key of sources) {
      const row = one(`SELECT e.payload FROM entries e WHERE e.gid=? AND e.aid=? AND e.id=? AND e.kind='messages' AND ${visibleEntry('e')}`,gid,aid,key);
      const message = row && JSON.parse(row.payload);
      current(message && !message.deleted && !message.entity && !message.sharedLocation && message.body.trim() && versions?.[key] === assistantSourceVersion(message.body));
    }
    return sources.length ? sources : undefined;
  }

  function pollInput(d, ctx, aid, actor) {
    const input = d.input;
    check(input && typeof input === 'object' && !Array.isArray(input) && Array.isArray(input.options) && input.options.length <= 12);
    const places = input.options.some(option => option?.placeId) ? catalogPlaces(actor) : [];
    return {
      question: text(input.question,160,true), kind:input.kind, multiple:input.multiple, anonymous:input.anonymous,
      closesAt: input.closesAt === undefined ? undefined : text(input.closesAt,40),
      options:input.options.map(option => {
        check(option && typeof option === 'object' && !Array.isArray(option));
        if (input.kind === 'DATE') return { date:text(option.date || '',10), time:text(option.time || '',5) };
        if (!option.placeId) return { label:text(option.label,160,true) };
        const placeId = text(option.placeId,200,true);
        const place = resolveScopedPollPlace(ctx.state, actor, {
          groupId:ctx.group.id, activityId:aid || undefined, options:[{ id:'candidate',placeId }],
        }, 'candidate', places);
        check(place);
        shareBusinessPlace(actor,ctx.group.id,placeId);
        return { placeId, label:text([place.name,place.address || place.area].filter(Boolean).join(' · ').slice(0,160).replace(/[\ud800-\udbff]$/u,''),160,true) };
      }),
    };
  }

  function record(gid, aid, uid, kind, d, payload, assignee, original = null) {
    validate(kind === 'poll' ? 'polls' : 'tasks', payload);
    const { creatorId, assigneeId, ...data } = payload;
    if (original !== null) {
      run('INSERT INTO workspace_tools (id,gid,aid,kind,author,assignee,share,original,payload) VALUES (?,?,?,?,?,?,?,?,?)',
        d.id,gid,aid,kind,uid,assignee ?? null,d.messageId,original,encode(data,100000));
      const message = { id:d.messageId, roomId:aid ? roomIdForActivity(aid) : roomIdForGroup(gid),
        body:kind === 'poll' ? '함께 고르는 투표를 올렸어요.' : '준비할 일을 올렸어요.', deleted:false, createdAt:new Date().toISOString(),
        entity:{type:kind === 'poll' ? 'POLL' : 'TASK',id:d.id} };
      run("INSERT INTO entries(id,gid,aid,kind,author,payload) VALUES(?,?,?,'messages',?,?)",d.messageId,gid,aid,uid,encode(message));
    } else run('UPDATE workspace_tools SET payload=? WHERE id=?',encode(data,100000),d.id);
  }

  function applyPoll(g, uid, d, ctx, at, poll) {
    const {activity, state} = ctx;
    allowed(activity && canEditActivity(state,uid,activity));
    current(activity.revision === d.activityRevision && poll.revision === d.pollRevision && poll.confirmedOptionId === d.optionId);
    const places = catalogPlaces(uid);
    let reviewed;
    try { reviewed = previewPollActivityApplication(state,uid,{groupId:g.id,activityId:activity.id,pollId:poll.id},places,at); }
    catch { current(false); }
    current(JSON.stringify(reviewed.after) === JSON.stringify(d.after));
    const next = applyPollActivityApplication(state,uid,reviewed,places,at);
    if (reviewed.kind === 'PLACE') setVenueCoordinates(next, activityPlaceById(next,places,next.venuePlaceId));
    validate('activities',next);
    run('UPDATE appointments SET payload=? WHERE gid=? AND id=?',encode(next),g.id,next.id);
    if (ctx.group.publicActivities?.some(item => item.id === next.id)) {
      const profile = JSON.parse(g.profile);
      profile.publicActivities = state.groups[0].promotionActivitySnapshots;
      run('UPDATE clubs SET profile=?,revision=revision+1 WHERE id=?',encode(profile),g.id);
    }
  }

  function command(g, uid, action, d) {
    if(participationActions.has(action)) return participation.command(g,uid,action,d);
    const at = new Date(), aid = d.activityId ?? '', gid = g.id;
    check((aid === '' || id(aid)) && id(d.id));
    const ctx = scope(g,uid,aid,at);
    const {state,activity,manager} = ctx;
    const kind = action === 'create-task' || action === 'task-completion' ? 'task' : 'poll';
    const creating = action === 'create-task' || action === 'create-poll';
    const previous = one('SELECT * FROM workspace_tools WHERE id=? AND gid=? AND aid=? AND kind=?',d.id,gid,aid,kind);
    if (creating) {
      check(uuid(d.messageId));
      const scope = {groupId:gid,...(aid ? {activityId:aid} : {})};
      if (d.activityRevision !== undefined) current(activity && d.activityRevision === activity.revision);
      if (kind === 'task') {
        const title = text(d.title,200,true).trim(), dueDate = d.dueDate || undefined;
        check(!dueDate || typeof dueDate === 'string' && validCalendarDay(dueDate));
        const assigneeId = d.assigneeId || undefined;
        check(!assigneeId || uuid(assigneeId) && member(gid,assigneeId));
        allowed(!assigneeId || assigneeId === uid || manager || activity && canEditActivity(state,uid,activity));
        const sourceMessageIds = refs(gid,aid,d.sourceMessageIds,d.sourceVersions);
        const task = {id:d.id,...scope,title,assigneeId,dueDate,sourceMessageIds,completed:false};
        const original = encode({title,assigneeId,dueDate,sourceMessageIds});
        if (previous) { current(previous.author === uid && previous.share === d.messageId && previous.original === original); return; }
        record(gid,aid,uid,kind,d,task,assigneeId,original);
      } else {
        const input = pollInput(d,ctx,aid,uid), original = encode(input);
        if (previous) { current(previous.author === uid && previous.share === d.messageId && previous.original === original); return; }
        let poll;
        try { poll = createRoomPoll(state,uid,scope,{...input,id:d.id},at); }
        catch { check(false); }
        record(gid,aid,uid,kind,d,poll,null,original);
      }
      return;
    }
    check(previous,404,'P0002');
    if (kind === 'task') {
      const task = read(previous);
      state.tasks.push(task);
      allowed(readRoomTask(state,uid,ctx.roomId,task.id)?.canInteract);
      check(typeof d.completed === 'boolean');
      if (task.completed !== d.completed) {
        task.completed = d.completed;
        record(gid,aid,uid,kind,d,task);
      }
      return;
    }
    const poll = read(previous);
    state.polls.push(poll);
    if (action === 'apply-poll') return applyPoll(g,uid,d,ctx,at,poll);
    const revision = poll.revision;
    if (action === 'vote-poll') {
      allowed(!isPollClosed(poll,at));
      if (d.optionId !== null) {
        const option = poll.options.find(item => item.id === d.optionId);
        check(option && typeof d.selected === 'boolean');
        if (option.voterIds.includes(uid) === d.selected) return;
        check(poll.multiple || d.selected);
      }
      voteRoomPoll(state,uid,poll.id,d.optionId,at);
    } else {
      allowed(previous.author === uid || manager || activity && canEditActivity(state,uid,activity));
      if (action === 'close-poll') closeRoomPoll(state,uid,poll.id,at);
      if (action === 'edit-poll') {
        current(d.revision === revision && !isPollClosed(poll,at) && !poll.options.some(item=>item.voterIds.length));
        const input = pollInput(d,ctx,aid,uid);
        try { editRoomPoll(state,uid,poll.id,input,revision,at); }
        catch { check(false); }
      }
      if (action === 'confirm-poll') {
        check(poll.options.some(option => option.id === d.optionId));
        current(!poll.confirmedOptionId || poll.confirmedOptionId === d.optionId);
        confirmRoomPoll(state,uid,poll.id,d.optionId,at);
      }
    }
    if (revision !== poll.revision) record(gid,aid,uid,kind,d,poll);
  }

  function removeMember(gid, uid) {
    participation.removeMember(gid,uid);
    run("UPDATE workspace_tools SET assignee=NULL,original=json_remove(original,'$.assigneeId') WHERE gid=? AND assignee=? AND kind='task'",gid,uid);
    const polls = all(`SELECT w.* FROM workspace_tools w WHERE gid=? AND kind='poll' AND EXISTS (
      SELECT 1 FROM json_each(w.payload,'$.options') option, json_each(option.value,'$.voterIds') voter WHERE voter.value=?
    )`,gid,uid);
    for (const row of polls) {
      const poll = JSON.parse(row.payload);
      for (const option of poll.options) option.voterIds = option.voterIds.filter(actor => actor !== uid);
      poll.revision++;
      run('UPDATE workspace_tools SET payload=? WHERE id=?',encode(poll),row.id);
    }
  }
  const removeAuthor = uid => {
    run('DELETE FROM workspace_tools WHERE author=?',uid);
    return participation.removeAuthor(uid);
  };
  return { command, feed, removeMember, removeAuthor };
}
