-- Moimin's public directory and member-only group conversations.
-- Backing tables are RPC-only. All identities are obtained from the verified JWT.
begin;

create table public.moimin_groups (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  kind text not null check (kind in ('FAMILY','FRIENDS','HOBBY','GUIDE')),
  region text not null check (char_length(btrim(region)) between 1 and 80),
  introduction text not null check (char_length(btrim(introduction)) between 1 and 2000),
  cover text not null default '' check (char_length(cover) <= 1000),
  discovery jsonb not null,
  public_activities jsonb not null default '[]',
  published boolean not null default true,
  revision integer not null default 1,
  created_at timestamptz not null default clock_timestamp()
);

create table public.moimin_group_people (
  group_id text not null references public.moimin_groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('PENDING','APPROVED','DECLINED','BLOCKED')),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  nickname text not null default '' check (char_length(nickname) <= 30),
  message text not null default '' check (char_length(message) <= 500),
  requested_at timestamptz not null default clock_timestamp(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  join_mode text not null check (join_mode in ('DIRECT','APPROVAL')),
  primary key (group_id, user_id)
);
create index moimin_group_people_user_idx on public.moimin_group_people(user_id, status, group_id);

create table public.moimin_group_messages (
  id uuid primary key,
  group_id text not null references public.moimin_groups(id) on delete cascade,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (char_length(body) <= 4000),
  reply_to uuid references public.moimin_group_messages(id) on delete set null,
  sticker_id text,
  mentions jsonb not null default '[]',
  created_at timestamptz not null default clock_timestamp(),
  deleted boolean not null default false,
  check (deleted or body ~ '[^[:space:]]' or sticker_id is not null)
);
create index moimin_group_messages_room_idx on public.moimin_group_messages(group_id, created_at desc, id);

alter table public.moimin_groups enable row level security;
alter table public.moimin_group_people enable row level security;
alter table public.moimin_group_messages enable row level security;
revoke all on public.moimin_groups, public.moimin_group_people, public.moimin_group_messages from public, anon, authenticated;

create function public._moimin_actor()
returns uuid language sql stable set search_path = pg_catalog as $$
  select case when auth.jwt()->>'is_anonymous' = 'true' then null::uuid else auth.uid() end;
$$;

create function public.moimin_group_feed(p_group_id text default null)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  with actor as (select public._moimin_actor() as id),
  visible as (
    select g.*, a.id as actor_id, (g.owner_id = a.id) as is_owner, (p.status = 'APPROVED') as is_member
    from public.moimin_groups g cross join actor a
    left join public.moimin_group_people p on p.group_id = g.id and p.user_id = a.id
    where (p_group_id is null or p_group_id = g.id)
      and (g.owner_id = a.id or p.status = 'APPROVED' or (g.published and p.status is distinct from 'BLOCKED'))
    order by (g.owner_id = a.id or p.status = 'APPROVED') desc nulls last, g.created_at desc, g.id
    limit 300
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'ownerId', g.owner_id, 'name', g.name, 'kind', g.kind, 'region', g.region,
    'introduction', g.introduction, 'cover', g.cover, 'discovery', g.discovery,
    'published', g.published, 'revision', g.revision, 'createdAt', g.created_at,
    'publicActivities', case when g.published or g.is_member then g.public_activities else '[]'::jsonb end,
    'memberCount', (select count(*) from public.moimin_group_people p where p.group_id = g.id and p.status = 'APPROVED'),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', p.user_id, 'name',
        case when g.kind in ('HOBBY','GUIDE') then coalesce(nullif(p.nickname,''),'모임원') else p.name end))
      from public.moimin_group_people p where p.group_id = g.id and p.status = 'APPROVED' and (g.is_member or p.user_id = g.actor_id)), '[]'::jsonb),
    'blockedMemberIds', case when g.is_owner then coalesce((select jsonb_agg(p.user_id)
      from public.moimin_group_people p where p.group_id = g.id and p.status = 'BLOCKED'), '[]'::jsonb) else '[]'::jsonb end,
    'applications', coalesce((select jsonb_agg(jsonb_build_object(
      'id', g.id || ':' || p.user_id, 'groupId', g.id, 'userId', p.user_id, 'name', coalesce(nullif(p.nickname,''),p.name),
      'status', case when p.status = 'BLOCKED' then 'DECLINED' else p.status end,
      'message', p.message, 'createdAt', p.requested_at, 'decidedAt', p.decided_at, 'decidedBy', p.decided_by, 'joinMode', p.join_mode))
      from public.moimin_group_people p where p.group_id = g.id and p.user_id <> g.owner_id
      and (g.is_owner or p.user_id = g.actor_id)), '[]'::jsonb),
    'messages', case when g.is_member and p_group_id is not null then coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'roomId', 'group:' || g.id, 'authorId', coalesce(m.author_id::text,'former-member'),
        'body', case when m.deleted then '' else m.body end, 'createdAt', m.created_at, 'deleted', m.deleted,
        'stickerId', case when not m.deleted then m.sticker_id end, 'replyToMessageId', case when not m.deleted then m.reply_to end,
        'mentions', case when not m.deleted then m.mentions else '[]'::jsonb end)
        order by m.created_at,m.id)
      from (select * from public.moimin_group_messages m where m.group_id = g.id order by m.created_at desc,m.id desc limit 180) m
    ), '[]'::jsonb) else '[]'::jsonb end
  )), '[]'::jsonb) from visible g;
$$;

create function public.moimin_group_command(p_group_id text, p_action text, p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := public._moimin_actor();
  actor_name text := coalesce(nullif(left(btrim(auth.jwt()->'user_metadata'->>'display_name'),80),''), '모임 멤버');
  item public.moimin_groups;
  membership public.moimin_group_people;
  target uuid;
  next_status text;
  mode text;
  request_id uuid;
  reply_id uuid;
  sticker text;
  mentions jsonb;
  profile jsonb;
  schedule jsonb;
  venue jsonb;
begin
  if actor is null then raise exception 'sign_in_required' using errcode = '42501'; end if;
  if p_group_id is null or p_group_id !~ '^[A-Za-z0-9_-]{1,128}$'
      or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text) > 65536 then
    raise exception 'invalid_group_request' using errcode = '22023';
  end if;
  select * into item from public.moimin_groups where id = p_group_id for update;
  if p_action = 'publish' then
    profile := p_data->'discovery';
    schedule := p_data->'publicActivities';
    if not (p_data ?& array['name','kind','introduction','region','cover','discovery','publicActivities','revision'])
      or jsonb_typeof(profile) is distinct from 'object' or jsonb_typeof(schedule) is distinct from 'array'
      or not (profile ?& array['topics','district','style','recruitment','welcome','joinGuide','joinMode'])
      or exists(select 1 from jsonb_object_keys(profile) k where k not in ('topics','subtopics','district','neighborhood','style','recruitment','welcome','joinGuide','joinMode'))
      or profile->>'joinMode' not in ('DIRECT','APPROVAL') or profile->>'recruitment' not in ('OPEN','PAUSED')
      or profile->>'style' not in ('NEIGHBORHOOD','DESTINATION') or jsonb_typeof(profile->'topics') is distinct from 'array'
      or char_length(profile->>'district') > 80 or char_length(profile->>'neighborhood') > 100
      or char_length(profile->>'welcome') > 500 or char_length(profile->>'joinGuide') > 2000
      or (p_data->>'cover' <> '' and p_data->>'cover' !~ '^https://') then
      raise exception 'invalid_public_group' using errcode = '22023';
    end if;
    if jsonb_array_length(profile->'topics') not between 1 and 16 or jsonb_array_length(schedule) > 30 then
      raise exception 'invalid_public_group' using errcode = '22023';
    end if;
    for venue in select value from jsonb_array_elements(schedule) loop
      if jsonb_typeof(venue) <> 'object'
        or not (venue ?& array['id','groupId','title','date','endDate','description','status'])
        or exists(select 1 from jsonb_object_keys(venue) k where k not in ('id','groupId','title','date','endDate','description','status','kind','startTime','endTime'))
        or venue->>'groupId' is distinct from p_group_id or venue->>'id' !~ '^[A-Za-z0-9_-]{1,128}$'
        or char_length(venue->>'title') not between 1 and 160 or char_length(venue->>'description') > 2000
        or venue->>'status' not in ('PLANNED','COMPLETED') then
        raise exception 'invalid_public_appointment' using errcode = '22023';
      end if;
    end loop;

    if item.id is null then
      if (p_data->>'revision')::integer is distinct from 0 then raise exception 'group_changed' using errcode = '40001'; end if;
      insert into public.moimin_groups (id,owner_id,name,kind,region,introduction,cover,discovery,public_activities)
      values (p_group_id,actor,p_data->>'name',p_data->>'kind',p_data->>'region',p_data->>'introduction',p_data->>'cover',profile,schedule);
      insert into public.moimin_group_people (group_id,user_id,status,name,nickname,join_mode)
      values (p_group_id,actor,'APPROVED',actor_name,coalesce(p_data->>'nickname',''),'DIRECT');
    else
      if item.owner_id <> actor then raise exception 'owner_required' using errcode = '42501'; end if;
      if item.revision is distinct from (p_data->>'revision')::integer then raise exception 'group_changed' using errcode = '40001'; end if;
      update public.moimin_groups set name=p_data->>'name',kind=p_data->>'kind',region=p_data->>'region',
        introduction=p_data->>'introduction',cover=p_data->>'cover',discovery=profile,public_activities=schedule,
        published=true,revision=revision+1 where id=p_group_id;
      if p_data ? 'nickname' then
        update public.moimin_group_people set nickname=coalesce(p_data->>'nickname','') where group_id=p_group_id and user_id=actor;
      end if;
    end if;
    return;
  end if;

  if item.id is null then raise exception 'group_unavailable' using errcode = 'P0002'; end if;
  select * into membership from public.moimin_group_people where group_id=p_group_id and user_id=actor;
  if p_action = 'join' then
    mode := item.discovery->>'joinMode';
    if membership.status = 'APPROVED' then return; end if;
    if not item.published or item.discovery->>'recruitment' <> 'OPEN' or membership.status = 'BLOCKED' then
      raise exception 'joining_unavailable' using errcode = '42501';
    end if;
    if item.revision is distinct from (p_data->>'revision')::integer or mode is distinct from p_data->>'joinMode' then
      raise exception 'group_changed' using errcode = '40001';
    end if;
    if membership.status = 'PENDING' and mode = 'APPROVAL' then return; end if;
    next_status := case when mode = 'DIRECT' then 'APPROVED' else 'PENDING' end;
    insert into public.moimin_group_people (group_id,user_id,status,name,nickname,message,join_mode,decided_at,decided_by)
    values (p_group_id,actor,next_status,actor_name,coalesce(p_data->>'nickname',''),coalesce(p_data->>'message',''),mode,
      case when next_status='APPROVED' then clock_timestamp() end, case when next_status='APPROVED' then actor end)
    on conflict (group_id,user_id) do update set status=excluded.status,name=excluded.name,nickname=excluded.nickname,
      message=excluded.message,join_mode=excluded.join_mode,requested_at=clock_timestamp(),decided_at=excluded.decided_at,decided_by=excluded.decided_by;
  elsif p_action = 'withdraw' then
    delete from public.moimin_group_people where group_id=p_group_id and user_id=actor and status='PENDING';
  elsif p_action in ('approve','decline','block','unblock','unpublish') then
    if item.owner_id <> actor then raise exception 'owner_required' using errcode = '42501'; end if;
    if p_action = 'unpublish' then
      update public.moimin_groups set published=false,revision=revision+1 where id=p_group_id and published;
      return;
    end if;
    target := (p_data->>'userId')::uuid;
    if target is null or target = actor then raise exception 'invalid_member' using errcode = '22023'; end if;
    update public.moimin_group_people set status=case p_action when 'approve' then 'APPROVED' when 'block' then 'BLOCKED' else 'DECLINED' end,
      decided_at=clock_timestamp(),decided_by=actor where group_id=p_group_id and user_id=target
      and case p_action when 'block' then status='APPROVED' when 'unblock' then status='BLOCKED' else status='PENDING' end;
  elsif p_action = 'send' then
    if membership.status is distinct from 'APPROVED' then raise exception 'membership_required' using errcode = '42501'; end if;
    request_id := (p_data->>'id')::uuid;
    reply_id := nullif(p_data->>'replyTo','')::uuid;
    sticker := nullif(p_data->>'stickerId','');
    mentions := coalesce(p_data->'mentions','[]'::jsonb);
    if (reply_id is not null and not exists(select 1 from public.moimin_group_messages where group_id=p_group_id and id=reply_id and not deleted))
      or (sticker is not null and sticker !~ '^[a-z0-9-]{1,80}$')
      or jsonb_typeof(mentions) <> 'array' or octet_length(mentions::text) > 4096 then
      raise exception 'invalid_message' using errcode = '22023';
    end if;
    insert into public.moimin_group_messages (id,group_id,author_id,body,reply_to,sticker_id,mentions)
    values (request_id,p_group_id,actor,coalesce(p_data->>'body',''),reply_id,sticker,mentions)
    on conflict (id) do nothing;
  elsif p_action = 'delete-message' then
    if membership.status is distinct from 'APPROVED' then raise exception 'membership_required' using errcode = '42501'; end if;
    update public.moimin_group_messages set deleted=true,body='',reply_to=null,sticker_id=null,mentions='[]'::jsonb
      where group_id=p_group_id and id=(p_data->>'id')::uuid and (author_id=actor or item.owner_id=actor);
  else
    raise exception 'invalid_group_action' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public._moimin_actor() from public, anon, authenticated;
revoke all on function public.moimin_group_feed(text) from public, anon, authenticated;
revoke all on function public.moimin_group_command(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.moimin_group_feed(text) to anon, authenticated;
grant execute on function public.moimin_group_command(text,text,jsonb) to authenticated;
commit;
