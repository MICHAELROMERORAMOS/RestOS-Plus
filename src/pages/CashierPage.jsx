import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { clearScopedToasts, showMessage, notify } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useState } from 'react'
import SplitBillModal from '../components/payments/SplitBillModal.jsx'
import CashierOrderReview, { CheckoutOrderDetails, ViewOrderButton } from '../components/payments/CashierOrderReview.jsx'
import PaymentMethodPicker, { paymentMethodLabel } from '../components/payments/PaymentMethodPicker.jsx'
import InvoiceCustomerFields, {
  invoiceCustomerFromOrders,
  validateInvoiceCustomer,
} from '../components/payments/InvoiceCustomerFields.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { cashAccounts, cashReviewKey, orderBalance } from '../lib/cashAccounts.js'
import { quickServiceIdentity } from '../lib/quickOrderIdentity.js'
import { orderNumberLabel } from '../lib/orderNumber.js'
import {
  createKitchenVoidRequest,
  listMyKitchenVoidRequestsForOrders,
} from '../services/voidAuthorizationService.js'
import { processOrderRefund } from '../services/refundService.js'

function money(value) {
  return Number(value || 0).toFixed(2)
}

function groupItems(group, { requestableOnly = false } = {}) {
  return (group?.orders || []).flatMap((order) => (
    (order.rounds || []).flatMap((round) => (
      (round.items || [])
        .filter((item) => !item.voided && (!requestableOnly || item.prepStatus !== 'delivered'))
        .map((item) => ({
          orderId: order.id,
          roundId: round.id,
          lineId: item.lineId,
          name: item.name,
          quantity: Number(item.quantity || 0),
          amount: Number(item.price || 0) * Number(item.quantity || 0),
        }))
    ))
  ))
}

export default function CashierPage() {
  const auth = useAuth()
  const {
    state,
    recordPayments,
    tableLabel,
    formatMoney,
    voidRequestsVersion,
    activeLocation,
    refreshOperationalData,
    refreshOperationalSummary,
  } = useRestaurant()

  const restaurantId = auth.userContext?.membership?.restaurant_id || null
  const canRequestUnpaidVoid = auth.can('orders.void.request_unpaid')
  const manualQuickIdentity = state.settings.allowPager !== false

  const [reviewKey, setReviewKey] = useState(null)
  const [splitSelection, setSplitSelection] = useState(null)
  const [chargeGroupKey, setChargeGroupKey] = useState(null)
  const [chargeAmount, setChargeAmount] = useState('')
  const [chargeMethod, setChargeMethod] = useState('card')
  const [chargeLabel, setChargeLabel] = useState('')
  const [chargeInvoiceCustomer, setChargeInvoiceCustomer] = useState(() => invoiceCustomerFromOrders([]))
  const [chargeBusy, setChargeBusy] = useState(false)
  const [myVoidRequests, setMyVoidRequests] = useState([])

  const [voidRequestGroupKey, setVoidRequestGroupKey] = useState(null)
  const [voidSelected, setVoidSelected] = useState({})
  const [voidReason, setVoidReason] = useState('')
  const [voidBusy, setVoidBusy] = useState(false)

  const [refundGroupKey, setRefundGroupKey] = useState(null)
  const [refundMethod, setRefundMethod] = useState('cash')
  const [refundReference, setRefundReference] = useState('')
  const [refundNote, setRefundNote] = useState('')
  const [refundBusy, setRefundBusy] = useState(false)


  const groups = useMemo(() => cashAccounts(state.orders).map((group) => {
    const order = group.orders[0]
    const label = group.orders.length > 1 ? `${group.orders.length} órdenes` : orderNumberLabel(order)
    let tableText = label
    if (group.tableIds.length) {
      tableText = `${group.tableIds.map((id) => tableLabel(id)).join(' + ')} · ${label}`
    } else if (order.mode === 'delivery') {
      tableText = `Domicilio · ${order.delivery?.customerName || 'Sin cliente'} · ${label}`
    } else if (order.mode === 'quick') {
      tableText = `Servicio rápido · ${quickServiceIdentity(order, { manual: manualQuickIdentity })} · ${label}`
    }
    return { ...group, tableText, reviewKey: cashReviewKey(group) }
  }), [state.orders, tableLabel, manualQuickIdentity])

  const reviewGroup = reviewKey ? groups.find(group => group.reviewKey === reviewKey) : null
  const reviewClosed = reviewKey && !reviewGroup
  const accountNotice = 'cashier:review:' + activeLocation?.id
  useEffect(() => {
    if (reviewClosed) {
      setReviewKey(null)
      notify('La cuenta cambió o ya se cerró. Revisa el listado de caja.', { tone: 'info', scope: accountNotice })
    } else if (reviewKey || chargeGroupKey || splitSelection || refundGroupKey || voidRequestGroupKey) {
      clearScopedToasts(accountNotice)
    }
  }, [reviewKey, reviewClosed, chargeGroupKey, splitSelection, refundGroupKey, voidRequestGroupKey, accountNotice])

  // One payment can settle a single order in a joined bill. Keep the remaining
  // orders available, but never carry the split over to a new table occupant.
  const splitGroup = splitSelection
    ? groups.find(group => group.key === splitSelection.key && !group.refundPending
      && group.orders.every(order => splitSelection.ids.has(order.serverId || order.id)))
    : null

  const chargeGroup = chargeGroupKey
    ? groups.find((group) => group.reviewKey === chargeGroupKey && !group.refundPending) || null
    : null

  const voidRequestGroup = voidRequestGroupKey
    ? groups.find((group) => group.key === voidRequestGroupKey) || null
    : null

  const refundGroup = refundGroupKey
    ? groups.find((group) => group.reviewKey === refundGroupKey && group.refundPending) || null
    : null

  useEffect(() => {
    if (splitSelection && !splitGroup) setSplitSelection(null)
    if (chargeGroupKey && !chargeGroup) setChargeGroupKey(null)
    if (refundGroupKey && !refundGroup) setRefundGroupKey(null)
  }, [splitSelection, splitGroup, chargeGroupKey, chargeGroup, refundGroupKey, refundGroup])

  const latestRequestByLine = useMemo(() => {
    const map = new Map()

    myVoidRequests.forEach((request) => {
      ;(request.items || []).forEach((item) => {
        const key = `${request.order_ref}:${item.lineId}`
        if (!map.has(key)) map.set(key, request)
      })
    })

    return map
  }, [myVoidRequests])

  async function refreshVoidRequests({ silent = false } = {}) {
    if (!restaurantId || !canRequestUnpaidVoid) {
      setMyVoidRequests([])
      return
    }

    const unpaidOrders = groups
      .filter((group) => group.paid <= 0.005)
      .flatMap((group) => group.orders)

    if (!unpaidOrders.length) {
      setMyVoidRequests([])
      return
    }

    try {
      const requests = await listMyKitchenVoidRequestsForOrders(
        restaurantId,
        unpaidOrders.map((order) => order.id),
      )
      setMyVoidRequests(requests)
    } catch (error) {
      if (!silent) showMessage(error?.message || 'No se pudieron consultar las solicitudes de anulación.')
    }
  }

  useEffect(() => {
    if (!restaurantId || !canRequestUnpaidVoid) return undefined

    refreshVoidRequests({ silent: true })
    return undefined
  }, [restaurantId, canRequestUnpaidVoid, groups.length, voidRequestsVersion])

  function allocateAcrossOrders(group, requestedAmount) {
    let remaining = Math.min(Number(requestedAmount || 0), group.balance)
    const allocations = []

    for (const order of group.orders) {
      if (remaining <= 0.005) break

      const balance = orderBalance(order)
      if (balance <= 0.005) continue

      const amount = Math.min(balance, remaining)
      allocations.push({ orderId: order.id, amount })
      remaining -= amount
    }

    return allocations
  }

  function chargeFull(group) {
    setReviewKey(null)
    setChargeGroupKey(group.reviewKey)
    setChargeAmount(money(group.balance))
    setChargeMethod('card')
    setChargeLabel('Cuenta completa.')
    setChargeInvoiceCustomer(invoiceCustomerFromOrders(group.orders))
  }

  function chargeCustom(group) {
    setReviewKey(null)
    setChargeGroupKey(group.reviewKey)
    setChargeAmount(money(group.balance / 2))
    setChargeMethod('card')
    setChargeLabel('Pago por importe.')
    setChargeInvoiceCustomer(invoiceCustomerFromOrders(group.orders))
  }

  function openSplit(group) {
    setReviewKey(null)
    setSplitSelection({ key: group.key, ids: new Set(group.orders.map(order => order.serverId || order.id)) })
  }

  function closeCharge() {
    if (chargeBusy) return
    setChargeGroupKey(null)
    setChargeAmount('')
  }

  async function confirmPayment() {
    if (!chargeGroup || chargeBusy) return

    const amount = Number(String(chargeAmount).replace(',', '.'))
    if (!Number.isFinite(amount) || amount <= 0) return showMessage('Introduce un importe válido.')
    if (amount > chargeGroup.balance + 0.005) return showMessage('El importe supera el saldo pendiente.')

    const allocations = allocateAcrossOrders(chargeGroup, amount)
    if (!allocations.length) return showMessage('No hay saldo pendiente para cobrar.')

    const customerResult = validateInvoiceCustomer(chargeInvoiceCustomer)
    if (!customerResult.ok) return showMessage(customerResult.message)

    setChargeBusy(true)
    const result = await recordPayments(allocations, chargeMethod, customerResult.customer)
    setChargeBusy(false)
    if (!result.ok) return showMessage(result.message)
    closeCharge()
    notify('Pago registrado.')
  }

  function openRefund(group) {
    setReviewKey(null)
    setRefundGroupKey(group.reviewKey)
    setRefundMethod('cash')
    setRefundReference('')
    setRefundNote('')
  }

  function closeRefund() {
    if (refundBusy) return
    setRefundGroupKey(null)
    setRefundReference('')
    setRefundNote('')
  }

  async function confirmRefund() {
    if (!refundGroup || refundBusy) return

    const refundableOrders = refundGroup.orders.filter((order) => (
      Number(order.refundDue || 0) > 0.005
      && order.serverId
    ))

    if (!refundableOrders.length) {
      return showMessage('No se encontró una orden sincronizada con reembolso pendiente.')
    }

    setRefundBusy(true)
    try {
      for (const order of refundableOrders) {
        await processOrderRefund({
          orderServerId: order.serverId,
          amount: Number(order.refundDue || 0),
          method: refundMethod,
          reference: refundReference.trim(),
          note: refundNote.trim(),
        })
      }

      setRefundGroupKey(null)
      setRefundReference('')
      setRefundNote('')

      if (activeLocation?.id) {
        await Promise.all([
          refreshOperationalData(activeLocation),
          refreshOperationalSummary(activeLocation),
        ])
      }

      notify('Reembolso registrado correctamente.')
    } catch (error) {
      showMessage(error?.message || 'No se pudo registrar el reembolso.')
    } finally {
      setRefundBusy(false)
    }
  }

  function openVoidRequest(group) {
    if (!canRequestUnpaidVoid) return
    if (group.paid > 0.005) return showMessage('La cuenta ya tiene pagos. Debe usarse la anulación de cuenta completa con autorización.')

    setVoidRequestGroupKey(group.key)
    setVoidSelected({})
    setVoidReason('')
  }

  async function submitVoidRequest() {
    if (!voidRequestGroup || !restaurantId) return
    if (voidRequestGroup.paid > 0.005) {
      return showMessage('La cuenta ya tiene pagos y ya no puede enviarse a Cocina como anulación no pagada.')
    }

    const selectedItems = groupItems(voidRequestGroup, { requestableOnly: true })
      .filter((item) => voidSelected[`${item.orderId}:${item.lineId}`])

    if (!selectedItems.length) return showMessage('Selecciona al menos un producto.')
    if (voidReason.trim().length < 4) return showMessage('Escribe un motivo claro.')

    const byOrder = new Map()
    selectedItems.forEach((item) => {
      const list = byOrder.get(item.orderId) || []
      list.push(item)
      byOrder.set(item.orderId, list)
    })

    setVoidBusy(true)

    try {
      for (const [orderId, items] of byOrder.entries()) {
        await createKitchenVoidRequest({
          restaurantId,
          orderRef: orderId,
          tableLabel: voidRequestGroup.tableText,
          items,
          reason: voidReason.trim(),
        })
      }

      setVoidRequestGroupKey(null)
      setVoidSelected({})
      setVoidReason('')
      await refreshVoidRequests({ silent: true })
    } catch (error) {
      showMessage(error?.message || 'No se pudo enviar la solicitud a Cocina.')
    } finally {
      setVoidBusy(false)
    }
  }

  return (
    <section className="view active">
      <div className="hero">
        <div>
          <h2>Caja · Cobrar cuentas</h2>
          <p>Revisa el pedido y el saldo de cada cuenta antes de cobrar.</p>
        </div>
      </div>

      <div className="card cashier-accounts">
        <div className="list cashier-groups">
          {groups.length ? groups.map((group) => {
            const unpaid = group.paid <= 0.005 && group.refundDue <= 0.005
            const refundPending = group.refundPending

            return (
              <div className="row cashier-row cashier-group-row" key={group.key}>
                <div className="cashier-account-copy">
                  <b>{group.tableText}</b>
                  <small>Total {formatMoney(group.total)} · Pagado {formatMoney(group.paid)}</small>
                  <div className="cashier-account-preview">
                    <strong>{refundPending ? 'Reembolso' : 'Saldo'} {formatMoney(refundPending ? group.refundDue : group.balance)}</strong>
                    <ViewOrderButton group={group} onClick={() => setReviewKey(group.reviewKey)} />
                  </div>
                </div>

                <div className="cash-actions">
                  {refundPending ? (
                    <button className="btn danger-outline" onClick={() => openRefund(group)}>
                      Procesar reembolso
                    </button>
                  ) : (
                    <>
                      <button className="btn" onClick={() => chargeCustom(group)}>Pago por importe</button>
                      <button className="btn" onClick={() => openSplit(group)}>Dividir cuenta</button>
                      <button className="btn primary" onClick={() => chargeFull(group)}>
                        {unpaid ? 'Cobrar todo' : 'Cobrar saldo'}
                      </button>

                      {unpaid && canRequestUnpaidVoid && (
                        <button className="btn danger-outline" onClick={() => openVoidRequest(group)}>
                          Solicitar anulación
                        </button>
                      )}

                    </>
                  )}
                </div>
              </div>
            )
          }) : <div className="empty-block">No hay cuentas pendientes de cobro.</div>}
        </div>
      </div>

      {reviewGroup && (
        <CashierOrderReview
          group={reviewGroup}
          formatMoney={formatMoney}
          onClose={() => setReviewKey(null)}
          onFull={() => chargeFull(reviewGroup)}
          onCustom={() => chargeCustom(reviewGroup)}
          onSplit={() => openSplit(reviewGroup)}
          onRefund={() => openRefund(reviewGroup)}
        />
      )}

      {refundGroup && (
        <ModalFrame className="modal open payment-checkout-modal" onClick={closeRefund}>
          <div className="modal-card cashier-payment-modal payment-checkout-card" onClick={(event) => event.stopPropagation()}>
            <div className="payment-checkout-header">
              <div>
                <span className="payment-checkout-kicker">REEMBOLSO</span>
                <h3>{refundGroup.tableText}</h3>
                <p>Pendiente por devolver {formatMoney(refundGroup.refundDue)}</p>
              </div>
              <button className="payment-close" disabled={refundBusy} onClick={closeRefund}>×</button>
            </div>

            <CheckoutOrderDetails orders={refundGroup.orders} formatMoney={formatMoney} />
            <Feedback tone="warning" className="cashier-refund-notice">
              Registra esta operación únicamente después de devolver realmente el dinero al cliente.
              Al completarla, el reembolso dejará de bloquear el cierre de turno.
            </Feedback>

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div><span>IMPORTE</span><b>Valor a devolver</b></div>
              </div>
              <div className="payment-amount-field">
                <span>{state.settings.currency || ''}</span>
                <input value={money(refundGroup.refundDue)} readOnly />
              </div>
            </div>

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div><span>MÉTODO</span><b>{paymentMethodLabel(refundMethod)}</b></div>
              </div>
              <PaymentMethodPicker value={refundMethod} onChange={setRefundMethod} disabled={refundBusy} />
            </div>

            <div className="payment-checkout-section">
              <div className="grid two settings-form cashier-refund-details">
                <label>
                  <span>Referencia (opcional)</span>
                  <input
                    value={refundReference}
                    disabled={refundBusy}
                    onChange={(event) => setRefundReference(event.target.value)}
                    placeholder="Ej. comprobante o referencia bancaria"
                  />
                </label>
                <label>
                  <span>Nota (opcional)</span>
                  <input
                    value={refundNote}
                    disabled={refundBusy}
                    onChange={(event) => setRefundNote(event.target.value)}
                    placeholder="Ej. devolución por factura anulada"
                  />
                </label>
              </div>
            </div>

            <div className="payment-checkout-footer cashier-refund-footer">
              <div className="payment-confirm-summary">
                <small>{paymentMethodLabel(refundMethod)}</small>
                <strong>{formatMoney(refundGroup.refundDue)}</strong>
              </div>
              <button className="btn primary payment-confirm-button" disabled={refundBusy} onClick={confirmRefund}>
                {refundBusy ? 'Registrando reembolso…' : 'Confirmar reembolso'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      {chargeGroup && (
        <ModalFrame className="modal open payment-checkout-modal" onClick={closeCharge}>
          <div className="modal-card cashier-payment-modal payment-checkout-card" onClick={(event) => event.stopPropagation()}>
            <div className="payment-checkout-header">
              <div>
                <span className="payment-checkout-kicker">COBRO EN CAJA</span>
                <h3>{chargeGroup.tableText}</h3>
                <p>{chargeLabel || `Saldo pendiente ${formatMoney(chargeGroup.balance)}`}</p>
              </div>
              <button className="payment-close" disabled={chargeBusy} onClick={closeCharge}>×</button>
            </div>

            <div className="order-payment-totals payment-checkout-totals">
              <div><span>Total cuenta</span><strong>{formatMoney(chargeGroup.total)}</strong></div>
              <div><span>Ya pagado</span><strong>{formatMoney(chargeGroup.paid)}</strong></div>
              <div className="balance"><span>Saldo pendiente</span><strong>{formatMoney(chargeGroup.balance)}</strong></div>
            </div>
            <CheckoutOrderDetails orders={chargeGroup.orders} formatMoney={formatMoney} />

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div><span>PASO 1</span><b>Valor a cobrar</b></div>
                <div className="order-payment-shortcuts">
                  <button className="mini" type="button" disabled={chargeBusy} onClick={() => setChargeAmount(money(chargeGroup.balance / 2))}>½ saldo</button>
                  <button className="mini" type="button" disabled={chargeBusy} onClick={() => setChargeAmount(money(chargeGroup.balance))}>Saldo completo</button>
                </div>
              </div>
              <div className="payment-amount-field">
                <span>{state.settings.currency || ''}</span>
                <input
                  inputMode="decimal"
                  value={chargeAmount}
                  disabled={chargeBusy}
                  onChange={(event) => setChargeAmount(event.target.value)}
                />
              </div>
            </div>

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div><span>PASO 2</span><b>Método de pago</b></div>
              </div>
              <PaymentMethodPicker value={chargeMethod} onChange={setChargeMethod} disabled={chargeBusy} />
            </div>

            <div className="payment-checkout-section">
              <div className="payment-checkout-section-head">
                <div><span>PASO 3</span><b>Datos de facturación</b></div>
                <small>Opcional · consumidor final si no se activa</small>
              </div>
              <InvoiceCustomerFields
                value={chargeInvoiceCustomer}
                onChange={setChargeInvoiceCustomer}
                disabled={chargeBusy}
              />
            </div>

            <div className="payment-checkout-footer">
              <button className="btn payment-split-button" type="button" disabled={chargeBusy} onClick={() => { closeCharge(); openSplit(chargeGroup) }}>
                ✂ Dividir cuenta
              </button>
              <div className="payment-confirm-summary">
                <small>{paymentMethodLabel(chargeMethod)}</small>
                <strong>{formatMoney(Number(String(chargeAmount || 0).replace(',', '.')) || 0)}</strong>
              </div>
              <button className="btn primary payment-confirm-button" disabled={chargeBusy} onClick={confirmPayment}>
                {chargeBusy ? 'Registrando cobro…' : 'Confirmar y generar factura'}
              </button>
            </div>
          </div>
        </ModalFrame>
      )}

      {splitGroup && (
        <SplitBillModal
          orders={splitGroup.orders}
          tableText={splitGroup.tableText}
          orderDetails={<CheckoutOrderDetails orders={splitGroup.orders} formatMoney={formatMoney} />}
          initialInvoiceCustomer={invoiceCustomerFromOrders(splitGroup.orders)}
          onClose={() => setSplitSelection(null)}
        />
      )}

      {voidRequestGroup && (
        <ModalFrame className="modal open" onClick={() => !voidBusy && setVoidRequestGroupKey(null)}>
          <div className="modal-card controlled-void-card" onClick={(event) => event.stopPropagation()}>
            <div className="section-title">
              <div>
                <h3>⚠ Solicitar anulación a Cocina</h3>
                <p className="muted">{voidRequestGroup.tableText} · cuenta sin pagos</p>
              </div>
              <button className="btn" disabled={voidBusy} onClick={() => setVoidRequestGroupKey(null)}>×</button>
            </div>

            <div className="void-request-product-list">
              {groupItems(voidRequestGroup, { requestableOnly: true }).map((item) => {
                const key = `${item.orderId}:${item.lineId}`
                const requestState = latestRequestByLine.get(key)

                return (
                  <label className="void-request-product" key={key}>
                    <input
                      type="checkbox"
                      disabled={requestState?.status === 'pending'}
                      checked={Boolean(voidSelected[key])}
                      onChange={() => setVoidSelected((current) => ({ ...current, [key]: !current[key] }))}
                    />
                    <span>
                      <b>{item.quantity} × {item.name}</b>
                      <small>
                        {formatMoney(item.amount)}
                        {requestState?.status === 'pending' ? ' · Pendiente Cocina' : ''}
                      </small>
                    </span>
                  </label>
                )
              })}
            </div>

            <label className="controlled-void-reason">
              <span>Motivo *</span>
              <textarea
                value={voidReason}
                onChange={(event) => setVoidReason(event.target.value)}
                placeholder="Explica por qué se solicita la anulación"
              />
            </label>

            <button className="btn primary full" disabled={voidBusy} onClick={submitVoidRequest}>
              {voidBusy ? 'Enviando…' : 'Enviar solicitud a Cocina'}
            </button>
          </div>
        </ModalFrame>
      )}

    </section>
  )
}
