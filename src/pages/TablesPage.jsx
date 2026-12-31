import { isAndroidTerminal } from '../lib/androidClient.js'
import { FeedbackIcon } from '../components/Feedback.jsx'
import ModalFrame from '../components/ModalFrame.jsx'
import { showMessage, askConfirmation } from '../lib/userFeedback.js'
import { subscribeQrChanges } from '../lib/qrChanges.js'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useRestaurant } from '../context/RestaurantContext.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { supabase } from '../lib/supabase.js'
import TableQrContextMenu from '../components/TableQrContextMenu.jsx'
import QrRotatingCodeQuickAccess from '../components/QrRotatingCodeQuickAccess.jsx'
import './TablesPageQr.css'

function formatTime(value) {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('es', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function shortName(value) {
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return ''
  if (parts.length === 1) return parts[0]
  return `${parts[0]} ${parts[1]}`
}

export default function TablesPage({ onOpenTable, onNavigate }) {
  const {
    state,
    activeLocation,
    getTableVisualStatus,
    formatMoney,
    orderTotal,
    tableSessionForTable,
    getTableDraftCount,
    canReleaseTableDraftSession,
    abandonTableDraftSession,
    canReleaseSettledTable,
    releaseSettledTable,
  } = useRestaurant()

  const terminal = isAndroidTerminal()
  const [zoneId, setZoneId] = useState(null)
  const [pendingTable, setPendingTable] = useState(null)
  const [openingTable, setOpeningTable] = useState(false)
  const [releasingTableId, setReleasingTableId] = useState(null)

  const auth = useAuth()
  const canManageQr = auth.can('orders.create') || auth.can('tables.manage') || auth.can('payments.create') || auth.can('settings.manage')
  const [qrContext, setQrContext] = useState(null)
  const [qrCodeOpen, setQrCodeOpen] = useState(false)
  const [qrPendingCounts, setQrPendingCounts] = useState({})
  const [qrOrderPermissions, setQrOrderPermissions] = useState({})
  const longPressTimer = useRef(null)
  const ignoreClickForTable = useRef(null)

  useEffect(() => {
    let mounted = true
    const locationId = activeLocation?.id
    setQrPendingCounts({})
    setQrContext(null)
    if (!locationId || !supabase) return undefined

    async function refreshQrCounts() {
      if (document.visibilityState === 'hidden') return
      const { data, error } = await supabase.rpc('get_table_qr_pending_counts', {
        p_location_id: locationId,
      })
      if (mounted && !error) setQrPendingCounts(data?.pendingByTable || {})
    }
    refreshQrCounts()
    const stop = subscribeQrChanges(supabase, 'qr:staff:' + locationId, refreshQrCounts)
    return () => {
      mounted = false
      stop()
    }
  }, [activeLocation?.id])

  useEffect(() => {
    let mounted = true
    setQrOrderPermissions({})
    const locationId = activeLocation?.id
    if (!locationId || !canManageQr) return undefined
    async function loadPermissions() {
      const { data, error } = await supabase.rpc('manage_qr_table_order_setting', {
        p_location_id: locationId,
      })
      if (mounted && !error) setQrOrderPermissions(data?.enabledByTable || {})
    }
    void loadPermissions()
    window.addEventListener('focus', loadPermissions)
    return () => { mounted = false; window.removeEventListener('focus', loadPermissions) }
  }, [activeLocation?.id, canManageQr])

  function cancelLongPress() {
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current)
    longPressTimer.current = null
  }

  function startLongPress(table, event) {
    if (!canManageQr || (event.pointerType === 'mouse' && event.button !== 0)) return
    cancelLongPress()
    ignoreClickForTable.current = null
    const { clientX, clientY } = event
    longPressTimer.current = window.setTimeout(() => {
      ignoreClickForTable.current = table.id
      showQrContext(table, clientX, clientY)
      longPressTimer.current = null
    }, 850)
  }

  useEffect(() => () => cancelLongPress(), [])

  function showQrContext(table, x, y) {
    if (!canManageQr) return
    setQrContext({
      table,
      position: {
        left: Math.max(12, Math.min(x, window.innerWidth - 335)),
        top: Math.max(12, Math.min(y, window.innerHeight - 365)),
      },
    })
  }

  const labels = {
    free: 'LIBRE',
    reserved: 'RESERVADA',
    occupied: 'OCUPADA',
    opening: 'TOMANDO PEDIDO',
    ready: 'PEDIDO LISTO',
    pay: 'POR COBRAR',
    waiting_food: 'PAGADA · ESPERANDO COMIDA',
    refund_due: 'REEMBOLSO PENDIENTE',
  }

  const activeZones = useMemo(
    () => state.zones
      .filter((zone) => zone.active !== false)
      .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)),
    [state.zones],
  )

  const selectedZone = activeZones.find(zone => zone.id === zoneId)
  const visibleZones = selectedZone ? [selectedZone] : activeZones

  const statusStyle = (status) => {
    if (status === 'free') return { borderColor: '#2f9e44', boxShadow: 'inset 0 0 0 1px #2f9e44' }
    if (status === 'reserved') return { borderColor: '#e0a800', boxShadow: 'inset 0 0 0 1px #e0a800' }
    if (status === 'occupied') return { borderColor: '#d64545', boxShadow: 'inset 0 0 0 1px #d64545' }
    if (status === 'opening') return { borderColor: '#2f6fed', boxShadow: 'inset 0 0 0 1px #2f6fed' }
    if (status === 'waiting_food') return { borderColor: '#5b6fc7', boxShadow: 'inset 0 0 0 1px #5b6fc7' }
    if (status === 'refund_due') return { borderColor: '#b84b4b', boxShadow: 'inset 0 0 0 1px #b84b4b' }
    return undefined
  }

  function tableTimeText(table, status) {
    if (status === 'opening') {
      const session = tableSessionForTable(table.id)
      const time = formatTime(session?.claimedAt)
      return time ? `Tomando pedido desde las ${time}` : 'Tomando pedido ahora'
    }

    const isOpen = ['occupied', 'ready', 'pay', 'waiting_food', 'refund_due'].includes(status)

    const relatedOrders = state.orders
      .filter((order) => order.mode === 'table' && (order.tableIds || []).includes(table.id))
      .sort((a, b) => (b.created || 0) - (a.created || 0))

    const openOrder = relatedOrders.find((order) => !['closed', 'cancelled', 'merged'].includes(order.status))
    const lastClosedOrder = relatedOrders.find((order) => order.status === 'closed' && order.closedAt)

    const value = isOpen
      ? (table.openedAt || openOrder?.created)
      : (table.releasedAt || lastClosedOrder?.closedAt)

    const time = formatTime(value)
    if (!time && terminal) return null
    if (!time) return isOpen ? 'Hora de apertura sin registrar' : 'Hora de liberación sin registrar'
    return isOpen ? `Abierta a las ${time}` : `Liberada a las ${time}`
  }

  function sentAccountTotal(tableId) {
    const relatedOrders = state.orders.filter((order) => (
      order.mode === 'table'
      && (order.tableIds || []).includes(tableId)
      && !['closed', 'cancelled', 'merged'].includes(order.status)
      && (order.rounds || []).some((round) => (
        (round.items || []).some((item) => !item.voided)
      ))
    ))

    if (!relatedOrders.length) return null
    return relatedOrders.reduce((sum, order) => sum + Number(orderTotal(order) || 0), 0)
  }

  async function openExistingOrClaimedTable(table) {
    const result = await onOpenTable(table.id, { confirmed: true })
    if (result?.ok === false && !result?.cancelled) {
      showMessage(result.message || 'No se pudo abrir la mesa.')
    }
    return result
  }

  function handleTableClick(table) {
    if (ignoreClickForTable.current === table.id) {
      ignoreClickForTable.current = null
      return
    }
    const status = getTableVisualStatus(table.id)
    const session = tableSessionForTable(table.id)

    if (status === 'free') {
      setPendingTable(table)
      return
    }

    if (status === 'opening' && !session?.claimedByMe) {
      showMessage('Esta mesa ya está siendo atendida por otro usuario.')
      return
    }

    openExistingOrClaimedTable(table)
  }

  async function releaseMyTable(table) {
    const session = tableSessionForTable(table.id)
    if (!canReleaseTableDraftSession(table.id)) {
      showMessage('No tienes permiso para liberar esta mesa.')
      return
    }

    const draftCount = getTableDraftCount(table.id)
    const isOwnSession = Boolean(session?.claimedByMe)

    let message = '¿Deseas liberar esta mesa? Aún no se ha enviado ningún pedido.'
    if (isOwnSession && draftCount > 0) {
      message = `Esta mesa tiene ${draftCount} producto${draftCount === 1 ? '' : 's'} sin enviar. Si la liberas, ese borrador se eliminará. ¿Deseas continuar?`
    } else if (!isOwnSession) {
      message = `Esta mesa está siendo atendida por ${session?.attendantName || 'otro usuario'} y todavía no tiene una orden enviada. Si la liberas, se cancelará esa toma de pedido. ¿Deseas continuar?`
    }

    if (!await askConfirmation(message, { title: 'Liberar mesa', confirmLabel: 'Liberar mesa', tone: 'warning' })) return

    setReleasingTableId(table.id)
    try {
      const result = await abandonTableDraftSession(table.id, { discardDraft: true })
      if (!result?.ok) {
        showMessage(result?.message || 'No se pudo liberar la mesa.')
      }
    } finally {
      setReleasingTableId(null)
    }
  }

  async function releaseClearTable(table) {
    if (!canReleaseSettledTable(table.id)) {
      showMessage('Esta mesa todavía tiene productos pendientes de entrega, saldo por cobrar o requiere revisión financiera.')
      return
    }

    if (!await askConfirmation(
      'Esta mesa ya no tiene productos pendientes de preparación o entrega ni saldo por cobrar. ¿Deseas liberarla?', { title: 'Liberar mesa', confirmLabel: 'Liberar mesa', tone: 'warning' })) return

    setReleasingTableId(table.id)
    try {
      const result = await releaseSettledTable(table.id)
      if (!result?.ok) {
        showMessage(result?.message || 'No se pudo liberar la mesa.')
      }
    } finally {
      setReleasingTableId(null)
    }
  }

  async function confirmOpenTable() {
    if (!pendingTable || openingTable) return
    setOpeningTable(true)
    try {
      const result = await onOpenTable(pendingTable.id, { confirmed: true })
      if (result?.ok) {
        setPendingTable(null)
      } else if (!result?.cancelled) {
        showMessage(result?.message || 'No se pudo abrir la mesa.')
      }
    } finally {
      setOpeningTable(false)
    }
  }

  return (
    <section className="view active">
      <div className="hero tables-hero">
        <div>
          <h2>Mesas y salones</h2>
          {terminal ? (canManageQr && <p>Mantén pulsada una mesa para ver sus opciones QR.</p>) :
          <p>Toca una mesa para abrir o continuar su pedido. Mantén presionada la mesa 1 segundo para abrir sus opciones y habilitar o bloquear pedidos QR del cliente.</p>}
        </div>
      </div>

      {terminal && activeZones.length > 1 && <div className="term-categories term-zones" role="group" aria-label="Salones">
        <button className={'term-category' + (!selectedZone ? ' active' : '')} aria-pressed={!selectedZone} onClick={() => setZoneId(null)}>Todos</button>
        {activeZones.map(zone => <button key={zone.id} className={'term-category' + (zone === selectedZone ? ' active' : '')}
          aria-pressed={zone === selectedZone} onClick={() => setZoneId(zone.id)}>{zone.name}</button>)}
      </div>}

      {!activeZones.length && (
        <div className="card">
          <div className="empty-inline">
            No hay mesas configuradas. Ve a Configuración → Salones / áreas y mesas para crear la distribución del restaurante.
          </div>
        </div>
      )}

      {visibleZones.map((zone) => {
        const tables = state.tables.filter((table) => table.active !== false && table.zoneId === zone.id)

        return (
          <div className="card section-gap" key={zone.id}>
            <div className="section-title">
              <h3>{zone.name}</h3>
              <span className="badge">{tables.length} {tables.length === 1 ? 'mesa' : 'mesas'}</span>
            </div>

            {tables.length ? (
              <div className="tables">
                {tables.map((table) => {
                  const status = getTableVisualStatus(table.id)
                  const time = tableTimeText(table, status)
                  const sentTotal = sentAccountTotal(table.id)
                  const draftCount = getTableDraftCount(table.id)
                  const session = tableSessionForTable(table.id)
                  const blockedByOther = status === 'opening' && !session?.claimedByMe
                  const canReleaseDraft = status === 'opening' && canReleaseTableDraftSession(table.id)
                  const canReleaseClear = status !== 'opening' && canReleaseSettledTable(table.id)
                  const responsible = shortName(session?.attendantName)
                  const qrPendingCount = Number(qrPendingCounts[table.id] || 0)
                  const qrCustomerOrderingEnabled = qrOrderPermissions[table.id] !== false

                  return (
                    <div className="table-shell" key={table.id}>
                      <button
                        className={`table ${status} ${qrPendingCount > 0 ? 'table-qr-pending' : ''}`}
                        style={statusStyle(status)}
                        onClick={() => handleTableClick(table)}
                        onPointerDown={event => startLongPress(table, event)}
                        onPointerUp={cancelLongPress}
                        onPointerCancel={cancelLongPress}
                        onPointerLeave={cancelLongPress}
                        onContextMenu={event => event.preventDefault()}
                        onKeyDown={event => {
                          if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
                            event.preventDefault()
                            const rect = event.currentTarget.getBoundingClientRect()
                            showQrContext(table, rect.left + rect.width / 2, rect.top + rect.height / 2)
                          }
                        }}
                        aria-label={blockedByOther ? `${table.name}, otro usuario está tomando el pedido` : table.name}
                      >
                        <div className="table-head">
                          <b>{table.name}</b>
                          <small className="table-capacity">{table.capacity} puestos</small>
                        </div>

                        {time && <small className="table-time">◷ {time}</small>}

                        {sentTotal !== null && (
                          <strong className="table-account-total">{formatMoney(sentTotal)}</strong>
                        )}

                        {draftCount > 0 && (
                          <small className="table-draft-count">
                            🛒 {draftCount} {draftCount === 1 ? 'producto' : 'productos'} sin enviar
                          </small>
                        )}

                        <span className="table-status">{labels[status] || status}</span>
                        {!qrCustomerOrderingEnabled && <small className="table-qr-disabled-label">🔒 Pedidos QR desactivados</small>}

                        {responsible && (
                          <small className="table-attendant" title={session?.attendantName}>
                            {responsible}
                          </small>
                        )}
                      </button>

                      {qrPendingCount > 0 && (
                        <button
                          type="button"
                          className="table-qr-alert"
                          aria-label={`${qrPendingCount} solicitudes QR pendientes para ${table.name}. Abrir pedidos QR.`}
                          title="Ver pedidos QR pendientes"
                          onClick={() => onNavigate?.('qr-orders')}
                        >
                          🔔 {qrPendingCount} QR
                        </button>
                      )}


                      {(canReleaseDraft || canReleaseClear) && (
                        <button
                          className="table-release-btn"
                          onClick={() => (
                            canReleaseDraft
                              ? releaseMyTable(table)
                              : releaseClearTable(table)
                          )}
                          disabled={releasingTableId === table.id}
                        >
                          {releasingTableId === table.id ? 'Liberando…' : 'Liberar mesa'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="empty-inline">Esta área todavía no tiene mesas.</div>
            )}
          </div>
        )
      })}

      {qrContext && (
        <TableQrContextMenu
          table={qrContext.table}
          locationId={activeLocation?.id}
          position={qrContext.position}
          onClose={() => setQrContext(null)}
          orderEnabled={qrOrderPermissions[qrContext.table.id] !== false}
          onPermissionChange={(tableId, enabled) => setQrOrderPermissions(previous => ({...previous, [tableId]: enabled}))}
          onShowCode={() => setQrCodeOpen(true)}
          onGoToRequests={() => {
            setQrContext(null)
            onNavigate?.('qr-orders')
          }}
        />
      )}

      {qrCodeOpen && activeLocation?.id && (
        <QrRotatingCodeQuickAccess locationId={activeLocation.id}
          locationName={activeLocation.name} onClose={() => setQrCodeOpen(false)} />
      )}
      <ModalFrame className={`modal ${pendingTable ? 'open' : ''}`} onClick={() => !openingTable && setPendingTable(null)}>
        <div className="modal-card table-open-modal feedback-confirm-panel" data-tone="info" onClick={(event) => event.stopPropagation()}>
          <div className="feedback-header"><FeedbackIcon tone="info"/><h2>Abrir {pendingTable?.name || 'mesa'}</h2><button type="button" className="feedback-close" aria-label="Cerrar" onClick={() => setPendingTable(null)} disabled={openingTable}>×</button></div>
          <p className="feedback-description">
            {pendingTable && getTableDraftCount(pendingTable.id) > 0
              ? `Esta mesa tiene ${getTableDraftCount(pendingTable.id)} producto${getTableDraftCount(pendingTable.id) === 1 ? '' : 's'} sin enviar guardado${getTableDraftCount(pendingTable.id) === 1 ? '' : 's'}. ¿Deseas continuar el pedido?`
              : '¿Deseas abrir esta mesa para tomar el pedido? Mientras la estés atendiendo, los demás usuarios verán que el pedido ya se está tomando.'}
          </p>

          <div className="feedback-actions">
            <button className="feedback-btn secondary" data-modal-autofocus onClick={() => setPendingTable(null)} disabled={openingTable}>
              Cancelar
            </button>
            <button className="feedback-btn primary" onClick={confirmOpenTable} disabled={openingTable}>
              {openingTable ? 'Abriendo…' : 'Abrir mesa'}
            </button>
          </div>
        </div>
      </ModalFrame>
    </section>
  )
}
