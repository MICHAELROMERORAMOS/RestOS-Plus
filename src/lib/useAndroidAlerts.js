import { useEffect, useRef, useState } from 'react'
import { listenAndroid, postAndroid, supportsAndroidAlerts } from './androidBridge.js'
import { alertRoutes, createShiftTracker } from './shiftAlerts.js'
import { clearScopedToasts, notify } from './userFeedback.js'
import { subscribeQrSignal } from './qrChanges.js'
import { supabase } from './supabase.js'

const settings = {
  active:['Activos mientras tengas la sesión abierta.','Pausar'],
  paused:['Pausados en este dispositivo.','Activar'],
  denied:['Android bloquea las notificaciones.','Permitir'],
  pending:['Conectando los avisos…','Reintentar'],
  unavailable:['No se pudieron iniciar los avisos.','Reintentar'],
}

// Supabase normally pauses token renewal in a hidden browser tab. Take over
// visibility handling only once the dedicated terminal has an active service.
let managesRefresh = false, keepAlive = false
function backgroundAuth(active) {
  if (!managesRefresh && !active) return
  const sync = () => {
    if (keepAlive || !document.hidden) void supabase.auth.startAutoRefresh()
    else void supabase.auth.stopAutoRefresh()
  }
  if (!managesRefresh) {
    managesRefresh = true
    document.addEventListener('visibilitychange', sync)
  }
  if (active !== keepAlive) { keepAlive = active; sync() }
}

export function useAndroidAlerts(auth, restaurant, items, visit) {
  const [status, setStatus] = useState('pending')
  const current = useRef(null)
  const session = useRef(null)
  const user = auth.userContext?.id
  const company = auth.userContext?.membership?.restaurant_id
  const branch = restaurant.activeLocation?.id
  const rights = items.filter(item => !item.hidden).map(item => item.id).join(',')
  const enabled = Boolean(supportsAndroidAlerts() && supabase && auth.mode === 'authenticated'
    && user && company && branch && branch === restaurant.operationalReadyLocationId && alertRoutes(items).enabled)
  const scope = enabled ? [user, company, branch, rights].join(':') : null
  current.current = { scope, items, restaurant, visit }

  useEffect(() => {
    if (!scope) return
    const routes = alertRoutes(current.current.items)
    const tracker = createShiftTracker(routes)
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8,'0')).join('')
    const pref = 'restos:shift-alerts:' + company + ':' + user
    let paused = false, expires = 0, active = false, stopped = false, unsubscribe
    try { paused = localStorage.getItem(pref) === 'off' } catch {}
    const valid = () => !stopped && current.current.scope === scope && expires > Date.now()
    const tableName = tableId => {
      const r = current.current.restaurant
      return tableId && r.state.tables.some(table => table.id === tableId && table.active !== false)
        ? r.tableLabel(tableId).slice(0,70) : ''
    }
    function open(target) {
      if (!valid() || !routes.ids.has(target)) return
      if (document.querySelector('.feedback-dialog[open],.restos-modal-frame.open:not(.term-menu),.term-workspace[inert],.qr-attention-display,.table-qr-context,.qr-code-quick-overlay')) {
        notify('Termina o cierra la ventana actual para consultar el aviso.', {tone:'info',scope:id})
        return
      }
      document.querySelector('.term-menu [aria-label="Cerrar menú"]')?.click()
      void current.current.visit(target)
    }
    function deliver(event) {
      if (!valid() || !event) return
      const {kind, target, title, body} = event
      if (active && !paused) postAndroid({ type:'alert', id, kind, target, title, body, hidden:document.hidden })
      if (!document.hidden) notify(body, {
        title, tone:'info', scope:id, duration:8000, action:{label:'Ver',run:()=>open(target)},
      })
    }
    function syncChannel() {
      if (routes.qr && valid() && (active || !document.hidden)) {
        if (!unsubscribe) unsubscribe = subscribeQrSignal(supabase, 'qr:staff:' + branch,
          ({payload}) => deliver(tracker.qr(payload, tableName)))
      } else {
        unsubscribe?.()
        unsubscribe = null
      }
    }
    function setActive(next) {
      active = next
      backgroundAuth(active)
      syncChannel()
    }
    function configure() {
      if (!valid() || paused) {
        postAndroid({ type:'stop', id })
        setActive(false)
        if (!stopped) setStatus(paused ? 'paused' : 'pending')
        return
      }
      postAndroid({type:'session', id, expires})
      syncChannel()
    }
    function setPaused(next) {
      if (!valid()) return
      paused = next
      try { localStorage.setItem(pref, next ? 'off' : 'on') } catch {}
      setStatus(next ? 'paused' : 'pending')
      configure()
    }
    setStatus(paused ? 'paused' : 'pending')
    const unlisten = listenAndroid(message => {
      if (message?.type === 'connected') { configure(); return }
      if (!valid() || paused || message?.id !== id) return
      if (message.type === 'status' && Object.hasOwn(settings, message.value)) {
        setStatus(message.value)
        setActive(message.value === 'active')
      }
      if (message.type === 'pause') setPaused(true)
      if (message.type === 'open') open(message.target)
    })
    // onAuthStateChange also supplies INITIAL_SESSION from the local auth store.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, authSession) => {
      if (stopped) return
      expires = authSession?.user.id === user ? Number(authSession.expires_at) * 1000 : 0
      queueMicrotask(() => { if (!stopped) configure() })
    })
    document.addEventListener('visibilitychange', syncChannel)
    session.current = {
      update: orders => tracker.update(orders, tableName).forEach(deliver),
      toggle: () => {
        if (!valid()) return
        if (paused || active) setPaused(!paused)
        else postAndroid({type:'enable',id,expires})
      },
    }
    return () => {
      stopped = true
      subscription.unsubscribe()
      document.removeEventListener('visibilitychange', syncChannel)
      session.current = null
      configure()
      unlisten()
      clearScopedToasts(id)
    }
  }, [scope, user, company, branch])
  useEffect(() => { session.current?.update(restaurant.state.orders) }, [scope, restaurant.state.orders])
  if (!enabled) return null
  const [label, action] = settings[status]
  return { label, action, toggle:() => session.current?.toggle() }
}
