import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { showMessage, notify } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useState } from 'react'
import SplitBillModal from '../components/payments/SplitBillModal.jsx'
import PaymentMethodPicker, { paymentMethodLabel } from '../components/payments/PaymentMethodPicker.jsx'
import InvoiceCustomerFields, {
  invoiceCustomerFromOrders,
  validateInvoiceCustomer,
} from '../components/payments/InvoiceCustomerFields.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { cashAccounts, orderBalance } from '../lib/cashAccounts.js'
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

  const [splitGroupKey, setSplitGroupKey] = useState(null)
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
    const label = orderNumberLabel(order)
    let tableText = label
    if (group.tableIds.length) {
      tableText = `${group.tableIds.map((id) => tableLabel(id)).join(' + ')} · ${label}`
    } else if (order.mode === 'delivery') {
      tableText = `Domicilio · ${order.delivery?.customerName || 'Sin cliente'} · ${label}`
    } else if (order.mode === 'quick') {
      tableText = `Servicio rápido · ${quickServiceIdentity(order, { manual: manualQuickIdentity })} · ${label}`
    }
    return { ...group, tableText }
  }), [state.orders, tableLabel, manualQuickIdentity])

  const splitGroup = splitGroupKey
    ? groups.find((group) => group.key === splitGroupKey) || null
    : null

  const chargeGroup = chargeGroupKey
    ? groups.find((group) => group.key === chargeGroupKey) || null
    : null

  const voidRequestGroup = voidRequestGroupKey
    ? groups.find((group) => group.key === voidRequestGroupKey) || null
    : null

  const refundGroup = refundGroupKey
    ? groups.find((group) => group.key === refundGroupKey) || null
    : null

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
    setChargeGroupKey(group.key)
    setChargeAmount(money(group.balance))
    setChargeMethod('card')
    setChargeLabel('Cuenta completa.')
    setChargeInvoiceCustomer(invoiceCustomerFromOrders(group.orders))
  }

  function chargeCustom(group) {
    setChargeGroupKey(group.key)
    setChargeAmount(money(group.balance / 2))
    setChargeMethod('card')
    setChargeLabel('Pago por importe.')
    setChargeInvoiceCustomer(invoiceCustomerFromOrders(group.orders))
  }

  function closeCharge() {
    if (chargeBusy) return
    setChargeGroupKey(null)
    setChargeAmount('')
  }

  async function confirmPayment() {
    if (!chargeGroup) return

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
    setRefundGroupKey(group.key)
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
          <p>Cobra mesas, servicios rápidos y domicilios; la factura puede quedar a consumidor final o a nombre del cliente.</p>
        </div>
      </div>

      <div className="card">
        <div className="list cashier-groups">
          {groups.length ? groups.map((group) => {
            const unpaid = group.paid <= 0.005 && group.refundDue <= 0.005
            const refundPending = group.refundPending

            return (
              <div className="row cashier-row cashier-group-row" key={group.key}>
                <div className="cashier-account-copy">
                  <b>{group.tableText}</b>
                  <small>
                    Cuenta única · {group.orders.length} {group.orders.length === 1 ? 'orden interna' : 'órdenes internas'}
                    {' · '}Total {formatMoney(group.total)} · Pagado {formatMoney(group.paid)}
                  </small>
                  {refundPending && <span className="void-request-state rejected">Reembolso pendiente {formatMoney(group.refundDue)}</span>}
                </div>

                <div className="cash-actions">
                  {refundPending ? (
                    <>
                      <strong>Reembolso {formatMoney(group.refundDue)}</strong>
                      <button className="btn danger-outline" onClick={() => openRefund(group)}>
                        Procesar reembolso
                      </button>
                    </>
                  ) : (
                    <>
                      <strong>Saldo {formatMoney(group.balance)}</strong>
                      <button className="btn" onClick={() => chargeCustom(group)}>Pago por importe</button>
                      <button className="btn" onClick={() => setSplitGroupKey(group.key)}>Dividir cuenta</button>
                      <button className="btn primary" onClick={() => chargeFull(group)}>Cobrar todo</button>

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
              <button className="btn payment-split-button" type="button" disabled={chargeBusy} onClick={() => { closeCharge(); setSplitGroupKey(chargeGroup.key) }}>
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
          initialInvoiceCustomer={invoiceCustomerFromOrders(splitGroup.orders)}
          onClose={() => setSplitGroupKey(null)}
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
