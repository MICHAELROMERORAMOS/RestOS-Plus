import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { guestSupabase as supabase, getGuestOAuthProviders } from '../lib/guestSupabase.js'
import { attemptFor, canRequest, cartSummary, createVisitId, readEntry, saveEntry } from '../lib/qrVisit.js'
import QrAttentionClient from '../components/QrAttentionClient.jsx'
import { Quantity, Receipt, CartDialog } from '../components/QrOrderDetails.jsx'
import useQrVisit from './useQrVisit.js'
import { formatMoneyValue } from '../lib/currency.js'
import './PublicQrMenu.css'

export default function PublicQrMenu() {
  const [customerUser, setCustomerUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authBusy, setAuthBusy] = useState(false)
  const [authError, setAuthError] = useState('')
  const [providerAvailability, setProviderAvailability] = useState(null)
  const visit = useQrVisit(customerUser?.id, !authLoading)
  const { info, access, snapshot, tracking, scope, refresh, updateWhenNeeded, setNotice } = visit
  const draftKey = scope && 'restosplus:qr-cart:' + scope
  const [draft] = useState(() => readEntry(draftKey, 'sessionStorage'))
  const [screen, setScreen] = useState(draft?.cart && Object.keys(draft.cart).length ? 'order' : 'home')
  const [category, setCategory] = useState('all')
  const [search, setSearch] = useState('')
  const [allergySelection, setAllergySelection] = useState(draft?.allergies || [])
  const [allergyExpanded, setAllergyExpanded] = useState(false)
  const [cart, setCart] = useState(draft?.cart || {})
  const [showCart, setShowCart] = useState(Boolean(draft?.attempt))
  const [sending, setSending] = useState(false)
  const [orderError, setOrderError] = useState('')
  const attempt = useRef(draft?.attempt)
  const draftAccess = useRef(draft?.access)
  const sendingRef = useRef(false)
  const menu = info?.catalog
  const table = info?.table
  const permitted = canRequest(info, access) && !snapshot?.orderClosed
  const ordering = permitted && screen === 'order'
  const inStatus = tracking && screen === 'status'
  const service = table && info?.actions?.enabled
  const inMenu = Boolean(menu && (!service || (access && ['order', 'menu'].includes(screen))))
  const authMode = info?.authMode || 'required'
  const price = value => formatMoneyValue(value, info?.restaurant?.currency)
  const title = table && [table.zoneName, table.tableName].filter(Boolean).join(' · ')
  const brand = info?.restaurant || {}
  useEffect(() => {
    if (brand.name) document.title = [brand.name, title || 'Carta digital'].join(' · ')
  }, [brand.name, title])
  const color = /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : '#174c36'

  useEffect(() => {
    document.documentElement.classList.add('qr-public-scroll')
    return () => document.documentElement.classList.remove('qr-public-scroll')
  }, [])
  useEffect(() => {
    let active = true
    if (!supabase) { setAuthLoading(false); return undefined }
    supabase.auth.getSession().then(({ data }) => {
      if (active) { setCustomerUser(data?.session?.user || null); setAuthLoading(false) }
    }).catch(() => { if (active) setAuthLoading(false) })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) { setCustomerUser(session?.user || null); setAuthLoading(false) }
    })
    return () => { active = false; listener?.subscription?.unsubscribe() }
  }, [])

  useEffect(() => {
    if (!showCart || authMode === 'disabled' || customerUser || providerAvailability) return
    let mounted = true
    getGuestOAuthProviders().then(data => { if (mounted) setProviderAvailability(data) })
      .catch(() => { if (mounted) setAuthError('No pudimos comprobar las opciones de acceso.') })
    return () => { mounted = false }
  }, [showCart, authMode, customerUser, providerAvailability])
  const mustSignIn = authMode === 'required'
  const canOpenTable = !authLoading && (!mustSignIn || Boolean(customerUser && !customerUser.is_anonymous))
  async function signInCustomer(provider) {
    if (authBusy || !supabase) return
    setAuthBusy(true)
    setAuthError('')
    try {
      const providers = providerAvailability || await getGuestOAuthProviders()
      setProviderAvailability(providers)
      if (!providers[provider]) {
        setAuthError('El acceso con ' + (provider === 'google' ? 'Google' : 'Apple') + ' aún no está configurado. Solicita ayuda al personal.')
        return
      }
      const redirectTo = window.location.origin + window.location.pathname + window.location.search
      const { error: signInError } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo } })
      if (signInError) setAuthError(signInError.message)
    } catch {
      setAuthError('No fue posible comprobar el inicio de sesión. Inténtalo nuevamente.')
    } finally { setAuthBusy(false) }
  }


  useEffect(() => {
    if (!info) return
    if (!access || (draftAccess.current && draftAccess.current !== access.token)) {
      setCart({})
      setAllergySelection([])
      attempt.current = null
      saveEntry(draftKey, null, 'sessionStorage')
    }
    draftAccess.current = access?.token
    if (!permitted) {
      setShowCart(false)
      if (screen === 'order') setScreen(access && menu ? 'menu' : 'home')
    }
  }, [access?.token, permitted, Boolean(info)])
  useEffect(() => {
    if (!access || !draftKey) return
    if (!Object.keys(cart).length && !allergySelection.length) {
      saveEntry(draftKey, null, 'sessionStorage')
      return
    }
    saveEntry(draftKey, { cart, allergies: allergySelection, attempt: attempt.current, access: access.token, expiresAt: access.expiresAt }, 'sessionStorage')
  }, [draftKey, cart, allergySelection, access])
  useEffect(() => {
    if (!Object.keys(cart).length) setShowCart(false)
  }, [cart])
  useEffect(() => {
    if (!inMenu && !(screen === 'home' && access)) return
    // A compact version check while browsing. No timer for an idle/closed receipt.
    const interval = setInterval(updateWhenNeeded, inMenu ? 60000 : 90000)
    const next = Date.parse(info?.nextAvailability) - Date.now()
    const timer = next > 0 && next < 60000 ? setTimeout(updateWhenNeeded, next + 500) : null
    return () => { clearInterval(interval); clearTimeout(timer) }
  }, [inMenu, screen, access?.token, info?.nextAvailability, updateWhenNeeded])

  const selectedIds = useMemo(() => new Set(allergySelection.map(a => a.allergenId)), [allergySelection])
  const allergyConflict = useCallback(product => (product.allergens || []).some(a => selectedIds.has(a.allergenId)), [selectedIds])
  const products = useMemo(() => (menu?.products || []).filter(product => (
    (category === 'all' || product.categoryId === category) &&
    (product.name + ' ' + (product.description || '')).toLocaleLowerCase().includes(search.toLocaleLowerCase()) &&
    !allergyConflict(product)
  )), [menu, category, search, allergyConflict])
  const summary = cartSummary(menu, cart, selectedIds)
  const declared = (menu?.allergenCatalog || []).filter(a => selectedIds.has(a.id)).map(a => a.nameEs)
  function setDeclaredAllergies(value) {
    setAllergySelection(value)
    setOrderError('')
    setNotice('')
  }

  function toggleAllergen(allergenId) {
    setDeclaredAllergies(selectedIds.has(allergenId)
      ? allergySelection.filter(a => a.allergenId !== allergenId)
      : [...allergySelection, { allergenId, subtypeIds: [] }])
  }

  function toggleSubtype(allergenId, subtypeId) {
    setDeclaredAllergies(allergySelection.map(a => {
      if (a.allergenId !== allergenId) return a
      const subtypes = a.subtypeIds || []
      return {
        ...a,
        subtypeIds: subtypes.includes(subtypeId)
          ? subtypes.filter(id => id !== subtypeId)
          : [...subtypes, subtypeId],
      }
    }))
  }
  function adjust(productId, step) {
    if (!ordering || sendingRef.current) return
    setCart(previous => {
      const updated = { ...previous }
      const qty = Math.min(20, (previous[productId] || 0) + step)
      if (qty > 0) updated[productId] = qty
      else delete updated[productId]
      return updated
    })
    setOrderError('')
  }

  function open(next) {
    setScreen(next)
    setOrderError('')
    setNotice('')
    if (next === 'status') visit.checkStatus()
    else updateWhenNeeded()
    window.scrollTo({ top: 0 })
  }

  async function send() {
    if (sendingRef.current || !ordering || !summary.valid || !canOpenTable || !visit.online) return
    sendingRef.current = true
    setSending(true)
    setOrderError('')
    try {
      const items = summary.items.map(item => ({
        productId: item.id, quantity: item.quantity, currencyCode: info.restaurant.currency, unitPrice: item.price, declaredAllergies: allergySelection,
      }))
      const view = visit.receipt?.token || attempt.current?.view || createVisitId()
      const current = attemptFor(attempt.current, items, view)
      attempt.current = current
      saveEntry(draftKey, { cart, allergies: allergySelection, attempt: current, access: access.token, expiresAt: access.expiresAt }, 'sessionStorage')
      const { data, error } = await supabase.rpc('place_qr_request', {
        ...visit.tableArgs, p_attention_token: access.token, p_view_token: view,
        p_items: items, p_client_request_id: current.id,
      })
      if (error || !data?.ok) {
        setOrderError(error?.code && ['P0001','42501'].includes(error.code) ? error.message :
          'No se pudo confirmar el envío. Reintenta con el mismo carrito para comprobarlo sin duplicar la solicitud.')
        void refresh()
        return
      }
      visit.remember({ token: view, expiresAt: Date.parse(data.expiresAt) || Date.now() + 48 * 3600000 })
      if (visit.receipt?.token === view) void visit.refreshStatus()
      attempt.current = null
      setCart({})
      setShowCart(false)
      setSearch('')
      setCategory('all')
      setScreen(tracking ? 'status' : 'home')
      setNotice('Solicitud recibida. El personal revisará tu pedido.')
      window.scrollTo({ top: 0 })
    } catch {
      setOrderError('No pudimos verificar el envío. Conservamos tu carrito para que puedas reintentar.')
    } finally { sendingRef.current = false; setSending(false) }
  }

  if (!info) return <main className="qr-menu qr-state"><div><h1>RestOS+</h1>
    <p role="status">{visit.error || 'Cargando la carta…'}</p>
    {visit.error && <button className="qr-refresh" onClick={refresh}>Reintentar</button>}
  </div></main>

  return <main className={'qr-menu' + (ordering && summary.count ? ' with-cart' : '')} style={{ '--qr-brand': color }}>
    <header className="qr-hero">
      {brand.logoUrl && <img className="qr-logo" src={brand.logoUrl} alt="" />}
      <div><p className="qr-eyebrow">{info.location?.name}{info.restaurant?.currency && ` · ${inStatus && snapshot?.currencyCode || info.restaurant.currency}`}</p><h1>{brand.name || 'RestOS+'}</h1>
        {title && <p className="qr-table-title">{title}</p>}</div>
    </header>
    <div className="qr-content">
      {!visit.online && <p className="qr-table-warning" role="alert">Sin conexión. Conservamos tu carrito en este dispositivo.</p>}
      {visit.error && <div className="qr-table-warning" role="alert">{visit.error} <button type="button" className="qr-refresh" onClick={refresh}>Reintentar</button></div>}
      {visit.notice && <p role="status" className="qr-guest-success">{visit.notice}</p>}
      {service && access && info.tableEnabled && info.orderingPaused && (
        <div className="qr-table-warning qr-table-paused" role="status">
          <div><strong>Pedidos en pausa</strong>El personal debe revisar la mesa antes de recibir más pedidos. Puedes consultar la carta.</div>
          <button type="button" className="qr-refresh" onClick={refresh}>Revisar mesa</button>
        </div>
      )}
      {service && !inStatus && !inMenu && <QrAttentionClient info={info} tableArgs={visit.tableArgs}
        access={access} enableOrders={permitted} onAccess={visit.authorize} onActions={visit.onActions}
        onOpen={open} onRefresh={refresh} hasReceipt={Boolean(visit.receipt)} />}
      {service && (inStatus || inMenu) && <nav className="qr-page-nav" aria-label="Navegación de mesa">
        <button type="button" className="qr-refresh" onClick={() => open('home')}>‹ Mi mesa</button>
        {inMenu && tracking && visit.receipt && <button type="button" className="qr-refresh" onClick={() => open('status')}>Mis pedidos</button>}
        {permitted && !ordering && <button type="button" className="qr-refresh qr-again" onClick={() => open('order')}>
          {visit.receipt ? 'Pedir algo más' : 'Realizar pedido'}
        </button>}
      </nav>}
      {inStatus && visit.receipt && !snapshot && !visit.statusError && <p className="qr-table-info" role="status">Actualizando tus pedidos…</p>}
      {inStatus && (snapshot || !visit.receipt || visit.statusError) && <Receipt snapshot={snapshot} price={value => formatMoneyValue(value, snapshot?.currencyCode || info.restaurant.currency)} timezone={brand.timezone}
        onRefresh={visit.refreshStatus} error={visit.statusError} />}
      {inMenu && <div id="qr-digital-menu">
        <div className="qr-heading"><div><small>{ordering ? 'ELIGE TUS PRODUCTOS' : 'MENÚ DIGITAL'}</small><h2>Nuestra carta</h2></div>
          <button type="button" className="qr-refresh" onClick={refresh}>Actualizar existencias</button></div>
        {service && (!info.tableEnabled || !info.customerOrderingEnabled) && <p className="qr-table-info">Los pedidos por QR están desactivados. Puedes consultar la carta y solicitar atención.</p>}
        <label className="qr-search"><span aria-hidden="true">⌕</span><input type="search" aria-label="Buscar platos o bebidas" placeholder="Buscar platos o bebidas" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <section className="qr-allergy-filter">
          <button type="button" className="qr-allergy-toggle" aria-expanded={allergyExpanded} onClick={() => setAllergyExpanded(v => !v)}>
            <span>⚠ Alérgenos {allergySelection.length ? `· ${allergySelection.length} seleccionados` : '· Filtrar menú'}</span>
            <span aria-hidden="true">{allergyExpanded ? '▴' : '▾'}</span>
          </button>
          {allergyExpanded && <div className="qr-allergy-options">
            <p>Selecciona los alérgenos que debes evitar. Se ocultarán los productos que los tengan registrados como «contiene» o «puede contener».</p>
            <div className="qr-allergy-grid">
              {(menu.allergenCatalog || []).map(allergen => {
                const selected = allergySelection.find(a => a.allergenId === allergen.id)
                return <div className={`qr-allergy-choice ${selected ? 'selected' : ''}`} key={allergen.id}>
                  <label>
                    <input type="checkbox" checked={Boolean(selected)} onChange={() => toggleAllergen(allergen.id)} />
                    <span>{allergen.icon || '⚠'}</span><b>{allergen.nameEs}</b>
                  </label>
                  {selected && Boolean(allergen.subtypes?.length) && <div className="qr-allergy-subtypes">
                    <small>Especifica el subtipo (opcional)</small>
                    {allergen.subtypes.map(subtype => <label key={subtype.id}>
                      <input type="checkbox" checked={(selected.subtypeIds || []).includes(subtype.id)} onChange={() => toggleSubtype(allergen.id, subtype.id)} />
                      {subtype.nameEs}
                    </label>)}
                  </div>}
                </div>
              })}
            </div>
            {allergySelection.length > 0 && <button className="qr-allergy-clear" onClick={() => setDeclaredAllergies([])} type="button">Quitar filtros</button>}
            <p className="qr-allergy-safety"><b>Importante:</b> el filtro depende de los datos registrados por el restaurante. No garantiza la ausencia de contaminación cruzada ni la seguridad para personas alérgicas. Consulta siempre al personal.</p>
          </div>}
        </section>
        <div className="qr-categories" aria-label="Categorías">
          <button className={category === 'all' ? 'selected' : ''} onClick={() => setCategory('all')}>Todos</button>
          {(menu.categories || []).map(item => <button key={item.id} className={category === item.id ? 'selected' : ''} onClick={() => setCategory(item.id)}>{item.name}</button>)}
        </div>
        <div className="qr-results">{products.length} {products.length === 1 ? 'producto' : 'productos'}</div>
        <div className="qr-products">
          {products.map(product => <article className={'qr-product' + (product.available === false ? ' is-unavailable' : '')} key={product.id}>
            {product.imageUrl ? <img src={product.imageUrl} alt={product.name} loading="lazy" /> : <div className="qr-no-photo" aria-hidden="true">✦</div>}
            <div className="qr-product-info">
              <h3>{product.name}</h3>
              {product.description && <p>{product.description}</p>}
              <div className="qr-product-allergens">
                {product.allergens?.length
                  ? product.allergens.map(a => <span key={a.allergenId} className={a.level === 'may_contain' ? 'may-contain' : ''} title={a.level === 'may_contain' ? 'Puede contener' : 'Contiene'}>
                    {a.icon || '⚠'} {a.nameEs}{a.level === 'may_contain' ? ' (posible)' : ''}
                  </span>)
                  : <small>Alérgenos no declarados en la ficha</small>}
              </div>
              <strong>{price(product.price)}</strong>
              {product.available === false ? <span className="qr-sold-out">Agotado</span> : ordering &&
                <Quantity product={product} quantity={cart[product.id] || 0} adjust={adjust} />}
            </div>
          </article>)}
        </div>
        {!products.length && <div className="qr-empty">No encontramos productos disponibles con estos filtros.</div>}
      </div>}
      {ordering && summary.count > 0 && <button type="button" className="qr-cart-bar" onClick={() => {
        setShowCart(true)
        setOrderError('')
        updateWhenNeeded()
      }}>
        <span><b>{summary.count}</b> Ver carrito</span><strong>{summary.valid ? price(summary.total) : 'Revisar'}</strong>
      </button>}
      {ordering && showCart && summary.count > 0 && <CartDialog title={title} summary={summary} price={price}
        adjust={adjust} allergies={declared} close={() => setShowCart(false)} send={send} sending={sending}
        disabled={!canOpenTable || !visit.online || authBusy}
        error={!visit.online ? 'Sin conexión. Tu carrito se conservará para reintentar.' : orderError}>
          {authMode !== 'disabled' && (
            <div className="qr-customer-auth">
              <div className="qr-customer-auth-heading">
                <b>{customerUser ? 'Identidad del cliente verificada' : mustSignIn ? 'Identifícate para hacer pedidos' : 'Identificación opcional'}</b>
                <small>{mustSignIn ? 'Inicia sesión para realizar pedidos. Ya tienes acceso a la mesa con el código general de 6 dígitos.' : 'Puedes identificarte opcionalmente. Para pedir se usa la autorización general de 6 dígitos.'}</small>
              </div>
              {customerUser ? (
                <div className="qr-customer-profile">
                  <span>✓ {customerUser.email || 'Cuenta conectada'}</span>
                  <button type="button" onClick={async () => {
                    await supabase.auth.signOut()
                    setCustomerUser(null)
                    visit.remember(null)
                    visit.resetAccess()
                    setCart({})
                    setAllergySelection([])
                  }}>Salir</button>
                </div>
              ) : (
                <div className="qr-customer-provider-actions">
                  <button type="button" className="qr-customer-provider" disabled={authBusy || authLoading || providerAvailability?.google === false} onClick={() => signInCustomer('google')}>Continuar con Google</button>
                  <button type="button" className="qr-customer-provider" disabled={authBusy || authLoading || providerAvailability?.apple === false} onClick={() => signInCustomer('apple')}>Continuar con Apple</button>
                </div>
              )}
              {mustSignIn && !customerUser && providerAvailability && !providerAvailability.google && !providerAvailability.apple && (
                <p role="status" className="qr-table-warning">El acceso con Google y Apple no está disponible. Puedes pedir ayuda al personal.</p>
              )}
              {authError && <p role="alert" className="qr-table-warning">{authError}</p>}
            </div>
          )}
      </CartDialog>}
      <footer className="qr-footer">{brand.name} · RestOS+</footer>
    </div>
  </main>
}
