import { supabase } from '../lib/supabase.js'

function requireSupabase() {
  if (!supabase) throw new Error('Supabase no está configurado.')
  return supabase
}

function toTimestamp(value) {
  if (!value) return null
  const parsed = new Date(value).getTime()
  return Number.isFinite(parsed) ? parsed : null
}

function mapBlockers(raw) {
  return {
    canClose: Boolean(raw?.can_close),
    pendingKitchenBarItems: Number(raw?.pending_kitchen_bar_items || 0),
    unpaidOrders: Number(raw?.unpaid_orders || 0),
    activeOrders: Number(raw?.active_orders || 0),
    occupiedTables: Number(raw?.occupied_tables || 0),
    tableOrderSessions: Number(raw?.table_order_sessions || 0),
    quickOrders: Number(raw?.quick_orders || 0),
    deliveryOrders: Number(raw?.delivery_orders || 0),
    refundDueOrders: Number(raw?.refund_due_orders || 0),
    qrPending: Number(raw?.qr_pending || 0),
    attentionPending: Number(raw?.attention_pending || 0),
    pendingQuantity: Number(raw?.pending_quantity || 0),
    unpaidTotal: Number(raw?.unpaid_total || 0),
    refundDueTotal: Number(raw?.refund_due_total || 0),
    orderDetailCount: Number(raw?.order_detail_count || 0),
    orders: Array.isArray(raw?.orders) ? raw.orders : [],
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    qrRequests: Array.isArray(raw?.qr_requests) ? raw.qr_requests : [],
    attentionRequests: Array.isArray(raw?.attention_requests) ? raw.attention_requests : [],
  }
}

function mapShift(raw) {
  if (!raw) return null
  return {
    id: raw.id,
    snapshot: raw.snapshot || null,
    timezone: raw.timezone || null,
    currencyCode: raw.currency_code,
    shiftNumber: Number(raw.shift_number || 0),
    status: raw.status,
    openedAt: toTimestamp(raw.opened_at),
    openedByName: raw.opened_by_name || 'Inicio automático',
    closedAt: toTimestamp(raw.closed_at),
    closedByName: raw.closed_by_name || null,
    closeNote: raw.close_note || '',
    salesTotal: Number(raw.sales_total || 0),
    refundTotal: Number(raw.refund_total || 0),
    netSalesTotal: Number(raw.net_sales_total ?? raw.sales_total ?? 0),
    paymentCount: Number(raw.payment_count || 0),
    refundCount: Number(raw.refund_count || 0),
    cashTotal: Number(raw.cash_total || 0),
    cashRefundTotal: Number(raw.cash_refund_total || 0),
    cardTotal: Number(raw.card_total || 0),
    cardRefundTotal: Number(raw.card_refund_total || 0),
    transferTotal: Number(raw.transfer_total || 0),
    transferRefundTotal: Number(raw.transfer_refund_total || 0),
    otherTotal: Number(raw.other_total || 0),
    otherRefundTotal: Number(raw.other_refund_total || 0),
    invoiceCount: Number(raw.invoice_count || 0),
    completedOrderCount: Number(raw.completed_order_count || 0),
    blockers: mapBlockers(raw.blockers),
  }
}

export async function loadShiftWorkspace(restaurantId, locationId, limit = 10) {
  const { data, error } = await requireSupabase().rpc('get_shift_workspace', {
    p_restaurant_id: restaurantId, p_location_id: locationId, p_limit: limit,
  })
  if (error) throw error
  return {
    currentShift: mapShift(data?.current_shift),
    history: Array.isArray(data?.history) ? data.history.map(mapShift) : [],
  }
}

export async function closeCurrentShift(restaurantId, locationId, shift, note = '') {
  if (!shift?.id || !shift?.snapshot) throw new Error('Actualiza el turno antes de cerrarlo.')
  const { data, error } = await requireSupabase().rpc('close_shift_checked', {
    p_restaurant_id: restaurantId, p_location_id: locationId,
    p_shift_id: shift.id, p_snapshot: shift.snapshot, p_note: note || null,
  })
  if (error) throw error
  return {
    ok: data?.ok === true, reason: data?.reason,
    alreadyClosed: Boolean(data?.already_closed),
    closedShift: mapShift(data?.closed_shift), currentShift: mapShift(data?.current_shift),
  }
}

export async function loadShiftHistoryBefore(restaurantId, locationId, before, limit = 10) {
  const { data, error } = await requireSupabase().rpc('load_shift_history_before', {
    p_restaurant_id: restaurantId, p_location_id: locationId, p_before: before, p_limit: limit,
  })
  if (error) throw error
  return Array.isArray(data) ? data.map(mapShift) : []
}
