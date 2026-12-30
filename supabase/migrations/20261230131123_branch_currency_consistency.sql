-- A narrow, location-scoped row. Realtime emits only currency changes, never invoice counter updates.
-- Existing sales keep their numeric values. A null snapshot denotes the configured currency at rollout.
set local lock_timeout='3s';
create table public.location_currencies(
  location_id uuid primary key references public.locations(id) on delete cascade,
  currency_code text not null check(currency_code ~ '^[A-Z]{3}$'),
  initial_code text not null check(initial_code ~ '^[A-Z]{3}$'),
  revision integer not null default 1 check(revision>0)
);
alter table public.location_currencies enable row level security;
revoke all on public.location_currencies from public,anon,authenticated;
grant select on public.location_currencies to authenticated;
create policy currency_visible_in_assigned_locations on public.location_currencies for select to authenticated
using (exists(select 1 from public.locations l where l.id=location_id and l.active));

create function private.seed_location_currency() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.location_currencies(location_id,currency_code,initial_code)
  select new.id,coalesce(s.currency_code,r.currency_code),coalesce(s.currency_code,r.currency_code)
  from public.restaurants r left join public.restaurant_settings s on s.restaurant_id=r.id
  where r.id=new.restaurant_id;
  return new;
end $$;
revoke all on function private.seed_location_currency() from public,anon,authenticated;
create trigger seed_location_currency after insert on public.locations
for each row execute function private.seed_location_currency();

insert into public.location_currencies(location_id,currency_code,initial_code)
select l.id,coalesce(s.currency_code,r.currency_code),coalesce(s.currency_code,r.currency_code)
from public.locations l join public.restaurants r on r.id=l.restaurant_id
left join public.restaurant_settings s on s.restaurant_id=r.id;
alter publication supabase_realtime add table public.location_currencies;

-- Reconcile the legacy company default once, using the existing operational preference.
-- Future location overrides never write the company default or another branch.
update public.restaurants r set currency_code=s.currency_code
from public.restaurant_settings s where s.restaurant_id=r.id and r.currency_code::text is distinct from s.currency_code;

-- No backfill on transactional tables and no rewriting of issued documents.
alter table public.orders add column currency_code text;
alter table public.operational_shifts add column currency_code text;
create function private.capture_branch_currency() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  select c.currency_code into strict new.currency_code
  from public.location_currencies c join public.locations l on l.id=c.location_id
  where c.location_id=new.location_id and l.restaurant_id=new.restaurant_id for share of c;
  return new;
end $$;
revoke all on function private.capture_branch_currency() from public,anon,authenticated;
create trigger capture_order_currency before insert on public.orders
for each row execute function private.capture_branch_currency();
create trigger capture_shift_currency before update of status on public.operational_shifts
for each row when (new.status='closed' and old.status is distinct from new.status)
execute function private.capture_branch_currency();

create function private.set_location_currency(p_location_id uuid,p_currency_code text,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  code text:=upper(btrim(p_currency_code));
  current_row public.location_currencies%rowtype;
begin
  if code is null or code not in ('EUR','COP','USD','GBP','CAD','MXN','BRL','ARS','CLP','PEN') then
    raise exception 'La moneda seleccionada no es válida.';
  end if;
  if not exists(
    select 1 from public.locations l join public.restaurants r on r.id=l.restaurant_id
    join public.memberships m on m.restaurant_id=r.id and m.user_id=(select auth.uid()) and m.status='active'
    where l.id=p_location_id and l.active and r.status='active'
      and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=l.id))
      and (r.owner_user_id=m.user_id or exists(select 1 from public.role_permissions rp where rp.role_id=m.role_id and rp.permission_code='settings.manage'))
  ) then raise exception 'No tienes permiso para cambiar la moneda de esta sucursal.' using errcode='42501';end if;

  select * into strict current_row from public.location_currencies where location_id=p_location_id for update;
  if current_row.currency_code<>code then
    if current_row.revision is distinct from p_revision then
      raise exception 'Otra persona cambió la moneda. Actualiza la sucursal antes de guardar.';
    end if;
    if exists(select 1 from public.orders where location_id=p_location_id
       and (status in ('draft','open','awaiting_payment') or refund_due>0))
       or exists(select 1 from public.qr_guest_requests where location_id=p_location_id and status='pending')
       or exists(select 1 from public.table_order_sessions where location_id=p_location_id and last_seen_at>now()-interval '5 minutes') then
      raise exception 'Hay pedidos, devoluciones o solicitudes pendientes. Termínalos antes de cambiar la moneda.';
    end if;
    if exists(select 1 from public.operational_shifts sh where sh.location_id=p_location_id and sh.status='open'
      and (exists(select 1 from public.payments p where p.location_id=sh.location_id and p.paid_at>=sh.opened_at)
        or exists(select 1 from public.order_refunds f where f.location_id=sh.location_id and f.processed_at>=sh.opened_at))) then
      raise exception 'Cierra el turno con movimientos antes de cambiar la moneda.';
    end if;
    update public.location_currencies set currency_code=code,revision=revision+1 where location_id=p_location_id
    returning * into current_row;
  end if;
  return jsonb_build_object('location_id',p_location_id,'currency_code',current_row.currency_code,'revision',current_row.revision);
end $$;
create function public.set_location_currency(p_location_id uuid,p_currency_code text,p_revision integer)
returns jsonb language sql security invoker set search_path=''
return private.set_location_currency(p_location_id,p_currency_code,p_revision);
revoke all on function private.set_location_currency(uuid,text,integer),public.set_location_currency(uuid,text,integer) from public,anon,authenticated;
grant execute on function private.set_location_currency(uuid,text,integer),public.set_location_currency(uuid,text,integer) to authenticated;


CREATE OR REPLACE FUNCTION private.qr_visit(p_location_id uuid, p_qr_token uuid DEFAULT NULL::uuid, p_attention_token uuid DEFAULT NULL::uuid, p_version text DEFAULT NULL::text, p_stock text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare info jsonb; desk jsonb; features jsonb; access jsonb; published boolean; version text; stock text;
 rid uuid; hidden jsonb; until_at timestamptz; attention_end timestamptz;
begin
 select l.restaurant_id,coalesce(m.enabled,false),
   concat_ws('/',m.updated_at,r.updated_at,l.updated_at,s.updated_at,lc.revision),
   coalesce(e.version,0)::text,
   jsonb_build_object('restaurant',jsonb_build_object('name',r.name,'logoUrl',r.logo_url,
     'currency',lc.currency_code,'timezone',r.timezone,
     'color',coalesce(s.extra#>>'{branding,primaryColor}',s.extra->>'primaryColor')),
     'location',jsonb_build_object('name',l.name),'authMode',m.auth_mode,
     'customerOrderingEnabled',coalesce(m.enabled and m.customer_ordering_enabled,false))
 into rid,published,version,stock,info
 from public.locations l join public.restaurants r on r.id=l.restaurant_id and r.status='active'
 join public.location_currencies lc on lc.location_id=l.id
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
end $function$;

CREATE OR REPLACE FUNCTION private.qr_catalog(p_location_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
select jsonb_build_object(
 'restaurant',jsonb_build_object('name',r.name,'logoUrl',r.logo_url,'currency',lc.currency_code),
 'location',jsonb_build_object('name',l.name),
 'authMode',q.auth_mode,
 'customerOrderingEnabled',q.customer_ordering_enabled,
 'allergenCatalog',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'nameEs',a.name_es,'nameEn',a.name_en,'icon',a.icon,
    'subtypes',coalesce((select jsonb_agg(jsonb_build_object('id',st.id,'nameEs',st.name_es,'nameEn',st.name_en) order by st.display_order)
                        from public.allergen_subtypes st where st.allergen_id=a.id and st.active),'[]'::jsonb))
    order by a.display_order)
   from public.allergen_groups a where a.active
 ),'[]'::jsonb),
 'categories',coalesce((
   select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'description',c.description) order by c.display_order,c.name)
   from public.menu_categories c where c.restaurant_id=r.id and c.active
 ),'[]'::jsonb),
 'products',coalesce((
   select jsonb_agg(jsonb_build_object('id',p.id,'categoryId',p.category_id,'name',p.name,
     'description',p.description,'imageUrl',p.image_url,'available',public.qr_product_in_stock(p.id,l.id),'price',coalesce(pl.price_override,p.base_price),
     'allergens',coalesce((
       select jsonb_agg(jsonb_build_object('allergenId',pa.allergen_id,'nameEs',ag.name_es,'icon',ag.icon,
           'level',pa.exposure_level,
           'subtypes',coalesce((select jsonb_agg(jsonb_build_object('id',ast.id,'nameEs',ast.name_es,
                'level',pas.exposure_level))
             from public.product_allergen_subtypes pas join public.allergen_subtypes ast on ast.id=pas.subtype_id
             where pas.product_id=p.id and ast.allergen_id=pa.allergen_id),'[]'::jsonb))
         order by ag.display_order)
       from public.product_allergens pa join public.allergen_groups ag on ag.id=pa.allergen_id and ag.active
       where pa.product_id=p.id
     ),'[]'::jsonb))
     order by p.name)
   from public.products p
   join public.product_locations pl on pl.product_id=p.id and pl.restaurant_id=r.id and pl.location_id=l.id and pl.active
   where p.restaurant_id=r.id and p.active
     and (p.category_id is null or exists(select 1 from public.menu_categories c where c.id=p.category_id and c.restaurant_id=r.id and c.active))

 ),'[]'::jsonb)
) from public.qr_menu_settings q
join public.locations l on l.id=q.location_id and l.restaurant_id=q.restaurant_id and l.active
join public.restaurants r on r.id=q.restaurant_id and r.status='active'
join public.location_currencies lc on lc.location_id=l.id

where q.location_id=p_location_id and q.enabled limit 1
$function$;

CREATE OR REPLACE FUNCTION public.get_public_qr_menu(p_location_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select jsonb_build_object(
 'restaurant',jsonb_build_object('name',r.name,'logoUrl',r.logo_url,'currency',lc.currency_code),
 'location',jsonb_build_object('name',l.name),
 'authMode',q.auth_mode,
 'customerOrderingEnabled',q.customer_ordering_enabled,
 'allergenCatalog',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'nameEs',a.name_es,'nameEn',a.name_en,'icon',a.icon,
    'subtypes',coalesce((select jsonb_agg(jsonb_build_object('id',st.id,'nameEs',st.name_es,'nameEn',st.name_en) order by st.display_order)
                        from public.allergen_subtypes st where st.allergen_id=a.id and st.active),'[]'::jsonb))
    order by a.display_order)
   from public.allergen_groups a where a.active
 ),'[]'::jsonb),
 'categories',coalesce((
   select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'description',c.description) order by c.display_order,c.name)
   from public.menu_categories c where c.restaurant_id=r.id and c.active
 ),'[]'::jsonb),
 'products',coalesce((
   select jsonb_agg(jsonb_build_object('id',p.id,'categoryId',p.category_id,'name',p.name,
     'description',p.description,'imageUrl',p.image_url,'price',coalesce(pl.price_override,p.base_price),
     'allergens',coalesce((
       select jsonb_agg(jsonb_build_object('allergenId',pa.allergen_id,'nameEs',ag.name_es,'icon',ag.icon,
           'level',pa.exposure_level,
           'subtypes',coalesce((select jsonb_agg(jsonb_build_object('id',ast.id,'nameEs',ast.name_es,
                'level',pas.exposure_level))
             from public.product_allergen_subtypes pas join public.allergen_subtypes ast on ast.id=pas.subtype_id
             where pas.product_id=p.id and ast.allergen_id=pa.allergen_id),'[]'::jsonb))
         order by ag.display_order)
       from public.product_allergens pa join public.allergen_groups ag on ag.id=pa.allergen_id and ag.active
       where pa.product_id=p.id
     ),'[]'::jsonb))
     order by p.name)
   from public.products p
   join public.product_locations pl on pl.product_id=p.id and pl.restaurant_id=r.id and pl.location_id=l.id and pl.active
   where p.restaurant_id=r.id and p.active
     and (p.category_id is null or exists(select 1 from public.menu_categories c where c.id=p.category_id and c.restaurant_id=r.id and c.active))
     and public.qr_product_in_stock(p.id,l.id)
 ),'[]'::jsonb)
) from public.qr_menu_settings q
join public.locations l on l.id=q.location_id and l.restaurant_id=q.restaurant_id and l.active
join public.restaurants r on r.id=q.restaurant_id and r.status='active'
join public.location_currencies lc on lc.location_id=l.id

where q.location_id=p_location_id and q.enabled limit 1
$function$;

CREATE OR REPLACE FUNCTION private.place_qr_request(p_location_id uuid, p_qr_token uuid, p_attention_token uuid, p_view_token uuid, p_items jsonb, p_client_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_code text; v_revision integer; v public.qr_guest_view_tokens%rowtype; v_session public.qr_guest_sessions%rowtype; v_restaurant uuid;
 v_line jsonb;v_prod public.products%rowtype;v_qty int;v_price numeric;v_total numeric:=0;
 v_items jsonb:='[]'::jsonb;v_request uuid;v_declared jsonb;v_allergy jsonb;v_allergen uuid;
begin
 if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 25
   or octet_length(p_items::text)>65536 then raise exception 'Revisa las cantidades y selecciona entre 1 y 25 productos diferentes.';end if;
 v:=private.qr_prepare_visit(p_location_id,p_qr_token,p_attention_token,p_view_token,p_client_request_id is not null);
 select * into strict v_session from public.qr_guest_sessions where id=v.session_id;
 v_restaurant:=v_session.restaurant_id;
 if p_client_request_id is not null then
   select id into v_request from public.qr_guest_requests
    where view_token_id=v.id and client_request_id=p_client_request_id and session_id=v.session_id;
   if found then return jsonb_build_object('ok',true,'requestId',v_request,'expiresAt',v.expires_at,'replayed',true);end if;
 end if;
 if (select count(*) from public.qr_guest_requests where session_id=v.session_id
    and created_at>now()-interval '1 minute')>=6 then raise exception 'Demasiadas solicitudes. Intenta de nuevo en un minuto.';end if;
 select currency_code,revision into strict v_code,v_revision from public.location_currencies where location_id=p_location_id for share;
 for v_line in select value from jsonb_array_elements(p_items) loop
  if v_revision>1 and not (v_line ? 'currencyCode') then
    raise exception 'Actualiza la página para ver la moneda de esta sucursal antes de enviar.';
  end if;
  if v_line ? 'currencyCode' and v_line->>'currencyCode' is distinct from v_code then
    raise exception 'Cambió la moneda de la sucursal. Revisa los precios y confirma de nuevo.';
  end if;
  if jsonb_typeof(v_line)<>'object' or v_line->>'quantity' is null or not (v_line ? 'productId') or not(v_line ? 'quantity') or (v_line->>'quantity') !~ '^[0-9]{1,2}$'
  then raise exception 'Producto o cantidad inválida';end if;
  v_qty:=(v_line->>'quantity')::int;
  if v_qty<1 or v_qty>20 then raise exception 'Cantidad fuera de rango';end if;
  select * into v_prod from public.products p where (p.category_id is null or exists(select 1 from public.menu_categories c where c.id=p.category_id and c.restaurant_id=v_restaurant and c.active))
  and p.id=(v_line->>'productId')::uuid
   and p.restaurant_id=v_restaurant and p.active;
  if not found or not public.qr_product_in_stock(v_prod.id,p_location_id)
  then raise exception 'Producto sin existencias. Actualiza el menú';end if;
  select coalesce(pl.price_override,v_prod.base_price) into v_price from public.product_locations pl
   where pl.product_id=v_prod.id and pl.restaurant_id=v_restaurant and pl.location_id=p_location_id and pl.active;
  if v_line ? 'unitPrice' and (v_line->>'unitPrice')::numeric is distinct from v_price then
   raise exception 'Cambió el precio. Actualiza la carta y revisa el total antes de enviar.';end if;
  if v_price is null then raise exception 'Producto no disponible';end if;
  v_declared:=coalesce(v_line->'declaredAllergies','[]'::jsonb);
  if jsonb_typeof(v_declared)<>'array' or jsonb_array_length(v_declared)>20 then
    raise exception 'Alérgenos inválidos';end if;
  for v_allergy in select value from jsonb_array_elements(v_declared) loop
    if jsonb_typeof(v_allergy)<>'object' then raise exception 'Alérgeno inválido';end if;
    if v_allergy->>'allergenId' is null or (v_allergy->>'allergenId') !~* '^[0-9a-f-]{36}$' then raise exception 'Alérgeno inválido';end if;
    v_allergen:=(v_allergy->>'allergenId')::uuid;
    if not exists(select 1 from public.allergen_groups a where a.id=v_allergen and a.active)
      then raise exception 'Alérgeno no reconocido';end if;
    if v_allergy ? 'subtypeIds' and (jsonb_typeof(v_allergy->'subtypeIds')<>'array' or exists(
      select 1 from jsonb_array_elements_text(v_allergy->'subtypeIds') sub(id)
      where not exists(select 1 from public.allergen_subtypes t where t.id=sub.id::uuid and t.allergen_id=v_allergen and t.active)
    )) then raise exception 'Subtipo de alérgeno inválido';end if;
    if exists(select 1 from public.product_allergens a where a.product_id=v_prod.id and a.allergen_id=v_allergen)
      then raise exception 'Producto incompatible con las alergias declaradas';end if;
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object(
   'allergenId',g.id,'nameEs',g.name_es,
   'subtypeIds',coalesce(a.value->'subtypeIds','[]'::jsonb)
  )),'[]'::jsonb) into v_declared
  from jsonb_array_elements(v_declared) a(value)
  join public.allergen_groups g on g.id=(a.value->>'allergenId')::uuid;
  v_total:=v_total+v_qty*v_price;
  v_items:=v_items||jsonb_build_array(jsonb_build_object(
   'productId',v_prod.id,'name',v_prod.name,'quantity',v_qty,'unitPrice',v_price,
   'declaredAllergies',v_declared));
 end loop;

 if p_client_request_id is null then
   select id into v_request from public.qr_guest_requests where view_token_id=v.id and items=v_items
    and created_at>now()-interval '10 seconds' limit 1;
   if found then return jsonb_build_object('ok',true,'requestId',v_request,'replayed',true);end if;
 end if;
 insert into public.qr_guest_requests(session_id,table_id,location_id,restaurant_id,items,total,
   view_token_id,customer_user_id,client_request_id)
 values(v.session_id,v_session.table_id,p_location_id,v_restaurant,v_items,v_total,v.id,v.customer_user_id,p_client_request_id)
 returning id into v_request;
 return jsonb_build_object('ok',true,'requestId',v_request,'status','pending','total',v_total,'expiresAt',v.expires_at);
end $function$;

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
    'authorized',true,'requests',v_status,
    'currencyCode',(select coalesce(o.currency_code,case when o.id is not null then c.initial_code else c.currency_code end)
      from public.location_currencies c left join public.orders o on o.id=v_session.order_id
        and o.location_id=c.location_id and o.restaurant_id=v_session.restaurant_id where c.location_id=p_location_id),'channel',v_view_id,'expiresAt',v_expiry,
    'canOrder',v_can_order,'orderClosed',v_closed,
    'updatedAt',now()
 );
end $function$;

CREATE OR REPLACE FUNCTION private.load_company_branches(p_restaurant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result jsonb;
  v_can_manage boolean;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if not private.user_has_restaurant_permission(p_restaurant_id,'branches.view') then
    raise exception 'Not allowed to view branches';
  end if;

  v_can_manage := private.user_has_restaurant_permission(p_restaurant_id,'branches.manage');

  select jsonb_build_object(
    'company', jsonb_build_object(
      'id',r.id,
      'name',r.name,
      'legalName',r.legal_name,
      'taxId',r.tax_id,
      'email',r.email,
      'phone',r.phone,
      'currencyCode',coalesce((select s.currency_code from public.restaurant_settings s where s.restaurant_id=r.id),trim(r.currency_code::text)),
      'timezone',r.timezone,
      'status',r.status,
      'joinCode',case when v_can_manage then r.join_code else null end,
      'subscriptionStartedAt',r.subscription_started_at,
      'allowedBranchCount',r.allowed_branch_count,
      'activeBranchCount',(
        select count(*) from public.locations active_l
        where active_l.restaurant_id=r.id and active_l.active=true
      ),
      'branchCapacityRequest',case when v_can_manage then (
        select jsonb_build_object(
          'id',q.id,
          'status',q.status,
          'additionalBranches',q.requested_additional_count,
          'requestedAt',q.created_at,
          'activationCodeSentAt',q.activation_code_sent_at
        )
        from private.branch_capacity_requests q
        where q.restaurant_id=r.id
          and q.status in ('pending','paid','code_sent')
        order by q.created_at desc
        limit 1
      ) else null end
    ),
    'branches',coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id',l.id,'currencyCode',lc.currency_code,
          'name',l.name,
          'code',l.code,
          'addressLine1',l.address_line1,
          'addressLine2',l.address_line2,
          'city',l.city,
          'country',l.country,
          'phone',l.phone,
          'active',l.active,
          'createdAt',l.created_at,
          'updatedAt',l.updated_at,
          'invoicePrefix',l.invoice_prefix,
          'nextInvoiceNumber',l.next_invoice_number,
          'nextInvoice',('FAC-' || l.invoice_prefix || '-' || lpad(l.next_invoice_number::text,6,'0')),
          'invoicePrefixLocked',exists(select 1 from public.sales_invoices si where si.location_id=l.id),
          'assignedUsers',(
            select count(distinct m.user_id)
            from public.memberships m
            where m.restaurant_id=l.restaurant_id
              and m.status='active'
              and (
                m.all_locations
                or exists (
                  select 1 from public.membership_locations ml
                  where ml.membership_id=m.id and ml.location_id=l.id
                )
              )
          ),
          'openOrders',(
            select count(*) from public.orders o
            where o.location_id=l.id
              and o.status not in ('closed','cancelled','merged')
          )
        )
        order by l.active desc,l.created_at,l.name
      )
      from public.locations l join public.location_currencies lc on lc.location_id=l.id
      where l.restaurant_id=r.id
    ),'[]'::jsonb)
  )
  into v_result
  from public.restaurants r
  where r.id=p_restaurant_id and r.status='active';

  if v_result is null then raise exception 'Company not found'; end if;
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.list_platform_companies()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := (select auth.uid());
  v_result jsonb;
begin
  if not private.is_platform_admin(v_user) then raise exception 'Platform administrator access required'; end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id',r.id,
      'name',r.name,
      'legalName',r.legal_name,
      'taxId',r.tax_id,
      'email',r.email,
      'phone',r.phone,
      'currencyCode',coalesce((select string_agg(distinct lc.currency_code,' / ' order by lc.currency_code)
        from public.locations l join public.location_currencies lc on lc.location_id=l.id where l.restaurant_id=r.id and l.active),
        (select currency_code from public.restaurant_settings where restaurant_id=r.id),trim(r.currency_code::text)),
      'timezone',r.timezone,
      'status',r.status,
      'joinCode',r.join_code,
      'ownerUserId',r.owner_user_id,
      'ownerName',coalesce(p.full_name,p.username,p.email::text),
      'ownerEmail',p.email,
      'branchCount',(select count(*) from public.locations l where l.restaurant_id=r.id),
      'activeBranchCount',(select count(*) from public.locations l where l.restaurant_id=r.id and l.active=true),
      'allowedBranchCount',r.allowed_branch_count,
      'subscriptionStartedAt',r.subscription_started_at,
      'activeUserCount',(select count(*) from public.memberships m where m.restaurant_id=r.id and m.status='active'),
      'createdAt',r.created_at
    )
    order by r.created_at desc
  ),'[]'::jsonb)
  into v_result
  from public.restaurants r
  left join public.profiles p on p.id=r.owner_user_id;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.load_operational_orders_by_ids(p_restaurant_id uuid, p_location_id uuid, p_order_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payload jsonb;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if not private.can_read_operational_location(p_location_id) then
    raise exception 'Not allowed to view operational data';
  end if;
  if not exists (
    select 1 from public.locations l
    where l.id=p_location_id and l.restaurant_id=p_restaurant_id and l.active=true
  ) then raise exception 'Invalid restaurant/location'; end if;

  select jsonb_build_object(
    'orders',
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id',o.id,'order_number',o.order_number,'restaurant_id',o.restaurant_id,
        'location_id',o.location_id,'customer_id',o.customer_id,
        'service_mode',o.service_mode,'payment_timing',o.payment_timing,
        'customer_name',o.customer_name,'pager_number',o.pager_number,
        'currency_code',coalesce(o.currency_code,lc.initial_code),'status',o.status,'payment_status',o.payment_status,
        'subtotal',o.subtotal,'tax_total',o.tax_total,'total',o.total,
        'paid_total',o.paid_total,'refund_due',o.refund_due,'notes',o.notes,
        'delivery_details',o.delivery_details,'delivery_status',o.delivery_status,
        'invoice_issued_at',o.invoice_issued_at,'invoice_number',o.invoice_number,
        'invoice_voided_at',o.invoice_voided_at,
        'fiscal_correction_required',o.fiscal_correction_required,
        'account_void_reason',o.account_void_reason,
        'account_voided_at',o.account_voided_at,
        'account_void_audit_id',o.account_void_audit_id,
        'account_void_scope',o.account_void_scope,
        'opened_at',o.opened_at,'closed_at',o.closed_at,
        'table_ids',coalesce((
          select jsonb_agg(otl.table_id order by otl.is_primary desc,otl.linked_at)
          from public.order_table_links otl
          where otl.order_id=o.id
            and (
              otl.unlinked_at is null
              or (
                not exists (
                  select 1
                  from public.order_table_links active_link
                  where active_link.order_id=o.id
                    and active_link.unlinked_at is null
                )
                and otl.unlinked_at=(
                  select max(last_link.unlinked_at)
                  from public.order_table_links last_link
                  where last_link.order_id=o.id
                )
              )
            )
        ),'[]'::jsonb),
        'rounds',coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',r.id,'round_number',r.round_number,'status',r.status,
            'notes',r.notes,'created_at',r.created_at,'sent_at',r.sent_at,
            'items',coalesce((
              select jsonb_agg(jsonb_build_object(
                'id',oi.id,'product_id',oi.product_id,'station_id',oi.station_id,
                'station_type',coalesce(ks.station_type,'other'),
                'product_name',oi.product_name,'sku',oi.sku,'quantity',oi.quantity,'served_quantity',oi.served_quantity,
                'unit_price',oi.unit_price,'tax_rate',oi.tax_rate,'line_total',oi.line_total,
                'note',oi.note,'status',oi.status,'cancel_reason',oi.cancel_reason,
                'cancelled_at',oi.cancelled_at,'created_at',oi.created_at
              ) order by oi.created_at,oi.id)
              from public.order_items oi
              left join public.kitchen_stations ks on ks.id=oi.station_id
              where oi.round_id=r.id
            ),'[]'::jsonb)
          ) order by r.round_number)
          from public.order_rounds r where r.order_id=o.id
        ),'[]'::jsonb),
        'payments',coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',p.id,'payment_number',p.payment_number,'method',p.method,
            'amount',p.amount,'status',p.status,'reference',p.reference,'paid_at',p.paid_at,
            'item_allocations',coalesce((
              select jsonb_agg(jsonb_build_object(
                'line_id',pa.order_item_id,
                'quantity',coalesce(pa.quantity,case when oi.unit_price>0 then pa.amount/oi.unit_price else null end),
                'unit_price',coalesce(pa.unit_price,oi.unit_price),
                'name',coalesce(pa.item_name,oi.product_name),
                'amount',pa.amount,
                'source_order_id',oi.order_id,
                'source_order_number',(select source_order.order_number from public.orders source_order where source_order.id=oi.order_id)
              ))
              from public.payment_allocations pa
              join public.order_items oi on oi.id=pa.order_item_id
              where pa.payment_id=p.id
            ),'[]'::jsonb)
          ) order by p.paid_at,p.id)
          from public.payments p
          where p.order_id=o.id and p.status in ('completed','refunded')
        ),'[]'::jsonb)
      ) order by o.opened_at,o.order_number),'[]'::jsonb)
  )
  into v_payload
  from public.orders o join public.location_currencies lc on lc.location_id=o.location_id
  where o.restaurant_id=p_restaurant_id and o.location_id=p_location_id and o.id = any(coalesce(p_order_ids,array[]::uuid[]));

  return coalesce(v_payload,jsonb_build_object('orders','[]'::jsonb));
end;
$function$;

CREATE OR REPLACE FUNCTION private.shift_payload(p_shift_id uuid, p_as_of timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_shift public.operational_shifts%rowtype;
  v_end timestamptz;
  v_sales numeric := 0;
  v_payment_count integer := 0;
  v_cash numeric := 0;
  v_card numeric := 0;
  v_transfer numeric := 0;
  v_other numeric := 0;
  v_refunds numeric := 0;
  v_refund_count integer := 0;
  v_cash_refunds numeric := 0;
  v_card_refunds numeric := 0;
  v_transfer_refunds numeric := 0;
  v_other_refunds numeric := 0;
  v_invoice_count integer := 0;
  v_completed_orders integer := 0;
  v_opened_by_name text;
  v_closed_by_name text;
  v_blockers jsonb;
begin
  select * into v_shift from public.operational_shifts where id=p_shift_id;
  if not found then raise exception 'Shift not found'; end if;

  v_end := case when v_shift.status='closed' then v_shift.closed_at else p_as_of end;

  if v_shift.status='closed' then
    v_sales:=v_shift.sales_total;
    v_payment_count:=v_shift.payment_count;
    v_cash:=v_shift.cash_total;
    v_card:=v_shift.card_total;
    v_transfer:=v_shift.transfer_total;
    v_other:=v_shift.other_total;
    v_refunds:=v_shift.refund_total;
    v_refund_count:=v_shift.refund_count;
    v_cash_refunds:=v_shift.cash_refund_total;
    v_card_refunds:=v_shift.card_refund_total;
    v_transfer_refunds:=v_shift.transfer_refund_total;
    v_other_refunds:=v_shift.other_refund_total;
    v_invoice_count:=v_shift.invoice_count;
    v_completed_orders:=v_shift.completed_order_count;
    v_blockers:=jsonb_build_object(
      'can_close',true,'pending_kitchen_bar_items',0,'unpaid_orders',0,'active_orders',0,
      'occupied_tables',0,'table_order_sessions',0,'quick_orders',0,'delivery_orders',0,'refund_due_orders',0
    );
  else
    select
      coalesce(sum(p.amount),0),
      count(*)::integer,
      coalesce(sum(p.amount) filter(where p.method='cash'),0),
      coalesce(sum(p.amount) filter(where p.method='card'),0),
      coalesce(sum(p.amount) filter(where p.method in ('transfer','bank','nequi')),0),
      coalesce(sum(p.amount) filter(where p.method not in ('cash','card','transfer','bank','nequi') or p.method is null),0)
    into v_sales,v_payment_count,v_cash,v_card,v_transfer,v_other
    from public.payments p
    where p.restaurant_id=v_shift.restaurant_id
      and p.location_id=v_shift.location_id
      and p.status='completed'
      and p.paid_at>=v_shift.opened_at
      and p.paid_at<v_end;

    select
      coalesce(sum(r.amount),0),
      count(*)::integer,
      coalesce(sum(r.amount) filter(where r.method='cash'),0),
      coalesce(sum(r.amount) filter(where r.method='card'),0),
      coalesce(sum(r.amount) filter(where r.method in ('transfer','nequi')),0),
      coalesce(sum(r.amount) filter(where r.method not in ('cash','card','transfer','nequi') or r.method is null),0)
    into v_refunds,v_refund_count,v_cash_refunds,v_card_refunds,v_transfer_refunds,v_other_refunds
    from public.order_refunds r
    where r.restaurant_id=v_shift.restaurant_id
      and r.location_id=v_shift.location_id
      and r.status='completed'
      and r.processed_at>=v_shift.opened_at
      and r.processed_at<v_end;

    select count(*)::integer into v_invoice_count
    from public.sales_invoices si
    where si.restaurant_id=v_shift.restaurant_id
      and si.location_id=v_shift.location_id
      and si.issued_at>=v_shift.opened_at
      and si.issued_at<v_end;

    select count(*)::integer into v_completed_orders
    from public.orders o
    where o.restaurant_id=v_shift.restaurant_id
      and o.location_id=v_shift.location_id
      and o.status='closed'
      and o.closed_at>=v_shift.opened_at
      and o.closed_at<v_end;

    v_blockers:=private.shift_blockers(v_shift.location_id);
  end if;

  select coalesce(nullif(btrim(p.full_name),''),nullif(btrim(p.username::text),''),split_part(p.email::text,'@',1))
  into v_opened_by_name from public.profiles p where p.id=v_shift.opened_by;

  select coalesce(nullif(btrim(p.full_name),''),nullif(btrim(p.username::text),''),split_part(p.email::text,'@',1))
  into v_closed_by_name from public.profiles p where p.id=v_shift.closed_by;

  return jsonb_build_object(
    'currency_code',coalesce(v_shift.currency_code,(select case when v_shift.status='closed' then lc.initial_code else lc.currency_code end
      from public.location_currencies lc where lc.location_id=v_shift.location_id)),
    'id',v_shift.id,'shift_number',v_shift.shift_number,'status',v_shift.status,
    'opened_at',v_shift.opened_at,'opened_by_name',coalesce(v_opened_by_name,'Inicio automático'),
    'closed_at',v_shift.closed_at,'closed_by_name',v_closed_by_name,'close_note',v_shift.close_note,
    'sales_total',v_sales,'refund_total',v_refunds,'net_sales_total',v_sales-v_refunds,
    'payment_count',v_payment_count,'refund_count',v_refund_count,
    'cash_total',v_cash,'cash_refund_total',v_cash_refunds,
    'card_total',v_card,'card_refund_total',v_card_refunds,
    'transfer_total',v_transfer,'transfer_refund_total',v_transfer_refunds,
    'other_total',v_other,'other_refund_total',v_other_refunds,
    'invoice_count',v_invoice_count,'completed_order_count',v_completed_orders,'blockers',v_blockers
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.load_operational_summary(p_restaurant_id uuid, p_location_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_timezone text;
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_shift_start timestamptz;
  v_shift_number bigint;
  v_sales_today numeric := 0;
  v_sales_shift numeric := 0;
  v_refunds_shift numeric := 0;
  v_net_sales_shift numeric := 0;
  v_completed_today integer := 0;
  v_table_releases jsonb := '[]'::jsonb;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if not private.can_read_operational_location(p_location_id) then
    raise exception 'Not allowed to view operational data';
  end if;

  select coalesce(nullif(btrim(r.timezone),''),'America/Bogota')
  into v_timezone
  from public.locations l
  join public.restaurants r on r.id=l.restaurant_id
  where l.id=p_location_id
    and l.restaurant_id=p_restaurant_id
    and l.active=true;

  if v_timezone is null then raise exception 'Invalid restaurant/location'; end if;

  v_day_start := date_trunc('day',now() at time zone v_timezone) at time zone v_timezone;
  v_day_end := (date_trunc('day',now() at time zone v_timezone)+interval '1 day') at time zone v_timezone;

  select s.opened_at,s.shift_number
  into v_shift_start,v_shift_number
  from public.operational_shifts s
  where s.restaurant_id=p_restaurant_id
    and s.location_id=p_location_id
    and s.status='open'
  order by s.opened_at desc
  limit 1;

  v_shift_start := coalesce(v_shift_start,v_day_start);

  select coalesce(sum(p.amount),0)
  into v_sales_today
  from public.payments p
  join public.orders o on o.id=p.order_id and o.location_id=p.location_id
  join public.location_currencies lc on lc.location_id=p.location_id
  where p.restaurant_id=p_restaurant_id
    and coalesce(o.currency_code,lc.initial_code)=lc.currency_code
    and p.location_id=p_location_id
    and p.status='completed'
    and p.paid_at>=v_day_start
    and p.paid_at<v_day_end;

  select coalesce(sum(p.amount),0)
  into v_sales_shift
  from public.payments p
  where p.restaurant_id=p_restaurant_id
    and p.location_id=p_location_id
    and p.status='completed'
    and p.paid_at>=v_shift_start
    and p.paid_at<now();

  select coalesce(sum(r.amount),0)
  into v_refunds_shift
  from public.order_refunds r
  where r.restaurant_id=p_restaurant_id
    and r.location_id=p_location_id
    and r.status='completed'
    and r.processed_at>=v_shift_start
    and r.processed_at<now();

  v_net_sales_shift := v_sales_shift-v_refunds_shift;

  select count(*)::integer
  into v_completed_today
  from public.orders o
  where o.restaurant_id=p_restaurant_id
    and o.location_id=p_location_id
    and o.status='closed'
    and o.closed_at>=v_day_start
    and o.closed_at<v_day_end;

  select coalesce(
    jsonb_agg(
      jsonb_build_object('table_id',released.table_id,'released_at',released.released_at)
      order by released.table_id
    ),
    '[]'::jsonb
  )
  into v_table_releases
  from (
    select otl.table_id,max(coalesce(otl.unlinked_at,o.closed_at)) as released_at
    from public.order_table_links otl
    join public.orders o on o.id=otl.order_id
    where o.restaurant_id=p_restaurant_id
      and o.location_id=p_location_id
      and (otl.unlinked_at is not null or o.closed_at is not null)
    group by otl.table_id
  ) released;

  return jsonb_build_object(
    'sales_today',v_sales_today,
    'sales_shift',v_sales_shift,
    'refunds_shift',v_refunds_shift,
    'net_sales_shift',v_net_sales_shift,
    'shift_number',v_shift_number,
    'shift_opened_at',v_shift_start,
    'completed_orders_today',v_completed_today,
    'table_releases',v_table_releases
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_sales_report(p_location_id uuid, p_start_date date, p_end_date date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with location_scope as (
  select l.id as location_id, l.restaurant_id,lc.initial_code,lc.currency_code, coalesce(r.timezone, 'Europe/Malta') as timezone
  from public.locations l join public.location_currencies lc on lc.location_id=l.id
  join public.restaurants r on r.id = l.restaurant_id
  where l.id = p_location_id
    and exists (
      select 1
      from public.memberships m
      where m.restaurant_id = l.restaurant_id
        and m.user_id = auth.uid()
        and m.status = 'active'
        and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=l.id))
        and (r.owner_user_id=m.user_id or exists(select 1 from public.role_permissions rp where rp.role_id=m.role_id and rp.permission_code='reports.view'))
    )
),
period_orders as materialized (
  select o.id,o.paid_total,o.refund_due,coalesce(o.currency_code,s.initial_code) as code, coalesce(o.invoice_issued_at, o.closed_at, o.updated_at) as report_at
  from public.orders o
  join location_scope s on s.location_id = o.location_id and s.restaurant_id = o.restaurant_id
  where o.payment_status = 'paid'
    and o.account_voided_at is null
    and o.invoice_voided_at is null
    and (coalesce(o.invoice_issued_at, o.closed_at, o.updated_at) at time zone s.timezone)::date
      between p_start_date and p_end_date
),
codes as (
  select distinct code from period_orders
  union select currency_code from location_scope where not exists(select 1 from period_orders)
), reports as (
 select c.code,d.report from codes c cross join lateral (
 with paid_orders as (select * from period_orders where code=c.code),
 summary as (
  select
    coalesce(sum(o.paid_total), 0)::numeric as sales,
    count(*)::int as tickets,
    coalesce(avg(o.paid_total), 0)::numeric as average_ticket,
    coalesce(sum(o.refund_due), 0)::numeric as refunds
  from paid_orders o
),
top_products as (
  select
    oi.product_id,
    oi.product_name as name,
    sum(oi.quantity)::numeric as quantity,
    sum(oi.line_total)::numeric as sales
  from public.order_items oi
  join paid_orders o on o.id = oi.order_id
  where oi.status <> 'cancelled'
  group by oi.product_id, oi.product_name
  order by sum(oi.quantity) desc, sum(oi.line_total) desc, oi.product_name
  limit 10
),
payment_methods as (
  select
    p.method,
    sum(p.amount)::numeric as amount
  from public.payments p
  join paid_orders o on o.id = p.order_id
  where p.status = 'completed'
  group by p.method
  order by sum(p.amount) desc, p.method
),
daily as (
  select
    (o.report_at at time zone s.timezone)::date as day,
    sum(o.paid_total)::numeric as sales,
    count(*)::int as tickets
  from paid_orders o
  join location_scope s on true
  group by 1
  order by 1
),
hourly as (
  select
    extract(hour from (o.report_at at time zone s.timezone))::int as hour,
    sum(o.paid_total)::numeric as sales,
    count(*)::int as tickets
  from paid_orders o
  join location_scope s on true
  group by 1
  order by 1
)
select jsonb_build_object(
  'currencyCode',c.code,'startDate', p_start_date,
  'endDate', p_end_date,
  'sales', (select sales from summary),
  'tickets', (select tickets from summary),
  'averageTicket', (select average_ticket from summary),
  'refunds', (select refunds from summary),
  'topProducts', coalesce((select jsonb_agg(to_jsonb(tp)) from top_products tp), '[]'::jsonb),
  'paymentMethods', coalesce((select jsonb_agg(to_jsonb(pm)) from payment_methods pm), '[]'::jsonb),
  'daily', coalesce((select jsonb_agg(to_jsonb(d)) from daily d), '[]'::jsonb),
  'hourly', coalesce((select jsonb_agg(to_jsonb(h)) from hourly h), '[]'::jsonb)
) as report
 ) d
)
select case when count(*)=1 then jsonb_agg(report)->0
  else jsonb_build_object('byCurrency',coalesce(jsonb_agg(report order by code),'[]'::jsonb)) end from reports;
$function$;

CREATE OR REPLACE FUNCTION private.branch_invoices(p_restaurant_id uuid,p_location_id uuid, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_voided boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result jsonb;
begin
  if (select auth.uid()) is null
     or not private.user_has_restaurant_permission(p_restaurant_id,'reports.view') then
    raise exception 'No autorizado';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id',q.id,'locationId',q.location_id,'currencyCode',q.code,
      'invoiceNumber',q.invoice_number,
      'issuedAt',q.issued_at,
      'orderNumber',q.order_number,
      'subtotal',q.subtotal,
      'taxTotal',q.tax_total,
      'total',q.total,
      'paidTotal',q.total,
      'voided',q.voided,
      'status',case when q.voided then 'voided' else 'valid' end,
      'serviceMode',q.service_mode,
      'serviceLabel',q.service_label,
      'tableIds',q.table_ids,
      'tables',q.tables,
      'customer',q.customer,
      'billingCustomer',q.billing_customer,
      'delivery',q.delivery,
      'items',q.items,
      'payments',q.payments
    )
    order by q.issued_at desc
  ),'[]'::jsonb)
  into result
  from (
    select
      si.id,si.location_id,coalesce(o.currency_code,lc.initial_code) code,
      si.invoice_number,
      si.issued_at,
      coalesce(o.preparation_order_number,o.order_number) order_number,
      si.subtotal,
      si.tax_total,
      si.total,
      si.status='voided' as voided,
      case when o.service_mode='counter' then 'quick' else o.service_mode end service_mode,
      case
        when o.service_mode='table' then 'Mesa'
        when o.service_mode='counter' then 'Servicio rápido'
        when o.service_mode='delivery' then 'Domicilio'
        else coalesce(o.service_mode,'Pedido')
      end service_label,
      coalesce((
        select jsonb_agg(to_jsonb(otl.table_id) order by otl.linked_at)
        from public.order_table_links otl where otl.order_id=o.id
      ),'[]'::jsonb) table_ids,
      coalesce((
        select jsonb_agg(
          jsonb_build_object('id',dt.id,'code',dt.code,'name',coalesce(nullif(dt.name,''),dt.code))
          order by otl.linked_at
        )
        from public.order_table_links otl
        join public.dining_tables dt on dt.id=otl.table_id
        where otl.order_id=o.id
      ),'[]'::jsonb) tables,
      case
        when o.customer_id is not null or o.customer_name is not null then
          jsonb_build_object(
            'id',o.customer_id,
            'name',coalesce(nullif(o.customer_name,''),c.full_name),
            'phone',c.phone,
            'email',c.email
          )
        else null
      end customer,
      si.billing_customer,
      o.delivery_details delivery,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'name',sii.item_name,
            'quantity',sii.quantity,
            'unitPrice',sii.unit_price,
            'taxRate',sii.tax_rate,
            'amount',sii.amount
          )
          order by sii.created_at
        )
        from public.sales_invoice_items sii
        where sii.invoice_id=si.id
      ),'[]'::jsonb) items,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id',p.id,
            'method',p.method,
            'amount',p.amount,
            'paidAt',p.paid_at,
            'reference',p.reference
          )
          order by p.paid_at
        )
        from public.sales_invoice_payments sip
        join public.payments p on p.id=sip.payment_id
        where sip.invoice_id=si.id
      ),'[]'::jsonb) payments
    from public.sales_invoices si
    join public.orders o on o.id=si.order_id and o.restaurant_id=si.restaurant_id and o.location_id=si.location_id
    join public.location_currencies lc on lc.location_id=o.location_id
    left join public.customers c on c.id=o.customer_id
    where si.restaurant_id=p_restaurant_id
      and (p_location_id is null or si.location_id=p_location_id)
      and exists(select 1 from public.memberships m where m.user_id=(select auth.uid())
        and m.restaurant_id=si.restaurant_id and m.status='active' and (m.all_locations or exists(
          select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=si.location_id)))
      and (p_from is null or si.issued_at::date>=p_from)
      and (p_to is null or si.issued_at::date<=p_to)
      and (p_voided is null or (si.status='voided')=p_voided)
  ) q;

  return result;
end;
$function$;
create or replace function public.list_paid_invoices(p_restaurant_id uuid,p_from date default null,p_to date default null,p_voided boolean default null)
returns jsonb language sql security invoker set search_path=''
return private.branch_invoices(p_restaurant_id,null,p_from,p_to,p_voided);
create function public.list_branch_invoices(p_restaurant_id uuid,p_location_id uuid,p_from date,p_to date,p_voided boolean)
returns jsonb language sql security invoker set search_path=''
return private.branch_invoices(p_restaurant_id,p_location_id,p_from,p_to,p_voided);
revoke all on function private.branch_invoices(uuid,uuid,date,date,boolean),public.list_branch_invoices(uuid,uuid,date,date,boolean) from public,anon;
grant execute on function private.branch_invoices(uuid,uuid,date,date,boolean),public.list_branch_invoices(uuid,uuid,date,date,boolean) to authenticated,service_role;

CREATE OR REPLACE FUNCTION private.find_paid_invoice_for_void(p_restaurant_id uuid, p_invoice_number text, p_user_id uuid DEFAULT auth.uid())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_invoice public.sales_invoices%rowtype;
  v_order public.orders%rowtype;
  v_table_label text;
  v_items jsonb;
  v_payments jsonb;
begin
  if p_user_id is null then raise exception 'Authentication required'; end if;

  if not exists (
    select 1
    from public.memberships m
    join public.role_permissions rp on rp.role_id=m.role_id
    where m.user_id=p_user_id
      and m.restaurant_id=p_restaurant_id
      and m.status='active'
      and rp.permission_code in ('payments.create','orders.account_void.paid')
  ) then
    raise exception 'No tienes permiso para solicitar la anulación de facturas';
  end if;

  select * into v_invoice
  from public.sales_invoices si
  where si.restaurant_id=p_restaurant_id and exists (
      select 1 from public.memberships m where m.user_id=p_user_id and m.restaurant_id=si.restaurant_id and m.status='active'
       and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=si.location_id)))
    and upper(si.invoice_number)=upper(btrim(p_invoice_number))
  limit 1;

  if not found then raise exception 'No encontramos una factura con ese número'; end if;
  if v_invoice.status='voided' or v_invoice.voided_at is not null then
    raise exception 'Esta factura ya fue anulada';
  end if;

  select * into v_order
  from public.orders
  where id=v_invoice.order_id and location_id=v_invoice.location_id and restaurant_id=p_restaurant_id;

  if not found then raise exception 'El pedido asociado ya no existe'; end if;

  select string_agg(coalesce(t.name,t.code),' + ' order by l.is_primary desc,l.linked_at)
  into v_table_label
  from public.order_table_links l
  join public.dining_tables t on t.id=l.table_id
  where l.order_id=v_order.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',coalesce(sii.order_item_id,sii.id),
    'name',sii.item_name,
    'quantity',sii.quantity,
    'unitPrice',sii.unit_price,
    'amount',sii.amount
  ) order by sii.created_at),'[]'::jsonb)
  into v_items
  from public.sales_invoice_items sii
  where sii.invoice_id=v_invoice.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,
    'method',p.method,
    'amount',p.amount,
    'paidAt',p.paid_at,
    'reference',p.reference
  ) order by p.paid_at),'[]'::jsonb)
  into v_payments
  from public.sales_invoice_payments sip
  join public.payments p on p.id=sip.payment_id
  where sip.invoice_id=v_invoice.id
    and p.status in ('completed','refunded');

  return jsonb_build_object(
    'invoiceId',v_invoice.id,'locationId',v_invoice.location_id,
    'currencyCode',coalesce(v_order.currency_code,(select initial_code from public.location_currencies where location_id=v_invoice.location_id)),
    'orderId',v_order.id,
    'orderNumber',v_order.order_number,
    'invoiceNumber',v_invoice.invoice_number,
    'issuedAt',v_invoice.issued_at,
    'tableLabel',v_table_label,
    'subtotal',v_invoice.subtotal,
    'discountTotal',0,
    'taxTotal',v_invoice.tax_total,
    'total',v_invoice.total,
    'paidTotal',v_invoice.total,
    'items',v_items,
    'payments',v_payments,
    'legacyOrderInvoice',v_invoice.legacy_order_invoice
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.get_invoice_previews_v2(p_order_ids uuid[], p_user_id uuid DEFAULT auth.uid())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
 if p_user_id is null then raise exception 'Authentication required'; end if;
 if not exists(select 1 from public.memberships m join public.orders o on o.restaurant_id=m.restaurant_id where o.id=any(p_order_ids) and m.user_id=p_user_id and m.status='active') then raise exception 'No tienes permiso para consultar estas facturas'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('orderId',q.id,'currencyCode',q.code,'orderNumber',q.order_number,'invoiceNumber',q.invoice_number,'issuedAt',q.invoice_issued_at,'restaurantName',q.restaurant_name,'locationName',q.location_name,'tableLabel',q.table_label,'customerName',q.customer_name,'serviceMode',q.service_mode,'subtotal',q.subtotal,'discountTotal',q.discount_total,'taxTotal',q.tax_total,'total',q.total,'paidTotal',q.paid_total,'items',q.items,'payments',q.payments) order by q.invoice_issued_at desc),'[]'::jsonb) into result
 from (select o.id,coalesce(o.currency_code,lc.initial_code) code,coalesce(o.preparation_order_number,o.order_number) order_number,o.invoice_number,o.invoice_issued_at,r.name restaurant_name,l.name location_name,o.customer_name,o.service_mode,o.subtotal,o.discount_total,o.tax_total,o.total,o.paid_total,
 (select string_agg(coalesce(t.name,t.code),' + ' order by otl.is_primary desc,t.name) from public.order_table_links otl join public.dining_tables t on t.id=otl.table_id where otl.order_id=o.id and otl.unlinked_at is null) table_label,
 (select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.product_name,'quantity',i.quantity,'unitPrice',i.unit_price,'taxRate',i.tax_rate,'amount',i.line_total) order by i.created_at),'[]'::jsonb) from public.order_items i where i.order_id=o.id and i.status<>'cancelled') items,
 (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'number',p.payment_number,'method',p.method,'amount',p.amount,'paidAt',p.paid_at) order by p.paid_at),'[]'::jsonb) from public.payments p where p.order_id=o.id and p.status='completed') payments
 from public.orders o join public.restaurants r on r.id=o.restaurant_id join public.locations l on l.id=o.location_id join public.location_currencies lc on lc.location_id=l.id
 where exists(select 1 from public.memberships m where m.user_id=p_user_id and m.restaurant_id=o.restaurant_id and m.status='active'
   and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=o.location_id)))
 and o.id=any(p_order_ids) and o.payment_status='paid' and o.invoice_number is not null and o.invoice_voided_at is null) q;
 return result;
end; $function$;

CREATE OR REPLACE FUNCTION private.issue_payment_invoice(p_payment_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_payment public.payments%rowtype;
  v_order public.orders%rowtype;
  v_invoice_id uuid;
  v_invoice_number text;
  v_customer jsonb;
  v_existing jsonb;
  v_itemized boolean;
  v_pending_amount numeric(14,2);
  v_subtotal numeric(14,2);
  v_tax numeric(14,2);
begin
  select * into v_payment
  from public.payments
  where id=p_payment_id
  for update;

  if not found then raise exception 'Payment not found'; end if;

  select * into v_order
  from public.orders
  where id=v_payment.order_id
  for update;

  select jsonb_build_object(
    'id',si.id,
    'currencyCode',coalesce(v_order.currency_code,(select initial_code from public.location_currencies where location_id=v_order.location_id)),
    'invoiceNumber',si.invoice_number,
    'issuedAt',si.issued_at,
    'orderId',si.order_id,
    'total',si.total
  )
  into v_existing
  from public.sales_invoice_payments sip
  join public.sales_invoices si on si.id=sip.invoice_id
  where sip.payment_id=v_payment.id;

  if v_existing is not null then
    return v_existing;
  end if;

  select oic.snapshot into v_customer
  from public.order_invoice_customers oic
  where oic.order_id=v_order.id;

  v_invoice_number := private.allocate_branch_invoice_number(
    v_order.restaurant_id,
    v_order.location_id
  );

  insert into public.sales_invoices(
    restaurant_id,location_id,order_id,invoice_number,issued_at,billing_customer,
    subtotal,tax_total,total,status,legacy_order_invoice,created_by
  )
  values(
    v_order.restaurant_id,v_order.location_id,v_order.id,v_invoice_number,now(),v_customer,
    v_payment.amount,0,v_payment.amount,'valid',false,v_payment.received_by
  )
  returning id into v_invoice_id;

  insert into public.sales_invoice_payments(invoice_id,payment_id)
  values(v_invoice_id,v_payment.id);

  select exists(
    select 1
    from public.payment_allocations pa
    where pa.payment_id=v_payment.id
  ) into v_itemized;

  if v_itemized then
    insert into public.sales_invoice_items(
      invoice_id,order_item_id,item_name,quantity,unit_price,tax_rate,amount
    )
    select
      v_invoice_id,
      pa.order_item_id,
      coalesce(pa.item_name,oi.product_name),
      coalesce(pa.quantity,case when oi.unit_price>0 then pa.amount/oi.unit_price else 1 end),
      coalesce(pa.unit_price,oi.unit_price),
      coalesce(oi.tax_rate,0),
      pa.amount
    from public.payment_allocations pa
    join public.order_items oi on oi.id=pa.order_item_id
    where pa.payment_id=v_payment.id;
  else
    with invoiced as (
      select
        sii.order_item_id,
        coalesce(sum(sii.quantity) filter (where si.status='valid'),0) qty
      from public.sales_invoice_items sii
      join public.sales_invoices si on si.id=sii.invoice_id
      where si.order_id=v_order.id
        and sii.order_item_id is not null
      group by sii.order_item_id
    ),
    pending as (
      select
        oi.id,
        oi.product_name,
        greatest(oi.quantity-coalesce(inv.qty,0),0) qty,
        oi.unit_price,
        oi.tax_rate
      from public.order_items oi
      left join invoiced inv on inv.order_item_id=oi.id
      where oi.order_id=v_order.id
        and oi.status<>'cancelled'
        and greatest(oi.quantity-coalesce(inv.qty,0),0)>0
    )
    select coalesce(sum(round((qty*unit_price)::numeric,2)),0)
    into v_pending_amount
    from pending;

    if abs(v_pending_amount-v_payment.amount)<=0.01 and v_pending_amount>0 then
      insert into public.sales_invoice_items(
        invoice_id,order_item_id,item_name,quantity,unit_price,tax_rate,amount
      )
      with invoiced as (
        select
          sii.order_item_id,
          coalesce(sum(sii.quantity) filter (where si.status='valid'),0) qty
        from public.sales_invoice_items sii
        join public.sales_invoices si on si.id=sii.invoice_id
        where si.order_id=v_order.id
          and sii.order_item_id is not null
        group by sii.order_item_id
      )
      select
        v_invoice_id,
        oi.id,
        oi.product_name,
        greatest(oi.quantity-coalesce(inv.qty,0),0),
        oi.unit_price,
        oi.tax_rate,
        round((greatest(oi.quantity-coalesce(inv.qty,0),0)*oi.unit_price)::numeric,2)
      from public.order_items oi
      left join invoiced inv on inv.order_item_id=oi.id
      where oi.order_id=v_order.id
        and oi.status<>'cancelled'
        and greatest(oi.quantity-coalesce(inv.qty,0),0)>0;

      insert into public.payment_allocations(
        payment_id,order_item_id,amount,quantity,unit_price,item_name
      )
      select
        v_payment.id,
        sii.order_item_id,
        sii.amount,
        sii.quantity,
        sii.unit_price,
        sii.item_name
      from public.sales_invoice_items sii
      where sii.invoice_id=v_invoice_id
        and sii.order_item_id is not null
        and sii.amount>0
      on conflict(payment_id,order_item_id) do update
      set amount=excluded.amount,
          quantity=excluded.quantity,
          unit_price=excluded.unit_price,
          item_name=excluded.item_name;
    else
      insert into public.sales_invoice_items(
        invoice_id,order_item_id,item_name,quantity,unit_price,tax_rate,amount
      )
      values(
        v_invoice_id,null,'Abono a cuenta',1,v_payment.amount,0,v_payment.amount
      );
    end if;
  end if;

  select
    coalesce(sum(sii.amount),0),
    coalesce(sum((sii.amount*sii.tax_rate)/100.0),0)
  into v_subtotal,v_tax
  from public.sales_invoice_items sii
  where sii.invoice_id=v_invoice_id;

  update public.sales_invoices
  set subtotal=v_subtotal,
      tax_total=round(v_tax,2),
      total=v_payment.amount
  where id=v_invoice_id;

  update public.orders
  set invoice_number=coalesce(invoice_number,v_invoice_number),
      invoice_issued_at=coalesce(invoice_issued_at,now())
  where id=v_order.id;

  return jsonb_build_object(
    'id',v_invoice_id,
    'currencyCode',coalesce(v_order.currency_code,(select initial_code from public.location_currencies where location_id=v_order.location_id)),
    'invoiceNumber',v_invoice_number,
    'issuedAt',now(),
    'orderId',v_order.id,
    'orderNumber',v_order.order_number,
    'total',v_payment.amount
  );
end;
$function$;

-- Keep the existing server-only email contracts during the rollout.
create function public.request_void_with_currency_internal(p_restaurant_id uuid,p_requested_by uuid,p_invoice_number text,p_reason text,p_comment text,p_code text)
returns jsonb language sql security invoker set search_path='' as $$
 select to_jsonb(v)||jsonb_build_object('currency_code',coalesce(o.currency_code,lc.initial_code))
 from public.create_invoice_void_authorization_internal(p_restaurant_id,p_requested_by,p_invoice_number,p_reason,p_comment,p_code) v
 join public.orders o on o.id=v.order_id and o.restaurant_id=p_restaurant_id
 join public.location_currencies lc on lc.location_id=o.location_id
$$;
create function public.void_email_with_currency_internal(p_audit_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
 select to_jsonb(v)||jsonb_build_object('currency_code',coalesce(o.currency_code,lc.initial_code))
 from public.get_account_void_email_internal(p_audit_id) v
 join public.account_void_audit a on a.id=p_audit_id and a.restaurant_id=v.restaurant_id
 join public.orders o on o.id=a.order_id and o.restaurant_id=a.restaurant_id
 join public.location_currencies lc on lc.location_id=o.location_id
$$;
revoke all on function public.request_void_with_currency_internal(uuid,uuid,text,text,text,text),public.void_email_with_currency_internal(uuid) from public,anon,authenticated;
grant execute on function public.request_void_with_currency_internal(uuid,uuid,text,text,text,text),public.void_email_with_currency_internal(uuid) to service_role;
grant select on public.location_currencies to service_role;
