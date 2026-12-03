# Mentee activity notifications (mentor + admin emails)

Mentors get a short email when one of their mentees is active in the hub:

| Mentee action | Table | Event kind |
|---|---|---|
| Submits a weekly check-in | `self_check_ins` INSERT | `check_in_submitted` |
| Edits their weekly check-in (until the mentor reviews it) | `self_check_ins` UPDATE | `check_in_updated` |
| Sends a Get help request | `help_requests` INSERT | `help_request` |
| Adds a lead | `leads` INSERT | `lead_added` |
| Updates a lead | `leads` UPDATE | `lead_updated` |
| Logs a lead interaction | `lead_interactions` INSERT | `lead_interaction` |

The admin (`ACTIVITY_ADMIN_EMAIL`, default `aaviles@axenrealty.com`) gets the same
email. Emails go out through Resend from `REMINDER_FROM_EMAIL`
(default `AXEN Mentorship Hub <reminders@andresaviles.com>`), the same setup as
the daily lead-reminder cron.

**Never notified:** anything the mentor, an admin, the SQL editor or the
service role does (mentor "mark reviewed", help-request replies, admin edits),
the mentee cancelling a help request, no-op updates, and the lead update that
logging an interaction causes (the interaction email covers it).

## How it works (trigger design)

```
mentee writes row (RLS-checked, straight from the browser to Supabase)
   └─ AFTER trigger  private.log_mentee_activity()
        └─ only if auth.uid() = mentees.mentee_user_id  →  INSERT public.activity_events (outbox, status pending)
             └─ AFTER INSERT  private.dispatch_activity_notification()
                  └─ pg_net POST https://mentorship.andresaviles.com/api/hooks/activity-notifications
                       Authorization: Bearer <ACTIVITY_WEBHOOK_SECRET>   (async, after commit)
                       └─ Vercel function: claim → build → Resend → mark sent
```

Why this and not the alternatives:

- **Hub API route called by the client after its write.** Depends on the
  browser: a closed tab, a network drop or an old cached bundle loses the
  email, and any signed-in user could call the route directly and spam the
  mentor. Rejected.
- **Supabase Database Webhooks → Vercel route.** Works and doesn't depend on
  the client, but the webhook is dashboard configuration outside version
  control, and each webhook fires for every row change, so the "is this the
  mentee?" and debounce rules would have to live in the Vercel function with
  the raw row. Kept as a fallback (see below).
- **pg_net trigger + outbox (chosen).** Lives in a migration, fires for every
  write path (portal, future mobile app, API), and the rules (mentee-only,
  debounce) run in the same transaction as the write. The outbox means a
  failed or missed HTTP call never loses an event: it stays `pending` and the
  next wake-up, or the daily safety-net cron, sends it. The hook only accepts
  the shared secret, and clients can't write to the outbox, so nobody can
  spam emails through it. The trigger catches every error, so a notification
  problem can never block a mentee's save.

Debounce for lead edits: a `lead_updated` event is dropped if an earlier
`lead_added`/`lead_updated` for the same lead is still waiting to be emailed or
was emailed in the last 10 minutes. The Vercel function also collapses several
lead edits of the same lead in one batch into one email.

Retries: a failed Resend call puts the event back to `pending`. After 5
attempts it becomes `failed`. Resend `Idempotency-Key`s are derived from the
event ids, so a retry never sends the same email twice.

## Database objects (migration `0008_activity_notifications.sql`)

- `public.activity_events`: outbox. RLS on, no policies, service_role only.
- `private.activity_notification_settings`: one row: `enabled`, `hook_url`,
  `hook_secret`. Private schema, no grants to API roles. Starts **disabled**.
- Triggers `self_check_ins_activity`, `help_requests_activity`,
  `leads_activity`, `lead_interactions_activity`, `activity_events_dispatch`.
- RPCs (service_role only): `claim_activity_events`, `finish_activity_events`,
  `activity_notification_recipients`.

Nothing existing is dropped or changed: no existing table, policy, grant or
function is altered.

## Vercel environment variables

| Name | Value |
|---|---|
| `ACTIVITY_WEBHOOK_SECRET` | new long random string (`openssl rand -hex 32`). Must equal `hook_secret` in the DB settings row |
| `ACTIVITY_ADMIN_EMAIL` | optional. Default `aaviles@axenrealty.com`. Set to empty to stop the admin copy |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` | already set for the lead-reminder cron (reused) |
| `REMINDER_FROM_EMAIL`, `SITE_URL` | optional, same defaults as the reminder cron |
| `CRON_SECRET` | already set. The daily safety-net cron uses it to call the hook |

## Endpoints

- `POST /api/hooks/activity-notifications`: called by the database dispatcher.
- `GET /api/hooks/activity-notifications?min_age_seconds=300`: daily Vercel cron
  safety net (08:30 CT standard / 09:30 daylight), sends anything still pending
  and older than 5 minutes.
- `?dry_run=1`: lists the emails that would go out (recipients masked). Claims,
  writes and sends nothing.

The hook is inert until go-live: if `ACTIVITY_WEBHOOK_SECRET` is unset it
returns `200` with `configured: false` and does nothing (a valid `CRON_SECRET`
alone is not enough). If migration 0008 hasn't been applied, a call that would
otherwise claim events returns `200` with `installed: false` and sends nothing,
so the daily cron stays green.

## Go-live steps (for Andres)

1. Review and merge the PR. Vercel deploys `main`. Until step 3 runs, the hook
   finds no outbox and returns an error without sending anything.
2. Supabase → SQL Editor → paste `supabase/migrations/0008_activity_notifications.sql`
   → **Run**. The last result row should say `status = ok`.
3. Supabase → Database → Extensions → enable **pg_net** (if not already on).
4. Vercel → Project → Settings → Environment Variables → add
   `ACTIVITY_WEBHOOK_SECRET` (Production). Redeploy production so it applies.
5. Supabase → SQL Editor: point the dispatcher at the hook and switch it on
   (use the same secret as step 4):
   ```sql
   update private.activity_notification_settings
      set hook_url    = 'https://mentorship.andresaviles.com/api/hooks/activity-notifications',
          hook_secret = '<ACTIVITY_WEBHOOK_SECRET>',
          enabled     = true,
          updated_at  = now()
    where id;
   ```
6. Test with a test mentee account: submit a help request. The mentor and
   aaviles@ should each get one email within a minute. Check the outbox:
   ```sql
   select kind, status, attempts, note, dispatch_request_id, created_at, processed_at
     from public.activity_events order by created_at desc limit 20;
   ```
   and pg_net's responses:
   ```sql
   select id, status_code, error_msg, created
     from net._http_response order by created desc limit 10;
   ```

**Turn it off:** `update private.activity_notification_settings set enabled = false;`.
Events keep being recorded but nothing is dispatched, and the daily cron would
still send pending ones. To stop the cron too, remove its entry from
`vercel.json` or disable it in Vercel → Settings → Cron Jobs.

**Fallback without pg_net:** Supabase → Database → Webhooks → new webhook on
`public.activity_events`, event INSERT, HTTP POST to the hook URL, header
`Authorization: Bearer <ACTIVITY_WEBHOOK_SECRET>`. Leave the pg_net settings
row disabled.

## Local tests

- `npm test`: unit tests, including `tests/activity-notifications.test.js`.
- `npm run test:rls`: migration + trigger tests in
  `supabase/tests/activity_notifications.sql`.
