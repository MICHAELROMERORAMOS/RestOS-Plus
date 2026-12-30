import { subscribeQrChanges } from '../lib/qrChanges.js'
import { qrStaffError, reviewTarget } from '../lib/qrRequestReview.js'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import './QrGuestOperations.css'

function formatRequestTime(value, timeZone) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Hora no disponible'
  try { return date.toLocaleString('es', { timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) }
  catch { return date.toLocaleString('es') }
}

export default function QrGuestOperations({ locationId, formatMoney }) {
  const [timezone, setTimezone] = useState(undefined)
  const [requests, setRequests] = useState([])
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [processingId, setProcessingId] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmation, setConfirmation] = useState(null)
  const requestEpoch = useRef(0)
  const processingRef = useRef(false)

  const loadRequests = useCallback(async (showLoading = false) => {
    const epoch = ++requestEpoch.current
    if (!locationId || !supabase) {
      setRequests([])
      return
    }
    if (showLoading) setLoading(true)
    try {
      const { data, error: fetchError } = await supabase.rpc('manage_qr_guest_requests', {
        p_location_id: locationId,
        p_action: 'list',
      })
      if (epoch !== requestEpoch.current) return
      if (fetchError || !Array.isArray(data?.requests)) throw fetchError
      setTimezone(data?.timezone)
      setRequests(data.requests)
      setError('')
    } catch (failure) {
      if (epoch === requestEpoch.current) setError(qrStaffError(failure))
    } finally {
      if (epoch === requestEpoch.current) setLoading(false)
    }
  }, [locationId])

  useEffect(() => {
    setRequests([])
    setQuery('')
    setNotice('')
    setError('')
    setConfirmation(null)
    void loadRequests(true)
    if (!locationId || !supabase) return
    const stop = subscribeQrChanges(supabase, 'qr:staff:' + locationId, () => {
      if (!processingRef.current) void loadRequests()
    })
    return () => { ++requestEpoch.current; stop() }
  }, [loadRequests])

  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => setNotice(''), 3500)
    return () => clearTimeout(timeout)
  }, [notice])
  const pending = useMemo(() =>
    requests
      .filter((req) => req.status === 'pending')
      .map(req => ({ ...req, target: reviewTarget(req) }))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [requests],
  )

  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase('es')
    if (!term) return pending
    return pending.filter((req) =>
      [req.tableName, req.zoneName, ...(Array.isArray(req.items) ? req.items.map((item) => item.name) : [])]
        .some((text) => String(text || '').toLocaleLowerCase('es').includes(term)),
    )
  }, [pending, query])

  useEffect(() => {
    if (!confirmation) return undefined
    const current = pending.find(req => req.id === confirmation.req.id)
    if (!current || (confirmation.action === 'reviewed' &&
      (current.accountState !== confirmation.req.accountState || current.preparationNumber !== confirmation.req.preparationNumber))) {
      setConfirmation(null)
      setError(current ? 'La cuenta cambió. Revisa la solicitud antes de confirmar.' : 'La solicitud ya no está pendiente.')
      return
    }
    const onEscape = (event) => {
      if (event.key === 'Escape' && !processingRef.current) setConfirmation(null)
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [confirmation, pending])

  async function review(req, action) {
    if (processingRef.current || (action === 'reviewed' && req.target.blocked)) return
    setConfirmation(null)
    processingRef.current = true
    setProcessingId(req.id)
    setError('')
    setNotice('')
    ++requestEpoch.current
    try {
      const { data, error: actionError } = await supabase.rpc('manage_qr_guest_requests', {
        p_location_id: locationId,
        p_request_id: req.id,
        p_action: action,
      })
      if (actionError || !Array.isArray(data?.requests)) throw actionError
      setTimezone(data?.timezone)
      setRequests(data.requests)
      setNotice(action === 'reviewed'
        ? `Pedido de ${req.tableName} confirmado y enviado a preparación.`
        : `Solicitud de ${req.tableName} rechazada.`)
    } catch (failure) {
      await loadRequests()
      setError(qrStaffError(failure, true))
    } finally {
      processingRef.current = false
      setLoading(false)
      setProcessingId(null)
    }
  }

  return (
    <div className="card section-gap qr-requests-workspace">
      <div className="qr-requests-toolbar">
        <div className="qr-requests-heading">
          <h3>Solicitudes de clientes</h3>
          <span className="badge">{pending.length} {pending.length === 1 ? 'pendiente' : 'pendientes'}</span>
        </div>
        <button type="button" className="btn qr-requests-refresh" onClick={() => loadRequests(true)} disabled={loading || processingId !== null}>
          {loading ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>

      <div className="qr-requests-filters">
        <label className="qr-requests-search">
          <span className="sr-only">Buscar mesa o producto</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar mesa o producto…" autoComplete="off" />
        </label>
        <span className="qr-requests-status-label">Pendientes de confirmación</span>
      </div>

      {error && <div className="notice warn" role="alert">{error}</div>}
      {notice && <div className="notice qr-requests-success" role="status">{notice}</div>}

      <div className="qr-requests-grid">
        {filtered.map((req) => (
          <article className="qr-request-card" key={req.id}>
            <div className="qr-request-head">
              <div className="qr-request-table">
                <strong>{[req.zoneName, req.tableName || 'Mesa'].filter(Boolean).join(' · ')}</strong>
                <small>{formatRequestTime(req.createdAt, timezone)}</small>
              </div>
              <span className="qr-request-status">Pendiente</span>
            </div>
            {req.target.label && (
              <p id={`qr-target-${req.id}`} className={`qr-request-target${req.target.blocked ? ' is-blocked' : ''}`}>
                {req.target.label}
              </p>
            )}
            <div className="qr-request-items">
              {(Array.isArray(req.items) ? req.items : []).map((item, i) => (
                <div className="qr-request-item" key={`${item.productId || 'p'}-${i}`}>
                  <span className="qr-request-quantity">{item.quantity} ×</span>
                  <div className="qr-request-item-detail">
                    <span>{item.name}</span>
                    {Array.isArray(item.declaredAllergies) && item.declaredAllergies.length > 0 && (
                      <small className="qr-request-allergy-alert">⚠ Alergias declaradas: {item.declaredAllergies.map(allergen => allergen.nameEs || 'Alérgeno registrado').join(', ')}</small>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="qr-request-total">
              <span>Total solicitado</span>
              <strong>{typeof formatMoney === 'function' ? formatMoney(Number(req.total || 0)) : req.total}</strong>
            </div>
            <div className="qr-request-actions">
              <button type="button" className="btn" disabled={processingId !== null} onClick={() => setConfirmation({ req, action: 'rejected' })}>
                Rechazar
              </button>
              <button type="button" className="btn primary" disabled={processingId !== null || req.target.blocked}
                aria-describedby={req.target.label ? `qr-target-${req.id}` : undefined} onClick={() => setConfirmation({ req, action: 'reviewed' })}>
                {processingId === req.id ? 'Procesando…' : 'Confirmar y enviar'}
              </button>
            </div>
          </article>
        ))}
      </div>

      {loading && !pending.length && <p role="status">Buscando solicitudes…</p>}
      {!error && !loading && pending.length === 0 && (
        <div className="qr-requests-empty">
          <span aria-hidden="true">✓</span>
          <strong>Sin solicitudes pendientes</strong>
          <p>Los pedidos enviados desde el menú QR aparecerán aquí automáticamente.</p>
        </div>
      )}
      {!loading && pending.length > 0 && filtered.length === 0 && (
        <div className="qr-requests-empty">
          <strong>No hay solicitudes que coincidan.</strong>
          <p>Prueba otro nombre de mesa o producto.</p>
        </div>
      )}
      <p className="qr-requests-footnote">
        El código de 6 dígitos se consulta en «Código QR». Confirma los alérgenos antes de enviar cada solicitud a preparación.
      </p>

      {confirmation && (
        <div
          className="modal open qr-request-confirm-overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && processingId === null) setConfirmation(null)
          }}
        >
          <div
            className="modal-card qr-request-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="qr-request-confirm-title"
            aria-describedby="qr-request-confirm-description"
          >
            <div className="qr-request-confirm-heading">
              <span className={`qr-request-confirm-symbol ${confirmation.action === 'rejected' ? 'is-reject' : ''}`} aria-hidden="true">
                {confirmation.action === 'rejected' ? '!' : '✓'}
              </span>
              <div>
                <h3 id="qr-request-confirm-title">
                  {confirmation.action === 'rejected' ? 'Rechazar solicitud' : 'Confirmar pedido QR'}
                </h3>
                <p id="qr-request-confirm-description">
                  {confirmation.action === 'rejected'
                    ? 'La solicitud será rechazada y desaparecerá de los pedidos pendientes.'
                    : confirmation.req.target.label
                      ? `Confirma los productos y las alergias. ${confirmation.req.target.label} y se enviará a preparación.`
                      : 'Confirma los productos y las alergias. Se usará una sola cuenta para esta mesa y se enviará el pedido a preparación.'}
                </p>
              </div>
              <button
                className="qr-request-confirm-close"
                type="button"
                aria-label="Cerrar confirmación"
                disabled={processingId !== null}
                onClick={() => setConfirmation(null)}
              >×</button>
            </div>
            <div className="qr-request-confirm-details">
              <div className="qr-request-confirm-table">
                <strong>{confirmation.req.tableName || 'Mesa'}</strong>
                <small>{formatRequestTime(confirmation.req.createdAt, timezone)}</small>
              </div>
              <div className="qr-request-confirm-list">
                {(Array.isArray(confirmation.req.items) ? confirmation.req.items : []).map((item, i) => (
                  <div key={`${item.productId || 'item'}-${i}`}>
                    <b>{item.quantity} ×</b>
                    <div className="qr-request-item-detail">
                      <span>{item.name}</span>
                      {Array.isArray(item.declaredAllergies) && item.declaredAllergies.length > 0 && (
                        <small className="qr-request-allergy-alert">⚠ Alergias: {item.declaredAllergies.map(allergen => allergen.nameEs || 'Alérgeno registrado').join(', ')}</small>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="qr-request-confirm-total">
                <span>Total solicitado</span>
                <strong>{typeof formatMoney === 'function' ? formatMoney(Number(confirmation.req.total || 0)) : confirmation.req.total}</strong>
              </div>
            </div>
            <div className="qr-request-confirm-actions">
              <button type="button" className="btn" disabled={processingId !== null} onClick={() => setConfirmation(null)}>
                Cancelar
              </button>
              <button
                type="button"
                className={`btn ${confirmation.action === 'rejected' ? 'qr-request-reject-action' : 'primary'}`}
                disabled={processingId !== null}
                onClick={() => review(confirmation.req, confirmation.action)}
              >
                {processingId !== null ? 'Procesando…' : confirmation.action === 'rejected' ? 'Rechazar solicitud' : 'Confirmar y enviar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
