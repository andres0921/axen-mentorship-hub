# Agent onboarding: public intake form + portal onboarding

Two ways for an agent to tell Andres about themselves and their goals, both
stored as one onboarding profile per mentee.

## 1. Shareable public intake link

**https://mentorship.andresaviles.com/intake/**

No login. Mobile-friendly, AXEN branded. Fields:

- Full name, email, phone number (required)
- Real estate experience, license status, deals closed so far (optional)
- Their "why" (what got them into real estate and what they want out of mentorship)
- 90-day goal, 12-month goal
- Biggest current challenge / where they want the most help
- Systems they're set up on or comfortable with: Lofty CRM, LightSpeed VT,
  SkySlope, Nexa Lending, None yet, plus a free-text "other"
- Preferred contact method, weekly availability, and whether the weekly mentee
  meeting (Mondays at 3 PM CT) works for them

The page posts to `POST /api/intake` (`api/intake.js`, logic in
`api/_lib/intake.js`), which validates the answers and inserts one row into
`public.agent_intakes` with the service role. Protections: hidden honeypot
field, 20 KB payload cap, same-origin check, max 5 submissions per IP per hour
and 3 per email per day (only a SHA-256 of the IP is stored). `anon` has no
direct access to the table.

After a submission, one notification email goes to the admin if
`RESEND_API_KEY` is configured. Email failures never fail the submission. The
applicant is never emailed.

## 2. Intakes view (mentor / admin app)

Sidebar → **Intakes** (badge = number of new intakes).

- **Copy intake link** copies the public link above.
- Filter by status: New, Reviewed, Converted, Archived (or All). **View answers**
  shows everything the agent wrote.
- **Convert to Mentee** creates a new mentee owned by you, pre-filled with the
  agent's name, email and phone, copies the answers into their onboarding
  profile, and marks the intake Converted. No invite email is sent; invite them
  from the mentee's **Portal access** card as usual.
- **Link to existing mentee** attaches the intake to a mentee you manage (same
  email matches are listed first and flagged).
- Mark reviewed / Archive / Restore.

On each mentee's detail page, the **Onboarding & Goals** card shows the
onboarding profile and where it came from (public intake form or portal).

## 3. First-login portal onboarding

When an invited mentee signs in for the first time, the welcome screen now asks
them to confirm their phone number **and** answer the same onboarding
questions. If they already filled out the public intake form with the same
email (converted/linked, or matched by email), their answers are pre-filled so
they only review and update them.

Later, mentees can view and edit their answers from **Account → Onboarding &
goals**. Mentees can only read and save their own onboarding profile (through
`get_my_onboarding()` / `save_my_onboarding()`); the assigned mentor and admins
can read it. If migration 0011 isn't applied yet, the portal shows the original
phone-only welcome screen.

## SQL migration

File: `supabase/migrations/0011_agent_onboarding.sql`. Only **adds** two tables
(`agent_intakes`, `mentee_onboarding`) and functions; nothing existing changes.
Safe to run before or after the code deploys. Idempotent.

Supabase dashboard → **SQL Editor → New query** → paste the whole file → **Run**.

Then run this verification query (copy of the one at the bottom of the file).
Expect one row: `status = ok`, both `*_exists = true`, both `*_rls = true`,
`anon_grants = 0`, `authenticated_write_grants = 0`, `rpcs = 4`.

```sql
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
```

## Environment variables (Vercel)

The endpoint needs the existing `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`.
Optional:

| Variable | Default | Purpose |
|---|---|---|
| `RESEND_API_KEY` | (existing) | Without it, no admin notification email is sent |
| `INTAKE_NOTIFY_EMAIL` | `ACTIVITY_ADMIN_EMAIL`, else `aaviles@axenrealty.com` | Where new-intake notifications go |
| `INTAKE_NOTIFY_ENABLED` | on | Set to `0` to turn off the admin notification |
| `REMINDER_FROM_EMAIL`, `SITE_URL` | (existing) | Sender and link in the notification |

## Tests

- `npm test`: unit tests in `tests/agent-onboarding.test.js` (validation,
  honeypot, rate limits, payload size, cross-site, email fail-safe, escaping,
  wiring) plus the build smoke test, which now also checks `intake/index.html`.
- `npm run test:rls`: `supabase/tests/agent_onboarding.sql` checks anon lockout,
  mentee isolation, email-matched pre-fill, convert and link rules on a
  throwaway local Postgres.
