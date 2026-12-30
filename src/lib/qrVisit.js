export const uuid = value => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value || '')
export function readEntry(key, area = 'localStorage') {
  if (!key) return null
  try {
    const saved = JSON.parse(window[area].getItem(key) || 'null')
    if (Number(saved?.expiresAt) > Date.now()) return saved
    if (saved) window[area].removeItem(key)
  } catch { /* Storage is optional in private browsing. */ }
  return null
}
export function saveEntry(key, data, area = 'localStorage') {
  if (!key) return
  try {
    if (data) window[area].setItem(key, JSON.stringify(data))
    else window[area].removeItem(key)
  } catch { /* Keep the active visit in memory if storage is unavailable. */ }
}
export function catalogForVisit(previous, response) {
  if (!response?.published) return null
  if (response.catalog) return response.catalog
  if (!previous || !Array.isArray(response.soldOut)) return previous
  const sold = new Set(response.soldOut)
  return { ...previous, products: previous.products.map(item => ({ ...item, available: !sold.has(item.id) })) }
}
export function cartSummary(menu, quantities, allergies) {
  const products = new Map((menu?.products || []).map(p => [p.id, p]))
  const items = Object.entries(quantities).filter(([, qty]) => qty > 0).map(([id, quantity]) => {
    const p = products.get(id)
    const blocked = !p || p.available === false || (p.allergens || []).some(a => allergies.has(a.allergenId))
    return { ...p, id, quantity, blocked, name: p?.name || 'Producto retirado' }
  })
  return {
    items, count: items.reduce((sum, p) => sum + p.quantity, 0),
    total: items.reduce((sum, p) => p.blocked ? sum : sum + p.price * p.quantity, 0),
    valid: items.length > 0 && items.length <= 25 && items.every(p => !p.blocked && Number.isInteger(p.quantity) && p.quantity <= 20),
  }
}
export function requestTotal(request) {
  return request.items.reduce((sum, item) => item.status === 'cancelled' ? sum
    : sum + Number(item.amount ?? item.unitPrice * item.quantity), 0)
}
export function confirmedTotal(requests) {
  return requests.reduce((sum, r) => r.status === 'reviewed' ? sum + requestTotal(r) : sum, 0)
}
export function trackingNeeded(snapshot) {
  return Boolean(!snapshot?.orderClosed && snapshot?.requests?.some(r =>
    r.status === 'pending' || (r.status === 'reviewed' && r.items.some(i => !['served', 'delivered', 'cancelled'].includes(i.status)))))
}
export function visitTime(at, timeZone) {
  const options = { hour: '2-digit', minute: '2-digit', timeZone: timeZone || undefined }
  try { return new Date(at).toLocaleTimeString('es', options) } catch { return '' }
}
export function canRequest(info, access) {
  return Boolean(info?.table && info.published && info.actions?.enabled && info.tableEnabled &&
    !info.checkingTable && !info.orderingPaused &&
    info.customerOrderingEnabled && access?.token && access.expiresAt > Date.now())
}

// A retry keeps the original key, even if the request reached the server but the response was lost.
export function createVisitId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0')).join('')
}
export function attemptFor(previous, products, view, createId = createVisitId) {
  const signature = JSON.stringify(products)
  if (previous?.signature === signature && previous.view === view) return previous
  return { signature, view, id: createId() }
}
