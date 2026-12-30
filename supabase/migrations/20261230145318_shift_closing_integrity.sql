-- Keep the financial snapshot and the next shift in one atomic transaction.
-- A separate branch-scoped signal avoids broadcasting every quick-order sequence update.
set local lock_timeout = '4s';

create table public.shift_close_events (
  location_id uuid primary key references public.locations(id) on delete cascade,
  closed_shift_id uuid not null,
  closed_at timestamptz not null
);
alter table public.shift_close_events enable row level security;
revoke all on public.shift_close_events from public, anon, authenticated;
grant select on public.shift_close_events to authenticated;
create policy shift_close_events_read on public.shift_close_events for select to authenticated
  using (exists(select 1 from public.locations l where l.id=location_id and l.active));
alter publication supabase_realtime add table public.shift_close_events;
-- Keep reads limited to current work as a branch's historical orders grow.
create index orders_shift_blockers_idx on public.orders(location_id,opened_at,id)
  where status not in ('closed','cancelled','merged') or coalesce(refund_due,0)>0.005;
create index payments_shift_completed_idx on public.payments(location_id,paid_at)
  where status='completed';

-- One aggregate over the active orders and any unpaid refunds. Terminal historical
-- orders do not count as outstanding preparation; refunds still do.
create or replace function private.shift_blockers(p_location_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with relevant as materialized (
    select o.id, o.order_number, o.preparation_order_number, o.service_mode, o.status,
      o.opened_at, o.currency_code, o.pager_number, o.delivery_status,
      o.status not in ('closed','cancelled','merged') as active,
      case when o.status not in ('closed','cancelled','merged')
        then greatest(coalesce(o.total,0)-coalesce(o.paid_total,0),0) else 0 end as balance,
      coalesce(o.refund_due,0) as refund_due
    from public.orders o
    where o.location_id=p_location_id
      and (o.status not in ('closed','cancelled','merged') or coalesce(o.refund_due,0)>0.005)
  ), remaining as (
    select i.order_id, count(*)::int as pending_lines,
      sum(greatest(i.quantity-coalesce(i.served_quantity,0),0)) as pending_quantity,
      sum(greatest(i.quantity-coalesce(i.served_quantity,0),0))
        filter(where i.status='ready') as ready_quantity
    from relevant o join public.order_items i on i.order_id=o.id
    where o.active and i.status not in ('served','cancelled')
    group by i.order_id
  ), tables as (
    select o.id as order_id, count(*)::int as table_count,
      string_agg(concat_ws(' · ', z.name, coalesce(nullif(t.name,''),t.code)), ', ' order by l.is_primary desc,t.id) as table_label
    from relevant o join public.order_table_links l on l.order_id=o.id and l.unlinked_at is null
    join public.dining_tables t on t.id=l.table_id and t.location_id=p_location_id
    left join public.dining_zones z on z.id=t.zone_id
    where o.active group by o.id
  ), details as materialized (
    select o.*, coalesce(r.pending_lines,0) as pending_lines,
      coalesce(r.pending_quantity,0) as pending_quantity, coalesce(r.ready_quantity,0) as ready_quantity,
      coalesce(t.table_count,0) as table_count, t.table_label
    from relevant o left join remaining r on r.order_id=o.id left join tables t on t.order_id=o.id
  ), sessions as materialized (
    select s.table_id, concat_ws(' · ',z.name,coalesce(nullif(t.name,''),t.code)) as table_label,
      s.claimed_at as opened_at
    from public.table_order_sessions s
    join public.dining_tables t on t.id=s.table_id and t.location_id=p_location_id
    left join public.dining_zones z on z.id=t.zone_id
    where s.location_id=p_location_id and s.last_seen_at>=now()-interval '5 minutes'
  ), qr as materialized (
    select q.id, q.table_id, concat_ws(' · ',z.name,coalesce(nullif(t.name,''),t.code)) as table_label,
      q.created_at as opened_at, q.total
    from public.qr_guest_requests q
    left join public.dining_tables t on t.id=q.table_id and t.location_id=p_location_id
    left join public.dining_zones z on z.id=t.zone_id
    where q.location_id=p_location_id and q.status='pending'
  ), attention as materialized (
    select a.id, a.action, a.table_id, concat_ws(' · ',z.name,coalesce(nullif(t.name,''),t.code)) as table_label,
      a.created_at as opened_at
    from public.qr_attention_requests a
    join public.qr_attention_sessions s on s.id=a.session_id and s.location_id=p_location_id
      and s.revoked_at is null and s.expires_at>now()
    left join public.dining_tables t on t.id=a.table_id and t.location_id=p_location_id
    left join public.dining_zones z on z.id=t.zone_id
    where a.location_id=p_location_id and a.status in ('pending','acknowledged')
  ), counts as (
    select count(*) filter(where active)::int as active_orders,
      count(*) filter(where balance>0.005)::int as unpaid_orders,
      count(*) filter(where refund_due>0.005)::int as refund_due_orders,
      count(*) filter(where active and service_mode in ('counter','takeaway','kiosk'))::int as quick_orders,
      count(*) filter(where active and service_mode='delivery')::int as delivery_orders,
      coalesce(sum(table_count),0)::int as occupied_tables,
      coalesce(sum(pending_lines),0)::int as pending_kitchen_bar_items,
      coalesce(sum(pending_quantity),0) as pending_quantity,
      coalesce(sum(balance) filter(where balance>0.005),0) as unpaid_total,
      coalesce(sum(refund_due) filter(where refund_due>0.005),0) as refund_due_total,
      count(*)::int as order_detail_count
    from details
  )
  select to_jsonb(c) || jsonb_build_object(
    'can_close', c.order_detail_count=0 and not exists(select 1 from sessions) and not exists(select 1 from qr) and not exists(select 1 from attention),
    'table_order_sessions',(select count(*) from sessions),
    'qr_pending',(select count(*) from qr),
    'attention_pending',(select count(*) from attention),
    'orders',coalesce((select jsonb_agg(to_jsonb(d) order by d.opened_at,d.id)
      from (select * from details order by opened_at,id limit 40) d),'[]'::jsonb),
    'sessions',coalesce((select jsonb_agg(to_jsonb(s) order by s.opened_at,s.table_id)
      from (select * from sessions order by opened_at,table_id limit 40) s),'[]'::jsonb),
    'qr_requests',coalesce((select jsonb_agg(to_jsonb(q) order by q.opened_at,q.id)
      from (select * from qr order by opened_at,id limit 40) q),'[]'::jsonb),
    'attention_requests',coalesce((select jsonb_agg(to_jsonb(a) order by a.opened_at,a.id)
      from (select * from attention order by opened_at,id limit 40) a),'[]'::jsonb)
  ) from counts c;
$$;

-- Shared lock for normal operations; the closing transaction takes the same
-- key exclusively. Nonblocking locks avoid deadlocks with existing order,
-- branch, inventory and currency locks. Reject transactions that crossed a
-- closing boundary (many existing RPCs use transaction-time now()).
create or replace function private.guard_shift_location(p_location_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_location_id is null then return; end if;
  if not pg_try_advisory_xact_lock_shared(hashtextextended(p_location_id::text,84122026)) then
    raise exception 'Se está cerrando el turno. Actualiza y vuelve a intentar la operación.' using errcode='40001';
  end if;
  if exists(select 1 from public.operational_shifts s where s.location_id=p_location_id
    and s.status='open' and s.opened_at>transaction_timestamp()) then
    raise exception 'El turno cambió durante esta operación. Actualiza y vuelve a intentarlo.' using errcode='40001';
  end if;
end;
$$;
create or replace function private.guard_shift_operation()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_old uuid; v_new uuid;
begin
  if tg_op<>'INSERT' then v_old:=old.location_id; end if;
  if tg_op<>'DELETE' then v_new:=new.location_id; end if;
  perform private.guard_shift_location(coalesce(v_old,v_new));
  if v_old is not null and v_new is distinct from v_old then perform private.guard_shift_location(v_new); end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
do $$
declare t text;
begin
  foreach t in array array['orders','payments','order_refunds','sales_invoices','table_order_sessions','qr_guest_requests','qr_attention_requests'] loop
    execute format('create trigger zz_guard_shift_operation before insert or update or delete on public.%I for each row execute function private.guard_shift_operation()',t);
  end loop;
end;
$$;

-- A state fingerprint is small, stable between reads, and sensitive to
-- every reported amount/count. No timestamps from the viewing device are used.
create or replace function private.shift_snapshot(p_id uuid,p_as_of timestamptz)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v jsonb; v_timezone text;
begin
  v:=private.shift_payload(p_id,p_as_of);
  select r.timezone into v_timezone from public.operational_shifts s
    join public.restaurants r on r.id=s.restaurant_id where s.id=p_id;
  return v || jsonb_build_object('timezone',coalesce(v_timezone,'UTC'),'snapshot',md5(v::text));
end;
$$;

create or replace function private.get_shift_workspace(p_restaurant_id uuid,p_location_id uuid,p_limit int default 10)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_id uuid; v_current jsonb; v_history jsonb; v_timezone text;
begin
  if (select auth.uid()) is null or not private.user_has_location_permission(p_location_id,'shifts.view')
    then raise exception 'No tienes permiso para consultar turnos.' using errcode='42501'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and restaurant_id=p_restaurant_id and active)
    then raise exception 'Sucursal no válida.' using errcode='42501'; end if;
  select id into v_id from public.operational_shifts where location_id=p_location_id and status='open';
  if v_id is null then v_id:=private.ensure_current_shift(p_restaurant_id,p_location_id); end if;
  v_current:=private.shift_snapshot(v_id,clock_timestamp());
  v_history:=private.load_shift_history(p_restaurant_id,p_location_id,greatest(1,least(coalesce(p_limit,10),50)));
  -- A close could have committed between the read statements; never show a
  -- closed shift as the current one. Retry the snapshot without taking a write lock.
  if not exists(select 1 from public.operational_shifts where id=v_id and status='open') then
    select id into v_id from public.operational_shifts where location_id=p_location_id and status='open';
    if v_id is null then raise exception 'Actualiza la información del turno.' using errcode='40001'; end if;
    v_current:=private.shift_snapshot(v_id,clock_timestamp());
    v_history:=private.load_shift_history(p_restaurant_id,p_location_id,greatest(1,least(coalesce(p_limit,10),50)));
  end if;
  return jsonb_build_object('current_shift',v_current,'history',v_history);
end;
$$;

create or replace function private.close_shift_checked(p_restaurant_id uuid,p_location_id uuid,p_shift_id uuid,p_snapshot text,p_note text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_user uuid:=(select auth.uid()); v_shift public.operational_shifts%rowtype;
  v_current_id uuid; v_as_of timestamptz; v jsonb; v_new_id uuid; v_closed jsonb;
begin
  if v_user is null or not private.user_has_location_permission(p_location_id,'shifts.close')
    then raise exception 'No tienes permiso para cerrar turnos.' using errcode='42501'; end if;
  if p_snapshot is null or p_shift_id is null or length(coalesce(p_note,''))>1000
    then raise exception 'Actualiza el turno y revisa la nota antes de confirmar.'; end if;
  if not pg_try_advisory_xact_lock(hashtextextended(p_location_id::text,84122026)) then
    return jsonb_build_object('ok',false,'reason','busy'); end if;
  begin
    perform 1 from public.locations where id=p_location_id and restaurant_id=p_restaurant_id and active for update nowait;
    if not found then raise exception 'Sucursal no válida.' using errcode='42501'; end if;
    perform 1 from public.location_currencies where location_id=p_location_id for share nowait;
    select * into v_shift from public.operational_shifts where id=p_shift_id and location_id=p_location_id
      and restaurant_id=p_restaurant_id for update nowait;
    if not found then raise exception 'Turno no válido para esta sucursal.' using errcode='42501'; end if;
    if v_shift.status='closed' then
      select id into v_current_id from public.operational_shifts where location_id=p_location_id and status='open';
      return jsonb_build_object('ok',true,'already_closed',true,
        'closed_shift',private.shift_payload(v_shift.id,v_shift.closed_at),
        'current_shift',case when v_current_id is null then null else private.shift_snapshot(v_current_id,clock_timestamp()) end);
    end if;
  exception when lock_not_available then
    return jsonb_build_object('ok',false,'reason','busy');
  end;
  v_as_of:=clock_timestamp();
  v:=private.shift_snapshot(v_shift.id,v_as_of);
  if not coalesce((v->'blockers'->>'can_close')::boolean,false) then
    return jsonb_build_object('ok',false,'reason','pending','current_shift',v); end if;
  if v->>'snapshot' is distinct from p_snapshot then
    return jsonb_build_object('ok',false,'reason','changed','current_shift',v); end if;
  -- Persist exactly the validated snapshot. Do not recalculate with a different end time.
  update public.operational_shifts set status='closed',closed_at=v_as_of,closed_by=v_user,
    close_note=nullif(btrim(coalesce(p_note,'')),''),
    sales_total=(v->>'sales_total')::numeric,payment_count=(v->>'payment_count')::int,
    cash_total=(v->>'cash_total')::numeric,card_total=(v->>'card_total')::numeric,
    transfer_total=(v->>'transfer_total')::numeric,other_total=(v->>'other_total')::numeric,
    refund_total=(v->>'refund_total')::numeric,refund_count=(v->>'refund_count')::int,
    cash_refund_total=(v->>'cash_refund_total')::numeric,card_refund_total=(v->>'card_refund_total')::numeric,
    transfer_refund_total=(v->>'transfer_refund_total')::numeric,other_refund_total=(v->>'other_refund_total')::numeric,
    invoice_count=(v->>'invoice_count')::int,completed_order_count=(v->>'completed_order_count')::int,
    updated_at=v_as_of where id=v_shift.id;
  insert into public.operational_shifts(restaurant_id,location_id,shift_number,status,opened_at,opened_by,next_quick_turn)
    values(p_restaurant_id,p_location_id,v_shift.shift_number+1,'open',v_as_of,v_user,1)
    returning id into v_new_id;
  insert into public.shift_close_events(location_id,closed_shift_id,closed_at)
    values(p_location_id,v_shift.id,v_as_of) on conflict(location_id) do update
    set closed_shift_id=excluded.closed_shift_id,closed_at=excluded.closed_at;
  return jsonb_build_object('ok',true,'already_closed',false,
    'closed_shift',private.shift_payload(v_shift.id,v_as_of),
    'current_shift',private.shift_snapshot(v_new_id,v_as_of));
end;
$$;

-- The old signature cannot identify which shift the operator confirmed. Retain
-- the endpoint for old deployed clients, but refuse unsafe closing attempts.
create or replace function private.close_current_shift(p_restaurant_id uuid,p_location_id uuid,p_note text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  raise exception 'Actualiza RestOS+ para cerrar el turno de forma segura.' using errcode='40001';
end;
$$;

create or replace function public.get_shift_workspace(p_restaurant_id uuid,p_location_id uuid,p_limit int default 10)
returns jsonb language sql security invoker set search_path='' as $$
  select private.get_shift_workspace(p_restaurant_id,p_location_id,p_limit)
$$;
create or replace function public.close_shift_checked(p_restaurant_id uuid,p_location_id uuid,p_shift_id uuid,p_snapshot text,p_note text default null)
returns jsonb language sql security invoker set search_path='' as $$
  select private.close_shift_checked(p_restaurant_id,p_location_id,p_shift_id,p_snapshot,p_note)
$$;

revoke all on function private.guard_shift_location(uuid),private.guard_shift_operation(),
  private.shift_snapshot(uuid,timestamptz),private.shift_blockers(uuid) from public,anon,authenticated;
revoke all on function private.get_shift_workspace(uuid,uuid,int),private.close_shift_checked(uuid,uuid,uuid,text,text),
  public.get_shift_workspace(uuid,uuid,int),public.close_shift_checked(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function private.get_shift_workspace(uuid,uuid,int),private.close_shift_checked(uuid,uuid,uuid,text,text),
  public.get_shift_workspace(uuid,uuid,int),public.close_shift_checked(uuid,uuid,uuid,text,text) to authenticated;

create or replace function private.load_shift_history_before(p_restaurant_id uuid,p_location_id uuid,p_before bigint,p_limit int default 10)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if (select auth.uid()) is null or not private.user_has_location_permission(p_location_id,'shifts.view')
    or not exists(select 1 from public.locations where id=p_location_id and restaurant_id=p_restaurant_id and active)
    then raise exception 'No tienes permiso para consultar este historial.' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(private.shift_payload(x.id,x.closed_at) order by x.shift_number desc)
    from (select s.id,s.closed_at,s.shift_number from public.operational_shifts s
      where s.restaurant_id=p_restaurant_id and s.location_id=p_location_id and s.status='closed'
        and s.shift_number<p_before order by s.shift_number desc
      limit greatest(1,least(coalesce(p_limit,10),50))) x),'[]'::jsonb);
end;
$$;
create or replace function public.load_shift_history_before(p_restaurant_id uuid,p_location_id uuid,p_before bigint,p_limit int default 10)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.load_shift_history_before(p_restaurant_id,p_location_id,p_before,p_limit)
$$;
revoke all on function private.load_shift_history_before(uuid,uuid,bigint,int),public.load_shift_history_before(uuid,uuid,bigint,int) from public,anon,authenticated;
grant execute on function private.load_shift_history_before(uuid,uuid,bigint,int),public.load_shift_history_before(uuid,uuid,bigint,int) to authenticated;
