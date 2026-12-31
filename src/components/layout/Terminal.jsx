import React, { useEffect, useState } from 'react'
import { feedbackSnapshot, resolveFeedback, showMessage } from '../../lib/userFeedback.js'
import ModalFrame from '../ModalFrame.jsx'

const icons = {
  tables:'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v5H3z M14 15h7v5h-7z',
  'quick-service':'M14 2 4 14h7l-1 8 10-13h-7z',
  deliveries:'M2 5h12v12H9m-4 0H2V5m12 4h4l4 5v3h-2m-4 0h-2M9 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0m11 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  more:'M3 6h18M3 12h18M3 18h18',
  back:'M20 12H4m7-7-7 7 7 7',
  search:'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0m-2 6 5 5',
  ticket:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h5',
  close:'M6 6l12 12M6 18 18 6',
  plus:'M5 12h14M12 5v14',
  allergy:'M12 3 2 21h20L12 3Zm0 6v5m0 3v.1',
  options:'M4 7h8m4 0h4M4 17h3m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
}

export function TerminalIcon({ name }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>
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

export default function Terminal({ items, active, go, branch, locations, switchBranch, company, onLogout, central, qr, children }) {
  const [more,setMore] = useState(false)
  const [switching,setSwitching] = useState(false)
  const home = items.find(item => labels[item.id])?.id || items[0]?.id
  const order = active === 'order'
  useTerminalBack(!order, () => {
    if (active !== home && home) { go(home); return true }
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
  return <main className={order ? 'terminal terminal-taking' : 'terminal'}>
    {!order && <header className="term-head">
      <div><small>{company}</small><strong>{branch?.name || 'RestOS+'}</strong></div>
      {qr && branch?.id && <button className="term-small" onClick={qr}>Código QR</button>}
    </header>}
    <div key={active} className="term-content">{children}</div>
    {!order && <nav className="term-tabs" aria-label="Servicio">
      {items.filter(item=>labels[item.id]).map(item=><button key={item.id} aria-current={active===item.id?'page':undefined} onClick={()=>visit(item.id)}><TerminalIcon name={item.id}/>{labels[item.id]}</button>)}
      <button onClick={()=>setMore(true)}><TerminalIcon name="more"/>Más</button>
    </nav>}
    {more && <ModalFrame className="modal open term-sheet" onClick={()=>!switching && setMore(false)}>
      <div className="modal-card" onClick={event=>event.stopPropagation()}>
        <div className="term-row"><h3>Más opciones</h3><button className="term-square" aria-label="Cerrar" onClick={()=>setMore(false)}><TerminalIcon name="close"/></button></div>
        {locations.length>1 && <label>Sucursal<select value={branch?.id || ''} disabled={switching} onChange={changeBranch}>{locations.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select></label>}
        <div className="term-options">
          {items.filter(item=>!labels[item.id]).map(item=><button className="term-small" key={item.id} disabled={switching} onClick={()=>visit(item.id)}>{item.label}</button>)}
          {central && <button className="term-small" disabled={switching} onClick={central}>Control central</button>}
          <button className="term-small" disabled={switching} onClick={onLogout}>Cerrar sesión</button>
        </div>
      </div>
    </ModalFrame>}
  </main>
}
