import { Feedback } from './Feedback.jsx'
import { notify, publicMessage } from '../lib/userFeedback.js'
import React, {useRef, useState} from 'react'
import {themes, resolveTheme, changeTheme} from '../lib/themes.js'
import {saveAppearance} from '../services/settingsService.js'

export default function Appearance({record, location, onSaved, persist = saveAppearance}) {
  const [branch, setBranch] = useState(false)
  const [draft, setDraft] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const target = branch ? location?.id : null
  const company = resolveTheme(record.extra)
  const override = record.extra?.appearance?.branches?.[location?.id]
  const current = target ? override || '' : company.id
  const selected = draft ?? current
  const preview = themes.find(t => t.id === selected) || company
  function choose(id) {
    setDraft(id)
    setMessage('')
  }
  async function save() {
    if (lock.current || selected === current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      const extra = changeTheme(record.extra, target, selected)
      onSaved(await persist(record.restaurant_id, record.extra, extra))
      setDraft(null)
      notify('Tema guardado.')
    } catch (error) {
      setMessage(publicMessage(error))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return <fieldset className="appearance" disabled={busy}>
    <legend>Aplicar a</legend>
    <div className="theme-actions">
      {[false,true].map(value => <button key={String(value)} type="button" className="seg"
        aria-pressed={branch === value} disabled={value && !location?.id}
        onClick={() => {setBranch(value); choose(null)}}>
        {value ? location?.name || 'Esta sucursal' : 'Empresa'}
      </button>)}
    </div>
    <p>{branch ? 'Solo cambia esta sucursal.' : 'Las sucursales con tema propio conservarán su selección.'}</p>
    {branch && <button type="button" className="seg" aria-pressed={!selected}
      onClick={() => choose('')}>Usar tema de empresa · {company.name}</button>}
    <div className="theme-options">
      {themes.map(t => <button type="button" key={t.id} aria-pressed={selected === t.id}
        onClick={() => choose(t.id)}>
        <span aria-hidden="true" style={{background:t.bg,borderLeft:'24px solid '+t.side}}>
          <i style={{background:t.brand}}/><i style={{background:t.accent}}/>
        </span>
        {selected === t.id && '✓ '}{t.name}
      </button>)}
    </div>
    <div className="theme-sample" style={{background:preview.bg,borderColor:preview.side,color:preview.dark?'white':'#172123'}}>
      <strong>Vista previa · {preview.name}</strong>
      <span style={{background:preview.brand}}>Nuevo pedido</span>
      <div>Mesa 04 <b>En preparación</b></div>
      <div>Para llevar <b>Listo</b></div>
    </div>
    <div className="theme-actions">
      <button type="button" className="btn primary" disabled={selected === current} onClick={save}>{busy ? 'Guardando…' : 'Guardar tema'}</button>
      <button type="button" className="btn" onClick={() => choose(null)}>Cancelar</button>
      <button type="button" className="linkbtn" onClick={() => choose('original')}>Restaurar original</button>
      
    </div>
  {message && <Feedback tone="error">{message}</Feedback>}
  </fieldset>
}
