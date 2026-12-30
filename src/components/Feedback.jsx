import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { clearFeedback, dismissToast, feedbackSnapshot, notify, publicMessage, resolveFeedback, subscribeFeedback } from '../lib/userFeedback.js'
import './Feedback.css'

const TITLES = { success: 'Listo', info: 'Información', warning: 'Atención', error: 'No se pudo completar' }
export function FeedbackIcon({ tone = 'info' }) {
  return <span className="feedback-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    {tone === 'success' ? <path d="m5 12 4 4L19 6"/> : tone === 'warning' || tone === 'error' ? <><path d="M12 7v6"/><path d="M12 17h.01"/></> : <><path d="M12 11v6"/><path d="M12 7h.01"/></>}
  </svg></span>
}

// Persistent feedback stays next to the relevant form or state. Same colours,
// typography and iconography as the dialog and toast; no repeated interruptions.
export function Feedback({ children, tone = 'info', className = '', action, ...props }) {
  if (children == null || children === '') return null
  const display = typeof children === 'string' && (tone === 'error' || tone === 'warning') ? publicMessage(children) : children
  return <div {...props} className={`feedback-inline ${className}`} data-tone={tone} role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}>
    <FeedbackIcon tone={tone}/><div className="feedback-copy">{display}</div>{action}
  </div>
}

function themeFor(element) {
  const source = element?.closest('.app[data-theme], [data-restos-feedback-theme], .qr-menu, .developer-shell')
    || document.querySelector('.app[data-theme], [data-restos-feedback-theme], .qr-menu, .developer-shell') || document.documentElement
  const css = getComputedStyle(source)
  return { '--feedback-brand': css.getPropertyValue('--qr-ink').trim() || css.getPropertyValue('--brand').trim() || '#174c36',
    '--feedback-highlight': css.getPropertyValue('--highlight').trim() || '#e7a83e' }
}

function Dialog({ item }) {
  const dialog = useRef(null)
  const cancel = useRef(null)
  const primary = useRef(null)
  const inputRef = useRef(null)
  const [value, setValue] = useState(item.initial || '')
  const [style, setStyle] = useState({})
  const [fallback, setFallback] = useState(false)
  const isInput = item.kind === 'input'
  const isQuestion = item.kind === 'confirm' || isInput
  const close = () => resolveFeedback(item.id, item.kind === 'confirm' ? false : null)
  const accept = event => {
    event?.preventDefault()
    if (isInput && item.required && !value.trim()) return
    resolveFeedback(item.id, item.kind === 'confirm' ? true : isInput ? value : null)
  }
  useLayoutEffect(() => {
    const node = dialog.current
    const previous = document.activeElement
    setStyle(themeFor(previous))
    try {
      if (typeof node.showModal !== 'function') throw Error('dialog unsupported')
      node.showModal()
    } catch { setFallback(true); node.setAttribute('open', '') }
    // Never preselect the destructive action. Native <dialog> provides focus
    // containment and top-layer stacking (including over existing payment cards).
    const focus = isInput ? inputRef.current : isQuestion ? cancel.current : primary.current
    focus?.focus({ preventScroll: true })
    if (isInput) inputRef.current?.select()
    return () => {
      if (node.open && typeof node.close === 'function') node.close()
      if (previous?.isConnected && !document.querySelector('.feedback-dialog[open]')) previous.focus({preventScroll:true})
    }
  }, [])
  function keyDown(event) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return }
    // For embedded older browsers without showModal(), contain keyboard focus too.
    if (!fallback || event.key !== 'Tab') return
    const nodes = [...dialog.current.querySelectorAll('button:not(:disabled), textarea:not(:disabled), input:not(:disabled)')]
    if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus() }
    else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus() }
  }
  return <div className={fallback ? 'feedback-fallback' : 'feedback-dialog-host'} style={style}>
    <dialog ref={dialog} className="feedback-dialog" data-tone={item.tone}
      role={isInput ? 'dialog' : 'alertdialog'} aria-modal="true" aria-labelledby="feedback-title" aria-describedby="feedback-description"
      onCancel={event => { event.preventDefault(); close() }} onKeyDown={keyDown}>
      <form className="feedback-dialog-inner" onSubmit={accept}>
        <header className="feedback-header">
          <FeedbackIcon tone={item.tone}/>
          <h2 id="feedback-title">{item.title || (item.kind === 'confirm' ? 'Confirmar acción' : isInput ? 'Completar información' : TITLES[item.tone] || 'Atención')}</h2>
          <button type="button" className="feedback-close" aria-label="Cerrar" onClick={close}>×</button>
        </header>
        <p id="feedback-description" className="feedback-description">{item.message}</p>
        {isInput && <label className="feedback-field"><span>{item.inputLabel || 'Información'}</span>
          <textarea ref={inputRef} value={value} onChange={event => setValue(event.target.value)} readOnly={Boolean(item.readOnly)} rows={item.readOnly ? 3 : 4} maxLength={item.readOnly ? undefined : item.maxLength || 1000}/></label>}
        <footer className="feedback-actions">
          {isQuestion && !item.readOnly && <button type="button" className="feedback-btn secondary" ref={cancel} onClick={close}>{item.cancelLabel || 'Cancelar'}</button>}
          <button type="submit" className="feedback-btn primary" ref={primary} disabled={Boolean(isInput && item.required && !value.trim())}>{item.confirmLabel || (item.kind === 'confirm' ? 'Confirmar' : isInput && !item.readOnly ? 'Guardar' : 'Entendido')}</button>
        </footer>
      </form>
    </dialog>
  </div>
}

function Toast({ item }) {
  const timer = useRef(null)
  function stopTimer() { if (timer.current) clearTimeout(timer.current) }
  function startTimer() { stopTimer(); timer.current = setTimeout(() => dismissToast(item.id), item.duration) }
  useEffect(() => { startTimer(); return stopTimer }, [item.id])
  return <div className="feedback-toast" data-tone={item.tone} role={item.tone === 'error' || item.tone === 'warning' ? 'alert' : 'status'}
    onMouseEnter={stopTimer} onMouseLeave={startTimer} onFocus={stopTimer} onBlur={startTimer}>
    <FeedbackIcon tone={item.tone}/>
    <div className="feedback-copy"><strong>{item.title || TITLES[item.tone]}</strong><div>{item.message}</div>
      {item.action && <button type="button" className="feedback-link" onClick={() => { dismissToast(item.id); item.action.run() }}>{item.action.label}</button>}
    </div>
    <button type="button" className="feedback-close" aria-label="Cerrar aviso" onClick={() => dismissToast(item.id)}>×</button>
  </div>
}

function validationMessage(target) {
  const label = target.labels?.[0]?.innerText?.trim() || target.getAttribute('aria-label') || target.getAttribute('placeholder') || 'este campo'
  const validity = target.validity
  if (validity?.valueMissing) return `Completa ${label.toLowerCase()}.`
  if (validity?.typeMismatch && target.type === 'email') return 'Introduce un correo electrónico válido.'
  if (validity?.rangeUnderflow || validity?.rangeOverflow || validity?.stepMismatch) return 'El valor está fuera del rango permitido. Revisa este campo.'
  if (validity?.tooShort || validity?.tooLong) return 'Revisa la longitud del valor introducido.'
  return 'Revisa el formato de este campo.'
}

export function FeedbackHost() {
  const state = useSyncExternalStore(subscribeFeedback, feedbackSnapshot, feedbackSnapshot)
  const [portal, setPortal] = useState(() => document.fullscreenElement || document.body)
  const invalidInProgress = useRef(false)
  useEffect(() => {
    function fullscreen() { setPortal(document.fullscreenElement || document.body) }
    function invalid(event) {
      // Suppress browser validation bubbles without disabling required/pattern/min/max validation.
      event.preventDefault()
      if (invalidInProgress.current) return
      invalidInProgress.current = true
      event.target.focus?.()
      notify(validationMessage(event.target), { tone:'warning', title:'Revisa los datos' })
      queueMicrotask(() => { invalidInProgress.current = false })
    }
    function navigation() { clearFeedback() }
    document.addEventListener('fullscreenchange', fullscreen)
    document.addEventListener('invalid', invalid, true)
    window.addEventListener('popstate', navigation)
    window.addEventListener('pagehide', navigation)
    return () => {
      document.removeEventListener('fullscreenchange', fullscreen)
      document.removeEventListener('invalid', invalid, true)
      window.removeEventListener('popstate', navigation)
      window.removeEventListener('pagehide', navigation)
    }
  }, [])
  return createPortal(<>
    {state.toasts.length > 0 && <div className="feedback-toast-stack" style={themeFor(document.activeElement)}>{state.toasts.map(item => <Toast key={item.id} item={item}/>)}</div>}
    {state.dialog && <Dialog key={state.dialog.id} item={state.dialog}/>}
  </>, portal)
}

// Cancel any unfinished confirmation when the operator switches contexts.
export function useFeedbackScope(scope) {
  const previous = useRef(scope)
  useLayoutEffect(() => {
    if (previous.current !== scope) clearFeedback()
    previous.current = scope
    return () => clearFeedback()
  }, [scope])
}
