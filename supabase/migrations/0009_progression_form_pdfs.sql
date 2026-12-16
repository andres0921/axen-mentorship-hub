-- 0009: PDF progression forms emailed to mentor and mentee.
--
-- Requires 0008. Only ADDS objects (plus CREATE OR REPLACE of
-- share_all_past_check_ins, same signature and behaviour, with one guard).
-- Idempotent (safe to re-run). Nothing is emailed by applying this file:
-- the dispatcher starts DISABLED and existing records are NOT queued
-- (no backfill).
--
-- Adds:
--   check_ins.resources_directed_to   text[]  "Resources Directed To" (AXU-M9 Step 2)
--   check_ins.resources_directed_note text    module name / "Other" detail
--   public.form_deliveries            outbox + send log (service_role only)
--   private.form_delivery_settings    enabled (default false), hook URL/secret,
--                                     admin BCC (default on, aaviles@), test recipient
--   triggers that queue deliveries:
--     check_in_private INSERT            -> mentor copy of the check-in
--                                           (private notes are saved right after the check-in)
--     check_ins INSERT when shared       -> mentee copy
--     check_ins UPDATE shared false->true -> mentee copy (once)
--     kickoff_sessions INSERT            -> mentor + mentee
--     escalations INSERT                 -> mentor only (never the mentee)
--     graduation_recommendations UPDATE status -> approved -> mentor + mentee
--   AFTER INSERT on form_deliveries -> pg_net POST {SITE}/api/hooks/form-deliveries
--   RPCs: claim_form_deliveries, finish_form_deliveries, form_delivery_context,
--         form_delivery_settings (service_role); request_form_delivery (mentor/admin,
--         the manual "Email PDF" button)

do $$
begin
  if to_regclass('public.activity_events') is null then
    raise exception '0009 requires 0008: public.activity_events does not exist';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Resources Directed To (AXU-M9 Check-In Form, Step 2)
-- ---------------------------------------------------------------------------
alter table public.check_ins
  add column if not exists resources_directed_to text[] not null default '{}',
  add column if not exists resources_directed_note text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'check_ins_resources_directed_chk') then
    alter table public.check_ins add constraint check_ins_resources_directed_chk check (
      resources_directed_to <@ array['lightspeed_vt', 'live_onboarding', 'live_agent_support',
                                     'deal_desk', 'success_center', 'other']::text[]
      and (resources_directed_note is null or char_length(resources_directed_note) <= 500)
    );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- outbox + send log
-- ---------------------------------------------------------------------------
create table if not exists public.form_deliveries (
  id                  uuid primary key default gen_random_uuid(),
  mentee_id           uuid not null references public.mentees (id) on delete cascade,
  form_type           text not null check (form_type in ('check_in', 'kickoff', 'graduation', 'escalation')),
  source_id           uuid not null,   -- no FK: one column points at four tables
  recipient_role      text not null check (recipient_role in ('mentor', 'mentee')),
  trigger_kind        text not null check (trigger_kind in ('created', 'shared', 'approved', 'manual')),
  requested_by        uuid,
  status              text not null default 'pending'
                      check (status in ('pending', 'processing', 'sent', 'skipped', 'failed')),
  attempts            int not null default 0,
  claimed_at          timestamptz,
  processed_at        timestamptz,
  note                text,
  dispatch_request_id bigint,
  created_at          timestamptz not null default now(),
  constraint form_deliveries_escalation_never_mentee
    check (not (form_type = 'escalation' and recipient_role = 'mentee'))
);

-- Automatic deliveries happen at most once per form + recipient. Manual
-- "Email PDF" requests are not limited.
create unique index if not exists form_deliveries_auto_uniq
  on public.form_deliveries (form_type, source_id, recipient_role)
  where trigger_kind <> 'manual';

create index if not exists form_deliveries_open_idx on public.form_deliveries (created_at)
  where status in ('pending', 'processing');
create index if not exists form_deliveries_source_idx on public.form_deliveries (form_type, source_id);

alter table public.form_deliveries enable row level security;
revoke all on public.form_deliveries from public, anon, authenticated;
grant all on public.form_deliveries to service_role;

-- ---------------------------------------------------------------------------
-- settings (private schema: not exposed through the Data API)
-- ---------------------------------------------------------------------------
create table if not exists private.form_delivery_settings (
  id             boolean primary key default true check (id),
  enabled        boolean not null default false,
  hook_url       text check (hook_url is null or hook_url ~ '^https://'),
  hook_secret    text,
  bcc_admin      boolean not null default true,
  admin_email    text not null default 'aaviles@axenrealty.com',
  test_recipient text,
  updated_at     timestamptz not null default now()
);
insert into private.form_delivery_settings (id) values (true) on conflict (id) do nothing;
revoke all on private.form_delivery_settings from public, anon, authenticated, service_role;

create or replace function private.form_delivery_enabled()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((select s.enabled from private.form_delivery_settings s where s.id), false)
$$;
revoke all on function private.form_delivery_enabled() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- enqueue (never raises: a queue problem can't block a save)
-- ---------------------------------------------------------------------------
create or replace function private.enqueue_form_delivery(
  p_mentee_id uuid,
  p_form_type text,
  p_source_id uuid,
  p_recipient_role text,
  p_trigger_kind text
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_form_type = 'escalation' and p_recipient_role = 'mentee' then
    return;
  end if;
  -- While the feature is off nothing is queued, so turning it on later never
  -- sends a backlog. Use "Email PDF" for anything from the off period.
  if not private.form_delivery_enabled() then
    return;
  end if;
  insert into public.form_deliveries (mentee_id, form_type, source_id, recipient_role, trigger_kind, requested_by)
  values (p_mentee_id, p_form_type, p_source_id, p_recipient_role, p_trigger_kind, (select auth.uid()))
  on conflict do nothing;
exception when others then
  raise warning 'form delivery not queued (%)', sqlstate;
end;
$$;
revoke all on function private.enqueue_form_delivery(uuid, text, uuid, text, text) from public, anon, authenticated;

-- Mentor copy of a check-in: queued when the private half is saved (the app
-- writes check_ins, then upserts check_in_private right after). If the private
-- save fails the app deletes the check-in, and the sender skips missing rows.
create or replace function private.form_delivery_check_in_private()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.enqueue_form_delivery(new.mentee_id, 'check_in', new.check_in_id, 'mentor', 'created');
  return null;
exception when others then
  raise warning 'form delivery trigger failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.form_delivery_check_in_private() from public, anon, authenticated;

drop trigger if exists check_in_private_form_delivery on public.check_in_private;
create trigger check_in_private_form_delivery
  after insert on public.check_in_private
  for each row execute function private.form_delivery_check_in_private();

-- Mentee copy of a check-in: on insert when shared, or later when shared.
create or replace function private.form_delivery_check_in()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.shared_with_mentee then
      perform private.enqueue_form_delivery(new.mentee_id, 'check_in', new.id, 'mentee', 'created');
    end if;
  elsif tg_op = 'UPDATE' then
    if new.shared_with_mentee and not coalesce(old.shared_with_mentee, false)
       and coalesce(current_setting('axen.skip_form_delivery', true), '') <> 'on' then
      perform private.enqueue_form_delivery(new.mentee_id, 'check_in', new.id, 'mentee', 'shared');
    end if;
  end if;
  return null;
exception when others then
  raise warning 'form delivery trigger failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.form_delivery_check_in() from public, anon, authenticated;

drop trigger if exists check_ins_form_delivery on public.check_ins;
create trigger check_ins_form_delivery
  after insert or update of shared_with_mentee on public.check_ins
  for each row execute function private.form_delivery_check_in();

-- Kickoff / escalation inserts.
create or replace function private.form_delivery_session()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_table_name = 'kickoff_sessions' then
    perform private.enqueue_form_delivery(new.mentee_id, 'kickoff', new.id, 'mentor', 'created');
    perform private.enqueue_form_delivery(new.mentee_id, 'kickoff', new.id, 'mentee', 'created');
  elsif tg_table_name = 'escalations' then
    perform private.enqueue_form_delivery(new.mentee_id, 'escalation', new.id, 'mentor', 'created');
  end if;
  return null;
exception when others then
  raise warning 'form delivery trigger failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.form_delivery_session() from public, anon, authenticated;

drop trigger if exists kickoff_sessions_form_delivery on public.kickoff_sessions;
create trigger kickoff_sessions_form_delivery
  after insert on public.kickoff_sessions
  for each row execute function private.form_delivery_session();

drop trigger if exists escalations_form_delivery on public.escalations;
create trigger escalations_form_delivery
  after insert on public.escalations
  for each row execute function private.form_delivery_session();

-- Graduation: only when the admin approves.
create or replace function private.form_delivery_graduation()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    perform private.enqueue_form_delivery(new.mentee_id, 'graduation', new.id, 'mentor', 'approved');
    perform private.enqueue_form_delivery(new.mentee_id, 'graduation', new.id, 'mentee', 'approved');
  end if;
  return null;
exception when others then
  raise warning 'form delivery trigger failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.form_delivery_graduation() from public, anon, authenticated;

drop trigger if exists graduation_recommendations_form_delivery on public.graduation_recommendations;
create trigger graduation_recommendations_form_delivery
  after update of status on public.graduation_recommendations
  for each row execute function private.form_delivery_graduation();

-- "Share all past check-ins" makes old check-ins visible but does not email
-- them (no backfill). Same function as 0004, plus the skip flag.
create or replace function public.share_all_past_check_ins(p_mentee_id uuid)
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  n int;
begin
  if not (p_mentee_id in (select private.mentored_mentee_ids()) or private.is_admin()) then
    raise exception 'Not your mentee' using errcode = '42501';
  end if;
  perform set_config('axen.skip_form_delivery', 'on', true);
  update public.check_ins set shared_with_mentee = true
   where mentee_id = p_mentee_id and not shared_with_mentee;
  get diagnostics n = row_count;
  perform set_config('axen.skip_form_delivery', 'off', true);
  return n;
end;
$$;

-- ---------------------------------------------------------------------------
-- dispatcher: wake the Vercel hook through pg_net (async, after commit)
-- ---------------------------------------------------------------------------
create or replace function private.dispatch_form_delivery()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  s   record;
  rid bigint;
begin
  select enabled, hook_url, hook_secret into s from private.form_delivery_settings where id;
  if not found or not s.enabled or s.hook_url is null or coalesce(s.hook_secret, '') = '' then
    return null;
  end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return null;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := $4)'
    into rid
    using s.hook_url,
          jsonb_build_object('source', 'form_deliveries', 'delivery_id', new.id),
          jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || s.hook_secret),
          10000;
  update public.form_deliveries set dispatch_request_id = rid where id = new.id;
  return null;
exception when others then
  raise warning 'form delivery dispatch failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.dispatch_form_delivery() from public, anon, authenticated;

drop trigger if exists form_deliveries_dispatch on public.form_deliveries;
create trigger form_deliveries_dispatch
  after insert on public.form_deliveries
  for each row execute function private.dispatch_form_delivery();

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------
create or replace function public.claim_form_deliveries(
  p_limit int default 50,
  p_min_age_seconds int default 0
) returns setof public.form_deliveries
language sql volatile security definer set search_path = ''
as $$
  update public.form_deliveries e
     set status = 'processing', claimed_at = now(), attempts = e.attempts + 1
   where e.id in (
     select c.id from public.form_deliveries c
      where (c.status = 'pending'
             or (c.status = 'processing' and c.claimed_at < now() - interval '10 minutes'))
        and c.created_at <= now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 0), 0))
      order by c.created_at
      limit greatest(least(coalesce(p_limit, 50), 200), 1)
      for update skip locked
   )
  returning e.*;
$$;

create or replace function public.finish_form_deliveries(p_results jsonb)
returns int
language plpgsql volatile security definer set search_path = ''
as $$
declare
  n int;
begin
  update public.form_deliveries e
     set status = r.status,
         note = left(r.note, 500),
         processed_at = case when r.status in ('sent', 'skipped', 'failed') then now() else e.processed_at end
    from jsonb_to_recordset(coalesce(p_results, '[]'::jsonb)) as r(id uuid, status text, note text)
   where e.id = r.id
     and e.status = 'processing'
     and r.status in ('sent', 'skipped', 'pending', 'failed');
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Settings for the sender (service_role only).
create or replace function public.form_delivery_settings()
returns table (enabled boolean, bcc_admin boolean, admin_email text, test_recipient text)
language sql stable security definer set search_path = ''
as $$
  select s.enabled, s.bcc_admin, s.admin_email, nullif(btrim(s.test_recipient), '')
    from private.form_delivery_settings s where s.id
$$;

-- Everything the sender needs for one form, in one call (service_role only).
create or replace function public.form_delivery_context(p_form_type text, p_source_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_mentee_id uuid;
  v_source    jsonb;
  v_private   jsonb;
  v_history   jsonb := '[]'::jsonb;
  v_mentee    jsonb;
  v_mentor    jsonb;
begin
  if p_form_type = 'check_in' then
    select c.mentee_id, to_jsonb(c) into v_mentee_id, v_source from public.check_ins c where c.id = p_source_id;
    select to_jsonb(p) into v_private from public.check_in_private p where p.check_in_id = p_source_id;
    if v_mentee_id is not null then
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', h.id, 'check_in_number', h.check_in_number, 'date', h.date,
               'shared_with_mentee', h.shared_with_mentee,
               'lead_generation_activity', h.lead_generation_activity,
               'light_speed_vt_progress', h.light_speed_vt_progress,
               'lofty_crm_usage', h.lofty_crm_usage,
               'total_closed', h.total_closed)
             order by h.date, h.created_at), '[]'::jsonb)
        into v_history
        from public.check_ins h where h.mentee_id = v_mentee_id;
    end if;
  elsif p_form_type = 'kickoff' then
    select k.mentee_id, to_jsonb(k) into v_mentee_id, v_source from public.kickoff_sessions k where k.id = p_source_id;
  elsif p_form_type = 'escalation' then
    select e.mentee_id, to_jsonb(e) into v_mentee_id, v_source from public.escalations e where e.id = p_source_id;
  elsif p_form_type = 'graduation' then
    select g.mentee_id, to_jsonb(g) into v_mentee_id, v_source from public.graduation_recommendations g where g.id = p_source_id;
  else
    return null;
  end if;

  if v_source is null then
    return null;
  end if;

  select jsonb_build_object(
           'id', m.id, 'full_name', m.full_name, 'email', m.email, 'phone', m.phone,
           'program_start_date', m.program_start_date, 'current_stage', m.current_stage,
           'status', m.status, 'portal_access', m.portal_access,
           'mentee_login_email', (select lower(u.email) from auth.users u where u.id = m.mentee_user_id),
           'mentor_user_id', m.user_id)
    into v_mentee
    from public.mentees m where m.id = v_mentee_id;

  select jsonb_build_object(
           'id', m.user_id,
           'full_name', coalesce(nullif(p.full_name, ''), nullif(u.raw_user_meta_data ->> 'full_name', '')),
           'email', coalesce(nullif(lower(p.email), ''), lower(u.email)))
    into v_mentor
    from public.mentees m
    left join public.profiles p on p.id = m.user_id
    left join auth.users u on u.id = m.user_id
   where m.id = v_mentee_id;

  return jsonb_build_object(
    'form_type', p_form_type,
    'source', v_source,
    'private', v_private,
    'history', v_history,
    'mentee', v_mentee,
    'mentor', v_mentor,
    'graduation_closed_required', private.program_value('graduation_closed_required', 4)
  );
end;
$$;

-- Manual "Email PDF" from the mentor/admin app. Queues one delivery per
-- recipient. Returns jsonb { queued: [...roles], skipped: {role: reason} }.
create or replace function public.request_form_delivery(
  p_form_type text,
  p_source_id uuid,
  p_recipients text[] default null
) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_mentee_id uuid;
  v_shared    boolean := true;
  v_status    text;
  v_owner     uuid;
  v_roles     text[];
  v_role      text;
  v_queued    text[] := '{}';
  v_skipped   jsonb := '{}'::jsonb;
  v_recent    int;
begin
  if v_uid is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  if p_form_type = 'check_in' then
    select c.mentee_id, c.shared_with_mentee into v_mentee_id, v_shared from public.check_ins c where c.id = p_source_id;
  elsif p_form_type = 'kickoff' then
    select k.mentee_id into v_mentee_id from public.kickoff_sessions k where k.id = p_source_id;
  elsif p_form_type = 'escalation' then
    select e.mentee_id into v_mentee_id from public.escalations e where e.id = p_source_id;
  elsif p_form_type = 'graduation' then
    select g.mentee_id, g.status into v_mentee_id, v_status from public.graduation_recommendations g where g.id = p_source_id;
  else
    raise exception 'Unknown form type' using errcode = '22023';
  end if;
  if v_mentee_id is null then
    raise exception 'Form not found' using errcode = 'P0002';
  end if;

  select m.user_id into v_owner from public.mentees m where m.id = v_mentee_id;
  if not (private.is_admin() or (v_owner = v_uid and private.is_mentor())) then
    raise exception 'Only this mentee''s mentor or the admin can email this form' using errcode = '42501';
  end if;
  if not private.form_delivery_enabled() then
    raise exception 'Progression form emails are not switched on yet' using errcode = 'P0001';
  end if;
  if p_form_type = 'graduation' and v_status is distinct from 'approved' then
    raise exception 'The graduation PDF is available after the admin approves the graduation' using errcode = 'P0001';
  end if;

  v_roles := coalesce(p_recipients, case when p_form_type = 'escalation' then array['mentor'] else array['mentor', 'mentee'] end);
  if exists (select 1 from unnest(v_roles) r where r not in ('mentor', 'mentee')) then
    raise exception 'Recipients must be mentor and/or mentee' using errcode = '22023';
  end if;

  -- Simple rate limit: at most 10 manual requests per form in 10 minutes.
  select count(*) into v_recent from public.form_deliveries d
   where d.form_type = p_form_type and d.source_id = p_source_id
     and d.trigger_kind = 'manual' and d.created_at > now() - interval '10 minutes';
  if v_recent >= 10 then
    raise exception 'This form was emailed several times in the last few minutes. Try again later.' using errcode = 'P0001';
  end if;

  foreach v_role in array v_roles loop
    if v_role = 'mentee' and p_form_type = 'escalation' then
      v_skipped := v_skipped || jsonb_build_object('mentee', 'escalations are never shared with the mentee');
    elsif v_role = 'mentee' and p_form_type = 'check_in' and not v_shared then
      v_skipped := v_skipped || jsonb_build_object('mentee', 'this check-in is not shared with the mentee');
    else
      insert into public.form_deliveries (mentee_id, form_type, source_id, recipient_role, trigger_kind, requested_by)
      values (v_mentee_id, p_form_type, p_source_id, v_role, 'manual', v_uid);
      v_queued := v_queued || v_role;
    end if;
  end loop;

  return jsonb_build_object('queued', to_jsonb(v_queued), 'skipped', v_skipped);
end;
$$;

revoke all on function public.claim_form_deliveries(int, int)        from public, anon, authenticated;
revoke all on function public.finish_form_deliveries(jsonb)          from public, anon, authenticated;
revoke all on function public.form_delivery_settings()               from public, anon, authenticated;
revoke all on function public.form_delivery_context(text, uuid)      from public, anon, authenticated;
revoke all on function public.request_form_delivery(text, uuid, text[]) from public, anon;
grant execute on function public.claim_form_deliveries(int, int)        to service_role;
grant execute on function public.finish_form_deliveries(jsonb)          to service_role;
grant execute on function public.form_delivery_settings()               to service_role;
grant execute on function public.form_delivery_context(text, uuid)      to service_role;
grant execute on function public.request_form_delivery(text, uuid, text[]) to authenticated, service_role;

-- Verification: on success this returns one row with status = 'ok'.
select
  case when c.ok and t.ok and s.ok and not t.api_can_read and f.n = 5 and g.n = 6
            and s.enabled = false then 'ok' else 'incomplete' end as status,
  c.ok as resources_columns_exist,
  t.ok as outbox_exists,
  s.ok as settings_exist,
  s.enabled as feature_enabled,
  f.n as rpcs,
  g.n as triggers,
  t.api_can_read as api_roles_can_read_outbox,
  (select count(*) from public.form_deliveries) as queued_deliveries
from
  (select count(*) = 2 as ok from information_schema.columns
    where table_schema = 'public' and table_name = 'check_ins'
      and column_name in ('resources_directed_to', 'resources_directed_note')) c,
  (select to_regclass('public.form_deliveries') is not null as ok,
          coalesce(has_table_privilege('authenticated', to_regclass('public.form_deliveries'), 'select'), false)
            or coalesce(has_table_privilege('anon', to_regclass('public.form_deliveries'), 'select'), false) as api_can_read) t,
  (select to_regclass('private.form_delivery_settings') is not null as ok,
          (select enabled from private.form_delivery_settings where id) as enabled) s,
  (select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('claim_form_deliveries', 'finish_form_deliveries',
          'form_delivery_settings', 'form_delivery_context', 'request_form_delivery')) f,
  (select count(*)::int as n from pg_trigger
    where not tgisinternal and tgname in ('check_in_private_form_delivery', 'check_ins_form_delivery',
          'kickoff_sessions_form_delivery', 'escalations_form_delivery',
          'graduation_recommendations_form_delivery', 'form_deliveries_dispatch')) g;
