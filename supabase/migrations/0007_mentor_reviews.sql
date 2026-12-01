-- 0007: mentee → mentor reviews ("Feedback for my mentor").
--
-- Requires 0006 (mentees_select INSERT … RETURNING fix; also implies 0004
-- helpers: private.my_mentee_id / my_mentor_id / is_admin).
-- Idempotent (safe to re-run).
--
-- Adds:
--   mentor_reviews           mentee-authored ratings + optional comment
--                            (mentee: INSERT + SELECT own rows; no UPDATE/DELETE)
--   mentor_reviews_visible   security-barrier view for mentors/admins.
--                            Strips mentee_id (and week-buckets created_at)
--                            when is_anonymous and the caller is the assigned
--                            mentor — even if that person is also an admin.
--                            A different admin can still see the author.
--
-- Mentors must not SELECT the base table (no policy for them). The app reads
-- the view, never mentor_reviews, so mentee_id cannot leak over the API.
--
-- Cadence and eligibility are enforced by a BEFORE INSERT trigger (30 days,
-- portal_access = 'active', status in active/escalated) and again in the
-- INSERT WITH CHECK policy.
--
-- INSERT … RETURNING: the mentee SELECT policy checks mentee_id against
-- private.my_mentee_id() (reads mentees/profiles, not this table), so a
-- STABLE snapshot cannot hide the new row. The mentee app still inserts
-- without .select(), matching help_requests.

do $$
declare
  v_qual text;
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'my_mentee_id') then
    raise exception '0007 requires 0004: private.my_mentee_id() does not exist';
  end if;
  select pg_get_expr(p.polqual, p.polrelid) into v_qual
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'mentees' and p.polname = 'mentees_select';
  if v_qual is null or v_qual ilike '%accessible_mentee_ids%' then
    raise exception '0007 requires 0006: mentees_select still uses accessible_mentee_ids() (or is missing)';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Eligibility helper (STABLE, reads mentees — safe for INSERT WITH CHECK)
-- ---------------------------------------------------------------------------
create or replace function private.mentee_can_review_mentor(p_mentee_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.mentees m
    where m.id = p_mentee_id
      and m.portal_access = 'active'
      and m.status in ('active', 'escalated')
  )
$$;
revoke all on function private.mentee_can_review_mentor(uuid) from public, anon;
grant execute on function private.mentee_can_review_mentor(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- mentor_reviews
-- ---------------------------------------------------------------------------
create table if not exists public.mentor_reviews (
  id                     uuid primary key default gen_random_uuid(),
  mentee_id              uuid not null references public.mentees (id) on delete cascade,
  mentor_id              uuid not null references auth.users (id) on delete cascade,
  submitted_by           uuid not null default auth.uid() references auth.users (id) on delete cascade,
  overall_rating         int not null check (overall_rating between 1 and 5),
  support_rating         int not null check (support_rating between 1 and 5),
  guidance_rating        int not null check (guidance_rating between 1 and 5),
  responsiveness_rating  int not null check (responsiveness_rating between 1 and 5),
  comment                text check (comment is null or char_length(comment) between 1 and 5000),
  is_anonymous           boolean not null default false,
  created_at             timestamptz not null default now()
);

create index if not exists mentor_reviews_mentor_id_idx on public.mentor_reviews (mentor_id);
create index if not exists mentor_reviews_mentee_id_idx on public.mentor_reviews (mentee_id);
create index if not exists mentor_reviews_mentee_created_idx on public.mentor_reviews (mentee_id, created_at desc);

-- Stamp mentor_id from the mentee row (client cannot spoof it — column is
-- not granted for INSERT) and enforce cadence + active-portal eligibility.
create or replace function private.stamp_mentor_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mentor uuid;
  v_access text;
  v_status text;
  v_last   timestamptz;
begin
  select m.user_id, m.portal_access, m.status
    into v_mentor, v_access, v_status
    from public.mentees m
   where m.id = new.mentee_id;

  if v_mentor is null then
    raise exception 'Mentee not found'
      using errcode = '23503';
  end if;

  new.mentor_id := v_mentor;
  if new.submitted_by is null then
    new.submitted_by := auth.uid();
  end if;

  if v_access is distinct from 'active' or v_status not in ('active', 'escalated') then
    raise exception 'Only active mentees can submit mentor feedback'
      using errcode = 'P0001';
  end if;

  select max(r.created_at) into v_last
    from public.mentor_reviews r
   where r.mentee_id = new.mentee_id;

  if v_last is not null and v_last > now() - interval '30 days' then
    raise exception 'You can send more feedback after %',
      to_char((v_last + interval '30 days') at time zone 'America/Chicago', 'YYYY-MM-DD')
      using errcode = 'P0001';
  end if;

  if new.comment is not null and btrim(new.comment) = '' then
    new.comment := null;
  end if;

  return new;
end;
$$;
revoke all on function private.stamp_mentor_review() from public, anon, authenticated;

drop trigger if exists mentor_reviews_stamp on public.mentor_reviews;
create trigger mentor_reviews_stamp
  before insert on public.mentor_reviews
  for each row execute function private.stamp_mentor_review();

alter table public.mentor_reviews enable row level security;

-- Mentee sees only their own rows. Checks the candidate row's mentee_id
-- against my_mentee_id() (does not scan mentor_reviews), so INSERT … RETURNING
-- works.
drop policy if exists mentor_reviews_select_own on public.mentor_reviews;
create policy mentor_reviews_select_own on public.mentor_reviews
  for select to authenticated
  using (
    mentee_id = (select private.my_mentee_id())
    and submitted_by = (select auth.uid())
  );

drop policy if exists mentor_reviews_insert_mentee on public.mentor_reviews;
create policy mentor_reviews_insert_mentee on public.mentor_reviews
  for insert to authenticated
  with check (
    mentee_id = (select private.my_mentee_id())
    and submitted_by = (select auth.uid())
    and mentor_id = (select private.my_mentor_id())
    and (select private.mentee_can_review_mentor(mentee_id))
  );

revoke all on public.mentor_reviews from anon, authenticated;
grant insert (mentee_id, overall_rating, support_rating, guidance_rating,
              responsiveness_rating, comment, is_anonymous)
  on public.mentor_reviews to authenticated;
grant select on public.mentor_reviews to authenticated;
grant all on public.mentor_reviews to service_role;

-- ---------------------------------------------------------------------------
-- mentor_reviews_visible: mentors and admins only. Owned by the migration
-- role (bypasses table RLS). Do not grant SELECT on the base table to staff
-- — they must use this view. security_invoker is left off on purpose: with
-- it on, staff would need a table SELECT policy, which would expose mentee_id.
-- ---------------------------------------------------------------------------
drop view if exists public.mentor_reviews_visible;
create view public.mentor_reviews_visible
  with (security_barrier = true)
  as
select
  r.id,
  case
    when r.is_anonymous and r.mentor_id = (select auth.uid()) then null
    else r.mentee_id
  end as mentee_id,
  r.mentor_id,
  r.overall_rating,
  r.support_rating,
  r.guidance_rating,
  r.responsiveness_rating,
  r.comment,
  r.is_anonymous,
  case
    when r.is_anonymous and r.mentor_id = (select auth.uid()) then
      date_trunc('week', r.created_at at time zone 'America/Chicago')
        at time zone 'America/Chicago'
    else r.created_at
  end as created_at
from public.mentor_reviews r
where r.mentor_id = (select auth.uid())
   or (select private.is_admin());

comment on view public.mentor_reviews_visible is
  'Staff-facing mentee→mentor reviews. mentee_id is null for anonymous rows when the caller is the assigned mentor, including an admin who is that mentor.';

revoke all on public.mentor_reviews_visible from public, anon;
grant select on public.mentor_reviews_visible to authenticated, service_role;

-- Verification: on success this returns one row:
--   status = 'ok', table_exists = true, view_exists = true,
--   rls_enabled = true, policies = 2
select
  case
    when t.ok and v.ok and coalesce(r.rls, false) and p.n = 2 then 'ok'
    else 'incomplete'
  end as status,
  t.ok as table_exists,
  v.ok as view_exists,
  coalesce(r.rls, false) as rls_enabled,
  p.n as policies
from
  (select exists (
     select 1 from information_schema.tables
     where table_schema = 'public' and table_name = 'mentor_reviews'
   ) as ok) t,
  (select exists (
     select 1 from information_schema.views
     where table_schema = 'public' and table_name = 'mentor_reviews_visible'
   ) as ok) v,
  (select c.relrowsecurity as rls
     from pg_class c
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'mentor_reviews') r,
  (select count(*)::int as n
     from pg_policy p
     join pg_class c on c.oid = p.polrelid
     join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'mentor_reviews') p;
