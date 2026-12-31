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
