-- In an isolated migrated test database, as the fixture owner. No real data.
begin;
set local plpgsql.check_asserts=on;
do $$
declare
  u uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); l uuid:=gen_random_uuid();
  o uuid:=gen_random_uuid(); initial jsonb; ready jsonb; result jsonb; retry jsonb;
  sid uuid; next_id uuid;
begin
  insert into auth.users(id) values(u);
  insert into public.profiles(id,access_status,full_name) values(u,'active','Shift tester') on conflict(id) do nothing;
  perform set_config('request.jwt.claim.sub',u::text,true);
  insert into public.restaurants(id,name,currency_code,owner_user_id,timezone) values(r,'Shift test','COP',u,'America/Bogota');
  insert into public.restaurant_settings(restaurant_id,currency_code) values(r,'COP')
    on conflict(restaurant_id) do update set currency_code='COP';
  insert into public.locations(id,name,restaurant_id,invoice_prefix) values(l,'Shift test location',r,'QA');
  insert into public.memberships(restaurant_id,user_id,status,all_locations) values(r,u,'active',true)
    on conflict(restaurant_id,user_id) do update set status='active',all_locations=true;
  initial:=public.get_shift_workspace(r,l,10)->'current_shift';
  sid:=(initial->>'id')::uuid;
  assert (initial->'blockers'->>'can_close')::boolean;
  insert into public.orders(id,restaurant_id,location_id,opened_by,status,service_mode,total)
    values(o,r,l,u,'open','counter',15000);
  result:=public.close_shift_checked(r,l,sid,initial->>'snapshot','test');
  assert result->>'reason'='pending';
  assert (result->'current_shift'->'blockers'->>'active_orders')::int=1;
  update public.orders set status='cancelled' where id=o;
  ready:=public.get_shift_workspace(r,l,10)->'current_shift';
  result:=public.close_shift_checked(r,l,sid,ready->>'snapshot','Test shift');
  assert (result->>'ok')::boolean;
  assert result->'closed_shift'->>'id'=sid::text;
  next_id:=(result->'current_shift'->>'id')::uuid;
  assert next_id<>sid;
  assert (result->'current_shift'->>'shift_number')::bigint=(ready->>'shift_number')::bigint+1;
  assert result->'closed_shift'->>'closed_at'=result->'current_shift'->>'opened_at';
  retry:=public.close_shift_checked(r,l,sid,ready->>'snapshot','Different note');
  assert (retry->>'already_closed')::boolean;
  assert retry->'current_shift'->>'id'=next_id::text;
  assert retry->'closed_shift'->>'close_note'='Test shift';
  assert (select count(*)=1 from public.operational_shifts where location_id=l and status='open');
  assert (select count(*)=1 from public.orders where id=o);
  assert (select closed_shift_id=sid from public.shift_close_events where location_id=l);
  assert not has_function_privilege('anon','public.close_shift_checked(uuid,uuid,uuid,text,text)','execute');
  assert not has_table_privilege('authenticated','public.shift_close_events','update');
end $$;
rollback;
