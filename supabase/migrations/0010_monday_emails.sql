-- 0010_monday_emails.sql
-- Idempotency log for the two Monday admin emails (weekly mentorship report and
-- feedback reminder). One row per (email kind, Monday) that was claimed for
-- sending: the unique key is what guarantees each email goes out at most once a
-- week, even if the daily cron fires twice. service_role only (RLS on, no
-- policies, no grants to API roles), like lead_reminders.
--
-- Only ADDS one table. Safe to run before or after the code deploys; the emails
-- stay off until MONDAY_EMAILS_ENABLED is set on Vercel. Idempotent (re-runnable).
-- Numbered 0010 because 0009 is taken by the progression-form PDFs PR (#12).

create table if not exists public.monday_email_log (
  id         uuid primary key default gen_random_uuid(),
  email_kind text not null check (email_kind in ('weekly_report', 'feedback_reminder')),
  week_of    date not null,                -- the Monday (America/Chicago) the email is for
  sent_at    timestamptz not null default now(),
  unique (email_kind, week_of)
);

alter table public.monday_email_log enable row level security;
revoke all on public.monday_email_log from anon, authenticated;
grant all on public.monday_email_log to service_role;

-- Verification: expect one row, status = ok, rls_enabled = true, api_grants = 0
select
  'ok'::text as status,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'monday_email_log') = 1 as table_exists,
  (select c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'monday_email_log') as rls_enabled,
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public' and table_name = 'monday_email_log'
      and grantee in ('anon', 'authenticated')) as api_grants;
