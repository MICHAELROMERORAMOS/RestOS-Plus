import { preparationStationMeta } from '../config/stations.js'
import { isSupabaseConfigured, supabase } from '../lib/supabase.js'

function requireSupabase() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase no está disponible en este entorno.')
  }
  return supabase
}

function normalizeQuickIdentityError(error) {
  const raw = `${error?.message || ''} ${error?.details || ''} ${error?.hint || ''}`

  if (
    raw.includes('orders_active_quick_pager_unique')
    || raw.includes('pedido rápido activo con este PAGER/TURNO')
  ) {
    return new Error('Ya existe un pedido rápido activo con este PAGER/TURNO. Cierra ese pedido antes de reutilizar el número.')
  }

  if (
    raw.includes('orders_active_quick_customer_unique')
    || raw.includes('pedido rápido activo con este nombre')
  ) {
    return new Error('Ya existe un pedido rápido activo con este nombre. Cierra ese pedido antes de volver a utilizarlo.')
  }

  return error
}

function asNumber(value) {
  const number = Number(value || 0)
  return Number.isFinite(number) ? number : 0
}

function asTimestamp(value) {
  if (!value) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

function mapItemStatus(status) {
  if (status === 'preparing') return 'preparing'
  if (status === 'ready') return 'ready'
  if (status === 'served') return 'delivered'
  return 'new'
}

function deriveFrontendOrderStatus(raw, rounds) {
  if (asNumber(raw.refund_due) > 0.005 && raw.account_void_scope !== 'paid') return 'refund_due'
  if (raw.status === 'cancelled') return 'cancelled'

  const items = rounds.flatMap((round) => round.items || []).filter((item) => !item.voided)
  const pendingPreparation = items.some((item) => ['new', 'preparing'].includes(item.prepStatus))
  const allPrepared = items.length > 0 && items.every((item) => ['ready', 'delivered'].includes(item.prepStatus))
  const allDelivered = items.length > 0 && items.every((item) => item.prepStatus === 'delivered')
  const waitingForHandoff = items.some((item) => item.prepStatus === 'ready')

  if (raw.payment_status === 'paid' && pendingPreparation) return 'waiting_food'
  if (raw.payment_status === 'paid' && waitingForHandoff && !allDelivered) return 'ready'
  if (raw.status === 'closed') return 'closed'
  if (allPrepared && raw.payment_status !== 'paid') return 'pay'
  if (raw.status === 'awaiting_payment') return 'pay'
  if (raw.status === 'draft') return 'draft'
  return 'open'
}

export function isOperationalOrder(order) {
  if (!order) return false
  if (asNumber(order.refundDue) > 0.005) return true
  return !['closed', 'cancelled', 'merged'].includes(order.status)
}

function mapOperationalSummary(payload) {
  return {
    salesToday: asNumber(payload?.sales_today),
    shiftGrossSales: asNumber(payload?.sales_shift),
    shiftRefunds: asNumber(payload?.refunds_shift),
    shiftSales: asNumber(payload?.net_sales_shift ?? payload?.sales_shift),
    shiftNumber: payload?.shift_number == null ? null : asNumber(payload?.shift_number),
    shiftOpenedAt: asTimestamp(payload?.shift_opened_at),
    completedOrdersToday: asNumber(payload?.completed_orders_today),
    tableReleases: Array.isArray(payload?.table_releases)
      ? payload.table_releases.map((release) => ({
          tableId: release.table_id,
          releasedAt: asTimestamp(release.released_at),
        }))
      : [],
  }
}

function mapTableOrderSessions(payload) {
  const sessions = Array.isArray(payload) ? payload : []
  return sessions.map((session) => ({
    tableId: session.table_id,
    claimedAt: asTimestamp(session.claimed_at),
    lastSeenAt: asTimestamp(session.last_seen_at),
    claimedByMe: Boolean(session.claimed_by_me),
    attendantName: session.attendant_name || 'Usuario',
    sessionType: session.session_type || 'draft',
  }))
}

function applyOrderAttendants(orders, payload) {
  const rows = Array.isArray(payload) ? payload : []
  const rowByOrderId = new Map(rows.map((row) => [String(row.order_id), row]))

  return (orders || []).map((order) => {
    const row = rowByOrderId.get(String(order.serverId))
    return {
      ...order,
      openedByName: row?.opened_by_name || order.openedByName || 'Usuario',
      openedByMe: Boolean(row?.opened_by_me),
    }
  })
}

function applyOrderAllergyContext(orders, payload) {
  const contextByOrder = payload && typeof payload === 'object' ? payload : {}

  return (orders || []).map((order) => {
    const context = contextByOrder[String(order.serverId)] || {}
    const itemContext = context.items && typeof context.items === 'object' ? context.items : {}

    return {
      ...order,
      allergies: Array.isArray(context.allergies) ? context.allergies : [],
      rounds: (order.rounds || []).map((round) => ({
        ...round,
        items: (round.items || []).map((item) => ({
          ...item,
          allergyContext: itemContext[String(item.lineId)] || item.allergyContext || {},
        })),
      })),
    }
  })
}

function mapOperationalOrders(payload) {
  const rawOrders = Array.isArray(payload?.orders) ? payload.orders : []
  const numberByServerId = new Map(
    rawOrders.map((order) => [
      String(order.id),
      Number(order.preparation_order_number || order.order_number),
    ]),
  )

  return rawOrders.map((raw) => {
    const rounds = (raw.rounds || []).map((round) => ({
      id: Number(round.round_number),
      serverId: round.id,
      created: asTimestamp(round.sent_at || round.created_at) || Date.now(),
      status: round.status,
      items: (round.items || []).map((item) => ({
        lineId: item.id,
        productId: item.product_id,
        stationId: item.station_id,
        name: item.product_name,
        price: asNumber(item.unit_price),
        lineTotal: item.line_total == null ? null : Number(item.line_total),
        taxRate: asNumber(item.tax_rate),
        station: preparationStationMeta(item.station_type).value,
        quantity: asNumber(item.quantity),
        servedQuantity: asNumber(item.served_quantity),
        note: item.note || '',
        prepStatus: mapItemStatus(item.status),
        voided: item.status === 'cancelled',
        voidReason: item.cancel_reason || '',
        voidedAt: asTimestamp(item.cancelled_at),
      })),
    }))

    const payments = (raw.payments || [])
      .filter((payment) => payment.status !== 'voided')
      .map((payment) => ({
        id: payment.id,
        paymentNumber: payment.payment_number,
        amount: asNumber(payment.amount),
        method: payment.method,
        created: asTimestamp(payment.paid_at) || Date.now(),
        type: payment.status === 'refunded' ? 'refund' : 'payment',
        itemAllocations: (payment.item_allocations || []).map((allocation) => ({
          lineId: allocation.line_id,
          sourceOrderId: Number(allocation.source_order_number)
            || numberByServerId.get(String(allocation.source_order_id))
            || allocation.source_order_id,
          quantity: asNumber(allocation.quantity),
          unitPrice: asNumber(allocation.unit_price),
          name: allocation.name,
          amount: asNumber(allocation.amount),
        })),
      }))

    const deliveryDetails = raw.delivery_details || null
    const delivery = deliveryDetails
      ? {
          customerId: raw.customer_id || null,
          customerName: deliveryDetails.customerName || raw.customer_name || '',
          address: deliveryDetails.address || '',
          phone: deliveryDetails.phone || '',
          email: deliveryDetails.email || null,
          neighborhood: deliveryDetails.neighborhood || '',
          city: deliveryDetails.city || '',
          courier: deliveryDetails.courierId
            ? {
                id: deliveryDetails.courierId,
                name: deliveryDetails.courierName || '',
                phone: deliveryDetails.courierPhone || '',
                address: deliveryDetails.courierAddress || '',
                company: deliveryDetails.courierCompany || '',
                assignedAt: asTimestamp(deliveryDetails.courierAssignedAt),
              }
            : null,
        }
      : null

    return {
      id: Number(raw.order_number),
      displayOrderNumber: raw.preparation_order_number == null
        ? null
        : asNumber(raw.preparation_order_number),
      serverId: raw.id,
      mode: raw.service_mode === 'counter' ? 'quick' : raw.service_mode,
      customerId: raw.customer_id || null,
      customerName: raw.customer_name || '',
      invoiceCustomer: raw.invoice_customer || null,
      tableIds: raw.table_ids || [],
      pager: raw.pager_number || null,
      delivery,
      deliveryStatus: raw.delivery_status || null,
      rounds,
      payments,
      paidTotal: asNumber(raw.paid_total),
      serverTotal: asNumber(raw.total),
      refundDue: asNumber(raw.refund_due),
      status: deriveFrontendOrderStatus(raw, rounds),
      currencyCode: raw.currency_code,
      paymentStatus: raw.payment_status,
      paymentTiming: raw.payment_timing,
      created: asTimestamp(raw.opened_at) || Date.now(),
      closedAt: asTimestamp(raw.closed_at),
      invoiceIssuedAt: asTimestamp(raw.invoice_issued_at),
      invoiceNumber: raw.invoice_number || null,
      invoiceVoidedAt: asTimestamp(raw.invoice_voided_at),
      fiscalCorrectionRequired: Boolean(raw.fiscal_correction_required),
      accountVoidReason: raw.account_void_reason || null,
      accountVoidedAt: asTimestamp(raw.account_voided_at),
      accountVoidAuditId: raw.account_void_audit_id || null,
      accountVoidScope: raw.account_void_scope || null,
    }
  })
}

export async function loadOperationalState(restaurantId, locationId) {
  const client = requireSupabase()

  const [operationalResult, summaryResult, attendantsResult] = await Promise.all([
    client.rpc('load_operational_state', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
    }),
    client.rpc('load_operational_summary', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
    }),
    client.rpc('load_order_attendants', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: null,
    }),
  ])

  if (operationalResult.error) throw operationalResult.error
  if (summaryResult.error) throw summaryResult.error
  if (attendantsResult.error) throw attendantsResult.error

  let orders = applyOrderAttendants(
    mapOperationalOrders(operationalResult.data || {}),
    attendantsResult.data || [],
  )

  const orderIds = orders.map((order) => order.serverId).filter(Boolean)
  if (orderIds.length) {
    const { data: allergyContext, error: allergyError } = await client.rpc('load_order_allergy_context', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: orderIds,
    })
    if (allergyError) throw allergyError
    orders = applyOrderAllergyContext(orders, allergyContext || {})
  }

  return {
    orders,
    summary: mapOperationalSummary(summaryResult.data || {}),
  }
}

export async function loadOperationalSummary(restaurantId, locationId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('load_operational_summary', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
  })

  if (error) throw error
  return mapOperationalSummary(data || {})
}

export async function loadOperationalHistory(
  restaurantId,
  locationId,
  { mode = null, before = null, limit = 50 } = {},
) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('load_operational_history', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
    p_service_mode: mode,
    p_before: before || null,
    p_limit: limit,
  })

  if (error) throw error

  const mappedOrders = mapOperationalOrders(data || {})
    .filter((order) => !isOperationalOrder(order))
    .sort((left, right) => (right.closedAt || right.created || 0) - (left.closedAt || left.created || 0))

  let orders = mappedOrders
  const orderIds = mappedOrders.map((order) => order.serverId).filter(Boolean)

  if (orderIds.length) {
    const { data: allergyContext, error: allergyError } = await client.rpc('load_order_allergy_context', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: orderIds,
    })
    if (allergyError) throw allergyError
    orders = applyOrderAllergyContext(mappedOrders, allergyContext || {})
  }

  return {
    orders,
    hasMore: Boolean(data?.has_more),
    nextBefore: data?.next_before || null,
  }
}

export async function loadOperationalOrdersByIds(restaurantId, locationId, orderIds) {
  const client = requireSupabase()
  const ids = Array.from(new Set((orderIds || []).filter(Boolean)))
  if (!ids.length) return { orders: [] }

  const [ordersResult, attendantsResult, allergiesResult] = await Promise.all([
    client.rpc('load_operational_orders_by_ids', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: ids,
    }),
    client.rpc('load_order_attendants', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: ids,
    }),
    client.rpc('load_order_allergy_context', {
      p_restaurant_id: restaurantId,
      p_location_id: locationId,
      p_order_ids: ids,
    }),
  ])

  if (ordersResult.error) throw ordersResult.error
  if (attendantsResult.error) throw attendantsResult.error
  if (allergiesResult.error) throw allergiesResult.error

  return {
    orders: applyOrderAllergyContext(
      applyOrderAttendants(
        mapOperationalOrders(ordersResult.data || {}),
        attendantsResult.data || [],
      ),
      allergiesResult.data || {},
    ),
  }
}

export async function loadTableOrderSessions(restaurantId, locationId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('load_table_order_sessions', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
  })

  if (error) throw error
  return mapTableOrderSessions(data || [])
}

export async function claimTableOrderSession(restaurantId, locationId, tableId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('claim_table_order_session', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
    p_table_id: tableId,
  })

  if (error) throw error
  return {
    ok: Boolean(data?.ok),
    status: data?.status || null,
    tableId: data?.table_id || tableId,
    claimedAt: asTimestamp(data?.claimed_at),
    lastSeenAt: asTimestamp(data?.last_seen_at),
    claimedByMe: Boolean(data?.claimed_by_me),
  }
}

export async function touchTableOrderSession(tableId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('touch_table_order_session', {
    p_table_id: tableId,
  })

  if (error) throw error
  return Boolean(data)
}

export async function releaseTableOrderSession(tableId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('release_table_order_session', {
    p_table_id: tableId,
  })

  if (error) throw error
  return Boolean(data)
}

export async function releaseTableIfClearRemote(tableId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('release_table_if_clear', {
    p_table_id: tableId,
  })

  if (error) throw error
  return data || { ok: false, message: 'No se pudo liberar la mesa.' }
}

export async function createQuickOrderRemote({ restaurantId, locationId }) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('create_quick_order', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
  })

  if (error) throw error
  return data
}

export async function updateQuickOrderIdentityRemote({
  orderServerId,
  pager,
  customerName,
}) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('update_quick_order_identity', {
    p_order_id: orderServerId,
    p_pager_number: pager || null,
    p_customer_name: customerName || null,
  })

  if (error) throw normalizeQuickIdentityError(error)
  return data
}

export async function releaseEmptyQuickOrderRemote(orderServerId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('release_empty_quick_order', {
    p_order_id: orderServerId,
  })

  if (error) throw error
  return Boolean(data)
}

export async function releaseEmptyDeliveryOrderRemote(orderServerId) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('release_empty_delivery_order', {
    p_order_id: orderServerId,
  })

  if (error) throw error
  return Boolean(data)
}

export async function saveOrderAllergiesRemote(orderServerId, allergies = []) {
  const client = requireSupabase()
  const { data, error } = await client.rpc('save_order_allergies', {
    p_order_id: orderServerId,
    p_allergies: (Array.isArray(allergies) ? allergies : []).map((allergen) => ({
      allergenId: allergen.allergenId,
      subtypeIds: Array.from(new Set(
        (Array.isArray(allergen.subtypeIds) ? allergen.subtypeIds : []).filter(Boolean),
      )),
    })),
  })

  if (error) throw error
  return Array.isArray(data) ? data : []
}

export async function createDeliveryOrderRemote({
  restaurantId,
  locationId,
  customerId,
  customerName,
  delivery,
}) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('create_delivery_order', {
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
    p_customer_id: customerId || null,
    p_customer_name: customerName,
    p_delivery_details: delivery,
  })

  if (error) throw error
  return data
}

export async function sendOrderRoundRemote({
  orderServerId,
  restaurantId,
  locationId,
  mode,
  tableIds,
  customerId,
  customerName,
  delivery,
  pager,
  items,
  prepaid = false,
  paymentMethod = 'card',
  allergies = [],
}) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('send_order_round_with_allergies', {
    p_order_id: orderServerId || null,
    p_restaurant_id: restaurantId,
    p_location_id: locationId,
    p_service_mode: mode === 'quick' ? 'counter' : mode,
    p_payment_timing: prepaid ? 'prepaid' : 'postpaid',
    p_table_ids: tableIds || [],
    p_customer_id: customerId || null,
    p_customer_name: customerName || null,
    p_delivery_details: delivery || null,
    p_pager_number: pager || null,
    p_items: (items || []).map((item) => ({
      productId: item.productId,
      quantity: Number(item.quantity || 0),
      note: item.note || '',
    })),
    p_prepaid: Boolean(prepaid),
    p_payment_method: paymentMethod === 'cash/card' ? 'card' : paymentMethod,
    p_allergies: (Array.isArray(allergies) ? allergies : []).map((allergen) => ({
      allergenId: allergen.allergenId,
      subtypeIds: Array.from(new Set(
        (Array.isArray(allergen.subtypeIds) ? allergen.subtypeIds : []).filter(Boolean),
      )),
    })),
  })

  if (error) throw normalizeQuickIdentityError(error)
  return data
}

export async function advanceStationRoundRemote(orderServerId, roundServerId, station) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('advance_station_round', {
    p_order_id: orderServerId,
    p_round_id: roundServerId,
    p_station_type: station,
  })

  if (error) throw error
  return data
}

export async function markOrderItemReadyRemote(orderServerId, itemServerId) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('mark_order_item_ready', {
    p_order_id: orderServerId,
    p_item_id: itemServerId,
  })

  if (error) throw error
  return data
}

export async function markOrderItemServedRemote(orderServerId, itemServerId, quantity = null) {
  const client = requireSupabase()

  const rpcName = quantity == null
    ? 'mark_order_item_served'
    : 'mark_order_item_served_quantity'

  const params = {
    p_order_id: orderServerId,
    p_item_id: itemServerId,
  }

  if (quantity != null) params.p_quantity = Number(quantity)

  const { data, error } = await client.rpc(rpcName, params)

  if (error) throw error
  return data
}

export async function markStationRoundServedRemote(orderServerId, roundServerId, station) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('mark_station_round_served', {
    p_order_id: orderServerId,
    p_round_id: roundServerId,
    p_station_type: station,
  })

  if (error) throw error
  return data
}

export async function markRoundServedRemote(orderServerId, roundServerId) {
  const client = requireSupabase()

  const { error } = await client.rpc('mark_round_served', {
    p_order_id: orderServerId,
    p_round_id: roundServerId,
  })

  if (error) throw error
  return { ok: true }
}

export async function transferOrderTableRemote(orderServerId, fromTableId, toTableId) {
  const client = requireSupabase()

  const { error } = await client.rpc('transfer_order_table', {
    p_order_id: orderServerId,
    p_from_table_id: fromTableId,
    p_to_table_id: toTableId,
  })

  if (error) throw error
  return { ok: true }
}

export async function joinOrderTableRemote(orderServerId, tableId) {
  const client = requireSupabase()

  const { error } = await client.rpc('join_order_table', {
    p_order_id: orderServerId,
    p_table_id: tableId,
  })

  if (error) throw error
  return { ok: true }
}

export async function recordOrderPaymentsRemote(allocations, method, invoiceCustomer = null) {
  const client = requireSupabase()

  const { data, error } = await client.rpc('record_order_payments', {
    p_allocations: allocations,
    p_method: method,
    p_invoice_customer: invoiceCustomer,
  })

  if (error) throw error
  return data || { applied: 0 }
}

export function subscribeOperationalChanges(restaurantId, locationId, onChange) {
  const client = requireSupabase()
  const channel = client.channel(`restos-operational:${locationId}`)
  const emit = (table) => (payload) => onChange?.({ ...payload, table: payload.table || table })

  channel
    .on('postgres_changes', {
      event: '*', schema: 'public', table: 'shift_close_events',
      filter: `location_id=eq.${locationId}`,
    }, emit('shift_close_events'))
    .on('postgres_changes', {
      event: 'UPDATE', schema: 'public', table: 'location_currencies',
      filter: `location_id=eq.${locationId}`,
    }, emit('location_currencies'))
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'orders',
      filter: `location_id=eq.${locationId}`,
    }, emit('orders'))
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'payments',
      filter: `location_id=eq.${locationId}`,
    }, emit('payments'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_table_links' }, emit('order_table_links'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_rounds' }, emit('order_rounds'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, emit('order_items'))
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'table_order_sessions',
    }, emit('table_order_sessions'))
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'inventory_availability_events',
      filter: `location_id=eq.${locationId}`,
    }, emit('inventory_availability_events'))
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'kitchen_void_requests',
      filter: `restaurant_id=eq.${restaurantId}`,
    }, emit('kitchen_void_requests'))
    .subscribe()

  return channel
}

export async function unsubscribeOperationalChanges(channel) {
  if (!channel || !supabase) return
  await supabase.removeChannel(channel)
}
