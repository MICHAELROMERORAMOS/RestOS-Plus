import { orderHome } from './androidClient.js'

export function alertRoutes(items) {
  const links = items.filter(item => !item.hidden)
  const ids = new Set(links.map(item => item.id))
  const stations = new Map(links.filter(item => item.stationType).map(item => [item.stationType, item]))
  const qr = ids.has('qr-orders') ? 'qr-orders' : ids.has('tables') ? 'tables' : null
  return { ids, stations, qr, enabled: Boolean(qr || stations.size || ids.has('quick-service')
    || ids.has('deliveries') || ids.has('cashier')) }
}

export function qrAlert(payload, routes, tableName) {
  if (!routes.qr || payload?.created !== true) return null
  const table = tableName(payload.tableId)
  const service = payload.service === true
  const action = payload.action === 'request_bill' ? 'Solicita la cuenta'
    : payload.action === 'request_drink' ? 'Solicita una bebida' : 'Solicita atención'
  return {
    key: payload.eventId ? 'qr:' + payload.eventId : null,
    kind: service ? 'table' : 'qr', target: routes.qr,
    title: service ? action : 'Nuevo pedido QR',
    body: table || (service ? 'Una mesa necesita atención' : 'Pedido pendiente de confirmación'),
  }
}

function orderLabel(order, tableName) {
  const table = order.mode === 'table' && tableName(order.tableIds?.[0])
  const label = table || (order.mode === 'delivery' ? 'Domicilio' : order.mode === 'quick' ? 'Servicio rápido' : 'Mesa')
  const number = Number(order.displayOrderNumber || order.id)
  return number > 0 ? label + ' · Pedido ' + number : label
}

// One instance per authenticated user, effective permissions and branch. No replay
// of the initial snapshot. Only public operational labels ever leave this layer.
export function createShiftTracker(routes) {
  const seen = new Set()
  let previous = null
  function accept(event) {
    if (!event || !event.key) return event
    if (seen.has(event.key)) return null
    seen.add(event.key)
    if (seen.size > 512) seen.delete(seen.values().next().value)
    return event
  }
  function update(orders, tableName) {
    const next = new Map(), alerts = new Map()
    for (const order of orders) {
      if (!order.serverId || ['draft','closed','cancelled','refund_due'].includes(order.status)) continue
      const route = orderHome(order.mode)
      const service = routes.ids.has(route) ? route : routes.ids.has('cashier') ? 'cashier' : null
      const items = (order.rounds || []).flatMap(round => round.items || []).filter(item => !item.voided && item.lineId)
      const allReady = items.every(item => ['ready','delivered'].includes(item.prepStatus))
      for (const item of items) {
        const id = item.lineId
        next.set(id, item.prepStatus)
        if (!previous || previous.get(id) === item.prepStatus) continue
        if (service && item.prepStatus === 'ready' && previous.get(id) !== 'delivered') {
          if (!accept({key:'ready:' + id})) continue
          alerts.set('ready:' + order.serverId, {
            kind:'ready', target:service, title:allReady ? 'Pedido listo para entregar' : 'Productos listos para entregar',
            body:orderLabel(order, tableName),
          })
        } else if (item.prepStatus === 'new' && !previous.has(id) && !order.openedByMe) {
          const station = routes.stations.get(item.station)
          if (!station || !accept({key:'station:' + id})) continue
          alerts.set(station.id + ':' + order.serverId, {
            kind:'station', target:station.id, title:'Nueva comanda · ' + station.label,
            body:orderLabel(order, tableName),
          })
        }
      }
    }
    previous = next
    return Array.from(alerts.values())
  }
  return { update, qr: (payload, tableName) => accept(qrAlert(payload, routes, tableName)) }
}
