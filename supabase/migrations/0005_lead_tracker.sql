-- 0005: mentee lead tracker.
--
-- Requires 0004 (mentee link + private.my_mentee_id()).
-- Idempotent (safe to re-run).
--
-- Adds:
--   leads              mentee-owned leads (mentee: full CRUD on own; mentor/admin: SELECT)
--   lead_interactions  call/text/email/... log per lead (same access model)
--                      AFTER INSERT trigger bumps leads.last_contacted_at and
--                      leads.next_follow_up_on
--   lead_reminders     idempotency log for the daily reminder email
--                      (service_role only; written by api/cron/lead-reminders.js)

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'my_mentee_id') then
    raise exception '0005 requires 0004: private.my_mentee_id() does not exist';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- leads
-- ---------------------------------------------------------------------------
create table if not exists public.leads (
  id                uuid primary key default gen_random_uuid(),
  mentee_id         uuid not null references public.mentees (id) on delete cascade,
  name              text not null check (char_length(btrim(name)) between 1 and 200),
  lead_type         text not null check (lead_type in ('investor', 'seller', 'first_time_buyer', 'mortgage')),
  status            text not null default 'new'
                    check (status in ('new', 'contacted', 'nurturing', 'appointment_set', 'under_contract', 'closed', 'lost')),
  phone             text check (char_length(phone) <= 40),
  email             text check (char_length(email) <= 320),
  source            text check (char_length(source) <= 200),
  notes             text check (char_length(notes) <= 5000),
  last_contacted_at date,
  next_follow_up_on date,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- (id, mentee_id) target for lead_interactions' composite FK: an interaction
-- can never point at another mentee's lead.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_id_mentee_id_key') then
    alter table public.leads add constraint leads_id_mentee_id_key unique (id, mentee_id);
  end if;
end;
$$;

create index if not exists leads_mentee_id_idx on public.leads (mentee_id);
create index if not exists leads_follow_up_open_idx on public.leads (next_follow_up_on)
  where next_follow_up_on is not null and status not in ('closed', 'lost');

drop trigger if exists leads_set_updated_at on public.leads;
create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

alter table public.leads enable row level security;

-- mentee (own), mentor (own mentees), admin (all)
drop policy if exists leads_select on public.leads;
create policy leads_select on public.leads
  for select to authenticated
  using (mentee_id in (select private.accessible_mentee_ids()));

drop policy if exists leads_insert_mentee on public.leads;
create policy leads_insert_mentee on public.leads
  for insert to authenticated
  with check (mentee_id = (select private.my_mentee_id()));

drop policy if exists leads_update_mentee on public.leads;
create policy leads_update_mentee on public.leads
  for update to authenticated
  using      (mentee_id = (select private.my_mentee_id()))
  with check (mentee_id = (select private.my_mentee_id()));

drop policy if exists leads_delete_mentee on public.leads;
create policy leads_delete_mentee on public.leads
  for delete to authenticated
  using (mentee_id = (select private.my_mentee_id()));

revoke all on public.leads from anon, authenticated;
grant select, delete on public.leads to authenticated;
grant insert (mentee_id, name, lead_type, status, phone, email, source, notes,
              last_contacted_at, next_follow_up_on)
  on public.leads to authenticated;
grant update (name, lead_type, status, phone, email, source, notes,
              last_contacted_at, next_follow_up_on, updated_at)
  on public.leads to authenticated;
-- mentee_id: no UPDATE grant (a lead can't be moved to another mentee).
grant all on public.leads to service_role;

-- ---------------------------------------------------------------------------
-- lead_interactions
-- ---------------------------------------------------------------------------
create table if not exists public.lead_interactions (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null,
  mentee_id    uuid not null,
  occurred_on  date not null default current_date,
  kind         text not null default 'call' check (kind in ('call', 'text', 'email', 'in_person', 'other')),
  note         text check (char_length(note) <= 5000),
  follow_up_on date,
  created_at   timestamptz not null default now(),
  constraint lead_interactions_lead_fkey foreign key (lead_id, mentee_id)
    references public.leads (id, mentee_id) on delete cascade
);
create index if not exists lead_interactions_lead_idx on public.lead_interactions (lead_id, occurred_on desc);
create index if not exists lead_interactions_mentee_idx on public.lead_interactions (mentee_id);

-- Logging an interaction moves the lead's last contact forward (never back)
-- and, when the interaction carries a follow-up date, sets the next follow-up.
-- SECURITY DEFINER so it works without granting extra columns; it only touches
-- the lead the (RLS-checked, FK-checked) interaction belongs to.
create or replace function private.apply_lead_interaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.leads l
     set last_contacted_at = greatest(coalesce(l.last_contacted_at, new.occurred_on), new.occurred_on),
         next_follow_up_on = coalesce(new.follow_up_on, l.next_follow_up_on)
   where l.id = new.lead_id and l.mentee_id = new.mentee_id;
  return null;
end;
$$;
revoke all on function private.apply_lead_interaction() from public, anon, authenticated;

drop trigger if exists lead_interactions_apply on public.lead_interactions;
create trigger lead_interactions_apply
  after insert on public.lead_interactions
  for each row execute function private.apply_lead_interaction();

alter table public.lead_interactions enable row level security;

drop policy if exists lead_interactions_select on public.lead_interactions;
create policy lead_interactions_select on public.lead_interactions
  for select to authenticated
  using (mentee_id in (select private.accessible_mentee_ids()));

drop policy if exists lead_interactions_insert_mentee on public.lead_interactions;
create policy lead_interactions_insert_mentee on public.lead_interactions
  for insert to authenticated
  with check (mentee_id = (select private.my_mentee_id()));

drop policy if exists lead_interactions_update_mentee on public.lead_interactions;
create policy lead_interactions_update_mentee on public.lead_interactions
  for update to authenticated
  using      (mentee_id = (select private.my_mentee_id()))
  with check (mentee_id = (select private.my_mentee_id()));

drop policy if exists lead_interactions_delete_mentee on public.lead_interactions;
create policy lead_interactions_delete_mentee on public.lead_interactions
  for delete to authenticated
  using (mentee_id = (select private.my_mentee_id()));

revoke all on public.lead_interactions from anon, authenticated;
grant select, delete on public.lead_interactions to authenticated;
grant insert (lead_id, mentee_id, occurred_on, kind, note, follow_up_on)
  on public.lead_interactions to authenticated;
grant update (occurred_on, kind, note, follow_up_on)
  on public.lead_interactions to authenticated;
grant all on public.lead_interactions to service_role;

-- ---------------------------------------------------------------------------
-- lead_reminders: one row per (lead, follow-up date) already emailed.
-- service_role only (RLS on, no policies, no grants to API roles).
-- ---------------------------------------------------------------------------
create table if not exists public.lead_reminders (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null references public.leads (id) on delete cascade,
  follow_up_on date not null,
  sent_at      timestamptz not null default now(),
  unique (lead_id, follow_up_on)
);

alter table public.lead_reminders enable row level security;
revoke all on public.lead_reminders from anon, authenticated;
grant all on public.lead_reminders to service_role;
