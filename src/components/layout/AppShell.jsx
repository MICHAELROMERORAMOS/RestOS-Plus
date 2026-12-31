import React, { useEffect, useState } from 'react'
import Terminal from './Terminal.jsx'
import { isAndroidTerminal } from '../../lib/androidClient.js'
import Sidebar from './Sidebar.jsx'
import Topbar from './Topbar.jsx'
import QrRotatingCodeQuickAccess from '../QrRotatingCodeQuickAccess.jsx'

const SIDEBAR_STORAGE_KEY = 'restos-plus-sidebar-collapsed-v2'

function loadSidebarPreference() {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export default function AppShell({
  theme,
  children,
  navItems,
  home, onHome, alerts,
  activeView,
  onNavigate,
  userContext,
  onLogout,
  canKitchen,
  canOrder,
  onNewOrder,
  companyName,
  locations = [],
  activeLocation,
  onLocationChange,
  workspaceMode = 'branch',
  canCompanyControl = false,
  canViewQrCode = false,
  onEnterCentral,
  onEnterBranch,
}) {
  const terminal = isAndroidTerminal() && workspaceMode !== 'platform'
  const homeStorageKey = `restos:home:v1:${userContext?.membership?.restaurant_id || 'local'}:${userContext?.id || 'demo'}`
  const current = navItems.find((item) => item.id === activeView)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(loadSidebarPreference)
  const [qrCodeVisible, setQrCodeVisible] = useState(false)

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed))
    } catch {
      // Sidebar preference is non-critical.
    }
  }, [sidebarCollapsed])

  function handleSidebarNavigate(view) {
    onNavigate(view)
  }

  const contextLabel = workspaceMode === 'platform'
    ? 'Plataforma RestOS+'
    : workspaceMode === 'central'
      ? 'Control central'
      : (activeLocation?.name || 'Sucursal')

  return (
    <div data-theme={theme.id} data-night={theme.dark}
      style={theme.id === 'original' ? undefined : {
        '--side': theme.side, '--brand': theme.brand, '--bg': theme.bg, '--highlight': theme.accent,
      }}
      className={`app ${terminal ? 'term-app' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : 'sidebar-expanded'}`}>
      {terminal ? <>
        <Terminal key={homeStorageKey} homeStorageKey={homeStorageKey} items={navItems} active={activeView} go={onNavigate} branch={activeLocation}
          locations={locations} switchBranch={onLocationChange} company={companyName}
          onLogout={onLogout} home={home} alerts={alerts}
          onHome={()=>{setQrCodeVisible(false); return onHome()}}
          qr={canViewQrCode ? () => setQrCodeVisible(true) : null}>
          {children}
          {canViewQrCode && qrCodeVisible && activeLocation?.id && <QrRotatingCodeQuickAccess key={activeLocation.id} locationId={activeLocation.id} locationName={activeLocation.name} onClose={() => setQrCodeVisible(false)} />}
        </Terminal>
      </> : <>
      <Sidebar
        items={navItems}
        activeView={activeView}
        onNavigate={handleSidebarNavigate}
        userContext={userContext}
        companyName={companyName}
        onLogout={onLogout}
        collapsed={sidebarCollapsed}
        onToggleCollapsed={() => setSidebarCollapsed((currentValue) => !currentValue)}
        contextLabel={contextLabel}
      />

      <main className="main">
        <Topbar
          title={current?.label || 'RestOS+'}
          canKitchen={canKitchen}
          canOrder={canOrder}
          onKitchen={() => onNavigate('kitchen')}
          onNewOrder={onNewOrder}
          companyName={companyName}
          locations={locations}
          activeLocation={activeLocation}
          onLocationChange={onLocationChange}
          workspaceMode={workspaceMode}
          canCompanyControl={canCompanyControl}
          canViewQrCode={canViewQrCode}
          onShowQrCode={() => setQrCodeVisible(true)}
          onEnterCentral={onEnterCentral}
          onEnterBranch={onEnterBranch}
          onLogout={onLogout}
        />
        {qrCodeVisible && workspaceMode === 'branch' && activeLocation?.id && (
          <QrRotatingCodeQuickAccess locationId={activeLocation.id} locationName={activeLocation.name} onClose={() => setQrCodeVisible(false)} />
        )}
        <div className="content-scroll">
          <div className="content">{children}</div>
        </div>
      </main>
      </>}
    </div>
  )
}
