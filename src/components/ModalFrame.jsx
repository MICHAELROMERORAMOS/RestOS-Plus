import React, { useId, useLayoutEffect, useRef } from 'react'
import './Feedback.css'

// Shared shell for functional windows (forms, payment details, delivery lists).
// Their content and business handlers remain intact. Critical confirmations use
// FeedbackHost's top-layer dialog and are always above these windows.
export default function ModalFrame({ children, className = '', onClick, onMouseDown, ...props }) {
  const ref = useRef(null)
  const titleId = useId()
  const opened = className.split(/\s+/).includes('open')
  useLayoutEffect(() => {
    const node = ref.current
    if (!opened || !node) return
    const previous = document.activeElement
    const title = node.querySelector('h2,h3,h4')
    if (title && !node.hasAttribute('aria-label') && !node.hasAttribute('aria-labelledby')) {
      if (!title.id) title.id = titleId
      node.setAttribute('aria-labelledby', title.id)
    }
    const candidate = node.querySelector('[autofocus], [data-modal-autofocus]') || node
    candidate.focus({preventScroll:true})
    return () => {
      if (previous?.isConnected && !document.querySelector('.feedback-dialog[open]')) previous.focus({preventScroll:true})
    }
  }, [opened, titleId])
  function onKeyDown(event) {
    if (!opened || event.defaultPrevented || document.querySelector('.feedback-dialog[open]')) return
    // React portals and nested modal frames must never close a parent window.
    if (event.target.closest('.restos-modal-frame') !== ref.current) return
    if (event.key === 'Escape' && (onClick || onMouseDown)) {
      event.preventDefault()
      event.stopPropagation()
      // Backdrop callbacks in existing forms also enforce their own busy guards.
      if (onClick) onClick(event)
      else onMouseDown({target:ref.current,currentTarget:ref.current})
    }
    if (event.key === 'Tab') {
      const nodes = [...ref.current.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')]
        .filter(el => el.getClientRects().length > 0 && !el.closest('[hidden]'))
      const first = nodes[0], last = nodes[nodes.length - 1]
      if ((!first || document.activeElement === first || document.activeElement === ref.current) && event.shiftKey) {
        event.preventDefault(); (last || ref.current).focus()
      } else if (!event.shiftKey && (!last || document.activeElement === last)) {
        event.preventDefault(); (first || ref.current).focus()
      }
    }
  }
  return <div {...props} className={`${className} restos-modal-frame`} ref={ref}
    role={opened ? props.role === 'alertdialog' ? 'alertdialog' : 'dialog' : undefined}
    aria-modal={opened || undefined} aria-hidden={!opened || undefined} tabIndex={opened ? -1 : undefined}
    onClick={onClick} onMouseDown={onMouseDown} onKeyDown={onKeyDown}>{children}</div>
}
