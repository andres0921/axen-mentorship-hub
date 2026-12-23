# Database migrations

`supabase/schema.sql` is the original schema (already applied to the live
`agent-mentorship-hub` project, ref `delfnadofjhlasxafvri`). Everything since is in
this folder and must be applied **in order**:

| File | What it does |
|---|---|
| `0001_profiles_roles.sql` | `profiles` table + roles (`pending/mentee/mentor/admin`), new-user trigger, backfills **every existing auth user as `mentor`**, `private.*` helper functions, tightened mentor policies |
| `0002_private_side_tables.sql` | `mentee_private_notes`, `check_in_private`, `mentor_feedback_private` + copies the existing private data into them |
| `0003_drop_old_private_columns.sql` | re-copies anything new, verifies nothing would be lost, then **drops** `mentees.notes`, `check_ins.general_assessment_notes / verification_notes / escalation_flag / escalation_notes`, `mentor_feedback.private_notes / overall_rating` |
| `0004_mentee_portal.sql` | mentee link columns, invitations, share flags, `self_check_ins`, `help_requests`, `program_settings`, graduation approval workflow, mentee RPCs. Refuses to run unless 0003 has run |

| `0005_lead_tracker.sql` | mentee lead tracker: `leads`, `lead_interactions` (insert trigger updates the lead's `last_contacted_at` / `next_follow_up_on`), `lead_reminders` (service-role-only log for the daily reminder email). Mentee: full CRUD on own rows; assigned mentor + admin: read only. Refuses to run unless 0004 has run. See `docs/LEAD_TRACKER.md` |
| `0006_PLACEHOLDER` | PLACEHOLDER |
| `0007_mentor_reviews.sql` | Mentee → mentor reviews: `mentor_reviews` table (mentee INSERT + SELECT own rows) and `mentor_reviews_visible` view for mentors/admins. Anonymous rows hide `mentee_id` from the assigned mentor, even if that person is also admin. 30-day cadence and active-portal eligibility are enforced by a trigger + RLS. Refuses to run unless 0006 has run. See `docs/MENTOR_FEEDBACK_PLAN.md`. |
| `0008_activity_notifications.sql` | Mentee activity notifications: outbox `activity_events`, AFTER triggers on `self_check_ins`, `help_requests`, `leads`, `lead_interactions` that queue an event only when the mentee made the change, a pg_net dispatcher (off by default) that wakes `/api/hooks/activity-notifications`, and service-role RPCs. Only adds objects. See `docs/ACTIVITY_NOTIFICATIONS.md`. |
| `0009_progression_form_pdfs.sql` | PDF progression forms: `check_ins.resources_directed_to/_note`, outbox `form_deliveries`, settings (feature OFF by default, admin BCC, test recipient), queue triggers, service-role RPCs and `request_form_delivery` for the manual Email PDF button. Only adds objects (plus a skip flag in `share_all_past_check_ins`). No backfill. See `docs/PROGRESSION_FORM_PDFS.md`. |
| `0010_monday_emails.sql` | Idempotency log `monday_email_log` (one row per email kind + Monday) for the Monday admin emails. Only adds a table; service-role only. See `docs/MONDAY_EMAILS.md`. |
| `0011_agent_onboarding.sql` | Agent onboarding: `agent_intakes` (public form at `/intake/`, written only by `api/intake.js` with the service role; mentors/admins read) and `mentees`-linked `mentee_onboarding` profiles, plus RPCs for mentee save/prefill and staff convert/link. Only adds objects. See `docs/AGENT_ONBOARDING.md`. |
| `0006_mentees_select_insert_returning.sql` | Fixes Add Mentee. 0004's `mentees_select` used `id IN (SELECT private.accessible_mentee_ids())`; that STABLE helper reads `mentees` and misses the row being inserted, so `INSERT ... RETURNING` (the app's `.insert().select()`) fails with an RLS error, including for admins. The policy now checks the candidate row directly (owner mentor, own mentee row, or admin). Privacy is unchanged. Refuses to run unless 0004 has run. |

All six are idempotent (safe to re-run).

### 0007 (mentor reviews) on the live project

Apply **before merging** the mentor-reviews PR (or immediately after, before
mentees try the new form). 0007 only **adds** a table and a view, so the
running app keeps working until the new code is deployed; the form shows
"isn't switched on yet" until this runs. SQL Editor → paste
`0007_mentor_reviews.sql` → **Run**. On success the verification query at the
bottom returns one row: `status = ok`, `table_exists = true`,
`view_exists = true`, `rls_enabled = true`, `policies = 2`.

### 0006 (Add Mentee RLS) on the live project

Apply this in the SQL Editor as soon as you can: it only replaces the
`mentees_select` policy, and **Add Mentee starts working as soon as it runs**
(no app deploy required). SQL Editor → paste `0006_mentees_select_insert_returning.sql` → **Run**.

### 0005 (lead tracker) on the live project

0001–0004 are already live. 0005 only **adds** tables, so it doesn't break the
running app and can be applied any time **before** the lead-tracker code is
merged to `main` (the app tolerates the tables being missing, but the Leads tab
stays empty until they exist). SQL Editor → paste `0005_lead_tracker.sql` → **Run**.
Go-live checklist (Vercel env vars, cron): `docs/LEAD_TRACKER.md`.

## ⚠️ Timing: 0003 breaks the old app

The app currently deployed from `main` (`js/app.js`) reads and writes the columns
0003 drops. From the moment 0003 runs until the new app is live, the old app's
notes, check-in and feedback saves fail. So:

1. Take a backup first: Supabase dashboard → **Database → Backups** (or download a
   `pg_dump`).
2. Apply 0001 → 0004 **immediately before merging the PR** (or right after merging,
   before anyone signs in), then merge so Vercel deploys the new app within minutes.
3. Tell mentors not to use the hub during that window (a few minutes).

## How to apply

**Option A: SQL Editor (no tooling).** Dashboard → **SQL Editor → New query**.
For each file in order (`0001` … `0007`): paste the whole file, click
**Run**, and confirm it succeeded before moving to the next one (0007 ends with a verification row: `status = ok`). If a
file errors, stop and don't run the next one. 0003 aborts with "Refusing to drop …"
rather than lose data.

**Option B: Supabase CLI.**
```bash
supabase link --project-ref delfnadofjhlasxafvri
supabase db push        # applies 0001..0007 in filename order
```

**Do NOT re-run `supabase/schema.sql` after these migrations.** It re-creates the
old own-row policies and table-wide grants, which would undo the role checks and
column grants added here.

## Make Andres the admin

0001 backfills every existing account as `mentor`. Then, in the SQL Editor:

```sql
update public.profiles
   set role = 'admin'
 where id = (select id from auth.users where lower(email) = lower('andres.e.aviles94@gmail.com'));

-- check: should return one row with role = admin
select p.id, p.email, p.role
  from public.profiles p
  join auth.users u on u.id = p.id
 where lower(u.email) = lower('andres.e.aviles94@gmail.com');
```

If the `select` returns nothing, that account doesn't exist yet. Create it
(Authentication → Users → Add user), then run the `update` again.

Other roles are managed the same way. A new mentor account starts as `pending`;
promote it with `update public.profiles set role = 'mentor' where id = (select id from auth.users where lower(email) = lower('<their email>'));`.
Role is never taken from user metadata, and API users can't write `profiles.role`.

## Program numbers

Graduation requires **4 closed transactions** and scores ≥ 4 for LightSpeed VT and
Lofty (4 closed confirmed by Andres; there are no per-stage deal targets). They live in `public.program_settings` (one row, `id = 1`),
with `src/shared/config.js` `PROGRAM` as the client fallback. To change them:

```sql
update public.program_settings
   set graduation_closed_required = 4,
       graduation_score_threshold = 4
 where id = 1;
```
Then update `PROGRAM` in `src/shared/config.js` to match.

## Local tests

`bash scripts/test-rls.sh` (or `npm run test:rls`) builds a throwaway local Postgres
database, applies schema + migrations twice (idempotency), and runs the RLS matrix.
It refuses to run against a non-local host.
