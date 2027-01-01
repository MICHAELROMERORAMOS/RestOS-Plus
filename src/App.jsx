import { useAndroidAlerts } from './lib/useAndroidAlerts.js'
import { showMessage, askConfirmation } from './lib/userFeedback.js'
import { useFeedbackScope } from './components/Feedback.jsx'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AuthProvider, useAuth } from './context/AuthContext.jsx'
import { RestaurantProvider, useRestaurant } from './context/RestaurantContext.jsx'
import AuthGateway from './features/auth/AuthGateway.jsx'
import AppShell from './components/layout/AppShell.jsx'
import { NAV_ITEMS, pathForView, scopeForView, viewFromPath } from './config/navigation.js'
import CompanyControlPage from './pages/CompanyControlPage.jsx'
import DashboardPage from './pages/DashboardPage.jsx'
import TablesPage from './pages/TablesPage.jsx'
import QuickServicePage from './pages/QuickServicePage.jsx'
import DeliveriesPage from './pages/DeliveriesPage.jsx'
import OrderPage from './pages/OrderPage.jsx'
import StationPage from './pages/StationPage.jsx'
import CashierPage from './pages/CashierPage.jsx'
import InvoiceVoidPage from './pages/InvoiceVoidPage.jsx'
import InvoiceRegisterPage from './pages/InvoiceRegisterPage.jsx'
import InventoryPage from './pages/InventoryPage.jsx'
import ProductsPage from './pages/ProductsPage.jsx'
import ProductAvailabilityPage from './pages/ProductAvailabilityPage.jsx'
import CustomersPage from './pages/CustomersPage.jsx'
import ReservationsPage from './pages/ReservationsPage.jsx'
import StaffPage from './pages/StaffPage.jsx'
import BranchesPage from './pages/BranchesPage.jsx'
import DeveloperPortal from './pages/DeveloperPortal.jsx'
import ReportsPage from './pages/ReportsPage.jsx'
import ShiftClosePage from './pages/ShiftClosePage.jsx'
import TvPage from './pages/TvPage.jsx'
import SettingsPage from './pages/SettingsPage.jsx'
import QrOrdersPage from './pages/QrOrdersPage.jsx'
import QrStaffNotice from './components/QrStaffNotice.jsx'
import './styles/global.css'
import './styles/themes.css'
import './styles/terminal.css'
import { isAndroidTerminal, terminalHome } from './lib/androidClient.js'
import { resolveTheme } from './lib/themes.js'
import { isLegacyPlatformPath, isPlatformAdminSurface } from './lib/appSurface.js'

function MainApplication() {
  const auth = useAuth()
  const restaurant = useRestaurant()

  const accessibleItems = useMemo(
    () => NAV_ITEMS.filter((item) => {
      if (item.id === 'qr-orders' && !auth.can('orders.create') && !auth.can('tables.manage') && !auth.can('payments.create')) return false
      if (item.stationType) {
        const station = restaurant.menuStations.find((candidate) => (
          candidate.stationType === item.stationType && candidate.active !== false
        ))
        if (!station) return false
      }
      if (item.permission && !auth.can(item.permission)) return false
      if (item.contextPermission && !auth.can(item.contextPermission)) return false
      return true
    }),
    [
      auth.permissions,
      auth.isDesignMode,
      restaurant.menuStations,
    ],
  )

  const terminal = isAndroidTerminal()
  const home = terminalHome(accessibleItems)
  const alerts = useAndroidAlerts(auth, restaurant, accessibleItems, visitFromTerminal)
  const [activeView, setActiveView] = useState(
    () => viewFromPath(window.location.pathname) || 'dashboard',
  )

  const activeScope = scopeForView(activeView)
  useFeedbackScope(`${auth.userContext?.id || auth.mode}:${auth.userContext?.membership?.restaurant_id || ''}:${restaurant.activeLocation?.id || ''}:${activeView}`)

  // Session storage is isolated per browser tab. Saved identities are checked against
  // the authenticated restaurant, user and fully loaded branch before restoration.
  const orderContextKey = 'restosplus:active-order-tab'
  const resumeInFlightRef = useRef(false)
  const [restoringOrder, setRestoringOrder] = useState(false)
  function rememberOrderContext(mode, reference) {
    if (!reference || !restaurant.activeLocation?.id) return
    try {
      window.sessionStorage.setItem(orderContextKey, JSON.stringify({
        mode,
        tableId: mode === 'table' ? String(reference) : null,
        orderId: mode !== 'table' ? String(reference) : null,
        restaurantId: auth.userContext?.membership?.restaurant_id || null,
        userId: auth.userContext?.id || null,
        locationId: restaurant.activeLocation.id,
      }))
    } catch {
      // A disabled storage API must not prevent taking an order.
    }
  }

  useEffect(() => {
    // Don't restore from local cached tables: wait for the fresh server state.
    if (activeView !== 'order') return
    if (restaurant.currentTableId || restaurant.currentOrderId) return
    if (resumeInFlightRef.current) return
    if (!restaurant.activeLocation?.id || restaurant.operationalReadyLocationId !== restaurant.activeLocation.id) return
    let saved = null
    try { saved = JSON.parse(window.sessionStorage.getItem(orderContextKey) || 'null') } catch { saved = null }
    const sameAccount = saved
      && saved.restaurantId === (auth.userContext?.membership?.restaurant_id || null)
      && saved.userId === (auth.userContext?.id || null)
      && saved.locationId === restaurant.activeLocation.id
    const validTable = saved?.mode === 'table'
      && restaurant.state.tables.some((table) => table.id === saved.tableId && table.active !== false)
    const existingTableAccount = validTable && restaurant.state.orders.some((order) =>
      order.mode === 'table'
      && (order.tableIds || []).includes(saved.tableId)
      && !['closed', 'cancelled', 'merged'].includes(order.status))
    const myActiveDraftSession = validTable && restaurant.tableSessionForTable(saved.tableId)?.claimedByMe
    const validServiceOrder = ['quick', 'delivery'].includes(saved?.mode)
      && restaurant.state.orders.some((order) =>
        String(order.id) === String(saved.orderId)
        && order.mode === saved.mode
        && !['closed', 'cancelled', 'merged'].includes(order.status))

    if (!sameAccount || !(existingTableAccount || myActiveDraftSession || validServiceOrder)) {
      try { window.sessionStorage.removeItem(orderContextKey) } catch {}
      window.history.replaceState({ view: 'tables' }, '', pathForView('tables'))
      setActiveView('tables')
      return
    }

    resumeInFlightRef.current = true
    setRestoringOrder(true)
    Promise.resolve(
      saved.mode === 'table'
        ? restaurant.openTable(saved.tableId)
        : saved.mode === 'quick'
          ? restaurant.openQuickOrder(Number(saved.orderId))
          : restaurant.openDelivery(Number(saved.orderId)),
    ).then((result) => {
      if (!result?.ok) {
        try { window.sessionStorage.removeItem(orderContextKey) } catch {}
        window.history.replaceState({ view: 'tables' }, '', pathForView('tables'))
        setActiveView('tables')
      }
    }).catch(() => {
      try { window.sessionStorage.removeItem(orderContextKey) } catch {}
      window.history.replaceState({ view: 'tables' }, '', pathForView('tables'))
      setActiveView('tables')
    }).finally(() => {
      resumeInFlightRef.current = false
      setRestoringOrder(false)
    })
  }, [
    activeView, restaurant.activeLocation?.id, restaurant.operationalReadyLocationId,
    restaurant.currentTableId, restaurant.currentOrderId, restaurant.state.orders,
    restaurant.state.tables, restaurant.tableOrderSessions, auth.userContext?.id,
  ])

  useEffect(() => {
    // Covers table transfers and order changes while staying on the order screen.
    if (activeView !== 'order' || !restaurant.activeLocation?.id) return
    if (restaurant.orderMode === 'table' && restaurant.currentTableId) {
      rememberOrderContext('table', restaurant.currentTableId)
    } else if (['quick', 'delivery'].includes(restaurant.orderMode) && restaurant.currentOrderId) {
      rememberOrderContext(restaurant.orderMode, restaurant.currentOrderId)
    }
  }, [
    activeView, restaurant.orderMode, restaurant.currentTableId, restaurant.currentOrderId,
    restaurant.activeLocation?.id, auth.userContext?.id,
  ])

  const visibleItems = useMemo(
    () => accessibleItems.filter((item) => !item.hidden && (terminal || item.scope === activeScope)),
    [accessibleItems, activeScope, terminal],
  )

  useEffect(() => {
    function syncViewFromUrl() {
      const requestedView = viewFromPath(window.location.pathname)

      if (requestedView) {
        setActiveView(requestedView)
        const canonicalPath = pathForView(requestedView)
        if (window.location.pathname !== canonicalPath) {
          window.history.replaceState({ view: requestedView }, '', canonicalPath)
        }
        return
      }

      setActiveView('dashboard')
      window.history.replaceState({ view: 'dashboard' }, '', pathForView('dashboard'))
    }

    syncViewFromUrl()
    window.addEventListener('popstate', syncViewFromUrl)
    return () => window.removeEventListener('popstate', syncViewFromUrl)
  }, [])

  // A station role may have no allowed page until its branch catalog arrives.
  useEffect(() => {
    if (!terminal || !home || accessibleItems.some(item => item.id === activeView)) return
    if (!restaurant.operationalReadyLocationId && !auth.isDesignMode && !restaurant.remoteError) return
    navigate(home)
  }, [terminal, home, activeView, accessibleItems, restaurant.operationalReadyLocationId, restaurant.remoteError, auth.isDesignMode])

  async function visitFromTerminal(target) {
    if (!target || !accessibleItems.some(item => item.id === target && !item.hidden)) return
    if (activeView === 'order') {
      if (document.querySelector('.term-workspace[inert]')) return
      if (restaurant.draft.length && !await askConfirmation(
        'Quedan productos sin enviar. El borrador se conservará en este dispositivo para continuar después.',
        { title:'Salir del pedido', confirmLabel:'Guardar y salir', cancelLabel:'Seguir aquí' },
      )) return
    }
    if (target === activeView) document.querySelector('.term-content')?.scrollTo(0,0)
    else navigate(target)
  }

  function navigate(view) {
    if (view === 'tv' && !isAndroidTerminal()) {
      const tvUrl = new URL(pathForView('tv'), window.location.origin)
      if (restaurant.activeLocation?.id) tvUrl.searchParams.set('location', restaurant.activeLocation.id)
      window.open(tvUrl.toString(), '_blank', 'noopener,noreferrer')
      return true
    }

    const item = accessibleItems.find((candidate) => candidate.id === view)

    if (!item) {
      showMessage('Tu usuario no tiene permiso para abrir este módulo.')
      return false
    }

    if (view !== 'order') {
      try { window.sessionStorage.removeItem(orderContextKey) } catch {}
    }
    setActiveView(view)
    const nextPath = pathForView(view)
    if (window.location.pathname !== nextPath) {
      if (isAndroidTerminal()) window.history.replaceState({ view }, '', nextPath)
      else window.history.pushState({ view }, '', nextPath)
    }
    return true
  }

  async function enterBranch(locationId = null) {
    if (locationId && String(locationId) !== String(restaurant.activeLocation?.id || '')) {
      const result = await restaurant.switchLocation(locationId)
      if (!result?.ok) return result
    }
    navigate(terminal ? home : 'dashboard')
    return { ok: true }
  }

  async function openTable(tableId, { confirmed = false } = {}) {
    const status = restaurant.getTableVisualStatus(tableId)

    if (status === 'free' && !confirmed) {
      const accepted = await askConfirmation(
        `¿Deseas abrir ${restaurant.tableLabel(tableId)} para tomar el pedido?`, { title: 'Abrir mesa', confirmLabel: 'Abrir mesa', tone: 'info' })
      if (!accepted) return { ok: false, cancelled: true }
    }

    const result = await restaurant.openTable(tableId)
    if (!result?.ok) {
      if (!confirmed && !result?.cancelled) {
        showMessage(result?.message || 'No se pudo abrir la mesa.')
      }
      return result
    }

    rememberOrderContext('table', tableId)
    navigate('order')
    return result
  }

  async function quickService() {
    const result = await restaurant.startQuickOrder()
    if (result.ok) { rememberOrderContext('quick', result.orderId); navigate('order') }
    return result
  }

  function openQuickOrder(orderId) {
    const result = restaurant.openQuickOrder(orderId)
    if (result.ok) { rememberOrderContext('quick', orderId); navigate('order') }
    return result
  }

  async function startDelivery(delivery) {
    const result = await restaurant.startDelivery(delivery)
    if (result.ok) { rememberOrderContext('delivery', result.orderId); navigate('order') }
    return result
  }

  function openDelivery(orderId) {
    const result = restaurant.openDelivery(orderId)
    if (result.ok) { rememberOrderContext('delivery', orderId); navigate('order') }
    return result
  }

  const pages = {
    central: <CompanyControlPage onNavigate={navigate} onEnterBranch={enterBranch} />,
    dashboard: <DashboardPage onNavigate={navigate} onOpenTable={openTable} onNewOrder={() => navigate('tables')} />,
    tables: <TablesPage onOpenTable={openTable} onNavigate={navigate} />,
    'quick-service': (
      <QuickServicePage
        onStartQuickOrder={quickService}
        onOpenQuickOrder={openQuickOrder}
      />
    ),
    deliveries: <DeliveriesPage onStartDelivery={startDelivery} onOpenDelivery={openDelivery} />,
    order: restoringOrder || (!restaurant.currentTableId && !restaurant.currentOrderId) ? (
      <div className="panel"><h2>Restaurando pedido…</h2><p>Verificando la mesa y sus comandas.</p></div>
    ) : <OrderPage onNavigate={navigate} />,
    kitchen: <StationPage station="kitchen" />,
    bar: <StationPage station="bar" />,
    dessert: <StationPage station="dessert" />,
    coffee: <StationPage station="coffee" />,
    'other-station': <StationPage station="other" />,
    cashier: <CashierPage />,
    'void-invoice': <InvoiceVoidPage />,
    'invoice-register': <InvoiceRegisterPage />,
    inventory: <InventoryPage />,
    products: <ProductsPage />,
    availability: <ProductAvailabilityPage />,
    customers: <CustomersPage />,
    reservations: <ReservationsPage />,
    staff: <StaffPage />,
    branches: <BranchesPage />,
    reports: <ReportsPage />,
    'shift-close': <ShiftClosePage key={restaurant.activeLocation?.id} onNavigate={navigate} canNavigate={(view) => accessibleItems.some(item => item.id === view)} />,
    tv: <TvPage />,
    settings: <SettingsPage />,
    'qr-orders': <QrOrdersPage />,
  }

  const activeViewAllowed = accessibleItems.some((item) => item.id === activeView)

  if (activeView === 'tv' && activeViewAllowed && !isAndroidTerminal()) {
    return <TvPage standalone />
  }

  const activePage = activeViewAllowed
    ? (pages[activeView] || pages.dashboard)
    : terminal && !auth.isDesignMode && !restaurant.operationalReadyLocationId && !restaurant.remoteError
      ? <div className="card" role="status">Abriendo la sucursal…</div>
      : (
      <div className="panel">
        <h2>Acceso restringido</h2>
        <p>Tu usuario no tiene permiso para abrir esta sección.</p>
        {home && <button type="button" className="btn" onClick={() => navigate(home)}>
          Ir a Inicio
        </button>}
      </div>
    )

  return (
    <AppShell
      theme={resolveTheme(restaurant.themeRecord?.extra, activeScope === 'branch' && restaurant.activeLocation?.id)}
      navItems={visibleItems}
      home={home}
      alerts={alerts}
      onHome={() => visitFromTerminal(home)}
      activeView={terminal && (!activeViewAllowed || (activeView === 'order' && (restoringOrder || (!restaurant.currentTableId && !restaurant.currentOrderId)))) ? 'restricted' : activeView}
      onNavigate={navigate}
      userContext={auth.userContext}
      onLogout={async () => {
        await auth.logout()
        window.history.replaceState({ view: 'dashboard' }, '', '/')
      }}
      canKitchen={activeScope === 'branch' && auth.can('kitchen.view') && restaurant.menuStations.some((station) => station.stationType === 'kitchen' && station.active !== false)}
      canOrder={activeScope === 'branch' && auth.can('orders.create')}
      onNewOrder={() => navigate('tables')}
      companyName={auth.userContext?.restaurant || 'Empresa'}
      locations={restaurant.locations}
      activeLocation={restaurant.activeLocation}
      onLocationChange={restaurant.switchLocation}
      workspaceMode={activeScope}
      canCompanyControl={auth.can('company.control.view')}
      canViewQrCode={auth.can('orders.create') || auth.can('tables.manage') || auth.can('payments.create') || auth.can('settings.manage')}
      onEnterCentral={() => navigate('central')}
      onEnterBranch={enterBranch}
    >
      {!alerts && activeScope === 'branch' && !auth.isDesignMode && restaurant.activeLocation?.id &&
        !['tables', 'qr-orders'].includes(activeView) && accessibleItems.some(item => item.id === 'qr-orders') &&
        <QrStaffNotice key={restaurant.activeLocation.id} locationId={restaurant.activeLocation.id} onOpen={() => navigate('qr-orders')} />}
      <React.Fragment key={activeScope === 'branch' ? restaurant.activeLocation?.id : 'central'}>
        {activePage}
      </React.Fragment>
    </AppShell>
  )
}

function AuthenticatedApplication() {
  const auth = useAuth()
  const platformSurface = isPlatformAdminSurface()
  useFeedbackScope(`${auth.mode}:${auth.userContext?.id || ''}`)

  useEffect(() => {
    if (!platformSurface && isLegacyPlatformPath()) {
      window.location.replace('/')
    }
  }, [platformSurface])

  if (platformSurface) return <DeveloperPortal />

  if (isLegacyPlatformPath()) {
    return (
      <div className="app-loader">
        <div><img className="app-loader-logo" src="/branding/restosplus-logo.png" alt="RestOS+" /><span>Abriendo aplicación de clientes…</span></div>
      </div>
    )
  }

  return (
    <RestaurantProvider key={`${auth.userContext?.id || auth.mode}:${auth.userContext?.membership?.restaurant_id || ''}`}>
      <MainApplication />
    </RestaurantProvider>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <AuthGateway>
        <AuthenticatedApplication />
      </AuthGateway>
    </AuthProvider>
  )
}
