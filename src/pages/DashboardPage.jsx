import React, { useMemo, useRef, useState } from 'react'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { receivablesByService } from '../lib/cashAccounts.js'
import { orderNumberLabel } from '../lib/orderNumber.js'
import './DashboardPage.css'

const services = { table: 'Mesas', quick: 'Para llevar', delivery: 'Domicilios' }
const tableStates = {
  refund_due: 'Reembolso',
  ready: 'Listo para entregar',
  pay: 'Por cobrar',
  waiting_food: 'Pagada · en preparación',
  occupied: 'Cuenta abierta',
  opening: 'En apertura',
  reserved: 'Reservada',
}
const icons = {
  table: <path d="M5 8h14l2 5H3l2-5Zm0 5-1 7m15-7 1 7M8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3M7 16h10" />,
  quick: <path d="M5 7h14l1 13H4L5 7Zm4 2V6a3 3 0 0 1 6 0v3" />,
  delivery: <><path d="M5 17H3V5h11v12H9m5-9h4l3 5v4h-1m-4 0h-2m0-4h7M3 9h4" /><circle cx="7" cy="17" r="2" /><circle cx="18" cy="17" r="2" /></>,
  wallet: <path d="M19 8V5a1 1 0 0 0-1.2-1L5 6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h15V8H4m16 4h-4a2 2 0 0 0 0 4h4m-3-2h.1" />,
  orders: <path d="M5 3l2 1.5L9.5 3 12 4.5 14.5 3 17 4.5 19 3v18l-2-1.5-2.5 1.5-2.5-1.5L9.5 21 7 19.5 5 21V3Zm4 6h6m-6 4h6" />,
  sales: <path d="M3 4v16h18M7 14l4-5 4 3 6-7m-5 0h5v5" />,
  kitchen: <path d="M6 17v-4a4 4 0 0 1 1-8 6 6 0 0 1 10 0 4 4 0 0 1 1 8v4H6Zm0 0v4h12v-4m-8 0-1-5m5 5 1-5" />,
  stock: <path d="m3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5" />,
  qr: <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4m-7 4h3m4 0h.1M21 14h.1" />,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
}

function Icon({ name }) {
  return <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>
}

function AccountList({ accounts }) {
  const { tableLabel, formatMoney } = useRestaurant()
  return (
    <ul className="dash-accounts">
      {accounts.map(account => {
        const first = account.orders[0]
        const location = account.tableIds.map(id => tableLabel(id)).join(' + ')
        const orders = account.orders.map(order => orderNumberLabel(order, { pending: 'Sin enviar' })).join(' · ')
        return (
          <li key={account.key}>
            <span>
              <b>{location || orders}</b>
              {location && <small>{orders}</small>}
              {first.mode === 'quick' && first.pager && <small>Turno {first.pager}</small>}
              {account.paid > 0.005 && <small>Abonado {formatMoney(account.paid)}</small>}
            </span>
            <strong>{formatMoney(account.balance)}</strong>
          </li>
        )
      })}
    </ul>
  )
}

function Collections({ onNavigate }) {
  const auth = useAuth()
  const { state, formatMoney, currencyCode } = useRestaurant()
  const due = useMemo(() => receivablesByService(state.orders), [state.orders])
  const [expanded, setExpanded] = useState(null)
  return (
    <>
      <section className="dash-collection" aria-label="Cuentas por cobrar">
        <div className="dash-total">
          <h2><Icon name="wallet" />Por cobrar <small>{currencyCode}</small></h2>
          <div aria-live="polite" aria-atomic="true">
            <strong>{formatMoney(due.balance)}</strong>
            <span>{due.count === 1 ? '1 cuenta pendiente' : due.count + ' cuentas pendientes'}</span>
          </div>
          {auth.can('payments.create') && (
            <button type="button" onClick={() => onNavigate('cashier')}>Ir a caja <Icon name="arrow" /></button>
          )}
        </div>
        <div className="dash-services">
          <div className="dash-columns dash-labels" aria-hidden="true">
            <span>Servicio</span><span>Cuentas</span><span>Saldo</span>
          </div>
          {Object.entries(services).map(([mode, label]) => {
            const { accounts, balance } = due.services[mode]
            const open = expanded === mode && accounts.length > 0
            return (
              <div className={'dash-service dash-' + mode} key={mode}>
                <button type="button" className="dash-columns" disabled={!accounts.length}
                  aria-expanded={open} aria-controls={open ? 'dash-list-' + mode : undefined}
                  aria-label={label + ', ' + accounts.length + (accounts.length === 1 ? ' cuenta, ' : ' cuentas, ') + formatMoney(balance)}
                  onClick={() => setExpanded(open ? null : mode)}>
                  <span><i><Icon name={mode} /></i>{label}</span>
                  <span>{accounts.length}</span>
                  <strong>{formatMoney(balance)}</strong>
                  {accounts.length > 0 && <Icon name="down" />}
                </button>
                {open && <div id={'dash-list-' + mode}><AccountList accounts={accounts} /></div>}
              </div>
            )
          })}
        </div>
      </section>
      {due.refundCount > 0 && (
        <div className="dash-refund" role="status">
          <span>{due.refundCount} {due.refundCount === 1 ? 'reembolso pendiente' : 'reembolsos pendientes'}</span>
          <b>{formatMoney(due.refundDue)}</b>
        </div>
      )}
    </>
  )
}

function DemoTools() {
  const { resetDemo, state } = useRestaurant()
  const dialog = useRef(null)
  return (
    <details className="dash-demo">
      <summary>Actividad de la demo</summary>
      {state.activity.slice(-5).reverse().map((entry, i) => <p key={i}>{entry}</p>)}
      <button type="button" className="btn" onClick={() => dialog.current.showModal()}>Restablecer demo</button>
      <dialog ref={dialog} aria-labelledby="dash-reset-title">
        <h3 id="dash-reset-title">¿Restablecer la demo?</h3>
        <p>Se borrarán los pedidos y datos de demostración de este navegador.</p>
        <form method="dialog">
          <button className="btn" autoFocus>Cancelar</button>
          <button className="btn primary" onClick={() => resetDemo()}>Restablecer</button>
        </form>
      </dialog>
    </details>
  )
}

export default function DashboardPage({ onNavigate, onOpenTable, onNewOrder }) {
  const auth = useAuth()
  const {
    state, activeLocation, operationalReadyLocationId, remoteLoading, remoteError, refreshRemoteData,
    getTableVisualStatus, formatMoney, operationalSummary, menuStations,
  } = useRestaurant()

  // Never show cached figures under the name of a branch that is still loading.
  if (!auth.isDesignMode && (remoteLoading || !activeLocation || operationalReadyLocationId !== activeLocation.id)) {
    return (
      <section className="view active dashboard">
        <div className="card" role="status">
          {remoteLoading ? 'Cargando resumen…' : (
            <>
              <p>{remoteError ? 'No se pudo cargar el resumen de la sucursal.' : 'Selecciona una sucursal para ver el resumen.'}</p>
              <button type="button" className="btn" onClick={() => refreshRemoteData(activeLocation?.id)}>Volver a cargar</button>
            </>
          )}
        </div>
      </section>
    )
  }

  const activeTables = state.tables.filter(table => table.active !== false)
  const zones = new Map(state.zones.filter(zone => zone.active !== false).map(zone => [zone.id, zone.name]))
  const priority = Object.keys(tableStates)
  const busyTables = activeTables.map(table => ({ table, status: getTableVisualStatus(table.id) }))
    .filter(({ status }) => status !== 'free')
    .sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status))
  const occupied = busyTables.filter(({ status }) => !['opening', 'reserved'].includes(status)).length
  const activeOrders = state.orders.filter(order => !['closed', 'cancelled', 'merged'].includes(order.status))
  const canOrder = auth.can('orders.create')
  const canSeeTables = auth.can('tables.view')
  const actions = [
    [canSeeTables && canOrder, 'table', 'Tomar pedido', onNewOrder],
    [canOrder, 'quick', 'Para llevar', () => onNavigate('quick-service')],
    [canOrder, 'delivery', 'Domicilios', () => onNavigate('deliveries')],
    [canOrder || auth.can('tables.manage') || auth.can('payments.create'), 'qr', 'Pedidos QR', () => onNavigate('qr-orders')],
    [auth.can('kitchen.view') && menuStations.some(s => s.stationType === 'kitchen' && s.active !== false), 'kitchen', 'Cocina', () => onNavigate('kitchen')],
    [auth.can('inventory.view'), 'stock', 'Inventario', () => onNavigate('inventory')],
  ].filter(([allowed]) => allowed)

  return (
    <section className="view active dashboard">
      <Collections key={activeLocation?.id} onNavigate={onNavigate} />
      <section className="dash-metrics" aria-label="Operación de la sucursal">
        <div>
          <span><Icon name="sales" />Ventas del turno {operationalSummary.shiftNumber ? <small>#{operationalSummary.shiftNumber}</small> : null}</span>
          <strong>{formatMoney(state.sales)}</strong>
        </div>
        <div><span><Icon name="orders" />Pedidos activos</span><strong>{activeOrders.length}</strong></div>
        <div><span><Icon name="table" />Mesas ocupadas</span><strong>{occupied} <small>/ {activeTables.length}</small></strong></div>
      </section>
      <div className="dash-bottom">
        <section className="dash-panel dash-floor">
          <header>
            <h3>Estado del salón</h3>
            {canSeeTables && <button type="button" onClick={() => onNavigate('tables')}>Ver mesas <Icon name="arrow" /></button>}
          </header>
          {busyTables.length ? (
            <div className="dash-tables">
              {busyTables.slice(0, 8).map(({ table, status }) => (
                <button type="button" key={table.id} className={'dash-seat dash-seat-' + status}
                  disabled={!canOrder || !canSeeTables} onClick={() => onOpenTable(table.id)}>
                  <b>{table.name}</b>
                  <small>{zones.get(table.zoneId) || 'Sin área'}</small>
                  <span>{tableStates[status] || 'Ocupada'}</span>
                </button>
              ))}
            </div>
          ) : <p>{activeTables.length ? 'Todas las mesas están libres.' : 'Aún no hay mesas configuradas.'}</p>}
        </section>
        {actions.length > 0 && (
          <section className="dash-panel">
            <header><h3>Accesos rápidos</h3></header>
            <div className="dash-actions">
              {actions.map(([, icon, label, action]) => (
                <button type="button" key={icon} onClick={action}><Icon name={icon} />{label}</button>
              ))}
            </div>
          </section>
        )}
      </div>
      {auth.isDesignMode && <DemoTools />}
    </section>
  )
}
