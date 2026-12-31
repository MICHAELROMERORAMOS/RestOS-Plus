-- Reuse the private branch broadcast. Add routing details only to new requests.
-- The guest channel still receives an empty invalidation. No customer data or tokens.
CREATE OR REPLACE FUNCTION private.qr_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare vid uuid;
begin
 if tg_table_name='qr_guest_requests' then
   vid:=new.view_token_id;
   perform realtime.send(jsonb_build_object('created',tg_op='INSERT') ||
     case when tg_op='INSERT' then jsonb_build_object('tableId',new.table_id,'eventId',new.id) else '{}'::jsonb end,
     'changed','qr:staff:'||new.location_id::text,true);
 elsif tg_table_name='qr_attention_requests' then
   perform realtime.send(jsonb_build_object('created',tg_op='INSERT','service',true) ||
     case when tg_op='INSERT' then jsonb_build_object('tableId',new.table_id,'eventId',new.id,'action',new.action) else '{}'::jsonb end,
     'changed','qr:staff:'||new.location_id::text,true);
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
end $function$;
