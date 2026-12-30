import React, { useEffect, useRef, useState } from 'react'
import { CURRENCY_OPTIONS, formatMoneyValue } from '../lib/currency.js'
import { askConfirmation, notify, publicMessage } from '../lib/userFeedback.js'
import { Feedback } from './Feedback.jsx'

export default function BranchCurrencySetting({ branch, code, canManage, onSave }) {
  const [next, setNext] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const latest = useRef({ branch, code, canManage })
  latest.current = { branch, code, canManage }
  useEffect(() => { setNext(''); setError('') }, [branch?.id, code])

  async function change(value) {
    if (!value || value === code || lock.current || !canManage) return
    lock.current = true
    setNext(value)
    setError('')
    try {
      const confirmed = await askConfirmation(
        `Un precio de ${formatMoneyValue(12000, code)} se mostrará como ${formatMoneyValue(12000, value)}.\n\nLos importes se mantienen sin conversión. Las facturas emitidas conservan su moneda.`,
        { title: `¿Cambiar de ${code} a ${value}?`, confirmLabel: 'Guardar moneda', tone: 'warning' },
      )
      if (!confirmed || latest.current.branch?.id !== branch?.id || latest.current.code !== code || !latest.current.canManage) return
      setSaving(true)
      const result = await onSave(value, branch?.currencyRevision)
      if (!result.ok) setError(publicMessage(result.message))
      else notify(`Moneda guardada en ${value}.`)
    } catch (error) {
      setError(publicMessage(error, 'No se pudo guardar. Revisa la conexión y vuelve a intentarlo.'))
    } finally { setNext(''); setSaving(false); lock.current = false }
  }
  return <div>
    <label>
      <span>Moneda de la sucursal · {branch?.name || 'Sucursal actual'}</span>
      <select value={next || code || ''} disabled={!code || !canManage || saving || Boolean(next)} onChange={event => change(event.target.value)}>
        {!CURRENCY_OPTIONS.some(c => c.code === code) && <option value={code || ''}>{code || 'Cargando…'}</option>}
        {CURRENCY_OPTIONS.map(c => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
      </select>
      <small>{saving ? 'Guardando…' : 'Los pedidos, el menú QR, la caja y los reportes usan la moneda de esta sucursal.'}</small>
    </label>
    {error && <Feedback tone="error">{error}</Feedback>}
  </div>
}
