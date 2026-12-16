# Monday admin emails

Two emails go to the admin (Andres) every Monday. They replace the two Grok
automations (`weekly-mentorship-report`, `mentorship-feedback-reminder`), which were
reading the wrong Supabase project.

| Email | Contents |
|---|---|
| **Weekly report** | Stat strip (active, escalated, no check-in 14+ days, mentor check-ins last week, weekly self check-ins submitted, graduations in 30 days). **Needs attention**: escalated mentees, escalation flags on check-ins, overdue next check-in, no check-in in 14+ days, self check-in that asked for help. **Cohort progress**: every active/escalated mentee with mentor, closed deals out of the graduation target (`program_settings.graduation_closed_required`, default 4), last check-in date and age, mentor check-ins and self check-in for last week. **Recent graduations** (30 days) and graduation recommendations waiting for admin approval. Footer counts: urgent open help requests, escalations in the last 14 days, paused mentees. |
| **Feedback reminder** | A to-do list. The Weekly Mentee Meeting line (Zoom, Mondays 3 PM CT). **Mentors owe**, per mentor: feedback for active mentees with none in 7 days (same rule as the mentor dashboard's "Feedback Due"), check-ins due today / overdue / none in 14 days, mentee weekly self check-ins waiting for review, open help requests. **Mentees owe**: weekly self check-in for last week not submitted, shared feedback not acknowledged for 7+ days. **Waiting on you**: graduation recommendations to approve. |

Only the admin receives them. Nothing goes to mentors or mentees. Private notes,
escalation notes and contact details are never put in the emails (only the
escalation *flag*).

"Closed deals" is the `total_closed` on the mentee's latest mentor check-in, the same
definition the mentor dashboard and the mentee portal use.

## How it is scheduled (no third cron)

Both Vercel cron slots are taken (`lead-reminders` and `activity-notifications`), so
the Monday job rides on the existing **daily lead-reminders cron**
(`0 14 * * *` = 14:00 UTC = **8:00 AM CST in winter / 9:00 AM CDT in summer**).
`api/cron/lead-reminders.js` calls `runMondayEmails()` after the lead reminders:

1. `MONDAY_EMAILS_ENABLED` must be on (default **off**, so deploying changes nothing).
2. Today in **America/Chicago** must be a Monday (a UTC Monday evening or Sunday night never counts).
3. Each email is **claimed** in `public.monday_email_log` (unique on `email_kind, week_of`)
   *before* sending, so it goes out at most once per week even if the cron fires twice
   or two runs overlap. If the send fails the claim is released (a failure shows up as a 502 in the cron log
   and the other email still goes out). There is no automatic retry later in the week.
   Resend also gets an `Idempotency-Key` per kind and week.
4. If the log table is missing (migration not run) the job errors out **before sending anything**.

Timing compromise: the old Grok schedule was 8:30 and 9:00 AM. The existing cron slot
fires at 8:00 AM (winter) / 9:00 AM (summer), and both emails go out in that one run,
report first, then the reminder about a second later. Vercel cron on the Hobby plan can run
up to an hour late; that doesn't matter here because the check is "is it Monday in Chicago".
Moving the cron to e.g. `30 14 * * *` would change when the lead reminders arrive, so it was left alone.

## Turn-on steps (each one needs the owner)

1. Run `supabase/migrations/0010_monday_emails.sql` in the live project (`delfnadofjhlasxafvri`)
   SQL Editor. It only adds one table. The verification select at the bottom should return
   `status = ok, table_exists = true, rls_enabled = true, api_grants = 0`.
   (Numbered 0010 because 0009 belongs to the progression-form PDFs PR #12.)
2. Merge and deploy this PR (still harmless: the flag is off).
3. **Preview** with real data, nothing is sent or written:
   ```
   curl -H "Authorization: Bearer $CRON_SECRET" \
     "https://mentorship.andresaviles.com/api/admin/monday-preview?which=report" > report.html
   curl -H "Authorization: Bearer $CRON_SECRET" \
     "https://mentorship.andresaviles.com/api/admin/monday-preview?which=reminder" > reminder.html
   ```
   Options: `which=report|reminder|both`, `format=html|text|json`, `date=YYYY-MM-DD`.
   A signed-in admin's access token also works as the Bearer token. The preview
   does not need the flag.
4. In Vercel (Production) set `MONDAY_EMAILS_ENABLED=1`. The next Monday's 14:00 UTC run sends both.
5. Then pause the two Grok automations so you don't get duplicates.

Dry run of the scheduler itself (no claim, no send):
`curl -H "Authorization: Bearer $CRON_SECRET" "https://mentorship.andresaviles.com/api/cron/lead-reminders?dry_run=1"`
(this also does the lead-reminder dry run) and look at `monday_emails` in the JSON:
`disabled`, `not_monday`, or `dry_run` with `would_send`.

## Environment variables

| Variable | Needed | Notes |
|---|---|---|
| `MONDAY_EMAILS_ENABLED` | to turn on | `1`/`true`. Unset = off. |
| `MONDAY_EMAILS_TO` | optional | Recipient. Default: `ACTIVITY_ADMIN_EMAIL`, else `aaviles@axenrealty.com`. |
| `MONDAY_MEETING_NOTE` | optional | Meeting line in the reminder. Default "Weekly Mentee Meeting: Zoom, today at 3:00 PM CT". |
| `MONDAY_MEETING_URL` | optional | https link that makes the meeting line clickable. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `CRON_SECRET`, `SITE_URL`, `REMINDER_FROM_EMAIL` | already set | Same as the lead-reminder cron. Sender: `AXEN Mentorship Hub <reminders@andresaviles.com>`. |

## Files

- `api/_lib/monday-emails.js`: all logic (queries, model, both emails, scheduler, preview). Unit-tested in `tests/monday-emails.test.js`.
- `api/cron/lead-reminders.js`: calls the scheduler after the lead reminders.
- `api/admin/monday-preview.js`: preview route.
- `supabase/migrations/0010_monday_emails.sql`: `monday_email_log`.
- `scripts/sample-monday-emails.mjs`: renders both emails from fake data (`node scripts/sample-monday-emails.mjs out/`).
