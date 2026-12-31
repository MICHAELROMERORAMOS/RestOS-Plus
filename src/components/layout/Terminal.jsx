import React, { useEffect, useState } from 'react'
import { feedbackSnapshot, resolveFeedback, showMessage } from '../../lib/userFeedback.js'
import { terminalGroups } from '../../lib/androidClient.js'
import { HomeButton, HomeIcon, TerminalNavigation, useHomePreference } from './TerminalHome.jsx'
import ModalFrame from '../ModalFrame.jsx'

const icons = {
  tables:'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v5H3z M14 15h7v5h-7z',
  'quick-service':'M14 2 4 14h7l-1 8 10-13h-7z',
  deliveries:'M2 5h12v12H9m-4 0H2V5m12 4h4l4 5v3h-2m-4 0h-2M9 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0m11 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  more:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  dashboard:'M3 3h7v11H3zM14 3h7v6h-7zM14 13h7v8h-7zM3 18h7v3H3z',
  'qr-orders':'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h4m-7 4h3m4 0h.1M21 14h.1',
  kitchen:'M6 17v-4a4 4 0 0 1 1-8 6 6 0 0 1 10 0 4 4 0 0 1 1 8v4H6Zm0 0v4h12v-4M10 17v-4m4 4v-4',
  bar:'M3 3h18l-9 10L3 3Zm9 10v8M7 21h10M7 7h10',
  coffee:'M3 8h14v6a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6V8Zm14 1h1a3 3 0 1 1 0 6h-1M6 3v2m4-2v2m4-2v2',
  dessert:'M3 12h18v9H3zM3 16q2 3 5 0 2 3 4 0 2 3 4 0 3 3 5 0M3 12l12-6 6 6M11 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  'other-station':'M2 18h20M4 16a8 8 0 0 1 16 0M12 8V5m-2 0h4',
  cashier:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M2 10h20M6 15h4',
  'void-invoice':'M12 21H4V3h13v7M8 8h5m-5 4h3m4 3 6 6m0-6-6 6',
  'invoice-register':'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h5',
  'shift-close':'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
  inventory:'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  availability:'M21 12a9 9 0 1 1-9-9M8 12l3 3L21 5',
  customers:'M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 21v-2a5 5 0 0 1 5-4h4a5 5 0 0 1 5 4v2m1-17a4 4 0 0 1 0 8m1 3q4 1 4 6',
  reservations:'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18m-13 5 3 3 5-5',
  reports:'M3 3v18h18M7 16v-4m5 4V6m5 10V9',
  tv:'M2 5h20v13H2zM8 21h8M12 18v3',
  settings:'M3 7h6m4 0h8M3 17h10m4 0h4M13 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  central:'M3 21h18M5 21V3h10v18m0-13h4v13M9 7h2M9 11h2M9 15h2',
  products:'M3 3h8v8H3zM15 3h6v8h-6zM3 15h8v6H3zM15 18h6m-3-3v6',
  branches:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  staff:'M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5Zm-4 9 3 3 5-5',
  logout:'M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5',
  bell:'M5 10a7 7 0 0 1 14 0v4l2 3H3l2-3ZM9 20q3 3 6 0',
  back:'M20 12H4m7-7-7 7 7 7',
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 6 5 5',
  ticket:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h5',
  close:'M6 6l12 12M6 18 18 6',
  plus:'M5 12h14M12 5v14',
  allergy:'M12 3 2 21h20L12 3Zm0 6v5m0 3v.1',
  options:'M4 7h8m4 0h4M4 17h3m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
}

export function TerminalIcon({ name }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name] || icons.more}/></svg>
}

export function useTerminalBack(enabled, handler) {
  useEffect(() => {
    if (!enabled) return
    function back(event) {
      if (event.defaultPrevented) return
      const dialog = feedbackSnapshot().dialog
      if (dialog) {
        event.preventDefault()
        resolveFeedback(dialog.id, dialog.kind === 'confirm' ? false : null)
        return
      }
      const expandedCode = document.querySelector('.qr-attention-display-close')
      if (expandedCode) { event.preventDefault(); expandedCode.click(); return }
      if (document.querySelector('.qr-code-quick-overlay')) {
        event.preventDefault()
        window.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape' }))
        return
      }
      const qrMenu = document.querySelector('.table-qr-context-backdrop')
      if (qrMenu) {
        event.preventDefault()
        qrMenu.click()
        return
      }
      const top = Array.from(document.querySelectorAll('.restos-modal-frame.open')).pop()
      if (top) {
        event.preventDefault()
        top.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true, cancelable:true }))
        return
      }
      if (handler()) event.preventDefault()
    }
    window.addEventListener('restos:back', back)
    return () => window.removeEventListener('restos:back', back)
  }, [enabled, handler])
}

const labels = { tables:'Mesas', 'quick-service':'Rápido', deliveries:'Domicilios' }

export default function Terminal({ items, active, go, branch, locations, switchBranch, company, onLogout,
  home, onHome, homeStorageKey, qr, alerts, children }) {
  const [more,setMore] = useState(false)
  const [switching,setSwitching] = useState(false)
  const [dock, save] = useHomePreference(homeStorageKey)
  const [layers, setLayers] = useState([])
  const groups = terminalGroups(items)
  const order = active === 'order'
  useTerminalBack(!order, () => {
    if (active !== home && home) { void onHome(); return true }
    return false
  })
  useEffect(() => { setMore(false) }, [active, branch?.id])
  async function changeBranch(event) {
    const id = event.target.value
    if (!id || id === branch?.id) return
    setSwitching(true)
    try {
      const result = await switchBranch(id)
      if (!result?.ok) showMessage(result?.message || 'No se pudo cambiar la sucursal.')
      else { setMore(false); go(home) }
    } finally { setSwitching(false) }
  }
  function visit(id) { setMore(false); go(id) }
  function goHome() {
    if (switching) return
    if (active === home) document.querySelector('.term-content')?.scrollTo(0,0)
    setMore(false)
    return onHome()
  }
  return <TerminalNavigation.Provider value={home ? {goHome, dock, save, setLayers, top:layers.at(-1)} : null}>
    <main className={order ? 'terminal terminal-taking' : 'terminal'}>
    {!order && !more && <HomeButton />}
    <div key={active} className="term-content" inert={more || undefined}>{children}</div>
    {!order && <nav className="term-tabs" aria-label="Servicio" inert={more || undefined}>
      {items.filter(item=>labels[item.id]).map(item=><button key={item.id} aria-current={active===item.id?'page':undefined} onClick={()=>visit(item.id)}><TerminalIcon name={item.id}/>{labels[item.id]}</button>)}
      <button onClick={()=>setMore(true)}><TerminalIcon name="more"/>Menú</button>
    </nav>}
    {more && <ModalFrame className="modal open term-menu" aria-label="Menú" onClick={()=>!switching && setMore(false)}>
      <HomeButton overlay disabled={switching}/>
      <div className="modal-card term-menu-body" onClick={event=>event.stopPropagation()}>
        <div className="term-menu-top">
          <header className="term-head">
            <div><small>{[company,branch?.name].filter(Boolean).join(' · ')}</small><strong>Menú</strong></div>
            {home && dock.hidden && <button type="button" className="term-small" disabled={switching} onClick={goHome}>Ir a Inicio</button>}
            <button type="button" className="term-square" aria-label="Cerrar menú" disabled={switching}
              onClick={()=>setMore(false)}><TerminalIcon name="close"/></button>
          </header>
          {qr && branch?.id && <button className="term-qr-access" aria-label="Código QR" type="button"
            disabled={switching} onClick={()=>{setMore(false); qr()}}>
            <span className="term-qr-mark"><TerminalIcon name="qr-orders"/></span>
            <span><b>Código QR</b><small>Ver el código de la sucursal</small></span>
            <svg aria-hidden="true" width="22" height="22" fill="none" viewBox="0 0 24 24" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6"/></svg>
          </button>}
          {home && <button className="term-float-setting" type="button" role="switch" aria-label="Inicio flotante"
            aria-checked={!dock.hidden} disabled={switching} onClick={()=>save({...dock,hidden:!dock.hidden})}>
            <HomeIcon/>Inicio flotante<span aria-hidden="true"/>
          </button>}
        </div>
        <div className="term-menu-scroll">
          <div className="term-menu-inner">
            {locations.length>1 && <label className="term-location">Sucursal
              <select value={branch?.id || ''} disabled={switching} onChange={changeBranch}>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>
            </label>}
            {groups.map(({title,links}) => <section key={title}>
              <h3>{title}</h3>
              <div className="term-tiles">
                {links.map(item=><button type="button" key={item.id} className="term-tile"
                  aria-current={active===item.id?'page':undefined} disabled={switching} onClick={()=>visit(item.id)}>
                  <span className="term-glyph"><TerminalIcon name={item.id}/></span>
                  <span>{item.label}</span>
                </button>)}
              </div>
            </section>)}
            {alerts && <div className="term-alert-settings">
              <TerminalIcon name="bell"/>
              <div><b>Avisos de Android</b><small>{alerts.label}</small></div>
              <button type="button" className="term-small" onClick={alerts.toggle} disabled={switching}>{alerts.action}</button>
            </div>}
            <button type="button" className="term-logout" disabled={switching} onClick={onLogout}>
              <TerminalIcon name="logout"/>Cerrar sesión
            </button>
          </div>
        </div>
      </div>
    </ModalFrame>}
    </main>
  </TerminalNavigation.Provider>
}
