-- Rollback: restore just the four replaced private function definitions from
-- 20261229222249 using CREATE OR REPLACE, then remove qr_lock_order and qr_table_accounts.
-- A paid ticket may still occupy a table while food is being delivered.
-- Never treat that link as a vacancy, reopen it or release it from the QR flow.
-- This invoker view is private. The active link index supplies at most one row per table.
create or replace view private.qr_table_accounts with (security_invoker = true) as
select tl.table_id, o.id as order_id, o.restaurant_id, o.location_id, o.preparation_order_number,
       case
         when o.service_mode <> 'table' or o.status not in ('draft','open','awaiting_payment')
           or o.closed_at is not null or o.account_voided_at is not null then 'unavailable'
         when o.payment_status = 'paid' then 'settling'
         when o.payment_status in ('unpaid','partial') then 'open'
         else 'unavailable'
       end as state
from public.orders o
join public.order_table_links tl on tl.order_id=o.id and tl.unlinked_at is null;
revoke all on private.qr_table_accounts from public, anon, authenticated;

-- Call only after locking dining_tables. Lock the order and link before the QR
-- session, in the same order as checkout. Validate scope before using any data.
create or replace function private.qr_lock_order(p_table_id uuid, p_location_id uuid, p_restaurant_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare account record;
begin
 select a.order_id,a.restaurant_id,a.location_id,a.state into account
 from private.qr_table_accounts a where a.table_id=p_table_id for update;
 if not found then return null; end if;
 if account.restaurant_id is distinct from p_restaurant_id
   or account.location_id is distinct from p_location_id or account.state <> 'open' then
   raise exception 'La mesa aún no admite nuevos pedidos. Consulta al personal para revisar el cierre de la cuenta.';
 end if;
 return account.order_id;
end $$;
revoke all on function private.qr_lock_order(uuid,uuid,uuid) from public, anon, authenticated;

create or replace function private.qr_visit(p_location_id uuid,p_qr_token uuid default null,
 p_attention_token uuid default null,p_version text default null,p_stock text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare info jsonb; desk jsonb; features jsonb; access jsonb; published boolean; version text; stock text;
 rid uuid; hidden jsonb; until_at timestamptz; attention_end timestamptz;
begin
 select l.restaurant_id,coalesce(m.enabled,false),
   concat_ws('/',m.updated_at,r.updated_at,l.updated_at,s.updated_at),
   coalesce(e.version,0)::text,
   jsonb_build_object('restaurant',jsonb_build_object('name',r.name,'logoUrl',r.logo_url,
     'currency',coalesce(s.currency_code,r.currency_code),'timezone',r.timezone,
     'color',coalesce(s.extra#>>'{branding,primaryColor}',s.extra->>'primaryColor')),
     'location',jsonb_build_object('name',l.name),'authMode',m.auth_mode,
     'customerOrderingEnabled',coalesce(m.enabled and m.customer_ordering_enabled,false))
 into rid,published,version,stock,info
 from public.locations l join public.restaurants r on r.id=l.restaurant_id and r.status='active'
 left join public.restaurant_settings s on s.restaurant_id=r.id
 left join public.qr_menu_settings m on m.location_id=l.id and m.restaurant_id=r.id
 left join public.inventory_availability_events e on e.location_id=l.id and e.restaurant_id=r.id
 where l.id=p_location_id and l.active;
 if not found then return jsonb_build_object('unavailable',true);end if;
 if p_qr_token is not null then
   desk:=public.resolve_public_qr_table(p_location_id,p_qr_token);
   if desk is null then return jsonb_build_object('invalidTable',true); end if;
   features:=public.get_qr_attention_public_settings(p_location_id,p_qr_token);
   if p_attention_token is not null and (features->>'enabled')::boolean then
     select a.expires_at into attention_end from public.qr_attention_sessions a
       where a.restaurant_id=rid and a.location_id=p_location_id and a.table_id=(desk->>'tableId')::uuid
       and a.token_hash=extensions.digest(p_attention_token::text,'sha256') and a.revoked_at is null and a.expires_at>now();
     if found then
       access:=public.qr_attention_customer_action(p_location_id,p_qr_token,p_attention_token);
       -- Only a validated guest gets a generic pause signal, never ticket details.
       if published and (info->>'customerOrderingEnabled')::boolean and exists(
         select 1 from private.qr_table_accounts a where a.table_id=(desk->>'tableId')::uuid
          and (a.restaurant_id<>rid or a.location_id<>p_location_id or a.state<>'open')
       ) then
         info:=info||jsonb_build_object('orderingPaused',true);
       end if;
     end if;
   end if;
 end if;
 if not published and desk is null then return jsonb_build_object('unavailable',true); end if;
 info:=info||jsonb_build_object('serverNow',now(),'table',desk,'actions',features,'access',access,'accessUntil',attention_end,
   'published',published,'tableEnabled',coalesce((public.get_public_qr_table_order_permission(p_location_id,p_qr_token)->>'enabled')::boolean,false));
 if not published then return info;end if;
 select min(u.unavailable_until) into until_at from public.product_unavailability_requests u
   where u.location_id=p_location_id and u.restaurant_id=rid and u.status='approved' and u.unavailable_until>now();
 stock:=stock||'/'||coalesce(until_at::text,'');
 if p_version is distinct from version then
   info:=info||jsonb_build_object('catalog',private.qr_catalog(p_location_id));
 elsif p_stock is distinct from stock then
   select coalesce(jsonb_agg(p.id),'[]'::jsonb) into hidden
    from public.product_locations pl join public.products p on p.id=pl.product_id and p.restaurant_id=rid and p.active
    where pl.location_id=p_location_id and pl.restaurant_id=rid and pl.active
      and (p.category_id is null or exists(select 1 from public.menu_categories c where c.id=p.category_id and c.restaurant_id=rid and c.active))
      and not public.qr_product_in_stock(p.id,p_location_id);
   info:=info||jsonb_build_object('soldOut',hidden);
 end if;
 return info||jsonb_build_object('version',version,'stock',stock,'nextAvailability',until_at);
end $$;

create or replace function private.qr_prepare_visit(p_location_id uuid,p_qr_token uuid,p_attention_token uuid,
 p_view_token uuid,p_allow_new boolean) returns public.qr_guest_view_tokens
language plpgsql security invoker set search_path='' as $$
declare tid uuid; rid uuid; login_mode text; aid uuid; expiry timestamptz;
 s public.qr_guest_sessions%rowtype; v public.qr_guest_view_tokens%rowtype; oid uuid;
begin
 if p_view_token is null or p_attention_token is null then raise exception 'Vuelve a validar tu visita.'; end if;
 select t.id,q.restaurant_id,m.auth_mode,a.id,a.expires_at into tid,rid,login_mode,aid,expiry
 from public.table_qr_codes q
 join public.dining_tables t on t.id=q.table_id and t.location_id=q.location_id and t.active
 join public.dining_zones z on z.id=t.zone_id and z.location_id=t.location_id and z.active
 join public.locations l on l.id=q.location_id and l.restaurant_id=q.restaurant_id and l.active
 join public.restaurants r on r.id=q.restaurant_id and r.status='active'
 join public.qr_menu_settings m on m.location_id=q.location_id and m.restaurant_id=q.restaurant_id and m.enabled and m.customer_ordering_enabled
 join public.qr_attention_settings cfg on cfg.location_id=q.location_id and cfg.restaurant_id=q.restaurant_id and cfg.enabled
 join public.qr_attention_sessions a on a.location_id=q.location_id and a.restaurant_id=q.restaurant_id and a.table_id=q.table_id
   and a.token_hash=extensions.digest(p_attention_token::text,'sha256') and a.expires_at>now() and a.revoked_at is null
 left join public.qr_table_order_settings ts on ts.table_id=q.table_id and ts.location_id=q.location_id and ts.restaurant_id=q.restaurant_id
 where q.location_id=p_location_id and q.token=p_qr_token and coalesce(ts.enabled,true)
 for update of t;
 if tid is null then raise exception 'Acceso vencido o pedidos desactivados para esta mesa.' using errcode='42501';end if;
 if login_mode='required' and ((select auth.uid()) is null or coalesce((select auth.jwt()->>'is_anonymous'),'false')='true') then
   raise exception 'Inicia sesión para realizar pedidos.' using errcode='42501';end if;
 -- Serialize with checkout and never attach an old visit to a replacement account.
 oid:=private.qr_lock_order(tid,p_location_id,rid);
 perform 1 from public.qr_attention_sessions a where a.id=aid and a.revoked_at is null and a.expires_at>now() for share;
 if not found then raise exception 'La visita ha finalizado.';end if;
 update public.qr_guest_sessions set status='closed',closed_at=now() where table_id=tid and status='active' and expires_at<=now();
 select * into s from public.qr_guest_sessions where table_id=tid and restaurant_id=rid and location_id=p_location_id and status='active' for update;
 if s.order_id is not null and s.order_id is distinct from oid then raise exception 'La cuenta de esta visita terminó.';end if;
 select * into v from public.qr_guest_view_tokens where token_hash=extensions.digest(p_view_token::text,'sha256');
 if found then
   if v.session_id is distinct from s.id or v.expires_at<=now()
     or (v.customer_user_id is not null and v.customer_user_id is distinct from (select auth.uid()))
     or (login_mode='required' and v.customer_user_id is distinct from (select auth.uid())) then
     raise exception 'Inicia una nueva visita para realizar más pedidos.' using errcode='42501';
   end if;
   if s.order_id is null and oid is not null then update public.qr_guest_sessions set order_id=oid where id=s.id;end if;
   return v;
 end if;
 if not p_allow_new then raise exception 'Actualiza la página para continuar.';end if;
 if s.id is null then
   insert into public.qr_guest_sessions(table_id,location_id,restaurant_id,access_code,expires_at,claimed_at,order_id)
   values(tid,p_location_id,rid,'disabled',expiry,now(),oid) returning * into s;
 elsif s.order_id is null and oid is not null then
   update public.qr_guest_sessions set order_id=oid where id=s.id;
 end if;
 insert into public.qr_guest_view_tokens(session_id,token_hash,expires_at,customer_user_id)
 values(s.id,extensions.digest(p_view_token::text,'sha256'),now()+interval '48 hours',
     case when login_mode='disabled' then null else (select auth.uid()) end) returning * into v;
 return v;
end $$;

CREATE OR REPLACE FUNCTION private.manage_qr_guest_requests(p_location_id uuid, p_request_id uuid DEFAULT NULL::uuid, p_action text DEFAULT 'list'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_restaurant uuid;v_result jsonb;v_req public.qr_guest_requests%rowtype;
v_order_id uuid;v_round uuid;v_round_no int;v_item jsonb;
v_product public.products%rowtype;v_price numeric;v_station uuid;v_item_id uuid;v_position int;v_allergies jsonb;v_allergy_context jsonb;
 v_session public.qr_guest_sessions%rowtype; v_tid uuid; v_new boolean:=false;
begin
 select restaurant_id into v_restaurant from public.locations where id=p_location_id and active=true;
 if v_restaurant is null or not exists(
  select 1 from public.memberships m join public.restaurants r on r.id=m.restaurant_id
  where m.restaurant_id=v_restaurant and m.user_id=(select auth.uid()) and m.status='active'
  and r.status='active' and (r.owner_user_id=(select auth.uid()) or exists(
    select 1 from public.role_permissions rp where rp.role_id=m.role_id and
    rp.permission_code in ('orders.create','payments.create','tables.manage')))
  and (m.all_locations=true or exists(
    select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=p_location_id))
 ) then raise exception 'No autorizado' using errcode='42501';end if;
 if p_action in ('reviewed','rejected') and p_request_id is not null then
  select table_id into v_tid from public.qr_guest_requests where id=p_request_id and location_id=p_location_id and restaurant_id=v_restaurant;
  perform 1 from public.dining_tables where id=v_tid and location_id=p_location_id for update;
  if not found then raise exception 'Solicitud no disponible'; end if;
  if p_action='reviewed' then
    v_order_id:=private.qr_lock_order(v_tid,p_location_id,v_restaurant);
  end if;
  select s.* into v_session from public.qr_guest_sessions s join public.qr_guest_requests q on q.session_id=s.id
   where q.id=p_request_id and s.table_id=v_tid and s.location_id=p_location_id and s.restaurant_id=v_restaurant for update of s;
  select * into v_req from public.qr_guest_requests
   where id=p_request_id and location_id=p_location_id and restaurant_id=v_restaurant and table_id=v_tid for update;
  if not found or v_session.id is distinct from v_req.session_id or v_req.status<>'pending' then raise exception 'Solicitud ya procesada o inexistente';end if;
  if p_action='reviewed' then
    if v_session.id is null or v_session.status<>'active' or v_session.expires_at<=now() or
       (v_session.order_id is not null and v_session.order_id is distinct from v_order_id) then
      raise exception 'Esta visita ya no admite pedidos';end if;
    if not exists(
      select 1 from public.qr_menu_settings m
      join public.qr_attention_settings a on a.location_id=m.location_id and a.restaurant_id=m.restaurant_id and a.enabled
      join public.dining_tables t on t.id=v_tid and t.location_id=m.location_id and t.active
      join public.dining_zones z on z.id=t.zone_id and z.location_id=t.location_id and z.active
      left join public.qr_table_order_settings ts on ts.table_id=t.id and ts.location_id=m.location_id and ts.restaurant_id=m.restaurant_id
      where m.restaurant_id=v_restaurant and m.location_id=p_location_id and m.enabled and m.customer_ordering_enabled
        and coalesce(ts.enabled,true) and (m.auth_mode<>'required' or v_req.customer_user_id is not null)
    ) then raise exception 'Los pedidos QR están desactivados o cambiaron los permisos. Rechaza la solicitud y avisa al cliente.';end if;
    -- Lock in inventory order before checking demand across all lines. Manual orders use the same locks.
    perform 1 from public.inventory_items i where i.restaurant_id=v_restaurant and i.id in (
      select pr.inventory_item_id from jsonb_array_elements(v_req.items) x
      join public.product_recipes pr on pr.product_id=(x->>'productId')::uuid
    ) order by i.id for update;
    -- Check aggregate ingredient demand across the entire request to avoid overselling.
    if exists (
      with lines as (
        select (x->>'productId')::uuid pid,(x->>'quantity')::numeric qty
        from jsonb_array_elements(v_req.items) x
      ), needs as (
        select rec.inventory_item_id id, rec.quantity_required*li.qty need
        from lines li join public.products p on p.id=li.pid
        join public.product_recipes rec on rec.product_id=p.id
        where p.track_inventory=true and p.inventory_mode='recipe'
        union all
        select p.direct_inventory_item_id id,li.qty need
        from lines li join public.products p on p.id=li.pid
        where p.track_inventory=true and p.inventory_mode='direct'
      ), totals as (select id,sum(need) need from needs group by id)
      select 1 from totals t where t.id is null or
       t.need > (select coalesce(sum(m.quantity_delta),0) from public.inventory_movements m
         where m.inventory_item_id=t.id and m.location_id=p_location_id and m.restaurant_id=v_restaurant)
    ) then raise exception 'Inventario insuficiente para confirmar esta solicitud';end if;
    for v_item in select value from jsonb_array_elements(v_req.items) loop
      if not public.qr_product_in_stock((v_item->>'productId')::uuid,p_location_id)
        then raise exception 'Producto agotado: actualiza la solicitud';end if;
    end loop;
    if v_order_id is null then
      if exists(select 1 from public.table_order_sessions where table_id=v_tid
        and last_seen_at>=now()-interval '5 minutes') then
        raise exception 'El mesero está iniciando la cuenta. Termina esa operación y vuelve a confirmar.';end if;
      insert into public.orders(restaurant_id,location_id,service_mode,payment_timing,status,customer_name,opened_by)
       values(v_restaurant,p_location_id,'table','postpaid','draft','Pedido QR',(select auth.uid())) returning id into v_order_id;
      v_new:=true;
    end if;
    if v_session.order_id is null then
      update public.qr_guest_sessions set order_id=v_order_id where id=v_session.id;
    end if;
    if v_new then
      insert into public.order_table_links(order_id,table_id,is_primary,linked_by)
      values(v_order_id,v_tid,true,(select auth.uid()))
      on conflict (table_id) where unlinked_at is null do nothing;
      if not found then
        -- Roll back the draft and session binding as well. Never switch visits on conflict.
        raise exception 'La ocupación de la mesa cambió. Actualiza las solicitudes y revisa la cuenta antes de confirmar.';
      end if;
    end if;
    select coalesce(max(round_number),0)+1 into v_round_no
    from public.order_rounds where order_id=v_order_id;
    update public.orders set status='open' where id=v_order_id and status<>'open';
    perform private.ensure_preparation_order_number(v_order_id);
    insert into public.order_rounds(order_id,round_number,status,created_by,sent_by,sent_at)
    values(v_order_id,v_round_no,'sent',(select auth.uid()),(select auth.uid()),now()) returning id into v_round;
    v_position:=0;
    for v_item in select value from jsonb_array_elements(v_req.items) loop
      v_position:=v_position+1;
      select * into v_product from public.products p
      where p.id=(v_item->>'productId')::uuid and p.restaurant_id=v_restaurant and p.active=true
        and (p.category_id is null or exists(select 1 from public.menu_categories c where c.id=p.category_id and c.restaurant_id=v_restaurant and c.active))
        for share;
      if not found then raise exception 'Producto no disponible';end if;
      select coalesce(pl.price_override,v_product.base_price) into v_price from public.product_locations pl
       where pl.product_id=v_product.id and pl.location_id=p_location_id and pl.restaurant_id=v_restaurant and pl.active=true for share;
      if v_price is null then raise exception 'Producto deshabilitado en la sucursal';end if;
      if v_price is distinct from (v_item->>'unitPrice')::numeric then
        raise exception 'Cambió el precio de %. Rechaza la solicitud y confirma el nuevo precio con el cliente.',v_product.name;end if;
      if exists(select 1 from jsonb_array_elements(v_item->'declaredAllergies') a
          join public.product_allergens pa on pa.product_id=v_product.id and pa.allergen_id=(a->>'allergenId')::uuid)
        then raise exception 'Hay un conflicto de alérgenos en %.',v_product.name;end if;
      if v_product.track_inventory and v_product.inventory_mode='direct' and not exists(
        select 1 from public.product_recipes pr where pr.product_id=v_product.id
        and pr.inventory_item_id=v_product.direct_inventory_item_id and pr.quantity_required=1)
        then raise exception 'Revisa la configuración del inventario de %.',v_product.name;end if;
      select r.station_id into v_station from public.product_station_routes r
       join public.kitchen_stations st on st.id=r.station_id and st.active=true and st.location_id=p_location_id
       where r.product_id=v_product.id and r.location_id=p_location_id limit 1;
      if v_station is null then
        select id into v_station from public.kitchen_stations where location_id=p_location_id and active and is_default limit 1;
      end if;
      if v_station is null then raise exception 'Producto sin estación de preparación';end if;
      select coalesce(jsonb_agg(jsonb_build_object('allergenId',g.id,'nameEs',g.name_es,
         'subtypeIds',coalesce(a.value->'subtypeIds','[]'::jsonb))),'[]'::jsonb)
       into v_allergies
       from jsonb_array_elements(coalesce(v_item->'declaredAllergies','[]'::jsonb)) as a(value)
       join public.allergen_groups g on g.id=(a.value->>'allergenId')::uuid;
      v_allergy_context:=jsonb_build_object('declared',v_allergies,'conflicts','[]'::jsonb);
      insert into public.order_items(order_id,round_id,product_id,station_id,product_name,sku,
       quantity,unit_price,tax_rate,line_total,status,created_by,allergy_context)
      values(v_order_id,v_round,v_product.id,v_station,v_product.name,v_product.sku,
       (v_item->>'quantity')::numeric,v_price,v_product.tax_rate,
       round(v_price*(v_item->>'quantity')::numeric,2),'sent',(select auth.uid()),v_allergy_context)
      returning id into v_item_id;
      insert into public.qr_guest_request_items(request_id,position,order_item_id)
      values(v_req.id,v_position,v_item_id);
    end loop;
    perform private.recalculate_order_financials(v_order_id);
  end if;
  update public.qr_guest_requests set status=p_action,reviewed_at=now()
   where id=v_req.id and status='pending';
 elsif p_action<>'list' then raise exception 'Acción inválida';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'tableId',q.table_id,'tableName',t.name,'zoneName',z.name,
  'items',q.items,'total',q.total,'status',q.status,'createdAt',q.created_at,
  'accountState',case
    when q.bound_id is not null and q.bound_id is distinct from a.order_id then 'unavailable'
    when a.restaurant_id<>v_restaurant or a.location_id<>p_location_id then 'unavailable'
    when a.order_id is null and pos.table_id is not null then 'opening'
    else coalesce(a.state,'new') end,
  'preparationNumber',case when a.restaurant_id=v_restaurant and a.location_id=p_location_id
    and (q.bound_id is null or q.bound_id=a.order_id) then a.preparation_order_number end)
  order by q.created_at desc),'[]'::jsonb) into v_result
 from (select gs.order_id bound_id,rq.id,rq.table_id,rq.location_id,rq.items,rq.total,rq.status,rq.created_at from public.qr_guest_requests rq
  join public.qr_guest_sessions gs on gs.id=rq.session_id and gs.location_id=rq.location_id and gs.table_id=rq.table_id and gs.restaurant_id=rq.restaurant_id
  where rq.location_id=p_location_id and rq.restaurant_id=v_restaurant and gs.status='active' and gs.expires_at>now()
   and rq.status='pending' order by rq.created_at desc limit 100) q
 join public.dining_tables t on t.id=q.table_id and t.location_id=q.location_id
 join public.dining_zones z on z.id=t.zone_id and z.location_id=q.location_id
 left join private.qr_table_accounts a on a.table_id=q.table_id
 left join public.table_order_sessions pos on pos.table_id=q.table_id and a.order_id is null
   and pos.last_seen_at>=now()-interval '5 minutes';
 return jsonb_build_object('requests',v_result,'timezone',(select timezone from public.restaurants where id=v_restaurant));
end $function$
;

CREATE OR REPLACE FUNCTION private.get_qr_guest_order_status(p_location_id uuid, p_qr_token uuid, p_view_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_session record;v_status jsonb;v_closed boolean;v_can_order boolean;v_view_id uuid; v_expiry timestamptz; enabled boolean; v_show boolean;
begin
 select s.*,v.id as view_id,v.expires_at as view_expiry into v_session
 from public.qr_guest_view_tokens v
 join public.qr_guest_sessions s on s.id=v.session_id
 join public.table_qr_codes q on q.table_id=s.table_id and q.location_id=s.location_id and q.restaurant_id=s.restaurant_id
 where q.location_id=p_location_id and q.token=p_qr_token
   and v.token_hash=extensions.digest(p_view_token::text,'sha256') and v.expires_at>now()
 and (v.customer_user_id is null or (v.customer_user_id=(select auth.uid()) and coalesce((select auth.jwt()->>'is_anonymous'),'false')<>'true'))
 limit 1;
 if not found then return jsonb_build_object('authorized',false);end if;
 v_view_id:=v_session.view_id;v_expiry:=v_session.view_expiry;
 select a.enabled and a.order_status,
   a.enabled and m.enabled and m.customer_ordering_enabled and coalesce(ts.enabled,true)
   into v_show,enabled from public.qr_attention_settings a
   join public.restaurants r on r.id=a.restaurant_id and r.status='active'
   join public.locations l on l.id=a.location_id and l.restaurant_id=r.id and l.active
   left join public.qr_menu_settings m on m.location_id=a.location_id and m.restaurant_id=r.id
   left join public.qr_table_order_settings ts on ts.table_id=v_session.table_id and ts.location_id=l.id and ts.restaurant_id=r.id
   where a.location_id=p_location_id and a.restaurant_id=v_session.restaurant_id;
 v_closed:=v_session.status<>'active' or v_session.expires_at<=now();
 v_can_order:=coalesce(enabled,false) and not v_closed;
 if not v_closed then
   -- An unbound request may predate a POS order. Check the live link as well.
   if v_session.order_id is not null then
     v_closed:=not exists(select 1 from private.qr_table_accounts a
       where a.table_id=v_session.table_id and a.order_id=v_session.order_id
         and a.restaurant_id=v_session.restaurant_id and a.location_id=p_location_id and a.state='open');
     v_can_order:=v_can_order and not v_closed;
   else
     v_can_order:=v_can_order and not exists(select 1 from private.qr_table_accounts a
       where a.table_id=v_session.table_id and (a.restaurant_id<>v_session.restaurant_id
         or a.location_id<>p_location_id or a.state<>'open'));
   end if;
 end if;
 if not coalesce(v_show,false) then return jsonb_build_object('authorized',true,'trackingDisabled',true,
   'orderClosed',v_closed,'canOrder',v_can_order);end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',rq.id,'clientRequestId',rq.client_request_id,'createdAt',rq.created_at,'status',rq.status,'total',rq.total,
   'items',coalesce((
     select jsonb_agg(jsonb_build_object(
       'name',it.value->>'name','quantity',(it.value->>'quantity')::numeric,
       'unitPrice',coalesce(oi.unit_price,(it.value->>'unitPrice')::numeric),
       'amount',case when oi.status='cancelled' then 0 else coalesce(oi.line_total,(it.value->>'unitPrice')::numeric*(it.value->>'quantity')::numeric) end,
       'status',coalesce(oi.status,case when rq.status='rejected' then 'rejected' else rq.status end),
       'servedQuantity',coalesce(oi.served_quantity,0)
     ) order by it.ordinality)
     from jsonb_array_elements(rq.items) with ordinality as it(value,ordinality)
     left join public.qr_guest_request_items map on map.request_id=rq.id and map.position=it.ordinality
     left join public.order_items oi on oi.id=map.order_item_id and oi.order_id=v_session.order_id
   ),'[]'::jsonb)
 ) order by rq.created_at desc),'[]'::jsonb)
 into v_status
 from public.qr_guest_requests rq where rq.session_id=v_session.id and rq.view_token_id=v_view_id
 and rq.location_id=p_location_id and rq.restaurant_id=v_session.restaurant_id
 and rq.table_id=v_session.table_id;
 return jsonb_build_object(
    'authorized',true,'requests',v_status,'channel',v_view_id,'expiresAt',v_expiry,
    'canOrder',v_can_order,'orderClosed',v_closed,
    'updatedAt',now()
 );
end $function$
;
