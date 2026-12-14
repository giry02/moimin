begin;

create table public.moimin_appointments (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  group_id text not null references public.moimin_groups(id) on delete cascade,
  lead_id uuid references auth.users(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 160),
  date date, end_date date, start_time time, end_time time,
  meeting_point text not null default '' check (char_length(meeting_point) <= 160),
  description text not null default '' check (char_length(description) <= 4000),
  status text not null default 'PLANNED' check (status in ('PLANNED','CANCELLED','COMPLETED')),
  kind text not null check (kind in ('MEETUP','TRIP')),
  capacity integer check (capacity between 1 and 500),
  venue_place_id text check (char_length(venue_place_id) <= 300),
  cover text not null default '' check (octet_length(cover) <= 800000),
  journey jsonb,
  editor_ids uuid[] not null default '{}',
  revision integer not null default 1,
  created_at timestamptz not null default clock_timestamp(),
  unique (group_id,id),
  check (end_date is null or date is not null and end_date >= date),
  check (start_time is null or date is not null),
  check (end_time is null or start_time is not null and (end_date > date or end_time > start_time))
);
create index moimin_appointments_group_idx on public.moimin_appointments(group_id,created_at desc);

alter table public.moimin_group_messages add column activity_id text;
alter table public.moimin_group_messages add column reactions jsonb not null default '{}';
alter table public.moimin_group_messages add constraint moimin_message_activity_fk
  foreign key (group_id,activity_id) references public.moimin_appointments(group_id,id) on delete cascade;
create index moimin_activity_messages_room_idx on public.moimin_group_messages(activity_id,created_at desc) where activity_id is not null;

create table public.moimin_board_posts (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  group_id text not null references public.moimin_groups(id) on delete cascade,
  activity_id text,
  author_id uuid references auth.users(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 160),
  body text not null check (char_length(btrim(body)) between 1 and 12000),
  category text not null check (category in ('NOTICE','REVIEW','QUESTION','FREE')),
  attachments jsonb not null default '[]',
  place_ratings jsonb not null default '[]',
  created_at timestamptz not null default clock_timestamp(),
  foreign key (group_id,activity_id) references public.moimin_appointments(group_id,id) on delete cascade
);
create index moimin_board_posts_group_idx on public.moimin_board_posts(group_id,created_at desc,id);
create index moimin_board_posts_activity_idx on public.moimin_board_posts(activity_id,created_at desc,id) where activity_id is not null;

create table public.moimin_board_comments (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  post_id text not null references public.moimin_board_posts(id) on delete cascade,
  parent_id text,
  author_id uuid references auth.users(id) on delete set null,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  unique(post_id,id),
  foreign key (post_id,parent_id) references public.moimin_board_comments(post_id,id) on delete cascade
);
create index moimin_board_comments_post_idx on public.moimin_board_comments(post_id,created_at,id);

create table public.moimin_board_likes (
  post_id text not null references public.moimin_board_posts(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  primary key (post_id,actor_id)
);

create table public.moimin_appointment_rsvps (
  activity_id text not null references public.moimin_appointments(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('JOINED','MAYBE','DECLINED')),
  arrived boolean not null default false,
  primary key(activity_id,actor_id)
);

alter table public.moimin_appointments enable row level security;
alter table public.moimin_board_posts enable row level security;
alter table public.moimin_board_comments enable row level security;
alter table public.moimin_board_likes enable row level security;
alter table public.moimin_appointment_rsvps enable row level security;
revoke all on public.moimin_appointments, public.moimin_board_posts, public.moimin_board_comments, public.moimin_board_likes, public.moimin_appointment_rsvps from public, anon, authenticated;

create function public._moimin_safe_photo(p_url text) returns boolean
language sql immutable set search_path=pg_catalog as $$
  select p_url ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$' and octet_length(p_url) <= 800000
$$;

create function public.moimin_workspace_feed(p_group_id text default null, p_activity_id text default null)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with actor as (select public._moimin_actor() as id),
  eligible as (
    select p.group_id
    from public.moimin_group_people p join actor a on p.user_id=a.id
    where p.status='APPROVED' and (p_group_id is null or p_group_id=p.group_id)
      and (p_activity_id is null or exists(select 1 from public.moimin_appointments x where x.group_id=p.group_id and x.id=p_activity_id))
  ),
  appointments as (
    select x.* from public.moimin_appointments x join eligible e on e.group_id=x.group_id
    order by (x.id is not distinct from p_activity_id) desc,x.created_at desc,x.id limit 150
  ),
  posts as (
    select b.* from public.moimin_board_posts b join eligible e on e.group_id=b.group_id
    where (p_group_id is not null or p_activity_id is not null) and (p_activity_id is null or p_activity_id=b.activity_id)
    order by b.created_at desc,b.id limit 80
  )
  select jsonb_build_object(
    'activities', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',x.id,'groupId',x.group_id,'title',x.title,'date',coalesce(x.date::text,''),'endDate',coalesce(x.end_date::text,''),
      'startTime',left(x.start_time::text,5),'endTime',left(x.end_time::text,5),
      'meetingPoint',x.meeting_point,'description',x.description,'status',x.status,'kind',x.kind,'capacity',x.capacity,
      'cover',case when x.id=p_activity_id or x.cover ~ '^https://' then nullif(x.cover,'') end,'venuePlaceId',x.venue_place_id,'revision',x.revision,'journey',case when x.id=p_activity_id then x.journey end,
      'leadId',coalesce(x.lead_id::text,'former-member'),'editorIds',x.editor_ids,
      'participants', (select coalesce(jsonb_object_agg(r.actor_id,r.status),'{}') from public.moimin_appointment_rsvps r
        join public.moimin_group_people p on p.group_id=x.group_id and p.user_id=r.actor_id and p.status='APPROVED'
        where r.activity_id=x.id),
      'arrivedIds', (select coalesce(jsonb_agg(r.actor_id),'[]') from public.moimin_appointment_rsvps r
        join public.moimin_group_people p on p.group_id=x.group_id and p.user_id=r.actor_id and p.status='APPROVED'
        where r.activity_id=x.id and r.arrived)
    ))),'[]') from appointments x),
    'posts', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',b.id,'groupId',b.group_id,'activityId',b.activity_id,'title',b.title,'body',b.body,'category',b.category,
      'authorId',coalesce(b.author_id::text,'former-member'),'createdAt',b.created_at,
      'photoCount',jsonb_array_length(b.attachments),'placeRatings',nullif(b.place_ratings,'[]'),
      'likes',coalesce((select jsonb_agg(l.actor_id) from public.moimin_board_likes l where l.post_id=b.id),'[]'),
      'comments',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',c.id,'parentId',c.parent_id,
        'authorId',coalesce(c.author_id::text,'former-member'),'body',c.body,'createdAt',c.created_at)) order by c.created_at,c.id)
        from public.moimin_board_comments c where c.post_id=b.id),'[]')
    ))),'[]') from posts b),
    'messages', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id',m.id,'roomId','activity:' || m.activity_id,'authorId',coalesce(m.author_id::text,'former-member'),
      'body',case when m.deleted then '' else m.body end,'createdAt',m.created_at,'deleted',m.deleted,
      'stickerId',case when not m.deleted then m.sticker_id end,'replyToMessageId',case when not m.deleted then m.reply_to end,
      'mentions',case when not m.deleted then m.mentions else '[]'::jsonb end,'reactions',case when not m.deleted then m.reactions end
    )) order by m.created_at,m.id),'[]')
    from (select m.* from public.moimin_group_messages m join eligible e on e.group_id=m.group_id
      where m.activity_id=p_activity_id order by m.created_at desc,m.id desc limit 180) m)
  )
$$;

create function public.moimin_board_photos(p_group_id text,p_post_id text)
returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  select coalesce((select b.attachments from public.moimin_board_posts b join public.moimin_group_people p on p.group_id=b.group_id
    where b.id=p_post_id and b.group_id=p_group_id and p.user_id=public._moimin_actor() and p.status='APPROVED'),'[]'::jsonb)
$$;

create function public.moimin_workspace_command(p_group_id text,p_action text,p_data jsonb default '{}')
returns void language plpgsql security definer set search_path=pg_catalog as $$
declare
  actor uuid := public._moimin_actor();
  group_owner uuid;
  item public.moimin_appointments;
  post public.moimin_board_posts;
  activity_key text := nullif(p_data->>'activityId','');
  request_key text := p_data->>'id';
  body_value text := btrim(coalesce(p_data->>'body',''));
  reply_key uuid;
  sticker text;
  mentions jsonb;
  photos jsonb := coalesce(p_data->'attachments','[]'::jsonb);
  ratings jsonb := coalesce(p_data->'placeRatings','[]'::jsonb);
  picture jsonb;
  vote_status text;
  selected_reaction text;
  reaction_members jsonb;
  message_row public.moimin_group_messages;
  selected_editors uuid[];
  requested_capacity integer;
  parent_key text := nullif(p_data->>'parentId','');
  board_category text := p_data->>'category';
  today_in_korea date := (clock_timestamp() at time zone 'Asia/Seoul')::date;
begin
  if actor is null then raise exception 'sign_in_required' using errcode='42501'; end if;
  if p_group_id is null or p_group_id !~ '^[A-Za-z0-9_-]{1,128}$'
    or jsonb_typeof(p_data) is distinct from 'object' or octet_length(p_data::text)>3000000 then
    raise exception 'invalid_group_request' using errcode='22023';
  end if;
  select owner_id into group_owner from public.moimin_groups where id=p_group_id for update;
  if group_owner is null or not exists(select 1 from public.moimin_group_people
     where group_id=p_group_id and user_id=actor and status='APPROVED') then
    raise exception 'membership_required' using errcode='42501';
  end if;
  if activity_key is not null then
    select * into item from public.moimin_appointments where group_id=p_group_id and id=activity_key;
    if item.id is null then raise exception 'appointment_missing' using errcode='P0002'; end if;
  end if;

  if p_action in ('create-appointment','edit-appointment','appointment-status') then
    if p_action='create-appointment' then
      if activity_key is not null then raise exception 'invalid_appointment' using errcode='22023'; end if;
      select * into item from public.moimin_appointments where id=request_key and group_id=p_group_id;
      if item.id is not null and item.lead_id=actor then return; end if;
    else
      if item.id is null then raise exception 'appointment_missing' using errcode='P0002'; end if;
      if actor is distinct from group_owner and actor is distinct from item.lead_id and not (actor=any(item.editor_ids)) then
        raise exception 'editor_required' using errcode='42501';
      end if;
      if item.revision is distinct from (p_data->>'revision')::integer then raise exception 'appointment_changed' using errcode='40001'; end if;
    end if;
    if p_action='appointment-status' then
      update public.moimin_appointments set status=p_data->>'status',revision=revision+1 where id=item.id;
    else
      if p_data->>'cover' is not null and p_data->>'cover' <> ''
        and not coalesce(public._moimin_safe_photo(p_data->>'cover'),false)
        and not (p_data->>'cover' ~ '^https://[^[:space:]]+$' and char_length(p_data->>'cover')<=2000) then
        raise exception 'invalid_photo' using errcode='22023';
      end if;
      if p_data->'journey' is not null and (jsonb_typeof(p_data->'journey') <> 'object' or octet_length((p_data->'journey')::text)>400000) then
        raise exception 'invalid_route' using errcode='22023';
      end if;
      requested_capacity := nullif(p_data->>'capacity','')::integer;
      if p_action='create-appointment' then
        insert into public.moimin_appointments(id,group_id,lead_id,title,date,end_date,start_time,end_time,meeting_point,
          description,kind,capacity,venue_place_id,cover,journey)
        values (request_key,p_group_id,actor,btrim(p_data->>'title'),nullif(p_data->>'date','')::date,
          nullif(p_data->>'endDate','')::date,nullif(p_data->>'startTime','')::time,nullif(p_data->>'endTime','')::time,
          coalesce(p_data->>'meetingPoint',''),coalesce(p_data->>'description',''),p_data->>'kind',
          requested_capacity,nullif(p_data->>'venuePlaceId',''),coalesce(p_data->>'cover',''),p_data->'journey');
      else
        if requested_capacity is not null and requested_capacity < (select count(*) from public.moimin_appointment_rsvps where activity_id=item.id and status='JOINED') then
          raise exception 'appointment_capacity' using errcode='22023';
        end if;
        select coalesce(array_agg(distinct p.user_id),'{}') into selected_editors
          from jsonb_array_elements_text(coalesce(p_data->'editorIds','[]'::jsonb)) as picked(id)
          join public.moimin_group_people p on p.user_id::text=picked.id and p.group_id=p_group_id and p.status='APPROVED';
        update public.moimin_appointments set title=btrim(p_data->>'title'),date=nullif(p_data->>'date','')::date,
          end_date=nullif(p_data->>'endDate','')::date,start_time=nullif(p_data->>'startTime','')::time,end_time=nullif(p_data->>'endTime','')::time,
          meeting_point=coalesce(p_data->>'meetingPoint',''),description=coalesce(p_data->>'description',''),capacity=requested_capacity,
          venue_place_id=nullif(p_data->>'venuePlaceId',''),cover=coalesce(p_data->>'cover',''),editor_ids=selected_editors,
          journey=coalesce(p_data->'journey',journey),revision=revision+1 where id=item.id;
      end if;
    end if;
    -- A public announcement keeps its reviewed copy until the owner republishes it.
    if item.id is not null then
      update public.moimin_groups set public_activities=coalesce((select jsonb_agg(a) from jsonb_array_elements(public_activities) a where a->>'id'<>item.id),'[]'),revision=revision+1
        where id=p_group_id and exists(select 1 from jsonb_array_elements(public_activities) a where a->>'id'=item.id);
    end if;
    return;
  end if;

  if p_action='send' then
    if item.id is null or item.status <> 'PLANNED' or coalesce(item.end_date,item.date,today_in_korea)<today_in_korea then
      raise exception 'appointment_read_only' using errcode='42501';
    end if;
    reply_key := nullif(p_data->>'replyTo','')::uuid;
    sticker := nullif(p_data->>'stickerId','');
    mentions := coalesce(p_data->'mentions','[]'::jsonb);
    if (reply_key is not null and not exists(select 1 from public.moimin_group_messages where group_id=p_group_id and activity_id=item.id and id=reply_key and not deleted))
      or (sticker is not null and sticker !~ '^[a-z0-9-]{1,80}$') or (body_value='' and sticker is null)
      or jsonb_typeof(mentions) is distinct from 'array' or octet_length(mentions::text)>4096 then
      raise exception 'invalid_message' using errcode='22023';
    end if;
    insert into public.moimin_group_messages(id,group_id,activity_id,author_id,body,reply_to,sticker_id,mentions)
    values (request_key::uuid,p_group_id,item.id,actor,body_value,reply_key,sticker,mentions) on conflict (id) do nothing;
  elsif p_action='message-reaction' then
    selected_reaction := p_data->>'emoji';
    if selected_reaction is null or char_length(selected_reaction) not between 1 and 12 or jsonb_typeof(p_data->'selected') <> 'boolean' then
      raise exception 'invalid_message' using errcode='22023';
    end if;
    if item.id is not null and (item.status <> 'PLANNED' or coalesce(item.end_date,item.date,today_in_korea)<today_in_korea) then
      raise exception 'appointment_read_only' using errcode='42501';
    end if;
    select * into message_row from public.moimin_group_messages
      where id=request_key::uuid and group_id=p_group_id and activity_id is not distinct from activity_key and not deleted for update;
    if message_row.id is null then raise exception 'message_missing' using errcode='P0002'; end if;
    if not (message_row.reactions ? selected_reaction) and (select count(*) from jsonb_object_keys(message_row.reactions))>=16 then
      raise exception 'invalid_message' using errcode='22023';
    end if;
    reaction_members := coalesce(message_row.reactions->selected_reaction,'[]');
    reaction_members := coalesce((select jsonb_agg(v) from jsonb_array_elements_text(reaction_members) v where v<>actor::text),'[]');
    if (p_data->>'selected')::boolean then reaction_members := reaction_members || to_jsonb(actor::text); end if;
    if reaction_members='[]' then
      update public.moimin_group_messages set reactions=reactions-selected_reaction where id=message_row.id;
    else
      update public.moimin_group_messages set reactions=jsonb_set(reactions,array[selected_reaction],reaction_members) where id=message_row.id;
    end if;
  elsif p_action in ('rsvp','arrival') then
    if item.id is null or item.status <> 'PLANNED' or coalesce(item.end_date,item.date,today_in_korea)<today_in_korea then
      raise exception 'appointment_read_only' using errcode='42501';
    end if;
    if p_action='arrival' then
      if item.date is distinct from today_in_korea then raise exception 'arrival_not_today' using errcode='22023'; end if;
      update public.moimin_appointment_rsvps set arrived=true where activity_id=item.id and actor_id=actor and status='JOINED';
      if not found then raise exception 'attendance_required' using errcode='42501'; end if;
    else
      vote_status := p_data->>'status';
      if vote_status='JOINED' and item.capacity is not null and item.capacity <=
        (select count(*) from public.moimin_appointment_rsvps where activity_id=item.id and status='JOINED' and actor_id<>actor) then
        raise exception 'appointment_capacity' using errcode='22023';
      end if;
      insert into public.moimin_appointment_rsvps(activity_id,actor_id,status) values (item.id,actor,vote_status)
      on conflict (activity_id,actor_id) do update set status=excluded.status,
        arrived=case when excluded.status='JOINED' then moimin_appointment_rsvps.arrived else false end;
    end if;
  elsif p_action='post' then
    if item.status='CANCELLED' or board_category='NOTICE' and actor is distinct from group_owner and actor is distinct from item.lead_id then
      raise exception 'board_write_denied' using errcode='42501';
    end if;
    if jsonb_typeof(photos) is distinct from 'array' or jsonb_typeof(ratings) is distinct from 'array'
      or jsonb_array_length(photos)>4 or octet_length(photos::text)>2200000
      or jsonb_array_length(ratings)>8 or (board_category<>'REVIEW' and ratings<>'[]') then
      raise exception 'invalid_post' using errcode='22023';
    end if;
    for picture in select value from jsonb_array_elements(photos) loop
      if jsonb_typeof(picture) is distinct from 'object' or not coalesce(public._moimin_safe_photo(picture->>'url'),false)
        or not coalesce((picture->>'id') ~ '^[A-Za-z0-9_-]{1,128}$',false) or coalesce(char_length(picture->>'caption'),301)>300
        or exists(select 1 from jsonb_object_keys(picture) k where k not in ('id','url','caption')) then
        raise exception 'invalid_photo' using errcode='22023';
      end if;
    end loop;
    if (select count(distinct v->>'id') from jsonb_array_elements(photos) v)<>jsonb_array_length(photos)
      or (select count(distinct v->>'placeId') from jsonb_array_elements(ratings) v)<>jsonb_array_length(ratings) then
      raise exception 'invalid_post' using errcode='22023';
    end if;
    for picture in select value from jsonb_array_elements(ratings) loop
      if jsonb_typeof(picture) is distinct from 'object' or not coalesce((picture->>'rating') ~ '^[1-5]$',false)
        or jsonb_typeof(picture->'rating') is distinct from 'number'
        or coalesce(char_length(btrim(picture->>'placeName')),0) not between 1 and 300
        or coalesce(char_length(btrim(picture->>'placeId')),0) not between 1 and 300
        or exists(select 1 from jsonb_object_keys(picture) k where k not in ('placeId','placeName','rating')) then
        raise exception 'invalid_post' using errcode='22023';
      end if;
    end loop;
    insert into public.moimin_board_posts(id,group_id,activity_id,author_id,title,body,category,attachments,place_ratings)
    values (request_key,p_group_id,item.id,actor,btrim(p_data->>'title'),body_value,board_category,photos,ratings)
    on conflict (id) do nothing;
  elsif p_action in ('comment','like') then
    select * into post from public.moimin_board_posts where id=p_data->>'postId' and group_id=p_group_id;
    if post.id is null then raise exception 'post_missing' using errcode='P0002'; end if;
    if exists(select 1 from public.moimin_appointments a where a.id=post.activity_id and a.status='CANCELLED') then
      raise exception 'board_write_denied' using errcode='42501';
    end if;
    if p_action='like' then
      if (p_data->>'selected')::boolean then
        insert into public.moimin_board_likes(post_id,actor_id) values (post.id,actor) on conflict do nothing;
      else
        delete from public.moimin_board_likes where post_id=post.id and actor_id=actor;
      end if;
    else
      if parent_key is not null and not exists(select 1 from public.moimin_board_comments c where c.id=parent_key and c.post_id=post.id and c.parent_id is null) then
        raise exception 'invalid_reply' using errcode='22023';
      end if;
      if exists(select 1 from public.moimin_board_comments c where c.id=request_key and c.author_id=actor and c.post_id=post.id) then return; end if;
      if (select count(*) from public.moimin_board_comments c where c.post_id=post.id)>=200 then
        raise exception 'post_comment_limit' using errcode='22023';
      end if;
      insert into public.moimin_board_comments(id,post_id,parent_id,author_id,body)
      values (request_key,post.id,parent_key,actor,body_value);
    end if;
  else
    raise exception 'invalid_workspace_action' using errcode='22023';
  end if;
end
$$;

revoke all on function public._moimin_safe_photo(text), public.moimin_workspace_feed(text,text),
  public.moimin_board_photos(text,text), public.moimin_workspace_command(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.moimin_workspace_feed(text,text), public.moimin_board_photos(text,text),
  public.moimin_workspace_command(text,text,jsonb) to authenticated;

-- The original group-wide conversation must ignore appointment messages.
create or replace function public.moimin_group_feed(p_group_id text default null)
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
        'mentions', case when not m.deleted then m.mentions else '[]'::jsonb end, 'reactions', m.reactions)
        order by m.created_at,m.id)
      from (select * from public.moimin_group_messages m where m.group_id = g.id and m.activity_id is null order by m.created_at desc,m.id desc limit 180) m
    ), '[]'::jsonb) else '[]'::jsonb end
  )), '[]'::jsonb) from visible g;
$$;

create or replace function public.moimin_group_command(p_group_id text, p_action text, p_data jsonb default '{}'::jsonb)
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
    if (reply_id is not null and not exists(select 1 from public.moimin_group_messages where group_id=p_group_id and activity_id is null and id=reply_id and not deleted))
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
      where group_id=p_group_id and activity_id is null and id=(p_data->>'id')::uuid and (author_id=actor or item.owner_id=actor);
  else
    raise exception 'invalid_group_action' using errcode = '22023';
  end if;
end;
$$;

commit;
