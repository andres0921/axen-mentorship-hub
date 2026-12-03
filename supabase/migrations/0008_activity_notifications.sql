-- 0008: mentee activity notifications (mentor + admin email on mentee activity).
--
-- Requires 0005 (leads, lead_interactions). Only ADDS objects: nothing existing
-- is dropped, replaced or re-granted, so the running app is unaffected and no
-- existing RLS policy changes.
-- Idempotent (safe to re-run). Re-running keeps rows already in the outbox and
-- keeps the dispatcher settings (URL / secret / enabled).
--
-- Adds:
--   public.activity_events   outbox: one row per mentee activity worth an email
--                            (service_role only; RLS on, no policies)
--   triggers (AFTER INSERT/UPDATE) on self_check_ins, help_requests, leads,
--                            lead_interactions -> private.log_mentee_activity()
--                            * only when the acting user IS the mentee
--                            * never raises: a logging failure can't block a save
--                            * skips no-op updates, lead updates caused by
--                              logging an interaction, and rapid repeat lead edits
--   AFTER INSERT on activity_events -> private.dispatch_activity_notification()
--                            wakes POST {SITE}/api/hooks/activity-notifications
--                            through pg_net, if enabled and configured
--   private.activity_notification_settings  dispatcher URL + shared secret
--   public.claim_activity_events / finish_activity_events /
--   public.activity_notification_recipients   RPCs for the Vercel function
--                            (service_role only)

do $$
begin
  if to_regclass('public.leads') is null or to_regclass('public.lead_interactions') is null then
    raise exception '0008 requires 0005: leads / lead_interactions do not exist';
  end if;
  if to_regclass('public.self_check_ins') is null or to_regclass('public.help_requests') is null then
    raise exception '0008 requires 0004: self_check_ins / help_requests do not exist';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- outbox
-- ---------------------------------------------------------------------------
create table if not exists public.activity_events (
  id               uuid primary key default gen_random_uuid(),
  mentee_id        uuid not null references public.mentees (id) on delete cascade,
  kind             text not null check (kind in (
                     'check_in_submitted', 'check_in_updated',
                     'help_request',
                     'lead_added', 'lead_updated', 'lead_interaction')),
  source_table     text not null,
  source_id        uuid not null,
  lead_id          uuid,           -- no FK: the event survives a deleted lead
  actor_user_id    uuid,
  details          jsonb not null default '{}'::jsonb,
  status           text not null default 'pending'
                   check (status in ('pending', 'processing', 'sent', 'skipped', 'failed')),
  attempts         int not null default 0,
  claimed_at       timestamptz,
  processed_at     timestamptz,
  note             text,
  dispatch_request_id bigint,
  created_at       timestamptz not null default now()
);

create index if not exists activity_events_open_idx on public.activity_events (created_at)
  where status in ('pending', 'processing');
create index if not exists activity_events_mentee_idx on public.activity_events (mentee_id, created_at desc);
create index if not exists activity_events_lead_idx on public.activity_events (lead_id, created_at desc)
  where lead_id is not null;

alter table public.activity_events enable row level security;
revoke all on public.activity_events from public, anon, authenticated;
grant all on public.activity_events to service_role;

-- ---------------------------------------------------------------------------
-- dispatcher settings (private schema: not exposed through the Data API)
-- ---------------------------------------------------------------------------
create table if not exists private.activity_notification_settings (
  id         boolean primary key default true check (id),
  enabled    boolean not null default false,
  hook_url   text check (hook_url is null or hook_url ~ '^https://'),
  hook_secret text,
  updated_at timestamptz not null default now()
);
insert into private.activity_notification_settings (id) values (true) on conflict (id) do nothing;
revoke all on private.activity_notification_settings from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- enqueue: called by the row triggers. Never raises.
-- ---------------------------------------------------------------------------
create or replace function private.enqueue_activity_event(
  p_mentee_id uuid,
  p_kind text,
  p_source_table text,
  p_source_id uuid,
  p_lead_id uuid,
  p_details jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  uuid := (select auth.uid());
  v_mentee uuid;
  v_debounce interval;
begin
  select m.mentee_user_id into v_mentee from public.mentees m where m.id = p_mentee_id;
  -- Only the mentee's own actions. Mentor/admin actions, SQL editor and
  -- service-role writes (no JWT) never notify.
  if v_actor is null or v_mentee is null or v_actor <> v_mentee then
    return;
  end if;

  -- Debounce rapid repeat lead edits: if an earlier lead event for the same
  -- lead is still waiting to be emailed, or one was emailed in the last 10
  -- minutes, this edit is dropped (the earlier email covers it).
  if p_kind = 'lead_updated' and p_lead_id is not null then
    v_debounce := interval '10 minutes';
    if exists (
      select 1 from public.activity_events e
       where e.lead_id = p_lead_id
         and e.kind in ('lead_added', 'lead_updated')
         and (e.status in ('pending', 'processing')
              or (e.status = 'sent' and e.processed_at > now() - v_debounce))
    ) then
      return;
    end if;
  end if;

  insert into public.activity_events (mentee_id, kind, source_table, source_id, lead_id, actor_user_id, details)
  values (p_mentee_id, p_kind, p_source_table, p_source_id, p_lead_id, v_actor, coalesce(p_details, '{}'::jsonb));
exception when others then
  raise warning 'activity notification not queued (%)', sqlstate;
end;
$$;
revoke all on function private.enqueue_activity_event(uuid, text, text, uuid, uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- row triggers
-- ---------------------------------------------------------------------------
create or replace function private.log_mentee_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_changed text[] := '{}';
  v_lead    record;
begin
  if tg_table_name = 'self_check_ins' then
    if tg_op = 'UPDATE' then
      -- Mentor "mark reviewed" only touches reviewed_at / reviewed_by.
      if (to_jsonb(new) - 'updated_at' - 'reviewed_at' - 'reviewed_by')
         is not distinct from (to_jsonb(old) - 'updated_at' - 'reviewed_at' - 'reviewed_by') then
        return null;
      end if;
    end if;
    perform private.enqueue_activity_event(
      new.mentee_id,
      case when tg_op = 'INSERT' then 'check_in_submitted' else 'check_in_updated' end,
      'self_check_ins', new.id, null,
      jsonb_build_object(
        'week_of', new.week_of,
        'help_needed', new.help_needed,
        'conversations_count', new.conversations_count,
        'appointments_set', new.appointments_set));

  elsif tg_table_name = 'help_requests' then
    if tg_op <> 'INSERT' then
      return null;
    end if;
    perform private.enqueue_activity_event(
      new.mentee_id, 'help_request', 'help_requests', new.id, null,
      jsonb_build_object(
        'category', new.category,
        'urgency', new.urgency,
        'message_excerpt', left(new.message, 280)));

  elsif tg_table_name = 'leads' then
    if tg_op = 'UPDATE' then
      -- Logging an interaction updates the lead from a nested trigger
      -- (private.apply_lead_interaction). The interaction event covers it.
      if pg_trigger_depth() > 1 then
        return null;
      end if;
      if (to_jsonb(new) - 'updated_at') is not distinct from (to_jsonb(old) - 'updated_at') then
        return null;
      end if;
      select coalesce(array_agg(k order by k), '{}') into v_changed
        from jsonb_object_keys(to_jsonb(new)) k
       where k not in ('updated_at', 'id', 'mentee_id', 'created_at')
         and (to_jsonb(new) -> k) is distinct from (to_jsonb(old) -> k);
    end if;
    perform private.enqueue_activity_event(
      new.mentee_id,
      case when tg_op = 'INSERT' then 'lead_added' else 'lead_updated' end,
      'leads', new.id, new.id,
      jsonb_build_object(
        'lead_name', new.name,
        'lead_type', new.lead_type,
        'lead_status', new.status,
        'changed_fields', to_jsonb(v_changed)));

  elsif tg_table_name = 'lead_interactions' then
    if tg_op <> 'INSERT' then
      return null;
    end if;
    select l.name, l.status into v_lead from public.leads l where l.id = new.lead_id;
    perform private.enqueue_activity_event(
      new.mentee_id, 'lead_interaction', 'lead_interactions', new.id, new.lead_id,
      jsonb_build_object(
        'lead_name', v_lead.name,
        'lead_status', v_lead.status,
        'interaction_kind', new.kind,
        'occurred_on', new.occurred_on,
        'follow_up_on', new.follow_up_on));
  end if;
  return null;
exception when others then
  raise warning 'activity notification trigger failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.log_mentee_activity() from public, anon, authenticated;

drop trigger if exists self_check_ins_activity on public.self_check_ins;
create trigger self_check_ins_activity
  after insert or update on public.self_check_ins
  for each row execute function private.log_mentee_activity();

drop trigger if exists help_requests_activity on public.help_requests;
create trigger help_requests_activity
  after insert on public.help_requests
  for each row execute function private.log_mentee_activity();

drop trigger if exists leads_activity on public.leads;
create trigger leads_activity
  after insert or update on public.leads
  for each row execute function private.log_mentee_activity();

drop trigger if exists lead_interactions_activity on public.lead_interactions;
create trigger lead_interactions_activity
  after insert on public.lead_interactions
  for each row execute function private.log_mentee_activity();

-- ---------------------------------------------------------------------------
-- dispatcher: wake the Vercel hook through pg_net (async, after commit).
-- Does nothing (and never raises) when disabled, unconfigured, or pg_net is
-- not installed.
-- ---------------------------------------------------------------------------
create or replace function private.dispatch_activity_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s   record;
  rid bigint;
begin
  select enabled, hook_url, hook_secret into s
    from private.activity_notification_settings where id;
  if not found or not s.enabled or s.hook_url is null or coalesce(s.hook_secret, '') = '' then
    return null;
  end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return null;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := $4)'
    into rid
    using s.hook_url,
          jsonb_build_object('source', 'activity_events', 'event_id', new.id),
          jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || s.hook_secret),
          10000;
  update public.activity_events set dispatch_request_id = rid where id = new.id;
  return null;
exception when others then
  raise warning 'activity notification dispatch failed (%)', sqlstate;
  return null;
end;
$$;
revoke all on function private.dispatch_activity_notification() from public, anon, authenticated;

drop trigger if exists activity_events_dispatch on public.activity_events;
create trigger activity_events_dispatch
  after insert on public.activity_events
  for each row execute function private.dispatch_activity_notification();

-- ---------------------------------------------------------------------------
-- RPCs for the Vercel function (service_role only)
-- ---------------------------------------------------------------------------
-- Claim open events (pending, or processing but abandoned > 10 min ago).
-- Optionally restrict to events older than p_min_age_seconds.
create or replace function public.claim_activity_events(
  p_limit int default 100,
  p_min_age_seconds int default 0
) returns setof public.activity_events
language sql
volatile
security definer
set search_path = ''
as $$
  update public.activity_events e
     set status = 'processing', claimed_at = now(), attempts = e.attempts + 1
   where e.id in (
     select c.id from public.activity_events c
      where (c.status = 'pending'
             or (c.status = 'processing' and c.claimed_at < now() - interval '10 minutes'))
        and c.created_at <= now() - make_interval(secs => greatest(coalesce(p_min_age_seconds, 0), 0))
      order by c.created_at
      limit greatest(least(coalesce(p_limit, 100), 500), 1)
      for update skip locked
   )
  returning e.*;
$$;

-- Record outcomes: p_results = [{"id": uuid, "status": "sent|skipped|pending|failed", "note": text}]
-- Only rows currently 'processing' are changed.
create or replace function public.finish_activity_events(p_results jsonb)
returns int
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n int;
begin
  update public.activity_events e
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

-- Mentor of each mentee (mentees.user_id -> profiles, falling back to auth.users).
create or replace function public.activity_notification_recipients(p_mentee_ids uuid[])
returns table (mentee_id uuid, mentee_name text, mentor_user_id uuid, mentor_email text, mentor_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id,
         m.full_name,
         m.user_id,
         coalesce(nullif(lower(p.email), ''), lower(u.email)),
         p.full_name
    from public.mentees m
    left join public.profiles p on p.id = m.user_id
    left join auth.users u on u.id = m.user_id
   where m.id = any (p_mentee_ids);
$$;

revoke all on function public.claim_activity_events(int, int)          from public, anon, authenticated;
revoke all on function public.finish_activity_events(jsonb)            from public, anon, authenticated;
revoke all on function public.activity_notification_recipients(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_activity_events(int, int)          to service_role;
grant execute on function public.finish_activity_events(jsonb)            to service_role;
grant execute on function public.activity_notification_recipients(uuid[]) to service_role;

-- Verification: on success this returns one row with status = 'ok'.
select
  case when t.ok and s.ok and f.n = 3 and g.n = 5 and not t.anon_can_read then 'ok' else 'incomplete' end as status,
  t.ok as outbox_exists,
  s.ok as settings_exist,
  f.n  as rpcs,
  g.n  as triggers,
  t.anon_can_read as api_roles_can_read_outbox
from
  (select to_regclass('public.activity_events') is not null as ok,
          coalesce(has_table_privilege('authenticated', to_regclass('public.activity_events'), 'select'), false)
            or coalesce(has_table_privilege('anon', to_regclass('public.activity_events'), 'select'), false) as anon_can_read) t,
  (select to_regclass('private.activity_notification_settings') is not null as ok) s,
  (select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('claim_activity_events', 'finish_activity_events', 'activity_notification_recipients')) f,
  (select count(*)::int as n from pg_trigger
    where not tgisinternal and tgname in ('self_check_ins_activity', 'help_requests_activity', 'leads_activity',
                                          'lead_interactions_activity', 'activity_events_dispatch')) g;
