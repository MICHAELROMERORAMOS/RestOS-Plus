-- Run in an isolated migrated test database as the fixture owner.
begin;
set local plpgsql.check_asserts=on;
do $$
declare
  u uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  m uuid:=gen_random_uuid(); ticket uuid:=gen_random_uuid(); result jsonb;
begin
  insert into auth.users(id) values(u);
  insert into public.profiles(id,access_status) values(u,'active') on conflict(id) do nothing;
  perform set_config('request.jwt.claim.sub',u::text,true);
  insert into public.restaurants(id,name,currency_code,owner_user_id,allowed_branch_count)
    values(r,'Currency test','EUR',u,2);
  insert into public.restaurant_settings(restaurant_id,currency_code) values(r,'COP')
    on conflict(restaurant_id) do update set currency_code='COP';
  insert into public.locations(id,name,restaurant_id,invoice_prefix) values(a,'First',r,'QA'),(b,'Second',r,'QB');
  insert into public.memberships(id,restaurant_id,user_id,status,all_locations) values(m,r,u,'active',false);
  insert into public.membership_locations(membership_id,location_id) values(m,a);
  assert (select count(*)=2 from public.location_currencies where location_id in(a,b) and currency_code='COP');
  assert not has_table_privilege('authenticated','public.location_currencies','update');
  assert not has_function_privilege('anon','public.set_location_currency(uuid,text,integer)','execute');
  begin
    perform public.set_location_currency(b,'EUR',1);
    assert false,'Unassigned location accepted a write';
  exception when insufficient_privilege then null;
  end;
  assert (public.set_location_currency(a,'COP',1)->>'revision')::int=1;
  insert into public.orders(id,restaurant_id,location_id,opened_by,status) values(ticket,r,a,u,'open');
  begin
    perform public.set_location_currency(a,'USD',1);
    assert false,'Changed currency with an active order';
  exception when raise_exception then assert sqlerrm like 'Hay pedidos%';
  end;
  update public.orders set status='cancelled' where id=ticket;
  result:=public.set_location_currency(a,'usd',1);
  assert result->>'currency_code'='USD' and (result->>'revision')::int=2;
  assert (select currency_code='COP' from public.orders where id=ticket);
  assert (select currency_code='COP' from public.location_currencies where location_id=b);
  assert (select currency_code='COP' from public.restaurant_settings where restaurant_id=r);
  begin
    perform public.set_location_currency(a,'GBP',1);
    assert false,'Stale save replaced another edit';
  exception when raise_exception then assert sqlerrm like 'Otra persona%';
  end;
end $$;
rollback;
