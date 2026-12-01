# Mentor feedback (from mentees) — plan

Status: **approved and implemented**. Andres approved every recommendation on
30 Nov 2026 (America/Chicago). The feature ships in migration 0007 and the
app changes in the same PR. Do not merge until 0007 has been applied in the
hub SQL editor (project `delfnadofjhlasxafvri`). No email in v1.

Today, feedback in the hub only goes one way: mentors write it
(`mentor_feedback`), and mentees read it and mark it acknowledged. Mentees
can send a weekly check-in or a help request, but there is no form for
rating or reviewing the mentor. This plan adds that.

The existing Feedback tab and `mentor_feedback` table stay as they are
(mentor → mentee). The new feature uses a new table and different labels
so the two directions are not confused.

## Goal

Mentees can submit "Feedback for my mentor": a 1–5 overall rating, a few
specific ratings, a comment, and an option to send it anonymously. The
assigned mentor sees results on their dashboard (with names hidden on
anonymous entries). The admin can review all of it, subject to the
anonymity rule in Open question 1.

## Non-goals (v1)

- Mentors cannot reply on the same thread (they can still use a session,
  a help-request response, or mentor → mentee feedback).
- No public / shared leaderboard of mentors.
- No edits or deletes after submit.
- No change to weekly check-ins or help requests.
- Email is optional and off unless Andres wants it (see Open question 5).

---

## Mentee UX

The portal already has seven bottom tabs (Home, Check-in, Leads, Sessions,
Feedback, Help, Account). Do **not** add an eighth tab.

- New hash route: `#mentor-feedback` (highlights the existing Feedback tab
  via the same `TAB_FOR` mapping used for `#log` → Leads).
- Entry points:
  - Home, on the "Your mentor" card: a button, "Leave feedback for your mentor".
  - Bottom of the existing Feedback screen (the list of feedback *from* the
    mentor): a second section, "Feedback for your mentor", with the same
    button and a short history of the mentee's own submissions.
  - Account: a text link to the same form.
- The form (`#mentor-feedback`):
  - Mentor name shown at the top (from the existing mentor profile card).
  - **Overall rating** 1–5, required. Reuse the existing `radio1to5` control
    from the weekly check-in.
  - Three specific ratings, also required, 1–5:
    1. How supported do you feel?
    2. How clear and useful is the guidance?
    3. How responsive is your mentor?
  - **Comment** textarea, optional, max 5,000 characters (same cap as help
    requests). Placeholder along the lines of "What should your mentor keep
    doing, or do differently?"
  - **Anonymous toggle**, default off (the mentee opts in). When on, helper
    text: "Your name will be hidden from your mentor. With a small group,
    they may still be able to guess who wrote it from the wording or the
    timing."
  - Submit button. After a successful send, a confirmation and the
    mentee's history (they always see their own entries, including ones
    they sent anonymously, with an "Anonymous" badge).
- Cadence (recommendation): one new submission every 30 days. If they are
  inside the window, the form is read-only and shows "You can send more
  feedback after [date]." No editing of a sent entry (sealed ballot).
- Only linked mentees with an active portal can submit (same bar as the
  rest of the portal). Whether graduated mentees can send a final review
  is an open question.

## Mentor UX

Label everything **Feedback from mentees** so it is not mistaken for the
existing "Give Feedback" reminders (those are still mentor → mentee).

- **Dashboard card** (below the existing "Needs attention" block, above
  the mentee grid):
  - Average overall rating (one decimal), count of responses, and averages
    for the three specific questions.
  - A list of recent entries: date, author ("Anonymous mentee" or the
    mentee's name), the four ratings, and the comment.
  - Named entries are tappable and open that mentee's page. Anonymous
    entries are not tappable and never show a mentee id or name.
- **Mentee detail**: named feedback from *that* mentee can appear in a
  short "Feedback from this mentee" section. Anonymous entries must
  **not** appear on a mentee page (that would give the author away).
- Mentors cannot edit, delete, or reply on the record itself.

## Admin UX

New item under the Admin sidebar, next to All Mentees and Graduations:
**Feedback on mentors** (`admin-mentor-reviews`).

- Per-mentor strip: response count and average overall rating.
- A table of every entry: date, mentor, author (name or hidden — see
  Open question 1), Anonymous yes/no, the four ratings, comment.
- Andres is currently both the only admin and the only mentor. If
  anonymous authors are visible in this admin view, then "anonymous" is
  not anonymous to him. The recommended rule is in Open question 1.

---

## Data model and RLS

New migration **0007** (after 0006, the mentees SELECT / INSERT…RETURNING
fix). Follow the same conventions as 0004/0005: `text` + `check` instead
of enums, column grants, `anon` gets nothing, `service_role` gets all.

**Table `mentor_reviews`** (name chosen so it does not clash with
`mentor_feedback`):

| Column | Notes |
|---|---|
| `id` | uuid, default `gen_random_uuid()` |
| `mentee_id` | not null, FK → `mentees(id)` on delete cascade. Always stored, even for anonymous rows (needed for scoping, cadence, and admin moderation). |
| `mentor_id` | not null, FK → `auth.users(id)`. Set by a BEFORE INSERT trigger from `mentees.user_id` for that mentee; the client cannot spoof it. If a mentee is later reassigned, old rows stay with the original mentor. |
| `submitted_by` | not null, default `auth.uid()`, FK → `auth.users(id)` |
| `overall_rating` | int, required, 1–5 |
| `support_rating` | int, required, 1–5 |
| `guidance_rating` | int, required, 1–5 |
| `responsiveness_rating` | int, required, 1–5 |
| `comment` | text, optional, `char_length <= 5000` |
| `is_anonymous` | boolean, not null, default false |
| `created_at` | timestamptz, default `now()` |

Indexes on `mentor_id`, `mentee_id`, and `(mentee_id, created_at desc)`.

**Cadence:** a BEFORE INSERT trigger rejects a second row for the same
`mentee_id` inside 30 days, with a clear error message. No unique
constraint on a rolling window; the trigger is the enforcement. No
UPDATE or DELETE policies for `authenticated` in v1 (no grants either).

### How anonymity is actually enforced

Hiding the name only in the UI is not enough: a mentor could query the
table and read `mentee_id`. Row-level security can limit *which rows* a
role sees, but it cannot hide *a column on some rows and not others*.
Column grants are all-or-nothing for the table.

So:

1. **`mentee_id` is always stored** on the row.
2. Mentees get `INSERT` (only `mentee_id`, the four ratings, `comment`,
   `is_anonymous`) and `SELECT` on the **table**, with RLS:
   - INSERT: `mentee_id = private.my_mentee_id()` AND
     `submitted_by = auth.uid()` AND the mentee's portal is active AND
     `mentor_id` will be stamped by the trigger (or the WITH CHECK
     requires `mentor_id = private.my_mentor_id()` if the column is
     present on insert).
   - SELECT: `mentee_id = private.my_mentee_id()` (the mentee sees only
     their own history).
   - Mentors and admins have **no SELECT policy and no SELECT grant** on
     the base table.
3. Mentors and admins read a **security-barrier view**
   `mentor_reviews_visible` owned by the table owner (so it does not rely
   on grants to the base table). The view:
   - Includes a row only when `mentor_id = auth.uid()` or
     `private.is_admin()`.
   - Returns `mentee_id` as NULL when `is_anonymous` is true **and** the
     caller is the assigned mentor (`mentor_id = auth.uid()`), even if
     that person is also an admin.
   - For a **different** admin who is not the assigned mentor, returns
     `mentee_id` so they can moderate (Open question 1 can flip this).
   - For anonymous rows shown to the assigned mentor, buckets the visible
     timestamp to the **calendar week in America/Chicago** instead of the
     exact `created_at`, so a review sent right after a 1:1 is a little
     harder to match. Named rows can show the exact date.
4. The mentor app loads `.from('mentor_reviews_visible').select(...)`.
   It must never load the base table, and it must treat a null
   `mentee_id` as "Anonymous mentee" with no navigation to a mentee page.

### Realistic limits (must stay in the product copy)

Technical hiding of `mentee_id` does not make a review unguessable:

- With **one mentee**, anonymity is meaningless.
- With a **small group**, wording, ratings, and timing can still give
  the author away.
- Andres is currently the only mentor *and* the only admin, so any
  admin view that shows names would undo anonymity for him.

The form disclaimer above is mandatory. A stricter alternative (only
show anonymous comments once three or more have arrived, or only show
aggregates for anonymous rows) is available if Andres wants it; the
recommendation for v1 is hide the name, bucket the week, and be honest
in the UI, rather than hold comments back.

### INSERT … RETURNING (lesson from 0006)

0006 failed because `insert().select()` is `INSERT … RETURNING`, and the
SELECT policy called a `STABLE` helper that read a snapshot of `mentees`
from *before* the statement, so the new row was invisible to itself.

For this table:

- The mentee SELECT policy uses `private.my_mentee_id()`, which reads
  `mentees` / `profiles`, **not** `mentor_reviews`. A just-inserted
  review is therefore visible to the mentee under RETURNING.
- Still prefer the existing help-request pattern: `insert(payload)`
  **without** `.select()`. If a returning call is used, select only `id`.
- Do not put `accessible_mentee_ids()` (or any helper that scans
  `mentor_reviews`) in the mentee SELECT policy.
- Mentors do not insert into this table.

---

## Notifications

v1 recommendation: **in-app only**. The dashboard card is the
notification.

If Andres wants email (Open question 5), reuse the existing Resend
setup (`RESEND_API_KEY`, `REMINDER_FROM_EMAIL`, `SITE_URL`) rather than
a new from-address. Send the assigned mentor one message per new review:
subject like "New feedback from a mentee" or "New anonymous feedback",
body with a button to the mentor dashboard, **no mentee name, no
comment, no ratings** in the email (those stay in the app). Implement as
a small Vercel route or a DB webhook; this is event-driven, not a cron
like lead reminders. Skip it until he says yes.

---

## Tests

**Unit (Vitest, `tests/`):**

- Helpers that format a review for the mentor view: named vs anonymous
  (name hidden, no mentee id, week-bucketed date), averages of an empty
  list and of mixed named/anonymous rows, and the "do not link anonymous
  rows" rule.
- If email ships, a builder test like `tests/reminders.test.js`: no
  author name or comment in the payload when `is_anonymous` is true.

**RLS matrix (`supabase/tests/04_fixtures.sql` + new Case 23 in
`rls_matrix.sql`, run with `npm run test:rls`):**

- Mentee A can insert a named review and an anonymous review for their
  mentor, and can SELECT only their own rows, including `mentee_id`.
- Mentee A cannot insert for mentee B, cannot spoof `mentor_id`, cannot
  UPDATE or DELETE.
- Cadence: a second insert inside 30 days is rejected; one after 30 days
  is allowed.
- Mentee B cannot see A's rows.
- Mentor M1 reading `mentor_reviews_visible`: sees A and B (their
  mentees); `mentee_id` is present on named rows and **null** on
  anonymous rows; cannot SELECT the base table; cannot see M2's mentee C.
- Mentor M2 is the inverse.
- Admin who is **not** the assigned mentor: sees all rows, including
  `mentee_id` on anonymous ones (unless Open question 1 says otherwise).
- Admin who **is** the assigned mentor (Andres's case): `mentee_id` is
  still null on their own anonymous rows.
- `insert().select('id')` as the mentee succeeds (RETURNING regression).
- Pending, revoked, and anon roles cannot insert or select.
- Graduated / paused access follows whatever Open question 2 decides.

---

## Effort

About **one to one and a half days** once the open questions are
answered: migration 0007 + view + triggers + RLS tests is the bulk of
the risk; the mentee form and history, the mentor dashboard card, and
the admin list are straightforward and follow existing patterns. Email,
if approved, is a half-day on top. Same go-live shape as the lead
tracker: PR to `main`, Andres applies 0007 in the Supabase SQL editor
(or it is applied with his OK), Vercel auto-deploys.

---

## Open questions for Andres

1. **Who can see the author of an anonymous review?**
   Recommendation: the assigned mentor never sees the name, even if they
   are also the admin (so Andres, looking at his own dashboard *or* the
   admin page, would not see who wrote it). A future admin who is not
   that mentor could still see names, for moderation. The other options
   are "even those admins cannot see names" (stronger privacy, weaker
   safety) or "the admin view always shows names" (which, today, means
   anonymous is only a label on your mentor dashboard).

2. **How often can a mentee submit, and can graduates still send one?**
   Recommendation: once every 30 days, no edits after send. Active
   portal mentees only in v1; we can add a one-time "final review" for
   graduates later if you want it.

3. **Are these the right rating questions?**
   Overall, plus Support, Clarity/usefulness of guidance, and
   Responsiveness — all required, 1–5. We can drop the three specifics
   and keep overall + comment only, or swap in different questions.

4. **Should "Send anonymously" start off or on, and is a written comment
   required?**
   Recommendation: toggle starts off (they opt into anonymity), comment
   is optional so a quick 1–5 rating still counts.

5. **Do you want an email when new feedback arrives, or is the dashboard
   enough for now?**
   Recommendation: dashboard only in v1. If you want email, it would say
   "new feedback" or "new anonymous feedback" and would not include the
   name or the comment.
