# PDF progression forms emailed to mentor and mentee

Status: built on branch `feat/progression-form-pdfs`. Migration `0009` is **not applied**
and the feature is **off** until Andres switches it on.

## What it does

| Form | Mentor gets | Mentee gets |
|---|---|---|
| Check-in recap (AXU-M9 Check-In Form) | every check-in, **mentor copy** incl. mentor-only notes | when the check-in is shared (on save, or later when the mentor shares it), **mentee copy** without mentor-only notes |
| Kickoff summary | on save | on save |
| Graduation recommendation (filled AXU-M9 form) | when the admin approves | when the admin approves (omits the admin review note) |
| Escalation document | on save (mentor/admin only) | **never** |

- PDFs are drawn in the AXU-M9 look (navy/gold, Helvetica) with `pdf-lib`, with blank signature/date lines.
- The check-in PDF shows total closed vs the graduation target (4), and the new **Resources Directed To** field.
- Edits never re-send. "Share all past check-ins" shares old check-ins but does not email them.
- The admin (aaviles@) is BCC'd, controlled by `bcc_admin` / `admin_email` in the settings row.
- Buttons: **Download PDF** (generated on the fly, works while emails are off) on the mentor mentee page, the admin graduations page, and the mentee Sessions screen. **Email PDF** (mentor/admin) queues and sends right away. No files are stored.

## How it works

Database triggers add rows to the `public.form_deliveries` outbox (one per form and recipient).
An AFTER INSERT trigger calls `/api/hooks/form-deliveries` through pg_net with the shared secret.
The function loads the form (`form_delivery_context`), renders the right copy, and emails it through
Resend as an attachment. The manual **Email PDF** button queues rows through `request_form_delivery()`
(as the signed-in mentor) and then processes the queue immediately. Downloads go through
`POST /api/forms/pdf`, which verifies the user's Supabase token and access.

Safety:
- Nothing is queued while `enabled = false`, so turning it on never sends a backlog. Existing records are never queued.
- The hook is inert until `FORM_DELIVERY_SECRET` is set. If 0009 isn't applied it returns `installed: false`.
- Test mode: `test_recipient` (settings row) or `FORM_EMAIL_TEST_TO` (env) sends **every** email only to that address, no BCC, subject prefixed `[TEST -> role]`.
- `?dry_run=1` lists what would be sent (masked), and claims, writes and sends nothing.

## Vercel environment variables

| Name | Value |
|---|---|
| `FORM_DELIVERY_SECRET` | new random string (`openssl rand -hex 32`); must equal `hook_secret` in the settings row |
| `FORM_EMAIL_TEST_TO` | optional; forces test mode to this address |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` | already set for the other email jobs |
| `SUPABASE_ANON_KEY` | optional; the public anon key is used if unset |

No new cron: the Vercel plan's cron slots are used by the two existing jobs. If pg_net misses a
wake-up, queued rows stay `pending` and are sent by the next wake-up or by the next manual Email PDF.
To process them by hand: `curl -H "Authorization: Bearer $CRON_SECRET" https://mentorship.andresaviles.com/api/hooks/form-deliveries`.

## Go-live steps (for Andres; each needs your OK)

1. Supabase → SQL Editor → paste `supabase/migrations/0009_progression_form_pdfs.sql` → **Run**.
   The last result row should say `status = ok`, `feature_enabled = false`, `queued_deliveries = 0`.
   Apply it **before** mentors start using "Resources Directed To": until then, saving a check-in
   with a resource ticked fails (check-ins without resources save normally).
2. Merge the PR (Vercel deploys `main`).
3. Vercel → Settings → Environment Variables → add `FORM_DELIVERY_SECRET` (Production) and, for the
   safe test, `FORM_EMAIL_TEST_TO=<an address you control>`. Redeploy production.
4. Supabase → Database → Extensions: make sure **pg_net** is enabled (it is, if activity notifications are live).
5. Point the dispatcher at the hook and turn the feature on, still in test mode:
   ```sql
   update private.form_delivery_settings
      set hook_url       = 'https://mentorship.andresaviles.com/api/hooks/form-deliveries',
          hook_secret    = '<FORM_DELIVERY_SECRET>',
          test_recipient = '<an address you control>',
          enabled        = true,
          updated_at     = now()
    where id;
   ```
6. With a test mentee: save a shared check-in, a kickoff, an escalation, and approve a graduation.
   Only the test address should receive anything. Check the log:
   ```sql
   select form_type, recipient_role, trigger_kind, status, attempts, note, created_at, processed_at
     from public.form_deliveries order by created_at desc limit 30;
   ```
7. Dry run any time: `curl -H "Authorization: Bearer $CRON_SECRET" "https://mentorship.andresaviles.com/api/hooks/form-deliveries?dry_run=1"`.
8. When happy, go live for real: `update private.form_delivery_settings set test_recipient = null where id;`
   and remove `FORM_EMAIL_TEST_TO` from Vercel.

Turn it off: `update private.form_delivery_settings set enabled = false where id;`.
Turn off the admin BCC: `update private.form_delivery_settings set bcc_admin = false where id;`.

## Local

- `node scripts/sample-progression-pdfs.mjs <outDir>` writes sample PDFs with fake data.
- `npm test`: includes `tests/progression-forms.test.js`.
- `npm run test:rls`: includes `supabase/tests/progression_form_pdfs.sql`.
