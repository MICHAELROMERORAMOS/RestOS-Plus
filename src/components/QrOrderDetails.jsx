import { Feedback } from '../components/Feedback.jsx'
import React, { useEffect, useRef } from 'react'
import { confirmedTotal, requestTotal, visitTime } from '../lib/qrVisit.js'

const requestStatusLabel = (status) => ({
  pending: 'Pendiente de confirmación',
  reviewed: 'Confirmado · enviado a preparación',
  rejected: 'Solicitud rechazada',
  sent: 'Enviado a preparación',
  new: 'Recibido en cocina',
  preparing: 'En preparación',
  ready: 'Listo para entregar',
  served: 'Entregado',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
})[status] || 'Actualizando estado'


export function Receipt({ snapshot, price, timezone, onRefresh, error }) {
  const requests = snapshot?.requests || []
  return <section className="qr-order-tracking" aria-live="polite">
    <div className="qr-order-tracking-head">
      <div><small className="qr-section-eyebrow">ESTA VISITA</small><h2>Mis pedidos</h2></div>
      <button type="button" className="qr-refresh" onClick={onRefresh}>Actualizar</button>
    </div>
    {error && <Feedback tone="error">{error}</Feedback>}
    {snapshot?.orderClosed && <div className="qr-tracking-closed">Visita finalizada. El historial de este dispositivo está disponible hasta 48 horas desde su activación.</div>}
    {!requests.length && <p className="qr-tracking-empty">No hay solicitudes para esta visita en este navegador.</p>}
    {requests.length > 0 && <div className="qr-confirmed"><span>Total confirmado</span><strong>{price(confirmedTotal(requests))}</strong></div>}
    {requests.map((r, i) => <article className="qr-tracking-request" key={r.id}>
      <div className="qr-tracking-request-head">
        <b>Solicitud {requests.length - i}</b><small>{visitTime(r.createdAt, timezone)}</small>
      </div>
      {r.status !== 'reviewed' && <p className={'qr-progress ' + r.status}>{requestStatusLabel(r.status)}</p>}
      {r.items.map((item, index) => <div className="qr-tracking-item" key={index}>
        <span>{item.quantity} × {item.name}
          {item.servedQuantity > 0 && item.servedQuantity < item.quantity && <em> · {item.servedQuantity} de {item.quantity} entregados</em>}
        </span>
        {r.status === 'reviewed' && <small className={'qr-progress ' + item.status}>{requestStatusLabel(item.status)}</small>}
      </div>)}
      <div className="qr-tracking-total"><span>{r.status === 'reviewed' ? 'Confirmado' : r.status === 'pending' ? 'Por confirmar' : 'Sin cargo'}</span>
        <b>{price(r.status === 'rejected' ? 0 : r.status === 'pending' ? r.total : requestTotal(r))}</b></div>
    </article>)}
    <p className="qr-tracking-privacy">Solo incluye tus solicitudes en este dispositivo. El personal puede ayudarte con la cuenta completa de la mesa.</p>
  </section>
}

export function Quantity({ product, quantity, adjust, blocked = false }) {
  return <div className="qr-cart-controls">
    <button type="button" aria-label={'Quitar ' + product.name} disabled={!quantity} onClick={() => adjust(product.id, -1)}>−</button>
    <span aria-live="polite">{quantity}</span>
    <button type="button" aria-label={'Agregar ' + product.name} disabled={blocked || quantity >= 20} onClick={() => adjust(product.id, 1)}>+</button>
  </div>
}

export function CartDialog({ title, summary, price, adjust, allergies, close, send, sending, disabled, error, children }) {
  const dialog = useRef(null)
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="qr-cart-modal" aria-labelledby="qr-summary" onCancel={event => {
    event.preventDefault()
    if (!sending) close()
  }}>
    <div className="qr-cart-heading">
      <div><small>{title}</small><h2 id="qr-summary">Revisa tu pedido</h2></div>
      <button type="button" disabled={sending} className="qr-refresh" aria-label="Cerrar carrito" onClick={close}>×</button>
    </div>
    <div className="qr-cart-body">
      {summary.items.map(item => <article key={item.id}>
        <span><b>{item.name}</b>
          {item.blocked ? <small role="alert">No disponible o incompatible. Retíralo para continuar.</small> : <small>{price(item.price)} por unidad</small>}
        </span>
        <b>{item.blocked ? '—' : price(item.price * item.quantity)}</b>
        <Quantity product={item} quantity={item.quantity} adjust={adjust} blocked={item.blocked} />
      </article>)}
      {allergies.length > 0 && <Feedback tone="warning">Alergias declaradas · {allergies.join(', ')}. Consulta al personal antes de pedir.</Feedback>}
      {summary.items.length > 25 && <Feedback tone="warning">Puedes enviar hasta 25 productos diferentes en cada solicitud.</Feedback>}
      {children}
      <p className="qr-explain">El personal revisará tu solicitud antes de enviarla a preparación. Solo se cobrarán los productos confirmados.</p>
    </div>
    <div className="qr-cart-end">
      {error && <Feedback tone="error">{error}</Feedback>}
      <div className="qr-guest-total"><span>Total estimado</span><strong>{price(summary.total)}</strong></div>
      <div className="qr-cart-actions">
        <button type="button" disabled={sending} className="qr-refresh" onClick={close}>Seguir eligiendo</button>
        <button type="button" disabled={disabled || sending || !summary.valid} className="qr-submit" onClick={send}>{sending ? 'Enviando…' : 'Enviar solicitud'}</button>
      </div>
    </div>
  </dialog>
}
