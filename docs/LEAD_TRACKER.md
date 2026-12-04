# Lead Tracker

Mentees track the people they're working with (investors, sellers, first-time
buyers, mortgage leads), log every call / text / email / meeting, and get a
morning email when a follow-up is due. Mentors and the admin see a read-only
summary on each mentee's page.

## Features

**Mentee portal (`/mentee/`, new "Leads" tab)**
- **Leads list** (`#leads`): filter by type, status (default: open = not closed/lost;
  "All statuses" or any single status) and "Due now". Overdue follow-ups have a red
  edge and an "Overdue · date" badge; due-today ones an amber edge and "Due today".
  Order: overdue (oldest first), due today, upcoming (soonest first), no follow-up,
  closed/lost.
- **Add / edit lead** (`#leads/new`, `#leads/<id>/edit`): name (required), type
  (required), status, phone, email, source, notes, next follow-up (with Tomorrow /
  In 3 days / Next week / In 2 weeks / Clear buttons) and last contacted. Delete
  (with confirmation) removes the lead and its activity.
- **Log interaction** (`#log`, `#log/<leadId>`): a structured form with a lead picker,
  how (call, text, email, in person, other), date (default today), note, and an
  optional follow-up date with the same quick buttons. No free-text date parsing.
  Saving updates the lead automatically (database trigger, see below).
- **Lead detail** (`#leads/<id>`): details, tap-to-call / mailto links, and an
  activity timeline (newest first). Interactions can be deleted. Deleting one does
  not roll the lead's dates back.
- **Home**: a "Follow-ups due today" card (due today plus overdue, overdue first,
  up to 5 with a one-tap **Log** button).

**Mentor / admin app (`/`)**: the mentee detail page opens with a **Leads** section
(counts plus a table of every lead for that mentee: name, type, status, last
contacted, next follow-up, date added). Rows are sorted overdue first, then by
follow-up date. It's read-only. The mentor app never loads lead phone numbers,
emails or notes.

**Reminder email**: every day at 14:00 UTC (8 AM Central standard time, 9 AM during
daylight time) a Vercel Cron job emails each mentee **one** digest of their leads
whose follow-up date is today or earlier (America/Chicago calendar), with a button
to `SITE_URL/mentee#leads`. A lead is reminded once per follow-up date. Setting a
new follow-up date means a new reminder when that date arrives.

Both apps keep working if migration 0005 hasn't been applied yet: the Leads tab
shows "isn't switched on yet" and the mentor summary shows no leads.

## Schema (`supabase/migrations/0005_lead_tracker.sql`)

| Table | Columns |
|---|---|
| `leads` | `id`, `mentee_id` → mentees (cascade), `name` (1–200 chars, required), `lead_type` (`investor`, `seller`, `first_time_buyer`, `mortgage`), `status` (`new` default, `contacted`, `nurturing`, `appointment_set`, `under_contract`, `closed`, `lost`), `phone`, `email`, `source`, `notes` (optional), `last_contacted_at` date, `next_follow_up_on` date, `created_at`, `updated_at` (trigger) |
| `lead_interactions` | `id`, `lead_id` + `mentee_id` (composite FK to `leads(id, mentee_id)`, cascade, so an interaction can't point at another mentee's lead), `occurred_on` date (default today), `kind` (`call` default, `text`, `email`, `in_person`, `other`), `note`, `follow_up_on` date (nullable), `created_at` |
| `lead_reminders` | `id`, `lead_id` → leads (cascade), `follow_up_on` date, `sent_at`, **unique (`lead_id`, `follow_up_on`)** |

The "enums" are `text` + `check` constraints, the same convention as the other tables.

**Trigger** `lead_interactions_apply` (AFTER INSERT, `private.apply_lead_interaction()`,
security definer, `search_path = ''`):
`last_contacted_at = greatest(coalesce(last_contacted_at, occurred_on), occurred_on)`,
and `next_follow_up_on = follow_up_on` when the interaction has one (otherwise unchanged).

**Access (RLS + column grants; anon gets nothing)**

| | `leads` / `lead_interactions` | `lead_reminders` |
|---|---|---|
| Mentee (linked, role `mentee`) | SELECT / INSERT / UPDATE / DELETE own rows only (`mentee_id = private.my_mentee_id()`). `leads.mentee_id` can't be updated | none |
| Assigned mentor | SELECT for their mentees (`private.accessible_mentee_ids()`) | none |
| Admin | SELECT all | none |
| Pending / revoked / anon | none | none |
| `service_role` | all (bypasses RLS) | all |

RLS tests: `supabase/tests/04_fixtures.sql` (one lead per mentee, two interactions)
and Case 22 in `supabase/tests/rls_matrix.sql` (isolation, trigger behaviour,
mentor/admin read-only, reminders service-role-only, revoked mentee). Run with
`npm run test:rls` against a local Postgres 17.

## Reminder job

- `api/cron/lead-reminders.js`: Vercel Node function (thin adapter).
- `api/_lib/reminders.js`: all of the logic, with no dependencies. `fetch`, env, clock and
  sleep are injected. Unit tests: `tests/reminders.test.js`.
- `vercel.json` → `"crons": [{ "path": "/api/cron/lead-reminders", "schedule": "0 14 * * *" }]`.

Per run: `GET` only. It needs `Authorization: Bearer $CRON_SECRET` (Vercel adds this header
itself when `CRON_SECRET` is set). Without it the request gets 401 and nothing is read. The job then:
1. reads leads with `next_follow_up_on <= today` (Chicago), status not closed/lost,
   whose mentee has an active portal login and an email, via the Supabase REST API
   with the service-role key. It selects no lead phone, email or notes.
2. drops (lead, date) pairs already in `lead_reminders`.
3. for each mentee: inserts the pairs into `lead_reminders` first (ignore duplicates;
   only rows this run inserted are emailed, so overlapping runs can't double-send),
   sends one email via the Resend REST API (with an `Idempotency-Key`), and deletes its
   rows again if the send fails so the next run retries. Sends are spaced 600 ms apart
   (Resend's default limit is 2/s).

Responses: `200 {ok, today, mentees, emailed, leads, skipped, failures}`,
`401` bad or missing token, `405` non-GET, `503` missing env (lists the variable
**names** and sends nothing), `502` Supabase/Resend failure (status code only).
Logs carry counts only: no keys, recipient addresses, lead names or contact details.

**Dry run**: `?dry_run=1` returns what would be sent (mentee id, masked recipient,
subject, lead ids/names/dates) and writes and sends nothing. `RESEND_API_KEY` isn't
needed for a dry run.
```bash
# run from your own machine; never paste the secret into a shared place
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://mentorship.andresaviles.com/api/cron/lead-reminders?dry_run=1"
```

## Go-live steps

Do these in order. Nothing here has been applied or deployed yet.

1. **Review and merge** the `feat/lead-tracker` PR into `main`. Vercel then deploys
   production automatically. You can apply step 2 first or right after the merge: the
   app tolerates the tables being missing (the Leads tab says "not switched on yet").
2. **Apply the migration** on the Supabase project **agent-mentorship-hub**
   (ref `delfnadofjhlasxafvri`): Dashboard → **SQL Editor → New query** → paste all of
   `supabase/migrations/0005_lead_tracker.sql` → **Run** → expect "Success. No rows
   returned". It's idempotent; it refuses to run if 0004 hasn't been applied.
   Check:
   ```sql
   select table_name from information_schema.tables
    where table_schema = 'public' and table_name in ('leads', 'lead_interactions', 'lead_reminders');
   -- 3 rows
   ```
   (CLI alternative: `supabase link --project-ref delfnadofjhlasxafvri && supabase db push`.)
3. **Sender domain.** The default sender is
   `AXEN Mentorship Hub <reminders@andresaviles.com>`. Resend only sends from a
   **verified** domain. `docs/ANDRES_SETUP_STEPS.md` verified `mail.andresaviles.com`,
   **not** `andresaviles.com`. Either verify `andresaviles.com` in Resend
   (Domains → Add domain, same DNS steps), **or** set `REMINDER_FROM_EMAIL` to
   `AXEN Mentorship Hub <reminders@mail.andresaviles.com>` in step 4.
4. **Vercel env vars** (Project → Settings → Environment Variables, scope
   **Production**; mark the secrets "Sensitive"):

   | Name | Value |
   |---|---|
   | `CRON_SECRET` | a long random string, e.g. `openssl rand -hex 32`. Vercel sends it as the Bearer token |
   | `SUPABASE_URL` | `https://delfnadofjhlasxafvri.supabase.co` |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API keys → `service_role` / secret key. **Server-only**: never in client code or a `VITE_` variable |
   | `RESEND_API_KEY` | Resend → API Keys → create a "Sending access" key (a separate key from the SMTP one is fine) |
   | `REMINDER_FROM_EMAIL` | optional. Default `AXEN Mentorship Hub <reminders@andresaviles.com>` (see step 3) |
   | `SITE_URL` | `https://mentorship.andresaviles.com` (optional, that's the default) |

5. **Redeploy production** after adding env vars (Deployments → latest production →
   ⋯ → Redeploy). Env changes only apply to new deployments.
6. **Confirm the cron**: Vercel → Project → **Settings → Cron Jobs** lists
   `/api/cron/lead-reminders` at `0 14 * * *`. **Crons run on production deployments
   only** (not previews or `vercel dev`). Hobby plans allow one run per day at an
   imprecise time within the hour; Pro runs on time.
7. **Dry run** with the curl command above: expect `200` with `"dry_run": true`.
   A `503` names the missing variable(s). A `401` means the token doesn't match `CRON_SECRET`.
8. **Smoke test**: sign in as a test mentee → Leads → add a lead with follow-up
   "Tomorrow" → log a call → the lead's "Last contact" shows today. On the mentor
   side, the mentee's page shows the Leads summary. The next morning the mentee gets
   one email. To test sooner, set a follow-up for today and use **Run** on the cron
   in Vercel's Cron Jobs page (this sends real email).

**Turn reminders off**: remove the `crons` entry from `vercel.json` and deploy, or
disable the cron job in Vercel → Settings → Cron Jobs. Deleting `CRON_SECRET` also
stops it (every run returns 503 and sends nothing).
