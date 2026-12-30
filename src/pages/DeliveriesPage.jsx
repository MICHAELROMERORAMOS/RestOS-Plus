import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { showMessage, askConfirmation } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext.jsx'
import { useRestaurant, orderBalance, orderTotal } from '../context/RestaurantContext.jsx'
import DeliveredOrderModal, { isPaidAndDelivered } from '../components/orders/DeliveredOrderModal.jsx'
import { orderNumberLabel } from '../lib/orderNumber.js'
import { loadOperationalHistory } from '../services/operationalService.js'
import {
  findCustomerByPhone,
  normalizePhone,
  upsertCustomerByPhone,
} from '../services/customerService.js'

const emptyForm = {
  customerName: '',
  address: '',
  phone: '',
  email: '',
  neighborhood: '',
  city: '',
}

function prepStatus(order) {
  const items = (order.rounds || []).flatMap((round) => round.items || []).filter((item) => !item.voided)
  if (!items.length) return 'SIN ENVIAR'
  if (items.every((item) => ['ready', 'delivered'].includes(item.prepStatus))) return 'LISTO PARA DESPACHAR'
  if (items.some((item) => item.prepStatus === 'preparing')) return 'EN PREPARACIÓN'
  return 'RECIBIDO'
}

export default function DeliveriesPage({ onStartDelivery, onOpenDelivery }) {
  const auth = useAuth()
  const {
    state,
    formatMoney,
    activeLocation,
    tableDrafts,
    releaseEmptyDeliveryOrder,
  } = useRestaurant()
  const restaurantId = auth.userContext?.membership?.restaurant_id || null

  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [lookupStatus, setLookupStatus] = useState('idle')
  const [matchedCustomer, setMatchedCustomer] = useState(null)
  const [saving, setSaving] = useState(false)
  const [releasingOrderId, setReleasingOrderId] = useState(null)
  const [showHistory, setShowHistory] = useState(false)
  const [historyOrders, setHistoryOrders] = useState([])
  const [historyCursor, setHistoryCursor] = useState(null)
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(false)

  const completedDeliveries = useMemo(() => (
    auth.isDesignMode
      ? state.orders.filter((order) => order.mode === 'delivery' && isPaidAndDelivered(order, orderBalance))
      : historyOrders
  ), [auth.isDesignMode, state.orders, historyOrders])

  const deliveries = useMemo(
    () => state.orders
      .filter((order) => (
        order.mode === 'delivery'
        && !['closed', 'cancelled', 'merged'].includes(order.status)
        && !isPaidAndDelivered(order, orderBalance)
      ))
      .slice()
      .sort((a, b) => (b.created || 0) - (a.created || 0)),
    [state.orders],
  )

  useEffect(() => {
    if (!showForm || !restaurantId) return undefined

    const normalized = normalizePhone(form.phone)
    if (normalized.length < 5) {
      setLookupStatus('idle')
      setMatchedCustomer(null)
      return undefined
    }

    let cancelled = false
    const timer = window.setTimeout(async () => {
      setLookupStatus('searching')

      try {
        const customer = await findCustomerByPhone(restaurantId, form.phone)
        if (cancelled) return

        if (customer) {
          setMatchedCustomer(customer)
          setLookupStatus('found')
          setForm((current) => ({
            ...current,
            customerName: customer.full_name || '',
            address: customer.address || '',
            email: customer.email || '',
            neighborhood: customer.neighborhood || '',
            city: customer.city || '',
          }))
        } else {
          setMatchedCustomer(null)
          setLookupStatus('new')
        }
      } catch {
        if (cancelled) return
        setMatchedCustomer(null)
        setLookupStatus('error')
      }
    }, 350)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [showForm, restaurantId, form.phone])

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function openNewDelivery() {
    setForm(emptyForm)
    setMatchedCustomer(null)
    setLookupStatus('idle')
    setShowForm(true)
  }

  async function loadHistory({ reset = false } = {}) {
    if (auth.isDesignMode) {
      setHistoryLoaded(true)
      return
    }
    if (!restaurantId || !activeLocation?.id || historyLoading) return

    setHistoryLoading(true)
    try {
      const result = await loadOperationalHistory(restaurantId, activeLocation.id, {
        mode: 'delivery',
        before: reset ? null : historyCursor,
        limit: 50,
      })

      setHistoryOrders((current) => {
        if (reset) return result.orders
        const byId = new Map(current.map((order) => [String(order.serverId || order.id), order]))
        result.orders.forEach((order) => byId.set(String(order.serverId || order.id), order))
        return Array.from(byId.values()).sort((left, right) => (
          (right.closedAt || right.created || 0) - (left.closedAt || left.created || 0)
        ))
      })
      setHistoryCursor(result.nextBefore)
      setHistoryHasMore(result.hasMore)
      setHistoryLoaded(true)
    } catch (error) {
      showMessage(error?.message || 'No se pudo cargar el historial de domicilios.')
    } finally {
      setHistoryLoading(false)
    }
  }

  function openHistory() {
    setShowHistory(true)
    loadHistory({ reset: true })
  }

  async function releaseDelivery(order) {
    const hasSentItems = (order.rounds || []).some((round) => (
      (round.items || []).some((item) => !item.voided)
    ))
    if (hasSentItems) {
      showMessage('Este domicilio ya tiene productos enviados y no puede liberarse como vacío.')
      return
    }

    const draftItems = tableDrafts[`delivery:${order.id}`]?.items || []
    const draftCount = draftItems.reduce(
      (sum, item) => sum + Math.max(0, Number(item.quantity || 0)),
      0,
    )
    const customerName = order.delivery?.customerName || `Domicilio #${order.id}`
    const message = draftCount > 0
      ? `${customerName} tiene ${draftCount} producto${draftCount === 1 ? '' : 's'} sin enviar. Si liberas el domicilio, ese borrador se eliminará. ¿Deseas continuar?`
      : `¿Deseas liberar el domicilio de ${customerName}? Todavía no tiene productos enviados.`

    if (!await askConfirmation(message, { title: 'Liberar domicilio', confirmLabel: 'Liberar domicilio', tone: 'warning' })) return

    setReleasingOrderId(order.id)
    try {
      const result = await releaseEmptyDeliveryOrder(order.id)
      if (!result?.ok) {
        showMessage(result?.message || 'No se pudo liberar el domicilio.')
      }
    } finally {
      setReleasingOrderId(null)
    }
  }

  async function submit(event) {
    event.preventDefault()

    const required = ['customerName', 'address', 'phone', 'neighborhood', 'city']
    if (required.some((field) => !String(form[field] || '').trim())) {
      return showMessage('Completa nombre, dirección, celular, barrio y ciudad.')
    }

    if (form.email && !/^\S+@\S+\.\S+$/.test(form.email.trim())) {
      return showMessage('El correo electrónico no parece válido.')
    }

    if (!restaurantId) {
      return showMessage('No se encontró el restaurante activo.')
    }

    setSaving(true)

    try {
      const customer = await upsertCustomerByPhone(restaurantId, {
        full_name: form.customerName,
        phone: form.phone,
        email: form.email,
        address: form.address,
        neighborhood: form.neighborhood,
        city: form.city,
      })

      if (!customer) throw new Error('No se pudo guardar el cliente.')

      const result = await onStartDelivery({
        ...form,
        customerId: customer.id,
      })

      if (!result?.ok) throw new Error(result?.message || 'No se pudo crear el domicilio.')

      setForm(emptyForm)
      setMatchedCustomer(null)
      setLookupStatus('idle')
      setShowForm(false)
    } catch (error) {
      showMessage(error?.message || 'No se pudo guardar el cliente o crear el domicilio.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="view active deliveries-view">
      <div className="hero deliveries-hero">
        <div>
          <h2>Domicilios</h2>
          <p>Busca al cliente por celular. Si ya existe, RestOS+ completa automáticamente sus datos.</p>
        </div>
        <div className="actions"><button className="btn" onClick={openHistory}>📦 Historial{historyLoaded || auth.isDesignMode ? ` (${completedDeliveries.length}${historyHasMore ? '+' : ''})` : ''}</button><button className="btn primary" onClick={openNewDelivery}>＋ Nuevo domicilio</button></div>
      </div>

      <div className="card">
        <div className="section-title">
          <div>
            <h3>Pedidos a domicilio</h3>
            <p className="muted">{deliveries.length} domicilio{deliveries.length === 1 ? '' : 's'} registrado{deliveries.length === 1 ? '' : 's'}</p>
          </div>
          <button className="btn" onClick={openHistory}>Ver entregados</button>
        </div>

        {deliveries.length ? (
          <div className="delivery-list">
            {deliveries.map((order) => {
              const customer = order.delivery || {}
              const balance = orderBalance(order)
              const hasSentItems = (order.rounds || []).some((round) => (
                (round.items || []).some((item) => !item.voided)
              ))
              const canRelease = !hasSentItems && (order.openedByMe || auth.can('tables.manage'))

              return (
                <article className="delivery-card" key={order.id}>
                  <div className="delivery-card-main">
                    <div className="delivery-card-icon">🚚</div>
                    <div>
                      <div className="delivery-card-title">
                        <h4>{customer.customerName || 'Cliente sin nombre'}</h4>
                        <span className="badge">{prepStatus(order)}</span>
                      </div>
                      <b className="delivery-address">{customer.address || 'Sin dirección'}</b>
                      <small>{customer.neighborhood || 'Sin barrio'} · {customer.city || 'Sin ciudad'}</small>
                      <small>📱 {customer.phone || 'Sin celular'}{customer.email ? ` · ✉ ${customer.email}` : ''}</small>
                      {customer.courier && (
                        <small className="delivery-courier-inline">
                          🛵 {customer.courier.name || 'Domiciliario'} · {customer.courier.company || 'Sin empresa'} · {customer.courier.phone || 'Sin teléfono'}
                        </small>
                      )}
                    </div>
                  </div>

                  <div className="delivery-card-meta">
                    <span>{orderNumberLabel(order)}</span>
                    <strong>{formatMoney(orderTotal(order), order.currencyCode)}</strong>
                    {balance > 0.005 && <small>Saldo {formatMoney(balance)}</small>}
                  </div>

                  <div className="delivery-card-actions">
                    <button className="btn" onClick={() => onOpenDelivery(order.id)}>Abrir pedido</button>
                    {canRelease && (
                      <button
                        className="btn delivery-release-btn"
                        onClick={() => releaseDelivery(order)}
                        disabled={releasingOrderId === order.id}
                      >
                        {releasingOrderId === order.id ? 'Liberando…' : 'Liberar domicilio'}
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="empty-block">Todavía no hay domicilios. Crea el primero con “Nuevo domicilio”.</div>
        )}
      </div>

      {showHistory && (
        <DeliveredOrderModal
          orders={completedDeliveries}
          onClose={() => setShowHistory(false)}
          formatMoney={formatMoney}
          loading={historyLoading}
          hasMore={!auth.isDesignMode && historyHasMore}
          onLoadMore={() => loadHistory({ reset: false })}
        />
      )}

      {showForm && (
        <ModalFrame className="modal open" onClick={() => !saving && setShowForm(false)}>
          <form className="modal-card delivery-form-card" onSubmit={submit} onClick={(event) => event.stopPropagation()}>
            <div className="section-title">
              <div>
                <h3>🚚 Nuevo domicilio</h3>
                <p className="muted">El celular identifica al cliente dentro del restaurante.</p>
              </div>
              <button type="button" className="btn" disabled={saving} onClick={() => setShowForm(false)}>×</button>
            </div>

            <div className="delivery-phone-lookup">
              <label>
                <span>Celular *</span>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(event) => updateField('phone', event.target.value)}
                  placeholder="Escribe el número para buscar"
                  autoFocus
                />
              </label>

              <div className={`customer-lookup-state ${lookupStatus}`}>
                {lookupStatus === 'idle' && 'Escribe el celular para buscar en Clientes.'}
                {lookupStatus === 'searching' && 'Buscando cliente…'}
                {lookupStatus === 'found' && `✓ Cliente encontrado: ${matchedCustomer?.full_name || ''}`}
                {lookupStatus === 'new' && 'Cliente nuevo. Se registrará automáticamente al continuar.'}
                {lookupStatus === 'error' && 'No se pudo consultar la base de clientes.'}
              </div>
            </div>

            <div className="delivery-form-grid">
              <label className="wide">
                <span>Nombre del cliente *</span>
                <input value={form.customerName} onChange={(event) => updateField('customerName', event.target.value)} placeholder="Nombre completo" />
              </label>

              <label className="wide">
                <span>Dirección *</span>
                <input value={form.address} onChange={(event) => updateField('address', event.target.value)} placeholder="Calle, carrera, número, apartamento..." />
              </label>

              <label>
                <span>Correo electrónico</span>
                <input type="email" value={form.email} onChange={(event) => updateField('email', event.target.value)} placeholder="Opcional" />
              </label>

              <label>
                <span>Barrio *</span>
                <input value={form.neighborhood} onChange={(event) => updateField('neighborhood', event.target.value)} placeholder="Barrio / zona" />
              </label>

              <label>
                <span>Ciudad *</span>
                <input value={form.city} onChange={(event) => updateField('city', event.target.value)} placeholder="Ciudad" />
              </label>
            </div>

            <Feedback tone="info">
              {matchedCustomer
                ? 'Puedes corregir los datos antes de continuar; los cambios actualizarán la ficha del cliente.'
                : 'Nombre, dirección, celular, barrio y ciudad son obligatorios. El correo es opcional.'}
            </Feedback>

            <button className="btn primary full" type="submit" disabled={saving}>
              {saving ? 'Guardando cliente…' : 'Continuar y agregar productos'}
            </button>
          </form>
        </ModalFrame>
      )}
    </section>
  )
}
