import { Feedback } from '../components/Feedback.jsx'
import React, { useRef, useState } from 'react'
import { guestSupabase as supabase } from '../lib/guestSupabase.js'
import './QrAttentionClient.css'

const services = [
  ['call_waiter', 'Llamar al mesero', 'Necesito atención', 'M4 17h16M3 20h18M5 15a7 7 0 0 1 14 0M12 8V5m-2 0h4'],
  ['request_drink', 'Solicitar una bebida', 'Quiero pedir al personal', 'M5 8h14l-2 13H7L5 8Zm6 4 3-9h5M7 13h10'],
  ['request_bill', 'Pedir la cuenta', 'Estoy listo para pagar', 'M5 3h14v18l-3-2-4 2-4-2-3 2V3Zm4 5h6m-6 4h6m-6 4h3'],
]
function Tile({ name, detail, path, onClick, primary, disabled }) {
  return <button type="button" className={'qr-attention-action' + (primary ? ' qr-attention-order-action' : '')}
    disabled={disabled} onClick={onClick}>
    <span className="qr-attention-action-icon" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" width="25" height="25"><path d={path} /></svg>
    </span>
    <b>{name}</b><small>{detail}</small>
  </button>
}

export default function QrAttentionClient({ info, tableArgs, access, enableOrders, onAccess, onActions, onOpen, onRefresh, hasReceipt }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const pending = (info.access?.requests || []).filter(r => ['pending', 'acknowledged'].includes(r.status))
  const actions = info.actions || {}
  async function send(action) {
    if (lock.current || (!action && !/^[0-9]{6}$/.test(code))) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const result = action
        ? await supabase.rpc('qr_attention_customer_action', { ...tableArgs, p_session_token: access.token, p_action: action })
        : await supabase.rpc('authorize_qr_attention', { ...tableArgs, p_code: code })
      if (result.error || !result.data?.ok) {
        setError(result.data?.message || 'No pudimos conectar con el restaurante. Intenta de nuevo.')
        if (action) void onRefresh()
      } else if (action) {
        onActions(result.data)
      } else {
        setCode('')
        onAccess(result.data)
      }
    } finally { lock.current = false; setBusy(false) }
  }
  return <section className="qr-attention-client">
    {!access ? <form className="qr-attention-gate" onSubmit={event => { event.preventDefault(); void send() }}>
      <h2>Bienvenido a tu mesa</h2>
      <p>Escribe el código de 6 dígitos que aparece en la pantalla del restaurante.</p>
      <label htmlFor="qr-attention-access">Código de acceso</label>
      <input id="qr-attention-access" className="qr-attention-pin" type="text" inputMode="numeric" pattern="[0-9]{6}"
        maxLength={6} autoComplete="one-time-code" placeholder="000000" value={code}
        onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
      <button type="submit" className="qr-attention-primary" disabled={busy || code.length !== 6}>{busy ? 'Verificando…' : 'Acceder a mi mesa'}</button>
      <small>El código cambia cada 20 minutos. Tu acceso dura hasta 4 horas o hasta que se cierre la cuenta.</small>
      {hasReceipt && actions.order_status && <button className="qr-attention-menu-link" type="button" onClick={() => onOpen('status')}>Consultar mis pedidos anteriores</button>}
    </form> : <>
      <div className="qr-attention-welcome"><h2>¿En qué podemos ayudarte?</h2><span aria-label="Acceso válido">✓</span></div>
      <div className="qr-attention-actions">
        {enableOrders && <Tile primary name="Realizar pedido" detail="Elegir productos" path="M4 3v6a3 3 0 0 0 6 0V3M7 3v18m12 0V3c-3 1-4 5-4 10h4" onClick={() => onOpen('order')} />}
        {info.published && <Tile name="Consultar la carta" detail="Ver productos y precios" path="M12 6C8 3 5 4 2 4v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-3 0-6-1-10 2v14" onClick={() => onOpen('menu')} />}
        {actions.order_status && (enableOrders || hasReceipt) && <Tile name="Mis pedidos" detail="Consultar el estado" path="M6 4h12v17H6zM9 2h6v4H9zM9 11h6m-6 5h5" onClick={() => onOpen('status')} />}
        {services.filter(([key]) => actions[key]).map(([key, title, detail, path]) => {
          const sent = pending.find(r => r.action === key)
          return <Tile key={key} name={title} detail={sent ? sent.status === 'acknowledged' ? 'El personal ya lo vio' : 'Solicitud enviada' : detail}
            path={path} disabled={busy || Boolean(sent)} onClick={() => send(key)} />
        })}
      </div>
      {pending.length > 0 && <div className="qr-attention-sent" role="status">Atención en curso · {pending.length}
        <button type="button" onClick={onRefresh}>Actualizar estado</button></div>}
      {!info.published && !services.some(([key]) => actions[key]) && !hasReceipt && <p>Sin servicios activos. Consulta al personal.</p>}
    </>}
    {error && <Feedback tone="error">{error}</Feedback>}
  </section>
}
