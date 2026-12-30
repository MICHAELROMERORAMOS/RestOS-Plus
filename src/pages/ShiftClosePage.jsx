import React, { useEffect, useRef, useState } from 'react'
import { Feedback } from '../components/Feedback.jsx'
import { askConfirmation, publicMessage } from '../lib/userFeedback.js'
import { useAuth } from '../context/AuthContext.jsx'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { closeCurrentShift, loadShiftWorkspace, loadShiftHistoryBefore } from '../services/shiftService.js'

function formatDateTime(value, timezone) {
  if (!value) return '—'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  const options = { dateStyle: 'medium', timeStyle: 'short' }
  try { return new Intl.DateTimeFormat('es', { ...options, timeZone: timezone || 'UTC' }).format(date) }
  catch { return new Intl.DateTimeFormat('es', { ...options, timeZone: 'UTC' }).format(date) }
}

const reasons = {
  busy: 'Hay otra operación en curso. Espera un momento, actualiza el turno y vuelve a confirmar.',
  pending: 'Aparecieron operaciones pendientes. Resuélvelas antes de cerrar.',
  changed: 'Los datos del turno cambiaron desde tu confirmación. Revisa los nuevos importes y confirma nuevamente.',
}
const modeNames = { table: 'Mesa', counter: 'Pedido rápido', takeaway: 'Para llevar', kiosk: 'Pedido rápido', delivery: 'Domicilio' }

function PaymentBreakdown({ shift, money }) {
  const methods = [
    ['Efectivo', shift.cashTotal, shift.cashRefundTotal],
    ['Tarjeta', shift.cardTotal, shift.cardRefundTotal],
    ['Transferencias / Nequi', shift.transferTotal, shift.transferRefundTotal],
    ['Otros métodos', shift.otherTotal, shift.otherRefundTotal],
  ]
  return <div className="shift-payments">
    <div className="shift-payment-head"><span>Método de pago</span><span>Cobros</span><span>Devoluciones</span><span>Neto</span></div>
    {methods.map(([name, paid, refund]) => <div className="shift-payment-row" key={name}>
      <strong>{name}</strong><span><small>Cobros</small>{money(paid)}</span><span><small>Devuelto</small>{money(refund)}</span><b><small>Neto</small>{money(paid-refund)}</b>
    </div>)}
    <div className="shift-payment-row shift-payment-total"><strong>Total</strong><span><small>Cobros</small>{money(shift.salesTotal)}</span><span><small>Devuelto</small>{money(shift.refundTotal)}</span><b><small>Neto</small>{money(shift.netSalesTotal)}</b></div>
  </div>
}

function PendingOperations({ blockers, money, date, canNavigate, onNavigate }) {
  const b = blockers
  const actions = (view, label) => canNavigate(view) && <button className="btn shift-action" onClick={() => onNavigate(view)}>{label}</button>
  const summary = [
    ['Pedidos activos',b.activeOrders], ['Productos sin entregar',b.pendingQuantity || b.pendingKitchenBarItems],
    ['Cuentas por cobrar',b.unpaidOrders], ['Mesas ocupadas',b.occupiedTables],
    ['Mesas en toma de pedido',b.tableOrderSessions], ['Reembolsos por realizar',b.refundDueOrders],
    ['Solicitudes QR',b.qrPending], ['Solicitudes de atención',b.attentionPending],
  ].filter(([,n])=>n>0)
  return <>
    <Feedback tone="warning">Completa las operaciones pendientes antes de cerrar el turno. No se cancelarán pedidos ni se registrarán cobros automáticamente.</Feedback>
    <div className="shift-summary-list">
      {summary.map(([label,count])=><div key={label} className="shift-summary-item"><span>{label}</span><b>{count}</b></div>)}
      {b.unpaidOrders>0 && <div className="shift-summary-item"><span>Total por cobrar</span><b>{money(b.unpaidTotal)}</b></div>}
      {b.refundDueOrders>0 && <div className="shift-summary-item"><span>Total por devolver</span><b>{money(b.refundDueTotal)}</b></div>}
    </div>
    <div className="shift-pending-list">
      {b.orders.map(o=>{
        const mode=modeNames[o.service_mode] || 'Pedido'
        const view=o.service_mode==='table'?'tables':o.service_mode==='delivery'?'deliveries':'quick-service'
        const orderMoney=(amount)=>money(amount,o.currency_code)
        return <article className="shift-pending-card" key={o.id}>
          <div className="shift-pending-heading"><div><b>{o.table_label || mode} · #{o.preparation_order_number || o.order_number}</b><small>{date(o.opened_at)}</small></div><span className="badge">{o.active ? 'Activo' : 'Reembolso'}</span></div>
          <div className="shift-pending-chips">
            {Number(o.balance)>0.005 && <span>Por cobrar <b>{orderMoney(o.balance)}</b></span>}
            {Number(o.refund_due)>0.005 && <span>Por devolver <b>{orderMoney(o.refund_due)}</b></span>}
            {Number(o.pending_quantity)>0 && <span>Sin entregar <b>{o.pending_quantity}</b></span>}
            {Number(o.ready_quantity)>0 && <span>Listos <b>{o.ready_quantity}</b></span>}
          </div>
          <div className="shift-pending-actions">
            {o.active && actions(view, view==='tables'?'Ir a mesas':view==='deliveries'?'Ir a domicilios':'Ir a servicio rápido')}
            {(Number(o.balance)>0.005 || Number(o.refund_due)>0.005) && actions('cashier','Ir a caja')}
          </div>
        </article>
      })}
      {b.orderDetailCount>b.orders.length && <Feedback tone="info">Se muestran los {b.orders.length} pedidos más antiguos de {b.orderDetailCount}. Actualiza al resolverlos para ver los demás.</Feedback>}
      {b.sessions.map(s=><article className="shift-pending-card" key={s.table_id}>
        <div className="shift-pending-heading"><div><b>{s.table_label || 'Mesa'}</b><small>En toma de pedido · {date(s.opened_at)}</small></div></div>
        {actions('tables','Revisar mesa')}
      </article>)}
      {b.tableOrderSessions>b.sessions.length && <Feedback tone="info">Hay {b.tableOrderSessions-b.sessions.length} mesas adicionales en toma de pedido.</Feedback>}
      {b.qrRequests.map(q=><article className="shift-pending-card" key={q.id}>
        <div className="shift-pending-heading"><div><b>{q.table_label || 'Mesa'} · Solicitud QR</b><small>{date(q.opened_at)}</small></div><b>{money(q.total)}</b></div>
        {actions('qr-orders','Revisar solicitud')}
      </article>)}
      {b.attentionRequests.map(a=><article className="shift-pending-card" key={a.id}>
        <div className="shift-pending-heading"><div><b>{a.table_label || 'Mesa'} · {({call_waiter:'Llamar mesero',request_drink:'Solicitar bebida',request_bill:'Solicitar cuenta'})[a.action] || 'Atención'}</b><small>{date(a.opened_at)}</small></div></div>
        {actions('qr-orders','Revisar atención')}
      </article>)}
      {b.attentionPending>b.attentionRequests.length && <Feedback tone="info">Hay {b.attentionPending-b.attentionRequests.length} solicitudes de atención adicionales.</Feedback>}
      {b.qrPending>b.qrRequests.length && <Feedback tone="info">Hay {b.qrPending-b.qrRequests.length} solicitudes QR adicionales.</Feedback>}
    </div>
  </>
}

export default function ShiftClosePage({ onNavigate, canNavigate = () => false }) {
  const auth = useAuth()
  const { activeLocation, formatMoney, refreshOperationalSummary, operationalSummary } = useRestaurant()
  const restaurantId = auth.userContext?.membership?.restaurant_id || null
  const locationId = activeLocation?.id
  const canClose = auth.can('shifts.close')
  const [shift, setShift] = useState(null)
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [closing, setClosing] = useState(false)
  const [valid, setValid] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [lastClosed, setLastClosed] = useState(null)
  const limit = 10
  const [more, setMore] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const paging = useRef(false)
  const [expanded, setExpanded] = useState(null)
  const alive = useRef(true)
  const epoch = useRef(0)
  const busy = useRef(false)
  const reading = useRef(false)
  const scope = useRef('')
  const key = restaurantId + ':' + locationId
  scope.current = key
  const money = (amount, code = shift?.currencyCode) => formatMoney(Number(amount || 0), code)
  const date = (value) => formatDateTime(value, shift?.timezone)

  function setWorkspace(data) {
    setShift(data.currentShift)
    setHistory(data.history)
    setMore(data.history.length===limit)
    setValid(Boolean(data.currentShift?.snapshot && data.currentShift.status==='open'))
  }
  async function refresh(nextLimit = limit, { keepError = false, force = false } = {}) {
    if (!restaurantId || !locationId || auth.isDesignMode) { setLoading(false); return null }
    if (reading.current && !force) return null
    const id = ++epoch.current
    reading.current = true
    setLoading(true)
    setValid(false)
    if (!keepError) setError('')
    try {
      const data = await loadShiftWorkspace(restaurantId, locationId, nextLimit)
      if (alive.current && scope.current===key && id===epoch.current) { setWorkspace(data); return data }
    } catch (err) {
      if (alive.current && scope.current===key && id===epoch.current) setError(publicMessage(err,'No se pudo consultar el turno. Actualiza para volver a intentar.'))
    } finally {
      if (alive.current && scope.current===key && id===epoch.current) { reading.current=false; setLoading(false) }
    }
    return null
  }
  useEffect(() => {
    alive.current = true
    reading.current = false
    busy.current = false
    setShift(null); setHistory([]); setLastClosed(null); setNote(''); setExpanded(null); setMore(false); setLoadingHistory(false); paging.current=false; setClosing(false)
    void refresh(10,{force:true})
    return () => { alive.current=false; epoch.current++ }
  }, [key, auth.isDesignMode])
  // Existing branch channel updates the summary after a close elsewhere. No polling.
  useEffect(() => {
    if (shift && operationalSummary?.shiftNumber && operationalSummary.shiftNumber > shift.shiftNumber && !busy.current) {
      setLastClosed(null)
      setNote('')
      void refresh(limit, {force:true})
    }
  }, [operationalSummary?.shiftNumber, shift?.shiftNumber])

  async function loadOlder() {
    if (paging.current || loading || closing || !history.length) return
    paging.current=true
    setLoadingHistory(true)
    const requestEpoch=epoch.current
    try {
      const rows=await loadShiftHistoryBefore(restaurantId,locationId,history[history.length-1].shiftNumber,limit)
      if (alive.current && scope.current===key && requestEpoch===epoch.current) {
        setHistory(items=>[...items,...rows.filter(row=>!items.some(item=>item.id===row.id))])
        setMore(rows.length===limit)
      }
    } catch (err) {
      if (alive.current && scope.current===key) setError(publicMessage(err,'No se pudo consultar el historial anterior.'))
    } finally {
      if (alive.current && scope.current===key) { paging.current=false; setLoadingHistory(false) }
    }
  }

  async function closeShift() {
    if (!shift?.snapshot || !valid || loading || reading.current || busy.current || !canClose || !shift.blockers.canClose) return
    const expected = shift
    busy.current = true
    setClosing(true)
    try {
      const confirmed = await askConfirmation(
        `¿Cerrar el turno #${expected.shiftNumber} de ${activeLocation.name}?\n\nCobros: ${money(expected.salesTotal)}\nReembolsos: ${money(expected.refundTotal)}\nNeto: ${money(expected.netSalesTotal)}\nEfectivo neto registrado: ${money(expected.cashTotal-expected.cashRefundTotal)}\nPagos: ${expected.paymentCount} · Facturas: ${expected.invoiceCount}\n\nConfirma después de verificar la caja. Se abrirá un nuevo turno con sus contadores en cero. Los documentos y ventas anteriores se conservarán.`,
        { title:'Cerrar turno', confirmLabel:'Confirmar cierre', cancelLabel:'Volver', tone:'warning' }
      )
      if (!confirmed || !alive.current || scope.current!==key) return
      setError('')
      const data = await closeCurrentShift(restaurantId, locationId, expected, note.trim())
      if (!alive.current || scope.current!==key) return
      if (!data.ok) {
        setError(reasons[data.reason] || 'No se pudo cerrar el turno. Actualiza y vuelve a intentarlo.')
        if (data.currentShift) { setShift(data.currentShift); setValid(Boolean(data.currentShift.snapshot)) }
        else { await refresh(limit,{keepError:true,force:true}) }
        return
      }
      setLastClosed(data.closedShift); setNote('')
      if (data.currentShift) {
        setShift(data.currentShift); setValid(Boolean(data.currentShift.snapshot))
        setHistory(items=>[data.closedShift,...items.filter(x=>x.id!==data.closedShift?.id)].filter(Boolean))
      } else await refresh(limit,{force:true})
      void refreshOperationalSummary(activeLocation)
    } catch (err) {
      if (!alive.current || scope.current!==key) return
      setValid(false)
      setError(publicMessage(err,'No se pudo verificar el cierre. Actualiza antes de volver a intentarlo.'))
      // A network response can be lost after commit. Verify the exact confirmed
      // shift; never replay the closure against the next shift.
      const result = await refresh(limit,{keepError:true,force:true})
      const closed = result?.history.find(x=>x.id===expected.id)
      if (closed && alive.current && scope.current===key) {
        setLastClosed(closed); setNote(''); setError('')
        void refreshOperationalSummary(activeLocation)
      }
    } finally {
      if (alive.current && scope.current===key) { busy.current=false; setClosing(false) }
    }
  }
  if (auth.isDesignMode) return <section className="view active"><div className="hero"><h2>Cierre de turno</h2></div><Feedback tone="info">Inicia sesión con una cuenta autorizada para consultar o cerrar un turno.</Feedback></section>
  const available=valid && shift?.blockers.canClose
  return <section className="view active shift-close-view">
    <div className="hero"><div><h2>Cierre de turno</h2><p>{activeLocation?.name || 'Sucursal'}</p></div><button className="btn" onClick={()=>refresh()} disabled={loading||closing}>{loading?'Actualizando…':'Actualizar'}</button></div>
    {error && <Feedback tone="error">{error}</Feedback>}
    {lastClosed && <Feedback tone="success">Turno #{lastClosed.shiftNumber} cerrado por {lastClosed.closedByName || 'un usuario autorizado'}. Turno actual: #{shift?.shiftNumber || '—'}.</Feedback>}
    {!shift ? <div className="card empty-block">{loading?'Cargando turno…':'No se pudo consultar el turno actual.'}</div> : <>
      <div className="grid stats shift-kpis" aria-busy={loading}>
        <div className="card stat"><span className="label">Turno abierto</span><strong>#{shift.shiftNumber}</strong><small>{date(shift.openedAt)} · {shift.openedByName}</small></div>
        <div className="card stat"><span className="label">Ventas netas · {shift.currencyCode}</span><strong>{money(shift.netSalesTotal)}</strong><small>{money(shift.salesTotal)} cobrados · {money(shift.refundTotal)} devueltos</small></div>
        <div className="card stat"><span className="label">Facturas emitidas</span><strong>{shift.invoiceCount}</strong><small>{shift.paymentCount} pagos · {shift.refundCount} reembolsos</small></div>
        <div className="card stat"><span className="label">Pedidos cerrados</span><strong>{shift.completedOrderCount}</strong><small>Durante este turno</small></div>
      </div>
      <div className="grid two section-gap shift-columns">
        <div className="card"><div className="section-title"><h3>Cuadre de pagos</h3></div>
          <PaymentBreakdown shift={shift} money={money}/>
          <div className="shift-cash"><span>Efectivo neto registrado</span><strong>{money(shift.cashTotal-shift.cashRefundTotal)}</strong><small>Compara con la caja física, considerando el fondo de apertura y otros movimientos de efectivo.</small></div>
        </div>
        <div className="card"><div className="section-title"><h3>Validación del cierre</h3><span className={`badge ${available?'ok-badge':''}`}>{!valid?'Por verificar':available?'Listo':'Bloqueado'}</span></div>
          {shift.blockers.canClose ? <Feedback tone={valid?'success':'info'}>{valid?'No hay operaciones pendientes. Verifica la caja para cerrar.':'Actualiza la información antes de cerrar.'}</Feedback> : <PendingOperations blockers={shift.blockers} money={money} date={date} canNavigate={canNavigate} onNavigate={onNavigate}/>}
          <label className="shift-note"><span>Nota de cierre (opcional)</span><textarea rows="3" maxLength={1000} value={note} onChange={event=>setNote(event.target.value)} placeholder="Observaciones de caja o del turno" disabled={closing}/></label>
          {!canClose && <Feedback tone="info">Tu rol permite consultar, pero no cerrar turnos.</Feedback>}
          <button className="btn primary full shift-close-button" disabled={loading||closing||!canClose||!available} onClick={closeShift}>{closing?'Verificando cierre…':`Cerrar turno #${shift.shiftNumber}`}</button>
        </div>
      </div>
      <div className="card section-gap"><div className="section-title"><h3>Historial de cierres</h3></div>
        {history.length ? <div className="shift-history">{history.map(item=><div className="shift-history-entry" key={item.id}>
          <div className="shift-history-row"><div><b>Turno #{item.shiftNumber}</b><small>{date(item.openedAt)} – {date(item.closedAt)}</small></div><div><small>Cerrado por</small><b>{item.closedByName || '—'}</b></div><div><small>Pagos / facturas</small><b>{item.paymentCount} / {item.invoiceCount}</b></div><div><small>Ventas netas · {item.currencyCode}</small><strong>{money(item.netSalesTotal,item.currencyCode)}</strong></div><button className="btn" aria-expanded={expanded===item.id} onClick={()=>setExpanded(expanded===item.id?null:item.id)}>{expanded===item.id?'Ocultar':'Ver detalle'}</button></div>
          {expanded===item.id && <div className="shift-history-detail"><PaymentBreakdown shift={item} money={amount=>money(amount,item.currencyCode)}/><div className="shift-history-meta"><span>Abierto por <b>{item.openedByName}</b></span><span>Pedidos cerrados <b>{item.completedOrderCount}</b></span><span>Reembolsos <b>{item.refundCount}</b></span></div>{item.closeNote && <div className="shift-history-note"><b>Nota:</b> {item.closeNote}</div>}</div>}
        </div>)}</div> : <div className="empty-inline">Todavía no hay turnos cerrados.</div>}
        {more && <button className="btn shift-more" disabled={loading||closing||loadingHistory} onClick={loadOlder}>{loadingHistory?'Cargando…':'Ver cierres anteriores'}</button>}
      </div>
    </>}
  </section>
}
