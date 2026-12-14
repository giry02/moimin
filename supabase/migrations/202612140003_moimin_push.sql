-- Per-device Web Push. The queue contains no message bodies or account profile data.
begin;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create schema if not exists moimin_private;
revoke all on schema moimin_private from public, anon, authenticated;

create table moimin_private.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  muted_rooms text[] not null default '{}',
  updated_at timestamptz not null default clock_timestamp()
);
create index moimin_push_subscriptions_user on moimin_private.push_subscriptions (user_id, updated_at desc);

create table moimin_private.push_queue (
  subscription_id uuid not null references moimin_private.push_subscriptions(id) on delete cascade,
  group_id text not null references public.moimin_groups(id) on delete cascade,
  room_id text not null,
  event_id uuid not null,
  ready_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '15 minutes',
  attempts smallint not null default 0,
  lease uuid,
  primary key (subscription_id, room_id)
);
create index moimin_push_queue_due on moimin_private.push_queue (ready_at);
alter table moimin_private.push_subscriptions enable row level security;
alter table moimin_private.push_queue enable row level security;

create function moimin_private.push_valid_rooms(p_rooms text[])
returns boolean language sql immutable set search_path = pg_catalog as $$
  select coalesce(cardinality(p_rooms), 0) <= 500 and not exists (
    select from unnest(p_rooms) room_id where room_id is null or room_id !~ '^(group|activity):[A-Za-z0-9_-]{1,128}$'
  );
$$;

create function public.moimin_push_register(p_endpoint text, p_muted_rooms text[] default '{}')
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := public._moimin_actor();
  registered uuid;
begin
  if actor is null then raise exception 'sign_in_required' using errcode = '42501'; end if;
  if p_endpoint is null or length(p_endpoint) > 2048 or p_endpoint ~ '[[:space:]#]' or strpos(p_endpoint, chr(92)) > 0
    or p_endpoint !~ '^https://(fcm\.googleapis\.com/(fcm/send|wp)/|updates\.push\.services\.mozilla\.com/wpush/v[12]/|([a-z0-9-]+\.)?webpush\.push\.apple\.com/|[a-z0-9-]+\.notify\.windows\.com/w/).+'
    or not moimin_private.push_valid_rooms(p_muted_rooms) then
    raise exception 'invalid_push_subscription' using errcode = '22023';
  end if;
  -- Serialise registrations by user, so concurrent devices cannot bypass the active device cap.
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 558031));
  insert into moimin_private.push_subscriptions (user_id, endpoint, muted_rooms)
  values (actor, p_endpoint, coalesce(p_muted_rooms, '{}'))
  on conflict (endpoint) do update set updated_at=clock_timestamp(), muted_rooms=excluded.muted_rooms
    where push_subscriptions.user_id=actor returning id into registered;
  if registered is null then raise exception 'push_endpoint_already_registered' using errcode = '42501'; end if;
  delete from moimin_private.push_subscriptions s where s.user_id=actor and s.id<>registered and s.id not in (
    select id from moimin_private.push_subscriptions where user_id=actor and id<>registered order by updated_at desc,id limit 7
  );
  return registered;
end;
$$;

create function public.moimin_push_remove(p_subscription_id uuid)
returns void language sql security definer set search_path = pg_catalog as $$
  delete from moimin_private.push_subscriptions where id=p_subscription_id and user_id=public._moimin_actor();
$$;

create function public.moimin_push_sync_muted(p_subscription_id uuid, p_room_ids text[])
returns void language sql security definer set search_path = pg_catalog as $$
  update moimin_private.push_subscriptions set muted_rooms=coalesce(p_room_ids, '{}')
  where id=p_subscription_id and user_id=public._moimin_actor() and moimin_private.push_valid_rooms(p_room_ids);
$$;

-- Only a deployer can set the Vault values. The HTTP queue contains a short-lived HMAC,
-- so a database development role never sees the dispatch secret in request headers.
create function moimin_private.push_kick()
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  project_url text;
  secret text;
  timestamp_text text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('moimin-push-worker',0)) then return; end if;
  if not exists (select from moimin_private.push_queue where ready_at<=clock_timestamp() and expires_at>clock_timestamp()) then return; end if;
  select decrypted_secret into project_url from vault.decrypted_secrets where name='moimin_push_project_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='moimin_push_dispatch_secret';
  if project_url is null or project_url !~ '^https://[a-z0-9]{20}\.supabase\.co$' or secret is null or length(secret)<32 then return; end if;
  timestamp_text := floor(extract(epoch from clock_timestamp()))::bigint::text;
  perform net.http_post(url := project_url || '/functions/v1/moimin-web-push',
    headers := jsonb_build_object('Content-Type','application/json','x-moimin-time',timestamp_text,
      'x-moimin-signature',encode(extensions.hmac(convert_to('moimin-web-push:'||timestamp_text,'UTF8'), convert_to(secret,'UTF8'),'sha256'),'hex')),
    body := '{}'::jsonb, timeout_milliseconds := 12000);
exception when others then
  -- Delivery outages must not roll back the original chat message. Cron retries the queue.
  return;
end;
$$;

create function moimin_private.push_enqueue_message()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare
  room text := case when new.activity_id is null then 'group:'||new.group_id else 'activity:'||new.activity_id end;
begin
  if new.deleted or new.author_id is null then return new; end if;
  insert into moimin_private.push_queue (subscription_id, group_id, room_id, event_id)
  select s.id, new.group_id, room, new.id from moimin_private.push_subscriptions s
    join public.moimin_group_people p on p.user_id=s.user_id
    where p.group_id=new.group_id and p.status='APPROVED' and s.user_id<>new.author_id
      and not (room=any(s.muted_rooms))
  on conflict (subscription_id, room_id) do update set event_id=excluded.event_id, expires_at=excluded.expires_at,
    ready_at=case when push_queue.lease is not null and push_queue.ready_at>clock_timestamp() then push_queue.ready_at else excluded.ready_at end,
    attempts=0;
  if found then perform moimin_private.push_kick(); end if;
  return new;
end;
$$;

create trigger moimin_push_after_message after insert on public.moimin_group_messages
for each row execute function moimin_private.push_enqueue_message();

create function public.moimin_push_claim()
returns table (subscription_id uuid, room_id text, endpoint text, event_id uuid, lease uuid)
language plpgsql security definer set search_path = pg_catalog as $$
begin
  delete from moimin_private.push_queue q where q.expires_at<=clock_timestamp() or q.attempts>=5 and q.ready_at<=clock_timestamp();
  delete from moimin_private.push_queue q using moimin_private.push_subscriptions s
    where q.subscription_id=s.id and (q.room_id=any(s.muted_rooms) or not exists (
      select from public.moimin_group_people p where p.user_id=s.user_id and p.group_id=q.group_id and p.status='APPROVED'
    ));
  return query with ready as (
    select q.subscription_id,q.room_id from moimin_private.push_queue q
    where q.ready_at<=clock_timestamp() and q.expires_at>clock_timestamp() and q.attempts<5
    order by q.ready_at,q.subscription_id,q.room_id limit 32 for update skip locked
  ), leased as (
    update moimin_private.push_queue q set lease=gen_random_uuid(), ready_at=clock_timestamp()+interval '45 seconds', attempts=q.attempts+1
    from ready r where q.subscription_id=r.subscription_id and q.room_id=r.room_id
    returning q.subscription_id,q.room_id,q.event_id,q.lease
  ) select q.subscription_id,q.room_id,s.endpoint,q.event_id,q.lease from leased q
    join moimin_private.push_subscriptions s on s.id=q.subscription_id;
end;
$$;

create function public.moimin_push_finish(p_subscription_id uuid, p_room_id text, p_event_id uuid, p_lease uuid, p_outcome text)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare job moimin_private.push_queue;
begin
  select * into job from moimin_private.push_queue
    where subscription_id=p_subscription_id and room_id=p_room_id and lease=p_lease for update;
  if not found then return; end if;
  if p_outcome='expired' then
    delete from moimin_private.push_subscriptions where id=p_subscription_id;
  elsif job.event_id is distinct from p_event_id then
    update moimin_private.push_queue set lease=null,ready_at=clock_timestamp(),attempts=0
      where subscription_id=p_subscription_id and room_id=p_room_id;
  elsif p_outcome='retry' then
    update moimin_private.push_queue set lease=null,ready_at=clock_timestamp()+make_interval(secs=>least(300, 15*(1<<attempts)))
      where subscription_id=p_subscription_id and room_id=p_room_id;
  elsif p_outcome in ('delivered','discard') then
    delete from moimin_private.push_queue where subscription_id=p_subscription_id and room_id=p_room_id;
  end if;
end;
$$;

revoke all on all functions in schema moimin_private from public, anon, authenticated;
revoke all on function public.moimin_push_register(text,text[]), public.moimin_push_remove(uuid),
  public.moimin_push_sync_muted(uuid,text[]), public.moimin_push_claim(), public.moimin_push_finish(uuid,text,uuid,uuid,text)
from public, anon, authenticated;
grant execute on function public.moimin_push_register(text,text[]), public.moimin_push_remove(uuid),
  public.moimin_push_sync_muted(uuid,text[]) to authenticated;
grant execute on function public.moimin_push_claim(), public.moimin_push_finish(uuid,text,uuid,uuid,text) to service_role;

select cron.schedule('moimin-web-push-queue','* * * * *',$job$select moimin_private.push_kick();$job$);
commit;
