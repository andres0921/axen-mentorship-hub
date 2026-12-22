-- Migration 0011 (agent onboarding) access checks. Runs after 04_fixtures.sql.
-- Actors: mentee A (alice, mentored by M1), mentee B (bob, M1), mentor M1,
-- mentor M2, admin, anon, service_role.
\set ON_ERROR_STOP on
\i supabase/tests/ids.psql

-- service_role (the /api/intake endpoint) stores two intakes.
begin;
set local role service_role;
select set_config('request.jwt.claims', :'j_svc', true);
insert into public.agent_intakes (id, full_name, email, phone, experience_level, why_real_estate, goal_90_days, systems)
values ('11110000-0000-0000-0000-000000000001', 'Alice Applicant', 'ALICE@example.com ', '555-0100', 'newly_licensed', 'Build wealth', 'First deal', '{lofty_crm}'),
       ('11110000-0000-0000-0000-000000000002', 'Dana New', 'dana@example.com', '555-0200', 'under_1_year', 'Flexibility', 'Two deals', '{}');
commit;

-- anon: no access at all
begin;
set local role anon;
select set_config('request.jwt.claims', :'j_anon', true);
select tst.eq('0011 anon: cannot read agent_intakes', tst.cnt('select 1 from public.agent_intakes'), -1::bigint);
select tst.eq('0011 anon: cannot read mentee_onboarding', tst.cnt('select 1 from public.mentee_onboarding'), -1::bigint);
select tst.ok('0011 anon: cannot insert agent_intakes', tst.denied($$insert into public.agent_intakes (full_name, email) values ('x', 'x@example.com')$$));
select tst.ok('0011 anon: cannot call get_my_onboarding', tst.denied('select public.get_my_onboarding()'));
select tst.ok('0011 anon: cannot call convert_agent_intake', tst.denied($$select public.convert_agent_intake('11110000-0000-0000-0000-000000000002')$$));
rollback;

-- mentee A: cannot read intakes; prefill matched by email (case/space-insensitive)
begin;
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
select tst.eq('0011 A: agent_intakes invisible', tst.cnt('select 1 from public.agent_intakes'), -1::bigint);
select tst.eq('0011 A: prefill from intake with same email',
  (public.get_my_onboarding() -> 'prefill' ->> 'intake_id'), '11110000-0000-0000-0000-000000000001');
select tst.eq('0011 A: cannot write mentee_onboarding directly', tst.denied(format('insert into public.mentee_onboarding (mentee_id) values (%L)', :'ma')), true);
select public.save_my_onboarding('{"why_real_estate":"Updated why","systems":["skyslope"],"goal_90_days":"3 deals"}'::jsonb);
select tst.eq('0011 A: saved own profile', (select why_real_estate from public.mentee_onboarding), 'Updated why');
select tst.eq('0011 A: sees only own profile row', tst.cnt('select 1 from public.mentee_onboarding'), 1::bigint);
select tst.ok('0011 A: cannot convert intakes', tst.denied($$select public.convert_agent_intake('11110000-0000-0000-0000-000000000002')$$));
select tst.ok('0011 A: cannot set intake status', tst.denied($$select public.set_agent_intake_status('11110000-0000-0000-0000-000000000002', 'reviewed')$$));
select tst.eq('0011 A: invalid systems rejected', tst.err($$select public.save_my_onboarding('{"systems":["hack"]}'::jsonb)$$), '22023');
commit;

-- mentee B: cannot see A's profile
begin;
set local role authenticated;
select set_config('request.jwt.claims', :'j_b', true);
select tst.eq('0011 B: cannot see A profile', tst.cnt(format('select 1 from public.mentee_onboarding where mentee_id = %L', :'ma')), 0::bigint);
rollback;

-- mentor M1: reads intakes, matched intake linked + converted by A's save
begin;
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
select tst.eq('0011 M1: sees intakes', tst.cnt('select 1 from public.agent_intakes'), 2::bigint);
select tst.eq('0011 matched intake linked to A',
  (select mentee_id::text || '/' || status from public.agent_intakes where id = '11110000-0000-0000-0000-000000000001'),
  :'ma' || '/converted');
select tst.eq('0011 M1: sees A onboarding', tst.cnt(format('select 1 from public.mentee_onboarding where mentee_id = %L', :'ma')), 1::bigint);
select public.set_agent_intake_status('11110000-0000-0000-0000-000000000002', 'reviewed');
select tst.eq('0011 M1: marked reviewed', (select status from public.agent_intakes where id = '11110000-0000-0000-0000-000000000002'), 'reviewed');
select tst.ok('0011 M1: cannot update intakes directly', tst.denied($$update public.agent_intakes set status = 'archived'$$));
commit;

-- mentor M2 converts Dana into a new mentee
begin;
set local role authenticated;
select set_config('request.jwt.claims', :'j_m2', true);
select public.convert_agent_intake('11110000-0000-0000-0000-000000000002') as new_mentee \gset
select tst.eq('0011 M2: new mentee owned by M2',
  (select user_id::text || '/' || full_name || '/' || email from public.mentees where id = :'new_mentee'), :'m2' || '/Dana New/dana@example.com');
select tst.eq('0011 M2: onboarding copied', (select why_real_estate || '/' || source from public.mentee_onboarding where mentee_id = :'new_mentee'), 'Flexibility/intake');
select tst.eq('0011 M2: intake converted', (select status from public.agent_intakes where id = '11110000-0000-0000-0000-000000000002'), 'converted');
select tst.eq('0011 M2: cannot convert twice', tst.err($$select public.convert_agent_intake('11110000-0000-0000-0000-000000000002')$$), 'P0001');
commit;

-- mentor M1 cannot link an intake to M2's mentee
begin;
set local role service_role;
insert into public.agent_intakes (id, full_name, email) values ('11110000-0000-0000-0000-000000000003', 'Eve', 'eve@example.com');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
select tst.eq('0011 M1: cannot link to M2 mentee', tst.err(format('select public.convert_agent_intake(%L, %L)', '11110000-0000-0000-0000-000000000003', :'mc')), '42501');
rollback;
