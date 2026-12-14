begin;

-- The operator publishes actual terms and enables only provisioned methods.
create table public.moimin_account_configuration (
  singleton boolean primary key default true check (singleton),
  policy jsonb not null check (jsonb_typeof(policy) = 'object' and policy->>'status' = 'PUBLISHED'),
  methods text[] not null default '{}' check (methods <@ array['EMAIL','KAKAO','NAVER','GOOGLE','APPLE'])
);

create table public.moimin_account_enrollments (
  user_id uuid primary key references auth.users(id) on delete cascade,
  accepted_at timestamptz,
  consent jsonb,
  check ((accepted_at is null) = (consent is null))
);

-- Preserve accounts already verified before this migration, without declaring consent for them.
insert into public.moimin_account_enrollments (user_id)
select id from auth.users where email_confirmed_at is not null and not is_anonymous;

alter table public.moimin_account_configuration enable row level security;
alter table public.moimin_account_enrollments enable row level security;
revoke all on public.moimin_account_configuration, public.moimin_account_enrollments from public, anon, authenticated;

create or replace function public._moimin_actor()
returns uuid language sql stable security definer set search_path = pg_catalog as $$
  select e.user_id from public.moimin_account_enrollments e
  where e.user_id = auth.uid() and auth.jwt()->>'is_anonymous' is distinct from 'true';
$$;

create function public.moimin_account_signup_configuration()
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('policy', policy, 'methods', methods)
  from public.moimin_account_configuration where singleton;
$$;

create function public.moimin_account_is_enrolled()
returns boolean language sql stable security definer set search_path = pg_catalog as $$
  select public._moimin_actor() is not null;
$$;

create function public.moimin_account_complete_signup(p_consent jsonb)
returns boolean language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  verified_method text;
  policy_bundle jsonb;
  enabled_methods text[];
  terms_version text;
  collection_version text;
  marketing_version text;
  expected jsonb;
begin
  if actor is null or auth.jwt()->>'is_anonymous' = 'true' then
    raise exception 'verified-account-required' using errcode = '42501';
  end if;
  if public._moimin_actor() is not null then return true; end if;
  select case u.raw_app_meta_data->>'provider'
    when 'email' then case when u.email_confirmed_at is not null then 'EMAIL' end
    when 'kakao' then 'KAKAO'
    when 'custom:naver' then 'NAVER'
    when 'google' then 'GOOGLE'
    when 'apple' then 'APPLE'
    end into verified_method
  from auth.users u where u.id = actor and not u.is_anonymous;
  select policy, methods into policy_bundle, enabled_methods
    from public.moimin_account_configuration where singleton for share;
  if verified_method is null or policy_bundle is null or not (verified_method = any(enabled_methods)) then
    raise exception 'signup-not-enabled' using errcode = '42501';
  end if;
  if jsonb_typeof(p_consent) is distinct from 'object' or octet_length(p_consent::text) > 4096
    or jsonb_typeof(policy_bundle->'documents') is distinct from 'array'
    or jsonb_typeof(policy_bundle->'minimumAge') is distinct from 'number' then
    raise exception 'invalid-signup-policy' using errcode = '22023';
  end if;
  if (policy_bundle->>'minimumAge')::numeric < 14 or exists (
    select 1 from unnest(array['name','address','email']) k
    where coalesce(btrim(policy_bundle->'operator'->>k), '') in ('', '미정')
  ) then raise exception 'invalid-signup-policy' using errcode = '22023'; end if;

  select max(doc->>'version') filter (where doc->>'id' = 'terms'),
    max(doc->>'version') filter (where doc->>'id' = 'collection'),
    max(doc->>'version') filter (where doc->>'id' = 'marketing')
  into terms_version, collection_version, marketing_version
  from jsonb_array_elements(policy_bundle->'documents') doc;
  if exists (select 1 from unnest(array[terms_version, collection_version, marketing_version]) v
    where coalesce(btrim(v), '') = '' or v ~* 'draft')
    or jsonb_typeof(p_consent#>'{marketing,accepted}') is distinct from 'boolean' then
    raise exception 'invalid-signup-policy' using errcode = '22023';
  end if;
  expected := jsonb_build_object(
    'versions', jsonb_build_object('terms', terms_version, 'collection', collection_version),
    'accepted', jsonb_build_object('terms', true, 'collection', true, 'age', true, 'minimumAge', policy_bundle->'minimumAge'),
    'marketing', jsonb_build_object('accepted', p_consent#>'{marketing,accepted}', 'version', marketing_version));
  if p_consent is distinct from expected then raise exception 'signup-policy-changed' using errcode = '40001'; end if;
  insert into public.moimin_account_enrollments(user_id, accepted_at, consent)
  values (actor, clock_timestamp(), expected) on conflict (user_id) do nothing;
  return true;
end;
$$;

revoke all on function public._moimin_actor() from public, anon, authenticated;
revoke all on function public.moimin_account_signup_configuration() from public, anon, authenticated;
revoke all on function public.moimin_account_is_enrolled() from public, anon, authenticated;
revoke all on function public.moimin_account_complete_signup(jsonb) from public, anon, authenticated;
grant execute on function public.moimin_account_signup_configuration() to anon, authenticated;
grant execute on function public.moimin_account_is_enrolled() to authenticated;
grant execute on function public.moimin_account_complete_signup(jsonb) to authenticated;

commit;
