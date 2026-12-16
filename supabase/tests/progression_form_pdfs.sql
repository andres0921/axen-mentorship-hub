-- 0009 progression form PDFs: trigger, privilege and RPC behaviour on the
-- throwaway test DB. Runs after 04_fixtures.sql (see scripts/test-rls.sh).
-- Everything that writes is rolled back at the end.
\set ON_ERROR_STOP on
\i supabase/tests/ids.psql

begin;

select tst.eq('P01 feature is OFF by default', tst.cnt('select 1 from private.form_delivery_settings where enabled'), 0::bigint);
select tst.eq('P02 applying 0009 queues nothing (no backfill)', tst.cnt('select 1 from public.form_deliveries'), 0::bigint);

-- While off, nothing is queued.
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
insert into public.check_ins (id, user_id, mentee_id, check_in_number, date, shared_with_mentee)
  values ('cf000000-0000-0000-0000-000000000001', :'m1', :'ma', 10, '2026-05-01', true);
insert into public.check_in_private (check_in_id, mentee_id, general_assessment_notes)
  values ('cf000000-0000-0000-0000-000000000001', :'ma', 'private');
reset role;
select tst.eq('P03 while OFF: new shared check-in queues nothing', tst.cnt('select 1 from public.form_deliveries'), 0::bigint);

-- Switch on (as Andres would in the SQL editor).
update private.form_delivery_settings set enabled = true where id;
update public.mentees set portal_access = 'active' where id = :'ma';

set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
-- shared check-in
insert into public.check_ins (id, user_id, mentee_id, check_in_number, date, shared_with_mentee, resources_directed_to, resources_directed_note)
  values ('cf000000-0000-0000-0000-000000000002', :'m1', :'ma', 11, '2026-05-08', true, '{lightspeed_vt,deal_desk}', 'Module 4');
insert into public.check_in_private (check_in_id, mentee_id, general_assessment_notes)
  values ('cf000000-0000-0000-0000-000000000002', :'ma', 'private');
-- unshared check-in
insert into public.check_ins (id, user_id, mentee_id, check_in_number, date, shared_with_mentee)
  values ('cf000000-0000-0000-0000-000000000003', :'m1', :'ma', 12, '2026-05-15', false);
insert into public.check_in_private (check_in_id, mentee_id, general_assessment_notes)
  values ('cf000000-0000-0000-0000-000000000003', :'ma', 'private');
reset role;
select tst.eq('P04 shared check-in -> mentor + mentee', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000002'$q$), 2::bigint);
select tst.eq('P05 unshared check-in -> mentor only', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000003' and recipient_role = 'mentor'$q$), 1::bigint);
select tst.eq('P06 unshared check-in -> no mentee copy', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000003' and recipient_role = 'mentee'$q$), 0::bigint);

-- share later
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
update public.check_ins set shared_with_mentee = true where id = 'cf000000-0000-0000-0000-000000000003';
update public.check_ins set shared_with_mentee = false where id = 'cf000000-0000-0000-0000-000000000003';
update public.check_ins set shared_with_mentee = true where id = 'cf000000-0000-0000-0000-000000000003';
-- edit without sharing change: no re-send
update public.check_ins set topics_discussed = 'edited' where id = 'cf000000-0000-0000-0000-000000000002';
reset role;
select tst.eq('P07 sharing later -> mentee copy once (no duplicate on re-share)', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000003' and recipient_role = 'mentee' and trigger_kind = 'shared'$q$), 1::bigint);
select tst.eq('P08 edits never re-send', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000002'$q$), 2::bigint);

-- share all past check-ins does not email
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
insert into public.check_ins (id, user_id, mentee_id, check_in_number, date, shared_with_mentee)
  values ('cf000000-0000-0000-0000-000000000004', :'m1', :'ma', 13, '2026-05-20', false);
select public.share_all_past_check_ins(:'ma');
reset role;
select tst.eq('P09 share all past check-ins -> no mentee emails', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000004'$q$), 0::bigint);
select tst.eq('P10 share all past check-ins still shares', tst.cnt($q$select 1 from public.check_ins where id = 'cf000000-0000-0000-0000-000000000004' and shared_with_mentee$q$), 1::bigint);

-- kickoff + escalation
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
insert into public.kickoff_sessions (id, user_id, mentee_id, date_time) values ('cf000000-0000-0000-0000-000000000010', :'m1', :'ma', now());
insert into public.escalations (id, user_id, mentee_id, escalation_type, situation_summary) values ('cf000000-0000-0000-0000-000000000011', :'m1', :'ma', 'disengaged', 'summary');
reset role;
select tst.eq('P11 kickoff -> mentor + mentee', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000010'$q$), 2::bigint);
select tst.eq('P12 escalation -> mentor only', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000011' and recipient_role = 'mentor'$q$), 1::bigint);
select tst.eq('P13 escalation -> never mentee', tst.cnt($q$select 1 from public.form_deliveries where form_type = 'escalation' and recipient_role = 'mentee'$q$), 0::bigint);

-- graduation: submitted -> nothing; approved -> both
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
insert into public.graduation_recommendations (user_id, mentee_id, mentor_recommendation_statement)
  values (:'m1', :'ma', 'PDF-TEST-GRAD');
reset role;
select id as gid from public.graduation_recommendations where mentor_recommendation_statement = 'PDF-TEST-GRAD' \gset
select tst.eq('P14 graduation submitted -> nothing', tst.cnt(format($q$select 1 from public.form_deliveries where source_id = %L$q$, :'gid')), 0::bigint);
set local role authenticated;
select set_config('request.jwt.claims', :'j_adm', true);
select public.review_graduation(:'gid', 'approved', 'ok');
reset role;
select tst.eq('P15 graduation approved -> mentor + mentee', tst.cnt(format($q$select 1 from public.form_deliveries where source_id = %L and trigger_kind = 'approved'$q$, :'gid')), 2::bigint);

-- manual requests
set local role authenticated;
select set_config('request.jwt.claims', :'j_m2', true);
select tst.ok('P16 another mentor cannot email this mentee''s form', tst.denied($q$select public.request_form_delivery('check_in', 'cf000000-0000-0000-0000-000000000002')$q$));
reset role;
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
select tst.ok('P17 mentee cannot request emails', tst.denied($q$select public.request_form_delivery('check_in', 'cf000000-0000-0000-0000-000000000002')$q$));
reset role;
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
select public.request_form_delivery('escalation', 'cf000000-0000-0000-0000-000000000011') as r \gset
select public.request_form_delivery('check_in', 'cf000000-0000-0000-0000-000000000002') as r2 \gset
reset role;
select tst.eq('P18 manual escalation email -> mentor only', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000011' and trigger_kind = 'manual' and recipient_role = 'mentor'$q$), 1::bigint);
select tst.eq('P19 manual check-in email -> mentor + mentee', tst.cnt($q$select 1 from public.form_deliveries where source_id = 'cf000000-0000-0000-0000-000000000002' and trigger_kind = 'manual'$q$), 2::bigint);

-- context
set local role service_role;
select public.form_delivery_context('check_in', 'cf000000-0000-0000-0000-000000000002') as ctx \gset
reset role;
select tst.ok('P20 context includes private notes for the sender', (:'ctx'::jsonb -> 'private' ->> 'general_assessment_notes') = 'private');
select tst.ok('P21 context includes resources', (:'ctx'::jsonb -> 'source' -> 'resources_directed_to') ? 'deal_desk');

-- privileges
set local role authenticated;
select tst.ok('P22 authenticated cannot read outbox', tst.denied('select 1 from public.form_deliveries'));
select tst.ok('P23 authenticated cannot claim', tst.denied('select 1 from public.claim_form_deliveries()'));
select tst.ok('P24 authenticated cannot read settings', tst.denied('select 1 from private.form_delivery_settings'));
select tst.ok('P25 authenticated cannot read context (private notes)', tst.denied($q$select public.form_delivery_context('check_in', 'cf000000-0000-0000-0000-000000000002')$q$));
reset role;
set local role anon;
select tst.ok('P26 anon cannot request emails', tst.denied($q$select public.request_form_delivery('check_in', 'cf000000-0000-0000-0000-000000000002')$q$));
reset role;

-- invalid resource value rejected
select tst.eq('P27 unknown resource key rejected', tst.err($q$update public.check_ins set resources_directed_to = '{nope}' where id = 'cf000000-0000-0000-0000-000000000002'$q$), '23514');

rollback;
