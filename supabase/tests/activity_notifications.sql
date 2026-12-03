-- 0008 activity notifications: trigger behaviour on the throwaway test DB.
-- Runs after 04_fixtures.sql (see scripts/test-rls.sh). Everything that writes
-- is rolled back at the end.
\set ON_ERROR_STOP on
\i supabase/tests/ids.psql

begin;

-- fresh baseline
delete from public.activity_events;

-- ---- mentee A submits / edits ------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);

insert into public.self_check_ins (mentee_id, week_of, wins) values (:'ma', '2026-04-06', 'first');
update public.self_check_ins set wins = 'edited' where mentee_id = :'ma' and week_of = '2026-04-06';
insert into public.help_requests (mentee_id, category, urgency, message) values (:'ma', 'transaction', 'urgent', 'Need help with a contract');
insert into public.leads (mentee_id, name, lead_type) values (:'ma', 'Test Lead', 'seller');
reset role;
select id as tl from public.leads where name = 'Test Lead' \gset
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
update public.leads set status = 'contacted' where id = :'tl';  -- debounced: add still pending
update public.leads set notes = 'n' where id = :'tl';           -- debounced
update public.leads set notes = 'n' where id = :'tl';           -- no-op
insert into public.lead_interactions (mentee_id, lead_id, kind) values (:'ma', :'tl', 'call');
select public.cancel_help_request(id) from public.help_requests where message = 'Need help with a contract';
reset role;

select tst.eq('N01 mentee check-in submit -> 1 event', tst.cnt($q$select 1 from public.activity_events where kind = 'check_in_submitted' and details->>'week_of' = '2026-04-06'$q$), 1::bigint);
select tst.eq('N02 mentee check-in edit -> 1 event', tst.cnt($q$select 1 from public.activity_events where kind = 'check_in_updated'$q$), 1::bigint);
select tst.eq('N03 mentee help request -> 1 event (urgent)', tst.cnt($q$select 1 from public.activity_events where kind = 'help_request' and details->>'urgency' = 'urgent'$q$), 1::bigint);
select tst.eq('N04 mentee cancels help request -> no event', tst.cnt($q$select 1 from public.activity_events where source_table = 'help_requests'$q$), 1::bigint);
select tst.eq('N05 mentee adds lead -> 1 event', tst.cnt($q$select 1 from public.activity_events where kind = 'lead_added'$q$), 1::bigint);
select tst.eq('N06 rapid lead edits while add pending -> debounced', tst.cnt($q$select 1 from public.activity_events where kind = 'lead_updated'$q$), 0::bigint);
select tst.eq('N07 logging an interaction -> 1 interaction event, no lead_updated', tst.cnt($q$select 1 from public.activity_events where kind in ('lead_interaction', 'lead_updated')$q$), 1::bigint);
select tst.eq('N08 actor recorded as the mentee login', tst.cnt(format($q$select 1 from public.activity_events where actor_user_id = %L$q$, :'ua')),
  tst.cnt('select 1 from public.activity_events'));

-- ---- lead edit after the add was emailed > 10 min ago -> new event -----------
update public.activity_events set status = 'sent', processed_at = now() - interval '11 minutes' where kind = 'lead_added';
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
update public.leads set status = 'nurturing' where id = :'tl';
reset role;
select tst.eq('N09 lead edit after old email -> lead_updated with changed field', tst.cnt($q$select 1 from public.activity_events where kind = 'lead_updated' and details->'changed_fields' ? 'status'$q$), 1::bigint);

update public.activity_events set status = 'sent', processed_at = now() - interval '2 minutes' where kind = 'lead_updated';
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
update public.leads set status = 'appointment_set' where id = :'tl';
reset role;
select tst.eq('N10 lead edit within 10 min of emailed update -> debounced', tst.cnt($q$select 1 from public.activity_events where kind = 'lead_updated'$q$), 1::bigint);

-- ---- mentor / admin / superuser actions never notify -------------------------
delete from public.activity_events;
set local role authenticated;
select set_config('request.jwt.claims', :'j_m1', true);
select public.mark_self_check_in_reviewed(id) from public.self_check_ins where mentee_id = :'ma' and week_of = '2026-04-06';
update public.help_requests set status = 'resolved', mentor_response = 'done' where message = 'Need help with a contract';
reset role;
set local role authenticated;
select set_config('request.jwt.claims', :'j_adm', true);
update public.leads set status = 'lost' where id = :'tl';
reset role;
update public.leads set status = 'new' where id = :'tl';  -- superuser / SQL editor
select tst.eq('N11 mentor review / mentor help reply / admin + SQL lead edits -> no events', tst.cnt('select 1 from public.activity_events'), 0::bigint);

-- ---- privileges ---------------------------------------------------------------
set local role authenticated;
select tst.ok('N12 authenticated cannot read outbox', tst.denied('select 1 from public.activity_events'));
select tst.ok('N13 authenticated cannot insert into outbox', tst.denied($q$insert into public.activity_events (mentee_id, kind, source_table, source_id) values ('a0000000-0000-0000-0000-000000000001', 'help_request', 'x', gen_random_uuid())$q$));
select tst.ok('N14 authenticated cannot call claim_activity_events', tst.denied('select 1 from public.claim_activity_events()'));
select tst.ok('N15 authenticated cannot read dispatcher settings', tst.denied('select 1 from private.activity_notification_settings'));
reset role;
set local role anon;
select tst.ok('N16 anon cannot read outbox', tst.denied('select 1 from public.activity_events'));
reset role;
set local role service_role;
select tst.ok('N17 service_role has select on outbox', has_table_privilege('service_role', 'public.activity_events', 'select'));
reset role;
rollback;

-- ---- claim / finish RPCs ------------------------------------------------------
begin;
delete from public.activity_events;
set local role authenticated;
select set_config('request.jwt.claims', :'j_a', true);
insert into public.leads (mentee_id, name, lead_type) values (:'ma', 'Claim Lead', 'seller');
reset role;
set local role service_role;
select tst.eq('N18 claim returns the pending event as processing', tst.cnt($q$select 1 from public.claim_activity_events(100, 0) where status = 'processing'$q$), 1::bigint);
select tst.eq('N19 second claim gets nothing (already claimed)', tst.cnt('select 1 from public.claim_activity_events(100, 0)'), 0::bigint);
select tst.eq('N20 finish marks it sent', public.finish_activity_events(
  (select jsonb_agg(jsonb_build_object('id', id, 'status', 'sent', 'note', 'ok')) from public.activity_events)), 1);
reset role;
select tst.eq('N21 event is sent', tst.cnt($q$select 1 from public.activity_events where status = 'sent' and processed_at is not null$q$), 1::bigint);
set local role service_role;
select tst.eq('N22 recipients: mentor email for mentee A', tst.cnt(format($q$select 1 from public.activity_notification_recipients(array[%L]::uuid[]) where mentor_user_id = %L and mentor_email is not null$q$, :'ma', :'m1')), 1::bigint);
reset role;
rollback;

-- ---- dispatcher: disabled by default, no pg_net locally -> never blocks ------
begin;
delete from public.activity_events;
set local role authenticated;
select set_config('request.jwt.claims', :'j_b', true);
insert into public.help_requests (mentee_id, category, message) values (:'mb', 'other', 'dispatch test');
reset role;
select tst.eq('N23 dispatcher disabled: event queued, no dispatch', tst.cnt('select 1 from public.activity_events where dispatch_request_id is null'), 1::bigint);
update private.activity_notification_settings set enabled = true, hook_url = 'https://example.invalid/api/hooks/activity-notifications', hook_secret = 'x';
set local role authenticated;
select set_config('request.jwt.claims', :'j_b', true);
insert into public.help_requests (mentee_id, category, message) values (:'mb', 'other', 'dispatch test 2');
reset role;
select tst.eq('N24 dispatcher enabled without pg_net: save still succeeds, event queued', tst.cnt('select 1 from public.activity_events'), 2::bigint);
rollback;
