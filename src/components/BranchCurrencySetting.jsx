import React, { useEffect, useState } from 'react'
import './BranchCurrencySetting.css'
import { CURRENCY_OPTIONS, formatMoneyValue } from '../lib/currency.js'

export default function BranchCurrencySetting({ branch, code, canManage, onSave }) {
  const [next, setNext] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const shown = next || code || ''

  useEffect(() => {
    setNext('')
    setError('')
  }, [branch?.id, code])

  useEffect(() => {
    if (!message) return
    const id = setTimeout(() => setMessage(''), 3500)
    return () => clearTimeout(id)
  }, [message])

  async function save() {
    if (!next || saving || !canManage) return
    setSaving(true)
    setError('')
    try {
      const result = await onSave(next, branch?.currencyRevision)
      if (!result.ok) setError(result.message)
      else {
        setNext('')
        setMessage(`Moneda guardada en ${next}.`)
      }
    } catch {
      setError('No se pudo guardar. Revisa la conexión y vuelve a intentarlo.')
    } finally { setSaving(false) }
  }

  return <div>
    <label>
      <span>Moneda de la sucursal · {branch?.name || 'Sucursal actual'}</span>
      <select value={shown} disabled={!code || !canManage || saving} onChange={event => {
        setNext(event.target.value === code ? '' : event.target.value)
        setError('')
        setMessage('')
      }}>
        {!CURRENCY_OPTIONS.some(c => c.code === code) && <option value={code || ''}>{code || 'Cargando…'}</option>}
        {CURRENCY_OPTIONS.map(c => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}
      </select>
      <small>Los pedidos, el menú QR, la caja y los reportes usan la moneda de esta sucursal.</small>
    </label>
    {next && <div className="notice section-gap" role="group" aria-label="Confirmar cambio de moneda">
      <strong>¿Cambiar de {code} a {next}?</strong>
      <p>Un precio de {formatMoneyValue(12000, code)} se mostrará como {formatMoneyValue(12000, next)}.
        Los importes se mantienen sin conversión. Las facturas emitidas conservan su moneda.</p>
      <div className="branch-currency-actions">
        <button type="button" className="btn" disabled={saving} onClick={() => { setNext(''); setError('') }}>Cancelar</button>
        <button type="button" className="btn primary" disabled={saving} onClick={save}>{saving ? 'Guardando…' : 'Guardar moneda'}</button>
      </div>
    </div>}
    {error && <div className="notice warn" role="alert">{error}</div>}
    {message && <div className="notice" role="status">{message}</div>}
  </div>
}
