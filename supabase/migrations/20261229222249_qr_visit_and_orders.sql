-- Keep the printed codes, customer credentials, receipts, cashier and preparation flows.
-- One transaction per RPC. The API role receives EXECUTE only, never raw guest tables.
set local lock_timeout = '4s';
alter table public.qr_guest_requests add column client_request_id uuid;
create unique index qr_request_once_per_visit on public.qr_guest_requests(view_token_id,client_request_id)
 where client_request_id is not null;
create index qr_requests_by_view on public.qr_guest_requests(view_token_id,created_at desc);
create index qr_requests_by_session on public.qr_guest_requests(session_id,created_at);
create index qr_requests_pending_branch on public.qr_guest_requests(location_id,created_at desc) where status='pending';
create index qr_visits_expiry on public.qr_guest_sessions(expires_at) where status='active';
create index qr_attention_expiry on public.qr_attention_sessions(expires_at) where revoked_at is null;
alter table public.qr_guest_requests enable row level security;
alter table public.qr_guest_view_tokens enable row level security;
alter table public.qr_guest_sessions enable row level security;
alter table public.qr_guest_request_items enable row level security;
revoke all on public.qr_guest_requests,public.qr_guest_view_tokens,public.qr_guest_sessions,
 public.qr_guest_request_items,public.qr_attention_sessions,public.qr_attention_codes from anon,authenticated;

-- The three profiles compose existing per-location switches without resetting individual actions.
create or replace function private.manage_qr_options(p_location_id uuid,p_profile text default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare m jsonb; a jsonb; o jsonb; login jsonb;
begin
 if p_profile is not null and p_profile not in ('basic','service','full') then raise exception 'Modalidad QR inválida'; end if;
 m:=public.manage_qr_menu(p_location_id,case when p_profile is not null then true end);
 a:=public.manage_qr_attention_settings(p_location_id,case when p_profile is not null then jsonb_build_object('enabled',p_profile<>'basic') end);
 o:=public.manage_qr_customer_ordering(p_location_id,p_profile='full');
 login:=public.manage_qr_customer_auth(p_location_id);
 return jsonb_build_object('published',m->'enabled','actions',a,'ordering',o->'enabled','login',login);
end $$;

create or replace function public.manage_qr_options(p_location_id uuid, p_profile text default null)
returns jsonb language sql security invoker set search_path = ''
return private.manage_qr_options(p_location_id, p_profile);
revoke all on function private.manage_qr_options(uuid, text), public.manage_qr_options(uuid, text) from public, anon, authenticated;
grant execute on function private.manage_qr_options(uuid, text), public.manage_qr_options(uuid, text) to authenticated;

-- The public catalog contains the published fields only. Sold-out products stay visible.
CREATE OR REPLACE FUNCTION private.qr_catalog(p_location_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY INVOKER
 SET search_path TO ''
AS $function$
select jsonb_build_object(
 'restaurant',jsonb_build_object('name',r.name,'logoUrl',r.logo_url,'currency',coalesce(s.currency_code,r.currency_code)),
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
left join public.restaurant_settings s on s.restaurant_id=r.id
where q.location_id=p_location_id and q.enabled limit 1
$function$
;
revoke all on function private.qr_catalog(uuid) from public,anon,authenticated;

-- Reuse the menu's revision and the existing branch stock counter. Catalog edits are rare.
create function private.qr_catalog_changed() returns trigger language plpgsql security definer set search_path='' as $$
declare rid uuid; lid uuid; pid uuid;
begin
 if tg_table_name in ('product_allergens','product_allergen_subtypes','product_recipes') then
   pid:=coalesce(new.product_id,old.product_id);
   select restaurant_id into rid from public.products where id=pid;
   if rid is null then return null; end if;
 elsif tg_table_name not in ('allergen_groups','allergen_subtypes') then
   rid:=coalesce(new.restaurant_id,old.restaurant_id);
   if tg_table_name in ('product_locations','product_unavailability_requests') then
     lid:=coalesce(new.location_id,old.location_id);
   end if;
 end if;
 update public.qr_menu_settings set updated_at=now() where enabled and updated_at is distinct from now()
  and (rid is null or restaurant_id=rid) and (lid is null or location_id=lid);
 return null;
end $$;
revoke all on function private.qr_catalog_changed() from public,anon,authenticated;
do $$ declare t text;
begin
 foreach t in array array['products','menu_categories','product_locations','product_allergens',
    'product_allergen_subtypes','product_recipes','allergen_groups','allergen_subtypes','product_unavailability_requests'] loop
  execute format('create trigger qr_catalog_changed after insert or update or delete on public.%I for each row execute function private.qr_catalog_changed()',t);
 end loop;
end $$;
create trigger qr_inventory_changed after update of active on public.inventory_items for each row
 when (new.active is distinct from old.active) execute function private.qr_catalog_changed();

create function private.qr_visit(p_location_id uuid,p_qr_token uuid default null,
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

create or replace function public.qr_visit(p_location_id uuid, p_qr_token uuid default null, p_attention_token uuid default null, p_version text default null, p_stock text default null)
returns jsonb language sql stable security invoker set search_path = ''
return private.qr_visit(p_location_id, p_qr_token, p_attention_token, p_version, p_stock);
revoke all on function private.qr_visit(uuid, uuid, uuid, text, text), public.qr_visit(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function private.qr_visit(uuid, uuid, uuid, text, text), public.qr_visit(uuid, uuid, uuid, text, text) to anon, authenticated;


-- A shared guest session is NOT a sale. The waiter alone can create the first order.
-- The attention credential stays separate from the per-browser, read-only receipt.
create function private.qr_prepare_visit(p_location_id uuid,p_qr_token uuid,p_attention_token uuid,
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
 select o.id into oid from public.orders o join public.order_table_links l on l.order_id=o.id
 where l.table_id=tid and l.unlinked_at is null and o.restaurant_id=rid and o.location_id=p_location_id
 and o.status in ('draft','open','awaiting_payment') and o.payment_status<>'paid'
 order by o.created_at desc limit 1 for update of o;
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
revoke all on function private.qr_prepare_visit(uuid,uuid,uuid,uuid,boolean) from public,anon,authenticated;

-- Compatibility for pages already open during rollout. No account or table link here.
create function private.open_qr_guest_order_with_attention(p_location_id uuid,p_qr_token uuid,p_attention_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare token uuid:=gen_random_uuid(); v public.qr_guest_view_tokens%rowtype;
begin
 v:=private.qr_prepare_visit(p_location_id,p_qr_token,p_attention_token,token,true);
 return jsonb_build_object('ok',true,'viewToken',token,'expiresAt',v.expires_at);
end $$;

create or replace function public.open_qr_guest_order_with_attention(p_location_id uuid, p_qr_token uuid, p_attention_token uuid)
returns jsonb language sql security invoker set search_path = ''
return private.open_qr_guest_order_with_attention(p_location_id, p_qr_token, p_attention_token);
revoke all on function private.open_qr_guest_order_with_attention(uuid, uuid, uuid), public.open_qr_guest_order_with_attention(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function private.open_qr_guest_order_with_attention(uuid, uuid, uuid), public.open_qr_guest_order_with_attention(uuid, uuid, uuid) to anon, authenticated;


create function private.place_qr_request(p_location_id uuid,p_qr_token uuid,p_attention_token uuid,
 p_view_token uuid,p_items jsonb,p_client_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v public.qr_guest_view_tokens%rowtype; v_session public.qr_guest_sessions%rowtype; v_restaurant uuid;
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
 for v_line in select value from jsonb_array_elements(p_items) loop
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
end $$;

create or replace function public.place_qr_request(p_location_id uuid, p_qr_token uuid, p_attention_token uuid, p_view_token uuid, p_items jsonb, p_client_request_id uuid)
returns jsonb language sql security invoker set search_path = ''
return private.place_qr_request(p_location_id, p_qr_token, p_attention_token, p_view_token, p_items, p_client_request_id);
revoke all on function private.place_qr_request(uuid, uuid, uuid, uuid, jsonb, uuid), public.place_qr_request(uuid, uuid, uuid, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function private.place_qr_request(uuid, uuid, uuid, uuid, jsonb, uuid), public.place_qr_request(uuid, uuid, uuid, uuid, jsonb, uuid) to anon, authenticated;

create or replace function public.submit_qr_guest_order_with_attention(p_location_id uuid,p_qr_token uuid,
 p_attention_token uuid,p_view_token uuid,p_items jsonb)
returns jsonb language sql security invoker set search_path=''
return private.place_qr_request(p_location_id,p_qr_token,p_attention_token,p_view_token,p_items,null);

-- All checks and changes for a review happen in the same transaction, including stock and station routing.

CREATE OR REPLACE FUNCTION private.manage_qr_guest_requests(p_location_id uuid, p_request_id uuid DEFAULT NULL::uuid, p_action text DEFAULT 'list'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_restaurant uuid;v_result jsonb;v_req public.qr_guest_requests%rowtype;
v_order public.orders%rowtype;v_round uuid;v_round_no int;v_item jsonb;
v_product public.products%rowtype;v_price numeric;v_station uuid;v_item_id uuid;v_position int;v_allergies jsonb;v_allergy_context jsonb;
 v_session public.qr_guest_sessions%rowtype; v_tid uuid; v_new boolean:=false;
begin
 select restaurant_id into v_restaurant from public.locations where id=p_location_id and active=true;
 if v_restaurant is null or not exists(
  select 1 from public.memberships m join public.restaurants r on r.id=m.restaurant_id
  where m.restaurant_id=v_restaurant and m.user_id=(select auth.uid()) and m.status='active'
  and (r.owner_user_id=(select auth.uid()) or exists(
    select 1 from public.role_permissions rp where rp.role_id=m.role_id and
    rp.permission_code in ('orders.create','payments.create','tables.manage')))
  and (m.all_locations=true or exists(
    select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=p_location_id))
 ) then raise exception 'No autorizado' using errcode='42501';end if;
 if p_action in ('reviewed','rejected') and p_request_id is not null then
  select table_id into v_tid from public.qr_guest_requests where id=p_request_id and location_id=p_location_id and restaurant_id=v_restaurant;
  perform 1 from public.dining_tables where id=v_tid and location_id=p_location_id for update;
  if not found then raise exception 'Solicitud no disponible'; end if;
  select o.* into v_order from public.orders o join public.order_table_links tl on tl.order_id=o.id
    where tl.table_id=v_tid and tl.unlinked_at is null and o.restaurant_id=v_restaurant and o.location_id=p_location_id
    and o.status in ('draft','open','awaiting_payment') and o.payment_status<>'paid'
    order by o.created_at desc limit 1 for update of o;
  select s.* into v_session from public.qr_guest_sessions s join public.qr_guest_requests q on q.session_id=s.id
   where q.id=p_request_id and s.table_id=v_tid and s.location_id=p_location_id and s.restaurant_id=v_restaurant for update of s;
  select * into v_req from public.qr_guest_requests
   where id=p_request_id and location_id=p_location_id and restaurant_id=v_restaurant and table_id=v_tid for update;
  if not found or v_req.status<>'pending' then raise exception 'Solicitud ya procesada o inexistente';end if;
  if p_action='reviewed' then
    if v_session.id is null or v_session.status<>'active' or v_session.expires_at<=now() or
       (v_session.order_id is not null and v_session.order_id is distinct from v_order.id) then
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
    if v_order.id is null then
      if exists(select 1 from public.table_order_sessions where table_id=v_tid) then
        raise exception 'El mesero está iniciando la cuenta. Termina esa operación y vuelve a confirmar.';end if;
      insert into public.orders(restaurant_id,location_id,service_mode,payment_timing,status,customer_name,opened_by)
       values(v_restaurant,p_location_id,'table','postpaid','draft','Pedido QR',(select auth.uid())) returning * into v_order;
      v_new:=true;
    end if;
    if v_session.order_id is null then
      update public.qr_guest_sessions set order_id=v_order.id where id=v_session.id;
    end if;
    if v_new then
      insert into public.order_table_links(order_id,table_id,is_primary,linked_by) values(v_order.id,v_tid,true,(select auth.uid()));
    end if;
    select coalesce(max(round_number),0)+1 into v_round_no
    from public.order_rounds where order_id=v_order.id;
    update public.orders set status='open' where id=v_order.id and status<>'open';
    perform private.ensure_preparation_order_number(v_order.id);
    insert into public.order_rounds(order_id,round_number,status,created_by,sent_by,sent_at)
    values(v_order.id,v_round_no,'sent',(select auth.uid()),(select auth.uid()),now()) returning id into v_round;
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
      values(v_order.id,v_round,v_product.id,v_station,v_product.name,v_product.sku,
       (v_item->>'quantity')::numeric,v_price,v_product.tax_rate,
       round(v_price*(v_item->>'quantity')::numeric,2),'sent',(select auth.uid()),v_allergy_context)
      returning id into v_item_id;
      insert into public.qr_guest_request_items(request_id,position,order_item_id)
      values(v_req.id,v_position,v_item_id);
    end loop;
    perform private.recalculate_order_financials(v_order.id);
  end if;
  update public.qr_guest_requests set status=p_action,reviewed_at=now()
   where id=v_req.id and status='pending';
 elsif p_action<>'list' then raise exception 'Acción inválida';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'tableId',q.table_id,'tableName',t.name,'zoneName',z.name,
  'items',q.items,'total',q.total,'status',q.status,'createdAt',q.created_at)
  order by q.created_at desc),'[]'::jsonb) into v_result
 from (select rq.id,rq.table_id,rq.location_id,rq.items,rq.total,rq.status,rq.created_at from public.qr_guest_requests rq
  join public.qr_guest_sessions gs on gs.id=rq.session_id and gs.location_id=rq.location_id and gs.table_id=rq.table_id
  where rq.location_id=p_location_id and rq.restaurant_id=v_restaurant and gs.status='active' and gs.expires_at>now()
   and rq.status='pending' order by rq.created_at desc limit 100) q
 join public.dining_tables t on t.id=q.table_id and t.location_id=q.location_id
 join public.dining_zones z on z.id=t.zone_id and z.location_id=q.location_id
;
 return jsonb_build_object('requests',v_result,'timezone',(select timezone from public.restaurants where id=v_restaurant));
end $function$
;

create or replace function public.manage_qr_guest_requests(p_location_id uuid, p_request_id uuid default null, p_action text default 'list')
returns jsonb language sql security invoker set search_path = ''
return private.manage_qr_guest_requests(p_location_id, p_request_id, p_action);
revoke all on function private.manage_qr_guest_requests(uuid, uuid, text), public.manage_qr_guest_requests(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.manage_qr_guest_requests(uuid, uuid, text), public.manage_qr_guest_requests(uuid, uuid, text) to authenticated;

CREATE OR REPLACE FUNCTION private.get_qr_guest_order_status(p_location_id uuid, p_qr_token uuid, p_view_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_session record;v_status jsonb;v_order_status text;v_paid text;v_view_id uuid; v_expiry timestamptz; enabled boolean; v_show boolean;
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
 if not coalesce(v_show,false) then return jsonb_build_object('authorized',true,'trackingDisabled',true,
   'orderClosed',v_session.status<>'active' or v_session.expires_at<=now(),'canOrder',coalesce(enabled,false) and v_session.status='active' and v_session.expires_at>now());end if;
 select o.status,o.payment_status into v_order_status,v_paid
 from public.orders o where o.id=v_session.order_id and o.restaurant_id=v_session.restaurant_id
 and o.location_id=p_location_id;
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
    'canOrder',coalesce(enabled,false) and v_session.status='active' and v_session.expires_at>now() and (v_session.order_id is null or v_order_status in ('draft','open','awaiting_payment')) and coalesce(v_paid,'')<>'paid',
    'orderClosed',v_session.status<>'active' or v_session.expires_at<=now() or coalesce(v_paid,'')='paid' or coalesce(v_order_status,'') in ('closed','cancelled','merged'),
    'updatedAt',now()
 );
end $function$
;

create or replace function public.get_qr_guest_order_status(p_location_id uuid, p_qr_token uuid, p_view_token uuid)
returns jsonb language sql stable security invoker set search_path = ''
return private.get_qr_guest_order_status(p_location_id, p_qr_token, p_view_token);
revoke all on function private.get_qr_guest_order_status(uuid, uuid, uuid), public.get_qr_guest_order_status(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function private.get_qr_guest_order_status(uuid, uuid, uuid), public.get_qr_guest_order_status(uuid, uuid, uuid) to anon, authenticated;


-- Invalidation only. No order data or access credentials leave Postgres via Realtime.
create function private.qr_topic_allowed(topic text) returns boolean language plpgsql stable security definer set search_path='' as $$
declare key_id uuid;
begin
 if topic is null or topic !~ '^qr:(visit|staff):[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then return false;end if;
 key_id:=split_part(topic,':',3)::uuid;
 if split_part(topic,':',2)='visit' then
   return exists(select 1 from public.qr_guest_view_tokens v
     join public.qr_guest_sessions s on s.id=v.session_id
     join public.qr_attention_settings a on a.location_id=s.location_id and a.restaurant_id=s.restaurant_id and a.enabled and a.order_status
     where v.id=key_id and v.expires_at>now() and s.status='active' and s.expires_at>now()
       and (v.customer_user_id is null or v.customer_user_id=(select auth.uid())));
 end if;
 return exists(select 1 from public.memberships m
   join public.locations l on l.restaurant_id=m.restaurant_id and l.active and l.id=key_id
   join public.restaurants r on r.id=m.restaurant_id and r.status='active'
   where m.user_id=(select auth.uid()) and m.status='active' and (m.all_locations or exists(
    select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=l.id))
    and (r.owner_user_id=m.user_id or exists(select 1 from public.role_permissions rp where rp.role_id=m.role_id
      and rp.permission_code in ('tables.view','orders.create','payments.create','tables.manage'))));
end $$;
revoke all on function private.qr_topic_allowed(text) from public;
grant execute on function private.qr_topic_allowed(text) to anon,authenticated;
create policy qr_read_own_notifications on realtime.messages for select to anon,authenticated
 using (extension='broadcast' and (select private.qr_topic_allowed((select realtime.topic()))));

create function private.qr_notify() returns trigger language plpgsql security definer set search_path='' as $$
declare vid uuid;
begin
 if tg_table_name='qr_guest_requests' then
   vid:=new.view_token_id;
   perform realtime.send(jsonb_build_object('created',tg_op='INSERT'),'changed','qr:staff:'||new.location_id::text,true);
 elsif tg_table_name='qr_attention_requests' then
   perform realtime.send(jsonb_build_object('created',tg_op='INSERT','service',true),'changed','qr:staff:'||new.location_id::text,true);
 elsif tg_table_name='order_items' then
   select q.view_token_id into vid from public.qr_guest_request_items link
    join public.qr_guest_requests q on q.id=link.request_id
    join public.qr_guest_view_tokens v on v.id=q.view_token_id and v.expires_at>now()
    where link.order_item_id=new.id;
 end if;
 if vid is not null then perform realtime.send('{}'::jsonb,'changed','qr:visit:'||vid::text,true); end if;
 return null;
exception when others then
 -- A temporary Realtime outage must never roll back a sale.
 raise warning 'QR notification deferred (%)',sqlstate;
 return null;
end $$;
revoke all on function private.qr_notify() from public,anon,authenticated;
create trigger qr_help_changed after insert or update of status on public.qr_attention_requests
 for each row execute function private.qr_notify();
create trigger qr_request_changed after insert or update of status on public.qr_guest_requests
 for each row execute function private.qr_notify();
create trigger qr_item_changed after update of status,served_quantity on public.order_items
 for each row when (new.status is distinct from old.status or new.served_quantity is distinct from old.served_quantity)
 execute function private.qr_notify();

-- Invalidate the browser authorizations independently of ticket status. Offline devices are checked again on submit.
create function private.qr_retire_visit() returns trigger language plpgsql security definer set search_path='' as $$
declare vid uuid;
begin
 update public.qr_guest_requests set status='rejected',reviewed_at=now() where session_id=new.id and status='pending';
 begin
   for vid in select v.id from public.qr_guest_view_tokens v where v.session_id=new.id and v.expires_at>now() loop
     perform realtime.send('{}'::jsonb,'changed','qr:visit:'||vid::text,true);
   end loop;
 exception when others then raise warning 'QR close notification deferred (%)',sqlstate;
 end;
 return null;
end $$;
revoke all on function private.qr_retire_visit() from public,anon,authenticated;
create trigger qr_visit_closed after update of status on public.qr_guest_sessions
 for each row when (old.status='active' and new.status='closed') execute function private.qr_retire_visit();

create function private.qr_finish_table(tid uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 update public.qr_guest_sessions set status='closed',closed_at=now() where table_id=tid and status='active';
 update public.qr_attention_sessions set revoked_at=now() where table_id=tid and revoked_at is null;
 update public.qr_attention_requests set status='cancelled',completed_at=now() where table_id=tid and status in ('pending','acknowledged');
end $$;
revoke all on function private.qr_finish_table(uuid) from public,anon,authenticated;
create or replace function public.close_qr_session_when_table_released() returns trigger
 language plpgsql security definer set search_path='' as $$
begin
 -- A staff draft lock is also consumed by linking a real order. That is not a checkout.
 if tg_table_name='table_order_sessions' and pg_trigger_depth()>1 then return old;end if;
 perform private.qr_finish_table(old.table_id);
 return old;
end $$;
revoke all on function public.close_qr_session_when_table_released(),public.close_qr_session_on_paid_order() from public,anon,authenticated;
create trigger qr_link_released after update of unlinked_at on public.order_table_links
 for each row when (old.unlinked_at is null and new.unlinked_at is not null)
 execute function public.close_qr_session_when_table_released();
create trigger qr_link_removed after delete on public.order_table_links
 for each row when (old.unlinked_at is null) execute function public.close_qr_session_when_table_released();

create function private.qr_expire_visits() returns void language plpgsql security definer set search_path='' as $$
begin
 update public.qr_guest_sessions set status='closed',closed_at=now() where status='active' and expires_at<=now();
 update public.qr_attention_sessions set revoked_at=now() where revoked_at is null and expires_at<=now();
 update public.qr_attention_requests r set status='cancelled',completed_at=now() where r.status in ('pending','acknowledged')
   and exists(select 1 from public.qr_attention_sessions a where a.id=r.session_id and a.revoked_at is not null);
 update public.qr_guest_requests q set status='rejected',reviewed_at=now() where q.status='pending'
   and exists(select 1 from public.qr_guest_sessions s where s.id=q.session_id and s.status='closed');
end $$;
revoke all on function private.qr_expire_visits() from public,anon,authenticated;
select private.qr_expire_visits();
-- Authorization checks enforce the exact deadline. This job only reconciles flags.
create extension if not exists pg_cron;
select cron.schedule('restos_qr_expire_visits','*/15 * * * *','select private.qr_expire_visits()');


CREATE OR REPLACE FUNCTION private.get_table_qr_pending_counts(p_location_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_restaurant_id uuid;v_counts jsonb;
begin
  select l.restaurant_id into v_restaurant_id
  from public.locations l where l.id=p_location_id and l.active=true;
  if v_restaurant_id is null or not exists (
    select 1 from public.memberships m
    join public.restaurants r on r.id=m.restaurant_id
    where m.restaurant_id=v_restaurant_id
      and m.user_id=(select auth.uid()) and m.status='active'
      and (r.owner_user_id=(select auth.uid()) or exists(
        select 1 from public.role_permissions rp
        where rp.role_id=m.role_id and rp.permission_code in
          ('tables.view','tables.manage','orders.create','payments.create')
      ))
      and (m.all_locations=true or exists (
        select 1 from public.membership_locations ml
        where ml.membership_id=m.id and ml.location_id=p_location_id
      ))
  ) then
    raise exception 'No autorizado' using errcode='42501';
  end if;
  select coalesce(jsonb_object_agg(x.table_id::text,x.pending_count),'{}'::jsonb) into v_counts
  from (
    select pending.table_id, count(*)::int pending_count from (
      select q.table_id from public.qr_guest_requests q
      join public.qr_guest_sessions s on s.id=q.session_id and s.table_id=q.table_id and s.location_id=q.location_id
      where q.location_id=p_location_id and q.restaurant_id=v_restaurant_id and q.status='pending'
        and s.status='active' and s.expires_at>now()
      union all
      select a.table_id from public.qr_attention_requests a
      join public.qr_attention_sessions g on g.id=a.session_id and g.location_id=a.location_id and g.table_id=a.table_id
      where a.location_id=p_location_id and a.restaurant_id=v_restaurant_id and a.status='pending'
        and g.expires_at>now() and g.revoked_at is null
    ) pending group by pending.table_id
  ) x;
  return jsonb_build_object('pendingByTable',v_counts);
end $function$
;

create or replace function public.get_table_qr_pending_counts(p_location_id uuid)
returns jsonb language sql stable security invoker set search_path = ''
return private.get_table_qr_pending_counts(p_location_id);
revoke all on function private.get_table_qr_pending_counts(uuid), public.get_table_qr_pending_counts(uuid) from public, anon, authenticated;
grant execute on function private.get_table_qr_pending_counts(uuid), public.get_table_qr_pending_counts(uuid) to authenticated;


-- Reading the live rotating code must not rewrite a still-valid row.
CREATE OR REPLACE FUNCTION private.get_qr_attention_display(p_location_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare rid uuid; c public.qr_attention_codes%rowtype; v_enabled boolean;
begin
 select restaurant_id into rid from public.locations where id=p_location_id and active;
 if rid is null or not exists (
 select 1 from public.memberships m where m.restaurant_id=rid and m.user_id=(select auth.uid()) and m.status='active'
 and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=p_location_id))
 and (exists(select 1 from public.restaurants r where r.id=rid and r.owner_user_id=m.user_id) or exists(select 1 from public.role_permissions rp where rp.role_id=m.role_id and rp.permission_code in ('orders.create','tables.manage','payments.create','settings.manage')))
 ) then raise exception 'Pantalla no autorizada' using errcode='42501';end if;
 select enabled into v_enabled from public.qr_attention_settings where location_id=p_location_id and restaurant_id=rid;
 if not coalesce(v_enabled,false) then return jsonb_build_object('enabled',false);end if;
 insert into public.qr_attention_codes(location_id,restaurant_id,code,expires_at)
 values (p_location_id,rid,lpad(((('x'||encode(extensions.gen_random_bytes(4),'hex'))::bit(32)::bigint % 1000000)::text),6,'0'),now()+interval '20 minutes')
 on conflict(location_id) do update set
 code=case when qr_attention_codes.expires_at<=now() then excluded.code else qr_attention_codes.code end,
 expires_at=case when qr_attention_codes.expires_at<=now() then excluded.expires_at else qr_attention_codes.expires_at end,
 failed_attempts=case when qr_attention_codes.expires_at<=now() then 0 else qr_attention_codes.failed_attempts end,
 locked_until=case when qr_attention_codes.expires_at<=now() then null else qr_attention_codes.locked_until end,
 updated_at=now()
 where qr_attention_codes.restaurant_id=excluded.restaurant_id and qr_attention_codes.expires_at<=now();
 select * into c from public.qr_attention_codes where location_id=p_location_id;
 return jsonb_build_object('enabled',true,'code',c.code,'expiresAt',c.expires_at,'serverNow',now());
end $function$
;

create or replace function public.get_qr_attention_display(p_location_id uuid)
returns jsonb language sql security invoker set search_path = ''
return private.get_qr_attention_display(p_location_id);
revoke all on function private.get_qr_attention_display(uuid), public.get_qr_attention_display(uuid) from public, anon, authenticated;
grant execute on function private.get_qr_attention_display(uuid), public.get_qr_attention_display(uuid) to authenticated;

CREATE OR REPLACE FUNCTION private.manage_qr_attention_requests(p_location_id uuid, p_request_id uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare rid uuid;
begin
 select restaurant_id into rid from public.locations where id=p_location_id and active;
 if rid is null or not exists (
 select 1 from public.memberships m where m.restaurant_id=rid and m.user_id=(select auth.uid()) and m.status='active'
 and (m.all_locations or exists(select 1 from public.membership_locations ml where ml.membership_id=m.id and ml.location_id=p_location_id))
 and (exists(select 1 from public.restaurants r where r.id=rid and r.owner_user_id=m.user_id) or exists(select 1 from public.role_permissions rp where rp.role_id=m.role_id and rp.permission_code in ('orders.create','tables.manage','payments.create','settings.manage')))
 ) then raise exception 'No autorizado' using errcode='42501';end if;
 if p_request_id is not null then
  if p_status not in ('acknowledged','completed','cancelled') then raise exception 'Estado inválido';end if;
  update public.qr_attention_requests set status=p_status,
   acknowledged_at=case when p_status='acknowledged' then now() else acknowledged_at end,
   completed_at=case when p_status in ('completed','cancelled') then now() else completed_at end,
   handled_by=(select auth.uid())
  where id=p_request_id and location_id=p_location_id and restaurant_id=rid
    and (status='pending' or (status='acknowledged' and p_status in ('completed','cancelled')));
  if not found then raise exception 'Solicitud no disponible o ya atendida';end if;
 end if;
 return jsonb_build_object('timezone',(select timezone from public.restaurants where id=rid),'enabled',coalesce((select s.enabled from public.qr_attention_settings s where s.location_id=p_location_id and s.restaurant_id=rid),false),'requests',coalesce((
 select jsonb_agg(jsonb_build_object('id',r.id,'action',r.action,'status',r.status,'createdAt',r.created_at,'tableName',t.name,'zoneName',z.name)
 order by r.created_at desc)
 from public.qr_attention_requests r join public.dining_tables t on t.id=r.table_id and t.location_id=r.location_id
 join public.qr_attention_sessions a on a.id=r.session_id and a.location_id=r.location_id and a.table_id=r.table_id
   and a.restaurant_id=rid and a.revoked_at is null and a.expires_at>now()
 left join public.dining_zones z on z.id=t.zone_id
 where r.location_id=p_location_id and r.restaurant_id=rid and r.created_at>now()-interval '24 hours'
 and r.status in ('pending','acknowledged')
 ),'[]'::jsonb));
end $function$
;

create or replace function public.manage_qr_attention_requests(p_location_id uuid, p_request_id uuid default null, p_status text default null)
returns jsonb language sql security invoker set search_path = ''
return private.manage_qr_attention_requests(p_location_id, p_request_id, p_status);
revoke all on function private.manage_qr_attention_requests(uuid, uuid, text), public.manage_qr_attention_requests(uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.manage_qr_attention_requests(uuid, uuid, text), public.manage_qr_attention_requests(uuid, uuid, text) to authenticated;

CREATE OR REPLACE FUNCTION private.qr_attention_customer_action(p_location_id uuid, p_qr_token uuid, p_session_token uuid, p_action text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sid uuid;tid uuid;rid uuid;cfg public.qr_attention_settings%rowtype; request_id uuid;
begin
 select s.id,s.table_id,s.restaurant_id into sid,tid,rid
 from public.qr_attention_sessions s
 join public.table_qr_codes q on q.table_id=s.table_id and q.location_id=s.location_id and q.restaurant_id=s.restaurant_id
 join public.dining_tables t on t.id=s.table_id and t.location_id=s.location_id and t.active
 join public.dining_zones z on z.id=t.zone_id and z.location_id=t.location_id and z.active
 join public.locations l on l.id=s.location_id and l.restaurant_id=s.restaurant_id and l.active
 join public.restaurants rest on rest.id=s.restaurant_id and rest.status='active'
 where q.token=p_qr_token and q.location_id=p_location_id and s.location_id=p_location_id
 and s.token_hash=extensions.digest(p_session_token::text,'sha256') and s.expires_at>now() and s.revoked_at is null;
 if sid is null then return jsonb_build_object('ok',false,'message','Acceso expirado o inválido');end if;
 select * into cfg from public.qr_attention_settings where location_id=p_location_id and restaurant_id=rid;
 if not coalesce(cfg.enabled,false) then return jsonb_build_object('ok',false,'message','Servicio desactivado');end if;
 if p_action is not null then
  if p_action not in ('call_waiter','request_drink','request_bill') or
   (p_action='call_waiter' and not cfg.call_waiter) or
   (p_action='request_drink' and not cfg.request_drink) or
   (p_action='request_bill' and not cfg.request_bill)
  then return jsonb_build_object('ok',false,'message','Esta opción no está disponible');end if;
  perform 1 from public.qr_attention_sessions a where a.id=sid and a.revoked_at is null and a.expires_at>now() for share;
  if not found then return jsonb_build_object('ok',false,'message','Tu visita ha finalizado.');end if;
  perform pg_advisory_xact_lock(hashtextextended(tid::text,2));
  if (select count(*) from public.qr_attention_requests r where r.table_id=tid and r.location_id=p_location_id and r.created_at>now()-interval '1 minute')>=6
  then return jsonb_build_object('ok',false,'message','Esta mesa ya ha enviado varias solicitudes. Espera un momento.');end if;
  perform pg_advisory_xact_lock(hashtextextended(sid::text,0));
  if (select count(*) from public.qr_attention_requests where session_id=sid and created_at>now()-interval '1 minute')>=3
  then return jsonb_build_object('ok',false,'message','Espera un momento antes de enviar otra solicitud');end if;
  if exists(select 1 from public.qr_attention_requests where session_id=sid and action=p_action and status in ('pending','acknowledged'))
  then return jsonb_build_object('ok',false,'message','Ya tienes una solicitud de este tipo en curso');end if;
  insert into public.qr_attention_requests(restaurant_id,location_id,table_id,session_id,action)
  values(rid,p_location_id,tid,sid,p_action) returning id into request_id;
 end if;
 return jsonb_build_object('ok',true,'requestId',request_id,'actions',
 jsonb_build_object('call_waiter',cfg.call_waiter,'request_drink',cfg.request_drink,
 'request_bill',cfg.request_bill,'order_status',cfg.order_status),
 'requests',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'action',r.action,'status',r.status,'createdAt',r.created_at)
 order by r.created_at desc) from public.qr_attention_requests r where r.session_id=sid and r.status in ('pending','acknowledged')),'[]'::jsonb));
end $function$
;

create or replace function public.qr_attention_customer_action(p_location_id uuid, p_qr_token uuid, p_session_token uuid, p_action text default null)
returns jsonb language sql security invoker set search_path = ''
return private.qr_attention_customer_action(p_location_id, p_qr_token, p_session_token, p_action);
revoke all on function private.qr_attention_customer_action(uuid, uuid, uuid, text), public.qr_attention_customer_action(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function private.qr_attention_customer_action(uuid, uuid, uuid, text), public.qr_attention_customer_action(uuid, uuid, uuid, text) to anon, authenticated;

