import React, { useState } from 'react'
import ModalFrame from '../ModalFrame.jsx'
import { preparationStationLabel } from '../../config/stations.js'
import { cashLineAmount } from '../../lib/cashAccounts.js'
import { orderNumberLabel } from '../../lib/orderNumber.js'
import './CashierOrderReview.css'

const preparation = { ready: 'Listo', delivered: 'Entregado', preparing: 'En preparación', pending: 'Pendiente' }

function OrderIcon() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

export function ViewOrderButton({ group, onClick }) {
  return (
    <button type="button" className="cash-view-order" onClick={onClick}
      aria-label={`Ver pedido · ${group.tableText}`} aria-haspopup="dialog">
      <OrderIcon /> Ver pedido
    </button>
  )
}

// Only the sent lines of this bill. Reviewing a ticket never claims a table,
// changes a draft, or grants order entry permissions to a cashier.
function OrderLines({ orders, formatMoney }) {
  return (
    <div className="cash-order-lines">
      {orders.map(order => (
        <section key={order.serverId || order.id}>
          {orders.length > 1 && <h4>{orderNumberLabel(order)}</h4>}
          {!order.rounds?.some(round => round.items?.length) &&
            <p className="muted">No hay productos registrados para esta orden.</p>}
          {order.rounds?.map((round, index) => !round.items?.length ? null : (
            <div className="cash-round" key={round.serverId || round.id || index}>
              <h5>Comanda {round.id || index + 1}</h5>
              <ul>
                {round.items.map((item, line) => (
                  <li key={item.lineId || line} className={item.voided ? 'cash-voided' : undefined}>
                    <div className="cash-line-heading">
                      <b><span>{item.quantity} × </span>{item.name}</b>
                      <strong>{item.voided ? 'Anulado' : formatMoney(cashLineAmount(item))}</strong>
                    </div>
                    {item.voided ? <small>Excluido del cobro</small> : (
                      <>
                        <small>
                          {formatMoney(item.price)} c/u
                          {item.station && ' · ' + preparationStationLabel(item.station)}
                          {' · '}{preparation[item.prepStatus] || 'Enviado'}
                        </small>
                        {item.note && <p className="cash-line-note">{item.note}</p>}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

// Also available after choosing a payment method, without unmounting form inputs.
export function CheckoutOrderDetails({ orders, formatMoney }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="cash-order-disclosure" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary><OrderIcon />{expanded ? 'Ocultar pedido' : 'Ver pedido'}</summary>
      {expanded && <OrderLines orders={orders} formatMoney={formatMoney} />}
    </details>
  )
}

export default function CashierOrderReview({ group, formatMoney, onClose, onFull, onCustom, onSplit, onRefund }) {
  return (
    <ModalFrame className="modal open cash-review" onClick={onClose}>
      <div className="modal-card cash-review-card" onClick={event => event.stopPropagation()}>
        <header className="payment-checkout-header">
          <div>
            <span className="payment-checkout-kicker">DETALLE DEL PEDIDO</span>
            <h3>{group.tableText}</h3>
          </div>
          <button type="button" className="payment-close" aria-label="Volver a caja" title="Volver a caja"
            onClick={onClose}>×</button>
        </header>
        <div className="cash-review-body" tabIndex={0} role="region" aria-label="Productos del pedido">
          <OrderLines orders={group.orders} formatMoney={formatMoney} />
        </div>
        <footer>
          <div className="cash-review-totals" aria-live="polite" aria-atomic="true">
            <div><span>Total cuenta</span><strong>{formatMoney(group.total)}</strong></div>
            <div><span>Pagado</span><strong>{formatMoney(group.paid)}</strong></div>
            <div className="cash-review-balance">
              <span>{group.refundPending ? 'Reembolso pendiente' : 'Saldo pendiente'}</span>
              <strong>{formatMoney(group.refundPending ? group.refundDue : group.balance)}</strong>
            </div>
          </div>
          {group.refundPending ? (
            <button type="button" className="btn danger-outline full" onClick={onRefund}>Procesar reembolso</button>
          ) : (
            <div className="cash-review-actions">
              <button type="button" className="btn" onClick={onCustom}>Pago por importe</button>
              <button type="button" className="btn" onClick={onSplit}>Dividir cuenta</button>
              <button type="button" className="btn primary" onClick={onFull}>
                {group.paid > 0.005 ? 'Cobrar saldo' : 'Cobrar todo'}
              </button>
            </div>
          )}
        </footer>
      </div>
    </ModalFrame>
  )
}
