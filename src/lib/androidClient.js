// Presentation only. Authorization remains in AuthContext and Supabase.
export function isAndroidTerminal(ua = globalThis.navigator?.userAgent || '') {
  return /(?:^|\s)RestOSPlusAndroid\/\d+(?:\.\d+)*(?:\s|$)/.test(ua)
}

export function searchKey(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
}

export function orderHome(mode) {
  return mode === 'delivery' ? 'deliveries' : mode === 'quick' ? 'quick-service' : 'tables'
}

// Resolve only from the server-authorized navigation list. Role names are customizable.
export function terminalHome(items) {
  const available = items.filter(item => !item.hidden)
  const preferred = ['dashboard', 'tables', 'quick-service', 'deliveries', 'cashier',
    'kitchen', 'bar', 'dessert', 'coffee', 'other-station', 'inventory', 'central']
  return preferred.find(id => available.some(item => item.id === id)) || available[0]?.id || null
}

const groups = [
  ['Servicio', ['dashboard', 'tables', 'quick-service', 'deliveries', 'qr-orders', 'reservations', 'customers']],
  ['Preparación', ['kitchen', 'bar', 'coffee', 'dessert', 'other-station', 'tv']],
  ['Caja', ['cashier', 'invoice-register', 'void-invoice', 'shift-close']],
  ['Gestión', ['inventory', 'availability', 'reports', 'settings', 'central', 'products', 'branches', 'staff']],
]

export function terminalGroups(items) {
  const remaining = new Map(items.filter(item => !item.hidden).map(item => [item.id, item]))
  const sections = groups.map(([title, ids]) => {
    const links = ids.map(id => remaining.get(id)).filter(Boolean)
    for (const id of ids) remaining.delete(id)
    return { title, links }
  })
  if (remaining.size) sections.push({title:'Otros', links:[...remaining.values()]})
  return sections.filter(section => section.links.length)
}
