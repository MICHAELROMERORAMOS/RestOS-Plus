export function orderTotal(order) {
  if (order?.serverTotal != null && Number.isFinite(Number(order.serverTotal))) {
    return Number(order.serverTotal)
  }

  return (order.rounds || [])
    .flatMap((round) => round.items || [])
    .filter((item) => !item.voided)
    .reduce((sum, item) => sum + item.price * item.quantity, 0)
}

export function orderPaidTotal(order) {
  if (order?.paidTotal != null && Number.isFinite(Number(order.paidTotal))) {
    return Number(order.paidTotal)
  }
  return (order.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0)
}

export function orderBalance(order) {
  return Math.max(0, orderTotal(order) - orderPaidTotal(order))
}

// A table number can be reused while a cashier is still reviewing the previous bill.
// Match the actual orders, independently of refresh order or additional rounds.
export function cashReviewKey(group) {
  return JSON.stringify([group.key, group.orders.map(order => order.serverId || order.id).sort()])
}

export function cashLineAmount(item) {
  if (item.voided) return 0
  if (item.lineTotal != null && Number.isFinite(Number(item.lineTotal))) return Number(item.lineTotal)
  return Number(item.quantity || 0) * Number(item.price || 0)
}

const modes = ['table', 'quick', 'delivery']
const closed = ['closed', 'cancelled', 'merged']

// One bill for the same set of joined tables, independent of the order in
// which the tables were linked. Counter and delivery orders have their own bill.
export function cashAccounts(orders) {
  const groups = new Map()
  for (const order of orders) {
    if (!modes.includes(order.mode)) continue
    const refundDue = Number(order.refundDue || 0)
    const balance = orderBalance(order)
    const collectible = !closed.includes(order.status) && order.rounds?.length > 0 && balance > 0.005
    if (!collectible && !(refundDue > 0.005)) continue

    const tableIds = order.mode === 'table' ? (order.tableIds || []) : []
    const key = tableIds.length ? [...tableIds].sort().join('|') : `order-${order.serverId || order.id}`
    if (!groups.has(key)) {
      groups.set(key, {
        key, mode: order.mode, tableIds, orders: [],
        total: 0, paid: 0, balance: 0, refundDue: 0,
      })
    }
    const group = groups.get(key)
    group.orders.push(order)
    group.total += orderTotal(order)
    group.paid += orderPaidTotal(order)
    group.balance += balance
    group.refundDue += refundDue
  }

  const oldestFirst = (a, b) => (a.created || 0) - (b.created || 0)
  const accounts = Array.from(groups.values())
  for (const account of accounts) {
    account.orders.sort(oldestFirst)
    account.refundPending = account.refundDue > 0.005
  }
  return accounts.sort((a, b) => oldestFirst(a.orders[0], b.orders[0]))
}

export function receivablesByService(orders) {
  const services = Object.fromEntries(modes.map(mode => [mode, { accounts: [], balance: 0 }]))
  const summary = { services, count: 0, balance: 0, refundCount: 0, refundDue: 0 }
  for (const account of cashAccounts(orders)) {
    // The cashier handles a pending refund before offering collection.
    if (account.refundPending) {
      summary.refundCount++
      summary.refundDue += account.refundDue
      continue
    }
    const service = services[account.mode]
    service.accounts.push(account)
    service.balance += account.balance
    summary.count++
    summary.balance += account.balance
  }
  return summary
}
