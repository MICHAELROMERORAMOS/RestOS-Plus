// Display-safe feedback. Technical errors stay outside the UI; operational messages in
// Spanish keep their actionable detail. Never use a browser-native dialog here.
const GENERAL = 'No se pudo verificar el resultado. Actualiza la pantalla antes de volver a intentarlo.'

export function publicMessage(input, fallback = GENERAL) {
  const code = typeof input === 'object' && input ? String(input.code || '') : ''
  const raw = typeof input === 'string' ? input : input?.message
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return fallback
  if (/one_active_order_per_table/i.test(text)) return 'La mesa ya tiene una cuenta activa. Actualiza la lista y revisa el pedido abierto.'
  if (code === '23505' || /duplicate key|unique constraint|already exists/i.test(text)) return 'Ya existe un registro con esos datos. Revisa la información antes de guardar.'
  if (code === '42501' || /permission denied|row.level security|not authorized|unauthorized|forbidden|insufficient privilege/i.test(text)) return 'No tienes permiso para realizar esta operación.'
  if (code === '23503' || /foreign key constraint/i.test(text)) return 'Hay otros registros vinculados. Revisa la información antes de continuar.'
  if (['40001','40P01','55P03','57014'].includes(code) || /deadlock|lock timeout|serialization failure|statement timeout/i.test(text)) return 'Otra operación está actualizando estos datos. Espera un momento y vuelve a intentarlo.'
  if (/invalid login credentials/i.test(text)) return 'Correo o contraseña incorrectos.'
  if (/email not confirmed/i.test(text)) return 'Primero debes verificar tu correo electrónico.'
  if (/user already registered/i.test(text)) return 'Ya existe una cuenta con ese correo.'
  if (/rate limit|too many requests/i.test(text)) return 'Demasiados intentos. Espera un momento y vuelve a intentarlo.'
  if (/failed to fetch|networkerror|network request failed|load failed|offline|connection refused|fetch failed/i.test(text)) return 'No hay conexión con el servicio. Verifica tu conexión y el estado de la operación antes de reintentar.'
  if (/jwt|refresh token|access token|session expired|invalid token/i.test(text)) return 'Tu sesión ya no es válida. Vuelve a iniciar sesión.'
  if (/duplicate|violates|constraint|SQLSTATE|PostgREST|PGRST\d+|SQL error|schema cache|function public\.|relation "|column "|syntax error|invalid input syntax|JSON parse|TypeError|ReferenceError|at \S+ \(|unexpected token|edge function|HTTP\s+[45]\d{2}|status code|supabase|\.env|service.role|\bSELECT\s+.+\bFROM\b|\bINSERT INTO\b|\bUPDATE\s+public\.|\bhttps?:\/\/[^\s]+\/rest\/v1|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text)) return fallback
  if (code && /^(?:[0-9A-Z]{5}|PGRST\d+)$/.test(code) && code !== 'P0001') return fallback
  if (/^(?:error:|error code|internal server error|not found|bad request|unexpected|invalid |cannot |could not |an error occurred|failed |server error|token |object |table |order |payment |invoice |user |restaurant |location |missing |unable |please |you |this |only |not |no active |no rows |the (?:request|user|server|table) )/i.test(text)) return fallback
  if (/^[{[]\s*["{]/.test(text) || text.length > 2000) return fallback
  return text
}

const EMPTY = Object.freeze({ dialog: null, toasts: [] })
let snapshot = EMPTY
let sequence = 0
let pending = null
const listeners = new Set()

function publish(next) {
  snapshot = next
  for (const listener of listeners) listener()
}
export function subscribeFeedback(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const feedbackSnapshot = () => snapshot

function dismissValue(dialog) {
  return dialog?.kind === 'confirm' ? false : null
}
export function resolveFeedback(id, value) {
  if (snapshot.dialog?.id !== id) return
  const resolve = pending
  pending = null
  publish({ ...snapshot, dialog: null })
  resolve?.(value)
}
export function clearFeedback() {
  const resolve = pending
  const value = dismissValue(snapshot.dialog)
  pending = null
  publish(EMPTY)
  resolve?.(value)
}

function open(kind, message, options = {}) {
  // A second touch must never queue a second approval or replay a transaction.
  if (snapshot.dialog) return Promise.resolve(dismissValue({kind}))
  const dialog = {
    ...options,
    id: ++sequence, kind,
    message: kind === 'message' ? publicMessage(message) : String(message || ''),
    tone: options.tone || (kind === 'message' ? 'warning' : 'warning'),
  }
  return new Promise(resolve => {
    pending = resolve
    publish({ ...snapshot, dialog })
  })
}

export function askConfirmation(message, options) { return open('confirm', message, options) }
export function askText(message, initial = '', options) { return open('input', message, { ...options, initial: String(initial ?? '') }) }
export function showMessage(message, options = {}) {
  const safe = publicMessage(message)
  const tone = options.tone || (/^(No se pudo|No fue posible|No hay conexión|Ocurrió un error)/i.test(safe) ? 'error' : 'warning')
  if (snapshot.dialog) { notify(safe, { ...options, tone }); return }
  // Message dialogs intentionally don't block JS execution; consequential
  // actions always use the awaited confirmation/input APIs instead.
  void open('message', safe, { ...options, tone })
}
export function dismissToast(id) {
  publish({ ...snapshot, toasts: snapshot.toasts.filter(t => t.id !== id) })
}
export function notify(message, { tone = 'success', title, action, scope, duration = 5500 } = {}) {
  const text = publicMessage(message)
  const identical = snapshot.toasts.find(t => t.message === text && t.title === title && t.tone === tone && t.scope === scope)
  if (identical) return identical.id
  const item = { id: ++sequence, message: text, tone, title, action, scope, duration }
  publish({ ...snapshot, toasts: [...snapshot.toasts.slice(-2), item] })
  return item.id
}
export function clearScopedToasts(scope) {
  publish({ ...snapshot, toasts: snapshot.toasts.filter(item => item.scope !== scope) })
}

export async function copyText(value, { title = 'Copiar información', label = 'Información', success = 'Copiado.' } = {}) {
  try {
    await navigator.clipboard.writeText(String(value))
    notify(success)
  } catch {
    // Clipboard permission is optional. The user can always copy a selected,
    // read-only value in a RestOS+ dialog without a browser prompt.
    await askText('Selecciona y copia este valor.', String(value), { title, inputLabel: label, readOnly: true, tone: 'info', confirmLabel: 'Entendido' })
  }
}
