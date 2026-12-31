import React, { createContext, useContext } from 'react'

export const TerminalNavigation = createContext(null)

export function HomeButton({ disabled, beforeLeave, showLabel = false }) {
  const home = useContext(TerminalNavigation)
  if (!home) return null
  return <button type="button" className={showLabel ? 'term-small term-home' : 'term-square term-home'}
    aria-label="Inicio" title="Inicio" disabled={disabled}
    onClick={event => {
      event.stopPropagation()
      if (beforeLeave) beforeLeave(home)
      else void home()
    }}>
    <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round">
      <path d="M3 10 12 2.8 21 10v10a1 1 0 0 1-1 1h-5V13H9v8H4a1 1 0 0 1-1-1Z"/>
    </svg>
    {showLabel && 'Inicio'}
  </button>
}
