import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { guestSupabase as supabase } from '../lib/guestSupabase.js'
import { catalogForVisit, readEntry, saveEntry, trackingNeeded, uuid } from '../lib/qrVisit.js'
import { subscribeQrChanges } from '../lib/qrChanges.js'

const locationId = window.location.pathname.match(/^\/menu\/([0-9a-f-]{36})\/?$/i)?.[1]
const tableToken = new URLSearchParams(window.location.search).get('t')
const tableArgs = { p_location_id: locationId, p_qr_token: tableToken }
const scope = locationId && tableToken ? locationId + ':' + tableToken : null
const accessKey = scope && 'restosplus:qr-attention:' + scope
const viewKey = scope && 'restosplus:qr-visit:' + scope
const cacheKey = locationId && 'restosplus:catalog:' + locationId
const getAccess = () => readEntry(accessKey) || readEntry(accessKey, 'sessionStorage')
const unavailable = 'El menú de esta sucursal no está disponible.'
const badTable = 'Este QR de mesa no está disponible. Pide al personal el código actualizado.'

export default function useQrVisit(customerId, authReady) {
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [statusError, setStatusError] = useState('')
  const [access, setAccess] = useState(null)
  const [receipt, setReceipt] = useState(() => readEntry(viewKey))
  const [snapshot, setSnapshot] = useState(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [notice, setNotice] = useState('')
  const cache = useRef(undefined)
  const accessRef = useRef(undefined)
  const visitEpoch = useRef(0)
  const statusEpoch = useRef(0)
  const lastRefresh = useRef(0)
  const lastTracking = useRef(0)
  const valid = uuid(locationId) && (tableToken === null || uuid(tableToken))
  const hasAccess = Boolean(access && access.expiresAt > Date.now())
  const tracking = info?.actions?.order_status && info?.actions?.enabled
  const visitView = receipt?.token

  const remember = useCallback(data => {
    ++statusEpoch.current
    saveEntry(viewKey, data)
    setReceipt(data)
    if (!data) setSnapshot(null)
  }, [])
  const resetAccess = useCallback(() => {
    ++visitEpoch.current
    accessRef.current = null
    saveEntry(accessKey, null)
    saveEntry(accessKey, null, 'sessionStorage')
    setAccess(null)
    setInfo(old => old && { ...old, access: null })
  }, [])

  const refresh = useCallback(async () => {
    if (!valid || !supabase) { setError(valid ? unavailable : badTable); return }
    const epoch = ++visitEpoch.current
    if (accessRef.current === undefined) accessRef.current = getAccess()
    if (cache.current === undefined) cache.current = readEntry(cacheKey, 'sessionStorage')
    const previous = cache.current
    const saved = accessRef.current
    const { data, error: failed } = await supabase.rpc('qr_visit', {
      ...tableArgs, p_attention_token: uuid(saved?.token) ? saved.token : null,
      p_version: previous?.version || null, p_stock: previous?.stock || null,
    })
    if (visitEpoch.current !== epoch) return
    if (failed || !data) {
      setError('No pudimos actualizar la carta. Revisa tu conexión y vuelve a intentar.')
      return
    }
    lastRefresh.current = Date.now()
    if (data.invalidTable || data.unavailable) {
      setInfo(null)
      setError(data.invalidTable ? badTable : unavailable)
      resetAccess()
      return
    }
    const catalog = catalogForVisit(previous?.catalog, data)
    if (catalog !== previous?.catalog) {
      cache.current = catalog ? { catalog, version: data.version, stock: data.stock, expiresAt: Date.now() + 1800000 } : null
      saveEntry(cacheKey, cache.current, 'sessionStorage')
    }
    if (saved && !data.access?.ok) resetAccess()
    if (saved && data.access?.ok) {
      const current = { ...saved, expiresAt: Date.now() + (Date.parse(data.accessUntil) - Date.parse(data.serverNow)) || saved.expiresAt }
      accessRef.current = current
      saveEntry(accessKey, current)
      saveEntry(accessKey, null, 'sessionStorage')
      setAccess(current)
    }
    setInfo({ ...data, catalog })
    setError('')
  }, [valid, resetAccess])

  const refreshStatus = useCallback(async () => {
    if (!valid || !uuid(visitView) || !tracking || !authReady || !supabase) return
    const epoch = ++statusEpoch.current
    const { data, error: failed } = await supabase.rpc('get_qr_guest_order_status', {
      ...tableArgs, p_view_token: visitView,
    })
    if (epoch !== statusEpoch.current) return
    if (failed) { setStatusError('No pudimos actualizar tus pedidos. Vuelve a intentar.'); return }
    lastTracking.current = Date.now()
    setStatusError('')
    if (!data?.authorized) { remember(null); return }
    setSnapshot(data)
    if (data.orderClosed && accessRef.current) resetAccess()
    if (data.trackingDisabled || (!data.orderClosed && !data.canOrder)) void refresh()
  }, [valid, visitView, tracking, authReady, remember, resetAccess, refresh, customerId])

  useEffect(() => {
    void refresh()
    const off = () => setOnline(false)
    const resume = () => {
      if (document.visibilityState === 'hidden') return
      setOnline(navigator.onLine)
      if (Date.now() - lastRefresh.current > 3000) void refresh()
    }
    const sync = e => {
      if (e.key === accessKey) { accessRef.current = getAccess(); void refresh() }
      if (e.key === viewKey) { setSnapshot(null); setReceipt(readEntry(viewKey)) }
    }
    window.addEventListener('offline', off)
    window.addEventListener('online', resume)
    window.addEventListener('storage', sync)
    document.addEventListener('visibilitychange', resume)
    return () => {
      ++visitEpoch.current
      window.removeEventListener('offline', off)
      window.removeEventListener('online', resume)
      window.removeEventListener('storage', sync)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [refresh])

  useEffect(() => {
    setSnapshot(null)
    setStatusError('')
    void refreshStatus()
    return () => { ++statusEpoch.current }
  }, [refreshStatus])
  const active = trackingNeeded(snapshot)
  useEffect(() => {
    if (!active || !snapshot.channel) return
    return subscribeQrChanges(supabase, 'qr:visit:' + snapshot.channel, refreshStatus)
  }, [active, snapshot?.channel, refreshStatus])
  useEffect(() => {
    if (!receipt) return
    const timeout = setTimeout(() => remember(null), Math.max(0, receipt.expiresAt - Date.now()))
    return () => clearTimeout(timeout)
  }, [receipt, remember])
  useEffect(() => {
    if (!access) return
    const timeout = setTimeout(() => {
      resetAccess()
      setNotice('El acceso venció. Ingresa el código actual para continuar.')
    }, Math.max(0, access.expiresAt - Date.now()))
    return () => clearTimeout(timeout)
  }, [access, resetAccess])
  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => setNotice(''), 5500)
    return () => clearTimeout(timeout)
  }, [notice])
  const pendingAttention = info?.access?.requests?.some(r => ['pending', 'acknowledged'].includes(r.status))
  const updateWhenNeeded = useCallback(() => {
    if (!navigator.onLine || document.visibilityState === 'hidden') return
    if (Date.now() - lastRefresh.current > 5000) void refresh()
  }, [refresh])
  useEffect(() => {
    if (!pendingAttention || !hasAccess) return
    const timer = setInterval(updateWhenNeeded, 20000)
    return () => clearInterval(timer)
  }, [pendingAttention, hasAccess, updateWhenNeeded])

  function authorize(data) {
    ++visitEpoch.current
    if (snapshot?.orderClosed) remember(null)
    const next = { token: data.token, expiresAt: Date.now() + 4 * 3600000 }
    accessRef.current = next
    saveEntry(accessKey, next)
    setAccess(next)
    // Keep ordering off until the existing post-code refresh verifies the table.
    setInfo(old => ({ ...old, checkingTable: true, actions: { ...old.actions, ...data.actions }, access: { ok: true, requests: [] } }))
    setError('')
    setNotice('Acceso a tu mesa activado.')
    void refresh()
  }
  function onActions(data) {
    setInfo(old => ({ ...old, actions: { ...old.actions, ...data.actions }, access: data }))
    setNotice('El personal recibió tu solicitud.')
  }
  const ops = useMemo(() => ({
    tableArgs, scope, refreshStatus, refresh, remember, resetAccess, updateWhenNeeded,
    checkStatus() { if (Date.now() - lastTracking.current > 2500) void refreshStatus() },
  }), [refresh, refreshStatus, remember, resetAccess, updateWhenNeeded])
  return { ...ops, info, access: hasAccess ? access : null, snapshot, receipt, tracking, statusError,
    online, error, notice, setNotice, authorize, onActions }
}
