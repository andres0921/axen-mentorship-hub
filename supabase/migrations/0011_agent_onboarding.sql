-- 0011_agent_onboarding.sql
-- Agent onboarding: public intake form + first-login portal onboarding.
--
-- Requires 0006 (private.my_mentee_id / is_mentor / is_admin, mentees_select fix).
-- Only ADDS two tables and four functions. Nothing existing is changed or
-- dropped, so the running app keeps working before and after this runs.
-- Idempotent (safe to re-run).
--
-- Adds:
--   agent_intakes       submissions from the public form at /intake/ (written
--                       ONLY by the serverless endpoint api/intake.js with the
--                       service role). Mentors/admins: SELECT + UPDATE status
--                       (new / reviewed / converted / archived). anon: nothing.
--   mentee_onboarding   one onboarding profile per mentee (experience, why,
--                       goals, challenge, systems, contact preference,
--                       availability). Mentee: SELECT own row; assigned mentor
--                       + admin: SELECT. Writes only through the RPCs below.
--   get_my_onboarding()      mentee reads own profile, or (if none yet) a
--                            pre-fill from an intake with the same email.
--   save_my_onboarding(jsonb) mentee saves own profile (validated).
--   convert_agent_intake(uuid, uuid) staff: create a mentee from an intake
--                            (or link it to an existing mentee) and copy the
--                            answers into mentee_onboarding.
--   set_agent_intake_status(uuid, text) staff: new / reviewed / archived.

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'my_mentee_id') then
    raise exception '0011 requires 0004: private.my_mentee_id() does not exist';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- agent_intakes
-- ---------------------------------------------------------------------------
create table if not exists public.agent_intakes (
  id                     uuid primary key default gen_random_uuid(),
  full_name              text not null check (char_length(btrim(full_name)) between 1 and 200),
  email                  text not null check (char_length(email) between 3 and 320),
  phone                  text check (phone is null or char_length(phone) <= 40),
  experience_level       text check (experience_level is null or experience_level in
                           ('not_licensed', 'newly_licensed', 'under_1_year', '1_3_years', '3_plus_years')),
  license_status         text check (license_status is null or license_status in
                           ('licensed_active', 'licensed_inactive', 'in_progress', 'not_started')),
  deals_closed           int check (deals_closed is null or deals_closed between 0 and 10000),
  why_real_estate        text check (why_real_estate is null or char_length(why_real_estate) <= 4000),
  goal_90_days           text check (goal_90_days is null or char_length(goal_90_days) <= 2000),
  goal_12_months         text check (goal_12_months is null or char_length(goal_12_months) <= 2000),
  biggest_challenge      text check (biggest_challenge is null or char_length(biggest_challenge) <= 4000),
  systems                text[] not null default '{}' check (systems <@ array[
                           'lofty_crm', 'lightspeed_vt', 'skyslope', 'nexa_lending', 'none']::text[]),
  systems_other          text check (systems_other is null or char_length(systems_other) <= 300),
  preferred_contact      text check (preferred_contact is null or preferred_contact in ('text', 'call', 'email', 'any')),
  weekly_availability    text check (weekly_availability is null or char_length(weekly_availability) <= 1000),
  monday_meeting_ok      text check (monday_meeting_ok is null or monday_meeting_ok in ('yes', 'sometimes', 'no')),
  status                 text not null default 'new' check (status in ('new', 'reviewed', 'converted', 'archived')),
  mentee_id              uuid references public.mentees (id) on delete set null,
  reviewed_by            uuid references auth.users (id) on delete set null,
  converted_at           timestamptz,
  -- sha256 of the submitter IP (rate limiting only; the raw IP is never stored)
  ip_hash                text check (ip_hash is null or char_length(ip_hash) <= 64),
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists agent_intakes_status_idx on public.agent_intakes (status, created_at desc);
create index if not exists agent_intakes_email_idx on public.agent_intakes (lower(email));
create index if not exists agent_intakes_ip_hash_idx on public.agent_intakes (ip_hash, created_at desc);
create index if not exists agent_intakes_mentee_id_idx on public.agent_intakes (mentee_id);

drop trigger if exists agent_intakes_set_updated_at on public.agent_intakes;
create trigger agent_intakes_set_updated_at
  before update on public.agent_intakes
  for each row execute function public.set_updated_at();

alter table public.agent_intakes enable row level security;

drop policy if exists agent_intakes_select_staff on public.agent_intakes;
create policy agent_intakes_select_staff on public.agent_intakes
  for select to authenticated
  using ((select private.is_mentor()));

-- No INSERT / UPDATE / DELETE policies: staff change status only through
-- set_agent_intake_status() / convert_agent_intake(); the public form writes
-- through the service role.
revoke all on public.agent_intakes from anon, authenticated;
grant select on public.agent_intakes to authenticated;
grant all on public.agent_intakes to service_role;

-- ---------------------------------------------------------------------------
-- mentee_onboarding
-- ---------------------------------------------------------------------------
create table if not exists public.mentee_onboarding (
  mentee_id              uuid primary key references public.mentees (id) on delete cascade,
  intake_id              uuid references public.agent_intakes (id) on delete set null,
  source                 text not null default 'portal' check (source in ('intake', 'portal')),
  experience_level       text check (experience_level is null or experience_level in
                           ('not_licensed', 'newly_licensed', 'under_1_year', '1_3_years', '3_plus_years')),
  license_status         text check (license_status is null or license_status in
                           ('licensed_active', 'licensed_inactive', 'in_progress', 'not_started')),
  deals_closed           int check (deals_closed is null or deals_closed between 0 and 10000),
  why_real_estate        text check (why_real_estate is null or char_length(why_real_estate) <= 4000),
  goal_90_days           text check (goal_90_days is null or char_length(goal_90_days) <= 2000),
  goal_12_months         text check (goal_12_months is null or char_length(goal_12_months) <= 2000),
  biggest_challenge      text check (biggest_challenge is null or char_length(biggest_challenge) <= 4000),
  systems                text[] not null default '{}' check (systems <@ array[
                           'lofty_crm', 'lightspeed_vt', 'skyslope', 'nexa_lending', 'none']::text[]),
  systems_other          text check (systems_other is null or char_length(systems_other) <= 300),
  preferred_contact      text check (preferred_contact is null or preferred_contact in ('text', 'call', 'email', 'any')),
  weekly_availability    text check (weekly_availability is null or char_length(weekly_availability) <= 1000),
  monday_meeting_ok      text check (monday_meeting_ok is null or monday_meeting_ok in ('yes', 'sometimes', 'no')),
  completed_at           timestamptz,
  updated_by             uuid references auth.users (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

drop trigger if exists mentee_onboarding_set_updated_at on public.mentee_onboarding;
create trigger mentee_onboarding_set_updated_at
  before update on public.mentee_onboarding
  for each row execute function public.set_updated_at();

alter table public.mentee_onboarding enable row level security;

drop policy if exists mentee_onboarding_select on public.mentee_onboarding;
create policy mentee_onboarding_select on public.mentee_onboarding
  for select to authenticated
  using (
    mentee_id = (select private.my_mentee_id())
    or mentee_id in (select private.accessible_mentee_ids())
  );

revoke all on public.mentee_onboarding from anon, authenticated;
grant select on public.mentee_onboarding to authenticated;
grant all on public.mentee_onboarding to service_role;

-- ---------------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------------
-- Normalise + validate the onboarding answers in a jsonb object. Unknown keys
-- are ignored; blank strings become null. Raises 22023 on bad values.
create or replace function private.clean_onboarding(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := '{}'::jsonb;
  k text;
  t text;
  lim int;
  sys jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Invalid onboarding data' using errcode = '22023';
  end if;
  foreach k in array array['experience_level', 'license_status', 'preferred_contact', 'monday_meeting_ok',
                           'why_real_estate', 'goal_90_days', 'goal_12_months', 'biggest_challenge',
                           'systems_other', 'weekly_availability', 'deals_closed'] loop
    t := nullif(btrim(coalesce(p ->> k, '')), '');
    if t is not null then
      lim := case k
        when 'why_real_estate' then 4000 when 'biggest_challenge' then 4000
        when 'goal_90_days' then 2000 when 'goal_12_months' then 2000
        when 'weekly_availability' then 1000 when 'systems_other' then 300
        else 40 end;
      if char_length(t) > lim then
        raise exception 'One of the answers is too long (% characters max)', lim using errcode = '22023';
      end if;
    end if;
    v := v || jsonb_build_object(k, t);
  end loop;

  if (v ->> 'experience_level') is not null and (v ->> 'experience_level') not in
     ('not_licensed', 'newly_licensed', 'under_1_year', '1_3_years', '3_plus_years') then
    raise exception 'Invalid experience level' using errcode = '22023';
  end if;
  if (v ->> 'license_status') is not null and (v ->> 'license_status') not in
     ('licensed_active', 'licensed_inactive', 'in_progress', 'not_started') then
    raise exception 'Invalid license status' using errcode = '22023';
  end if;
  if (v ->> 'preferred_contact') is not null and (v ->> 'preferred_contact') not in ('text', 'call', 'email', 'any') then
    raise exception 'Invalid contact preference' using errcode = '22023';
  end if;
  if (v ->> 'monday_meeting_ok') is not null and (v ->> 'monday_meeting_ok') not in ('yes', 'sometimes', 'no') then
    raise exception 'Invalid Monday meeting answer' using errcode = '22023';
  end if;
  if (v ->> 'deals_closed') is not null and ((v ->> 'deals_closed') !~ '^[0-9]{1,5}$' or (v ->> 'deals_closed')::int > 10000) then
    raise exception 'Deals closed must be a whole number' using errcode = '22023';
  end if;

  sys := coalesce(p -> 'systems', '[]'::jsonb);
  if jsonb_typeof(sys) <> 'array' then
    raise exception 'Invalid systems list' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements_text(sys) s
             where s not in ('lofty_crm', 'lightspeed_vt', 'skyslope', 'nexa_lending', 'none')) then
    raise exception 'Invalid systems list' using errcode = '22023';
  end if;
  v := v || jsonb_build_object('systems', coalesce((
    select jsonb_agg(distinct s) from jsonb_array_elements_text(sys) s), '[]'::jsonb));
  return v;
end;
$$;
revoke all on function private.clean_onboarding(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- mentee RPCs
-- ---------------------------------------------------------------------------
create or replace function public.get_my_onboarding()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mentee uuid := private.my_mentee_id();
  v_email  text;
  v_prof   jsonb;
  v_pre    jsonb;
begin
  if v_mentee is null then
    raise exception 'No portal access for this account' using errcode = '42501';
  end if;

  select to_jsonb(o) into v_prof from public.mentee_onboarding o where o.mentee_id = v_mentee;
  if found then
    return jsonb_build_object('profile', v_prof, 'prefill', null);
  end if;

  -- No profile yet: offer the answers from a public intake with the same email
  -- (not linked to a different mentee, not archived).
  select lower(btrim(m.email)) into v_email from public.mentees m where m.id = v_mentee;
  if v_email is not null and v_email <> '' then
    select jsonb_build_object(
             'intake_id', i.id, 'experience_level', i.experience_level, 'license_status', i.license_status,
             'deals_closed', i.deals_closed, 'why_real_estate', i.why_real_estate,
             'goal_90_days', i.goal_90_days, 'goal_12_months', i.goal_12_months,
             'biggest_challenge', i.biggest_challenge, 'systems', to_jsonb(i.systems),
             'systems_other', i.systems_other, 'preferred_contact', i.preferred_contact,
             'weekly_availability', i.weekly_availability, 'monday_meeting_ok', i.monday_meeting_ok,
             'phone', i.phone)
      into v_pre
      from public.agent_intakes i
     where lower(btrim(i.email)) = v_email
       and (i.mentee_id is null or i.mentee_id = v_mentee)
       and i.status <> 'archived'
     order by i.created_at desc
     limit 1;
    if found then
      return jsonb_build_object('profile', null, 'prefill', v_pre);
    end if;
  end if;
  return jsonb_build_object('profile', null, 'prefill', null);
end;
$$;

create or replace function public.save_my_onboarding(p_data jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_mentee uuid := private.my_mentee_id();
  v        jsonb;
  v_email  text;
  v_intake uuid;
  sys      text[];
begin
  if v_mentee is null then
    raise exception 'No portal access for this account' using errcode = '42501';
  end if;
  v := private.clean_onboarding(p_data);
  select coalesce(array_agg(s), '{}') into sys from jsonb_array_elements_text(v -> 'systems') s;

  -- Link the intake this profile came from, if any (same email, unlinked).
  select lower(btrim(m.email)) into v_email from public.mentees m where m.id = v_mentee;
  select o.intake_id into v_intake from public.mentee_onboarding o where o.mentee_id = v_mentee;
  if v_intake is null and v_email is not null and v_email <> '' then
    select i.id into v_intake
      from public.agent_intakes i
     where lower(btrim(i.email)) = v_email
       and (i.mentee_id is null or i.mentee_id = v_mentee)
       and i.status <> 'archived'
     order by i.created_at desc
     limit 1;
  end if;

  insert into public.mentee_onboarding as o (
    mentee_id, intake_id, source, experience_level, license_status, deals_closed, why_real_estate,
    goal_90_days, goal_12_months, biggest_challenge, systems, systems_other, preferred_contact,
    weekly_availability, monday_meeting_ok, completed_at, updated_by)
  values (
    v_mentee, v_intake, case when v_intake is null then 'portal' else 'intake' end,
    v ->> 'experience_level', v ->> 'license_status', (v ->> 'deals_closed')::int, v ->> 'why_real_estate',
    v ->> 'goal_90_days', v ->> 'goal_12_months', v ->> 'biggest_challenge', sys, v ->> 'systems_other',
    v ->> 'preferred_contact', v ->> 'weekly_availability', v ->> 'monday_meeting_ok', now(), (select auth.uid()))
  on conflict (mentee_id) do update set
    intake_id = coalesce(o.intake_id, excluded.intake_id),
    experience_level = excluded.experience_level,
    license_status = excluded.license_status,
    deals_closed = excluded.deals_closed,
    why_real_estate = excluded.why_real_estate,
    goal_90_days = excluded.goal_90_days,
    goal_12_months = excluded.goal_12_months,
    biggest_challenge = excluded.biggest_challenge,
    systems = excluded.systems,
    systems_other = excluded.systems_other,
    preferred_contact = excluded.preferred_contact,
    weekly_availability = excluded.weekly_availability,
    monday_meeting_ok = excluded.monday_meeting_ok,
    completed_at = coalesce(o.completed_at, now()),
    updated_by = excluded.updated_by;

  if v_intake is not null then
    update public.agent_intakes
       set mentee_id = v_mentee,
           status = case when status in ('new', 'reviewed') then 'converted' else status end,
           converted_at = coalesce(converted_at, now())
     where id = v_intake;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- staff RPCs
-- ---------------------------------------------------------------------------
create or replace function public.set_agent_intake_status(p_id uuid, p_status text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_mentor() then
    raise exception 'Only mentors and admins can update intakes' using errcode = '42501';
  end if;
  if p_status not in ('new', 'reviewed', 'archived') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  update public.agent_intakes
     set status = p_status,
         reviewed_by = case when p_status = 'new' then null else (select auth.uid()) end
   where id = p_id;
  if not found then
    raise exception 'Intake not found' using errcode = 'P0002';
  end if;
end;
$$;

-- Convert an intake into a mentee. p_mentee_id null => create a new mentee
-- owned by the caller, pre-filled with name / email / phone. Otherwise link to
-- that existing mentee (which the caller must be allowed to manage).
-- Copies the answers into mentee_onboarding unless the mentee already has a
-- profile. Returns the mentee id.
create or replace function public.convert_agent_intake(p_id uuid, p_mentee_id uuid default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  i        public.agent_intakes%rowtype;
  v_mentee uuid := p_mentee_id;
begin
  if not private.is_mentor() then
    raise exception 'Only mentors and admins can convert intakes' using errcode = '42501';
  end if;

  select * into i from public.agent_intakes where id = p_id for update;
  if not found then
    raise exception 'Intake not found' using errcode = 'P0002';
  end if;
  if i.mentee_id is not null and i.status = 'converted' then
    raise exception 'This intake was already converted' using errcode = 'P0001';
  end if;

  if v_mentee is null then
    insert into public.mentees (user_id, full_name, email, phone, program_start_date, current_stage, status)
    values ((select auth.uid()), i.full_name, lower(btrim(i.email)), i.phone,
            (now() at time zone 'America/Chicago')::date, 1, 'active')
    returning id into v_mentee;
  else
    if not exists (select 1 from public.mentees m where m.id = v_mentee
                   and ((m.user_id = (select auth.uid()) and private.is_mentor()) or private.is_admin())) then
      raise exception 'You can only link an intake to a mentee you manage' using errcode = '42501';
    end if;
  end if;

  insert into public.mentee_onboarding as o (
    mentee_id, intake_id, source, experience_level, license_status, deals_closed, why_real_estate,
    goal_90_days, goal_12_months, biggest_challenge, systems, systems_other, preferred_contact,
    weekly_availability, monday_meeting_ok, updated_by)
  values (
    v_mentee, i.id, 'intake', i.experience_level, i.license_status, i.deals_closed, i.why_real_estate,
    i.goal_90_days, i.goal_12_months, i.biggest_challenge, i.systems, i.systems_other, i.preferred_contact,
    i.weekly_availability, i.monday_meeting_ok, (select auth.uid()))
  on conflict (mentee_id) do update set
    intake_id = coalesce(o.intake_id, excluded.intake_id);

  update public.agent_intakes
     set status = 'converted', mentee_id = v_mentee, converted_at = now(), reviewed_by = (select auth.uid())
   where id = p_id;

  return v_mentee;
end;
$$;

revoke all on function public.get_my_onboarding()                 from public, anon;
revoke all on function public.save_my_onboarding(jsonb)           from public, anon;
revoke all on function public.set_agent_intake_status(uuid, text) from public, anon;
revoke all on function public.convert_agent_intake(uuid, uuid)    from public, anon;
grant execute on function public.get_my_onboarding()                 to authenticated, service_role;
grant execute on function public.save_my_onboarding(jsonb)           to authenticated, service_role;
grant execute on function public.set_agent_intake_status(uuid, text) to authenticated, service_role;
grant execute on function public.convert_agent_intake(uuid, uuid)    to authenticated, service_role;

-- Verification: expect one row with status = ok, both tables true, rls true/true,
-- anon_grants = 0, authenticated_write_grants = 0, rpcs = 4
select
  case when t1.ok and t2.ok and coalesce(r1.rls, false) and coalesce(r2.rls, false)
            and g.anon_n = 0 and g.auth_write = 0 and f.n = 4
       then 'ok' else 'incomplete' end as status,
  t1.ok as agent_intakes_exists,
  t2.ok as mentee_onboarding_exists,
  coalesce(r1.rls, false) as agent_intakes_rls,
  coalesce(r2.rls, false) as mentee_onboarding_rls,
  g.anon_n as anon_grants,
  g.auth_write as authenticated_write_grants,
  f.n as rpcs
from
  (select exists (select 1 from information_schema.tables
     where table_schema = 'public' and table_name = 'agent_intakes') as ok) t1,
  (select exists (select 1 from information_schema.tables
     where table_schema = 'public' and table_name = 'mentee_onboarding') as ok) t2,
  (select c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'agent_intakes') r1,
  (select c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'mentee_onboarding') r2,
  (select
     count(*) filter (where grantee = 'anon')::int as anon_n,
     count(*) filter (where grantee = 'authenticated'
                        and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'))::int as auth_write
   from information_schema.role_table_grants
   where table_schema = 'public' and table_name in ('agent_intakes', 'mentee_onboarding')) g,
  (select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in
      ('get_my_onboarding', 'save_my_onboarding', 'set_agent_intake_status', 'convert_agent_intake')) f;
