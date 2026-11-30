-- 0006: fix mentee INSERT ... RETURNING (Add Mentee in the mentor app).
--
-- Requires 0004 (private.my_mentee_id / is_mentor / is_admin).
-- Idempotent (safe to re-run).
--
-- 0004's mentees_select policy was:
--   USING (id IN (SELECT private.accessible_mentee_ids()))
-- private.accessible_mentee_ids() is STABLE and reads public.mentees.
-- The mentor app does insert(...).select() (INSERT ... RETURNING). Postgres
-- then applies the SELECT policy to the new row. The STABLE helper sees a
-- snapshot from before this statement, so the new id is not in the set —
-- even for an admin (is_admin() only returns ids of rows already visible
-- in that snapshot). The INSERT is aborted with:
--   new row violates row-level security policy for table "mentees"
--
-- Fix: evaluate the same access rules on the candidate row itself
-- (mentor owns it, it is the caller's mentee row, or the caller is admin).
-- Privacy is unchanged. Child-table policies can keep using
-- accessible_mentee_ids() because those rows reference a mentee that
-- already exists.

do $$
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname = 'my_mentee_id') then
    raise exception '0006 requires 0004: private.my_mentee_id() does not exist';
  end if;
end;
$$;

drop policy if exists mentees_select on public.mentees;
create policy mentees_select on public.mentees
  for select to authenticated
  using (
    (user_id = (select auth.uid()) and (select private.is_mentor()))
    or id = (select private.my_mentee_id())
    or (select private.is_admin())
  );
