-- Run with ON_ERROR_STOP against an isolated, migrated test database only.
-- Synthetic POS ticket, QR visit and stale pending request. All rows roll back.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  staff uuid:=gen_random_uuid(); rid uuid:=gen_random_uuid(); lid uuid:=gen_random_uuid();
  zid uuid:=gen_random_uuid(); tid uuid:=gen_random_uuid(); product uuid:=gen_random_uuid();
  ticket uuid:=gen_random_uuid(); qr uuid:=gen_random_uuid(); receipt uuid:=gen_random_uuid();
  attention uuid; req uuid; attempt uuid:=gen_random_uuid(); lines jsonb; info jsonb;
begin
  insert into auth.users(id) values(staff);
  insert into public.profiles(id,access_status) values(staff,'active') on conflict(id) do nothing;
  perform set_config('request.jwt.claim.sub',staff::text,true);
  insert into public.restaurants(id,name,owner_user_id) values(rid,'QR test',staff);
  insert into public.locations(id,name,restaurant_id,invoice_prefix) values(lid,'Local',rid,'QA');
  insert into public.restaurant_settings(restaurant_id) values(rid) on conflict do nothing;
  insert into public.memberships(restaurant_id,user_id,status,all_locations) values(rid,staff,'active',true)
    on conflict(restaurant_id,user_id) do update set status='active',all_locations=true;
  insert into public.dining_zones(id,location_id,name) values(zid,lid,'Hall');
  insert into public.dining_tables(id,location_id,zone_id,name,code) values(tid,lid,zid,'Test','A1');
  insert into public.table_qr_codes(table_id,location_id,restaurant_id,token) values(tid,lid,rid,qr);
  insert into public.kitchen_stations(location_id,name,is_default) values(lid,'Test station',true);
  insert into public.products(id,restaurant_id,name,base_price) values(product,rid,'Test product',10);
  insert into public.product_locations(product_id,location_id,restaurant_id) values(product,lid,rid);
  lines:=jsonb_build_array(jsonb_build_object('productId',product,'quantity',2,'unitPrice',10));
  perform public.manage_qr_options(lid,'full');
  perform public.manage_qr_customer_auth(lid,'disabled');
  insert into public.qr_attention_codes(location_id,restaurant_id,code,expires_at)
    values(lid,rid,'012345',now()+interval '20 minutes')
    on conflict(location_id) do update set code='012345',expires_at=excluded.expires_at;

  -- A paid account can remain open until all items are served.
  insert into public.table_order_sessions(table_id,restaurant_id,location_id,claimed_by) values(tid,rid,lid,staff);
  insert into public.orders(id,restaurant_id,location_id,opened_by,status,payment_status,total,paid_total,preparation_order_number)
    values(ticket,rid,lid,staff,'open','paid',50,50,52);
  insert into public.order_table_links(order_id,table_id,is_primary,linked_by) values(ticket,tid,true,staff);
  attention:=(public.authorize_qr_attention(lid,qr,'012345')->>'token')::uuid;
  assert attention is not null;
  assert not (public.qr_visit(lid,qr) ? 'orderingPaused');
  info:=public.qr_visit(lid,qr,attention);
  assert info->>'orderingPaused'='true' and not (info ? 'preparationNumber');
  begin
    perform public.place_qr_request(lid,qr,attention,receipt,lines,attempt);
    assert false,'Paid table accepted a new QR request';
  exception when raise_exception then
    assert sqlerrm like 'La mesa aún no admite%';
  end;
  assert not exists(select 1 from public.qr_guest_sessions where table_id=tid);

  -- Recreate a pending row from a client running the earlier version.
  insert into public.qr_guest_sessions(table_id,location_id,restaurant_id,access_code,claimed_at)
    values(tid,lid,rid,'disabled',now());
  insert into public.qr_guest_requests(session_id,table_id,location_id,restaurant_id,items,total)
    select id,tid,lid,rid,lines,20 from public.qr_guest_sessions where table_id=tid returning id into req;
  info:=public.manage_qr_guest_requests(lid);
  assert info#>>'{requests,0,accountState}'='settling';
  begin
    perform public.manage_qr_guest_requests(lid,req,'reviewed');
    assert false,'Stale request was sent';
  exception when raise_exception then
    assert sqlerrm like 'La mesa aún no admite%';
  end;
  assert (select status='pending' from public.qr_guest_requests where id=req);
  assert (select count(*)=1 from public.orders where location_id=lid);
  assert not exists(select 1 from public.order_rounds where order_id=ticket);
  assert (select total=50 and paid_total=50 from public.orders where id=ticket);
  assert (select count(*)=1 from public.order_table_links where table_id=tid and unlinked_at is null);

  -- Normal POS close retires the old visit. Its requests cannot follow the next party.
  update public.orders set status='closed',closed_at=now() where id=ticket;
  assert (select status='rejected' from public.qr_guest_requests where id=req);
  assert not exists(select 1 from public.order_table_links where table_id=tid and unlinked_at is null);
  ticket:=gen_random_uuid();
  insert into public.table_order_sessions(table_id,restaurant_id,location_id,claimed_by) values(tid,rid,lid,staff);
  insert into public.orders(id,restaurant_id,location_id,opened_by,status,preparation_order_number)
    values(ticket,rid,lid,staff,'open',53);
  insert into public.order_table_links(order_id,table_id,is_primary,linked_by) values(ticket,tid,true,staff);
  attention:=(public.authorize_qr_attention(lid,qr,'012345')->>'token')::uuid;
  assert not (public.qr_visit(lid,qr,attention) ? 'orderingPaused');
  req:=(public.place_qr_request(lid,qr,attention,receipt,lines,attempt)->>'requestId')::uuid;
  assert (public.place_qr_request(lid,qr,attention,receipt,lines,attempt)->>'requestId')::uuid=req;
  info:=public.manage_qr_guest_requests(lid);
  assert info#>>'{requests,0,accountState}'='open' and info#>>'{requests,0,preparationNumber}'='53';
  perform public.manage_qr_guest_requests(lid,req,'reviewed');
  begin
    perform public.manage_qr_guest_requests(lid,req,'reviewed');
    assert false,'Request was approved twice';
  exception when raise_exception then
    assert sqlerrm like 'Solicitud ya procesada%';
  end;
  assert (select count(*)=1 from public.order_rounds where order_id=ticket);
  assert (select count(*)=1 from public.order_items where order_id=ticket);
  assert (select count(*)=1 from public.order_table_links where table_id=tid and unlinked_at is null);
  assert (select total=20 and preparation_order_number=53 from public.orders where id=ticket);
  assert (public.get_qr_guest_order_status(lid,qr,receipt)->>'canOrder')::boolean;
end $test$;
rollback;
