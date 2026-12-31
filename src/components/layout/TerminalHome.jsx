import React, { createContext, useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { homeBounds, homePoint, homePosition, homePreference, nearestHomeEdge } from '../../lib/homeDock.js'
import { notify } from '../../lib/userFeedback.js'

export const TerminalNavigation = createContext(null)

export function useHomePreference(storageKey) {
  const [dock, setDock] = useState(() => {
    try { return homePreference(JSON.parse(localStorage.getItem(storageKey))) }
    catch { return homePreference() }
  })
  function save(next) {
    setDock(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* Session only */ }
  }
  return [dock, save]
}

export function HomeIcon() {
  return <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round">
    <path d="M3 10 12 2.8 21 10v10a1 1 0 0 1-1 1h-5V13H9v8H4a1 1 0 0 1-1-1Z"/>
  </svg>
}

// Keep just one shortcut in the active focus trap. Each modal retains its
// original busy checks, draft handling and close callback.
export function HomeButton({ disabled, beforeLeave, overlay = Boolean(beforeLeave) }) {
  const nav = useContext(TerminalNavigation)
  const id = useId()
  const setLayers = nav?.setLayers
  useLayoutEffect(() => {
    if (!setLayers || !overlay) return
    setLayers(stack => [...stack, id])
    return () => setLayers(stack => stack.filter(entry => entry !== id))
  }, [setLayers, overlay, id])
  if (!nav || nav.dock.hidden || (overlay ? nav.top !== id : nav.top)) return null
  return <FloatingHome disabled={disabled} dock={nav.dock} save={nav.save}
    activate={() => beforeLeave ? beforeLeave(nav.goHome) : nav.goHome()} />
}

function FloatingHome({ disabled, dock, save, activate }) {
  const layer = useRef(null)
  const button = useRef(null)
  const pointer = useRef(null)
  const moved = useRef(false)
  const [bounds, setBounds] = useState(null)
  const [drag, setDrag] = useState(null)

  useLayoutEffect(() => {
    const node = layer.current
    const popup = node.closest('[role="dialog"]')
    const area = popup || node.closest('.terminal')
    const headers = area.querySelectorAll('.term-menu-top, .term-order > .term-head, .payment-checkout-header, .qr-code-quick-top')
    const footers = area.querySelectorAll('.term-tabs, .term-review, .term-total, .term-pay, .cash-review-card footer, .payment-checkout-footer')
    function measure() {
      const { width, height, top } = node.getBoundingClientRect()
      const upper = Math.max(0, ...Array.from(headers, el => el.getBoundingClientRect().bottom - top))
      const lower = Math.min(height, ...Array.from(footers, el => {
        const rect = el.getBoundingClientRect()
        return rect.height ? rect.top - top : height
      }))
      setBounds(homeBounds(width, height, button.current.offsetWidth, upper, lower))
    }
    const observer = new ResizeObserver(measure)
    for (const el of [node, ...headers, ...footers]) observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [])

  function start(event) {
    if (!event.isPrimary || event.button !== 0 || disabled) return
    moved.current = false
    const { x, y } = homePosition(bounds, dock)
    pointer.current = { id:event.pointerId, startX:event.clientX, startY:event.clientY, x, y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function track(event) {
    const p = pointer.current
    if (!p || p.id !== event.pointerId) return null
    const dx = event.clientX - p.startX, dy = event.clientY - p.startY
    if (!moved.current && Math.hypot(dx, dy) < 7) return null
    moved.current = true
    const point = homePoint(bounds, p.x + dx, p.y + dy)
    const hide = Math.abs(point.x - (bounds.left + bounds.right) / 2) <= 68
      && Math.abs(point.y - hiddenY) <= 29
    return { ...point, hide }
  }

  function finish(event, cancelled) {
    if (pointer.current?.id !== event.pointerId) return
    const point = cancelled ? null : track(event)
    pointer.current = null
    setDrag(null)
    if (!point || disabled) return
    if (point.hide) {
      save({ ...dock, hidden:true })
      notify('Puedes volver a mostrar Inicio desde el menú.', {
        title:'Inicio oculto', tone:'info', action:{ label:'Deshacer', run:() => save(dock) },
      })
    } else save(nearestHomeEdge(bounds, point))
  }

  function keyDown(event) {
    const edge = { ArrowLeft:'left', ArrowRight:'right', ArrowUp:'top', ArrowDown:'bottom' }[event.key]
    if (!edge || !bounds) return
    event.preventDefault()
    save({ ...dock, edge })
  }

  const hiddenY = bounds && Math.max(bounds.top, bounds.bottom - 12)
  const position = drag || (bounds && homePosition(bounds, dock))
  return <div ref={layer} className="term-home-layer" data-dragging={Boolean(drag)}
    onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    {drag && <div aria-hidden="true" className="term-home-drop" data-over={drag.hide} style={{ top:hiddenY }}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 3l18 18M9 5.5a11 11 0 0 1 13 6.5 16 16 0 0 1-3.5 4.5M6 6.5A16 16 0 0 0 2 12a11 11 0 0 0 14 6M10 10a3 3 0 0 0 4 4"/>
      </svg>Ocultar
    </div>}
    <button ref={button} type="button" className="term-home" disabled={disabled} aria-label="Inicio"
      title="Inicio · Arrastra para mover" aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
      style={position ? {transform:`translate3d(${position.x}px,${position.y}px,0)`} : {visibility:'hidden'}}
      onPointerDown={start} onPointerMove={event => { const point = track(event); if (point) setDrag(point) }}
      onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => finish(event, true)} onContextMenu={event => event.preventDefault()}
      onKeyDown={keyDown} onClick={event => {
        event.stopPropagation()
        if (!moved.current || event.detail === 0) void activate()
      }}>
      <HomeIcon />
    </button>
  </div>
}
