import ModalFrame from '../components/ModalFrame.jsx'
import { Feedback } from '../components/Feedback.jsx'
import { showMessage, askText, askConfirmation } from '../lib/userFeedback.js'
import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext.jsx'
import {
  approveCompanyRegistration,
  cancelPlatformBranchCapacityRequest,
  loadPlatformCompanies,
  rejectCompanyRegistration,
  sendBranchCapacityActivationCode,
  updatePlatformCompanySubscription,
} from '../services/platformAdminService.js'

function formatDateTime(value) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('es', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function formatDate(value) {
  if (!value) return '—'
  const normalized = String(value).slice(0, 10)
  const [year, month, day] = normalized.split('-').map(Number)
  if (!year || !month || !day) return normalized
  return new Intl.DateTimeFormat('es', { dateStyle: 'medium' })
    .format(new Date(year, month - 1, day))
}

function adminError(error) {
  const message = String(error?.message || '')
  if (message.includes('Platform administrator access required')) return 'Solo el administrador de la plataforma puede gestionar empresas.'
  if (message.includes('Applicant already belongs')) return 'El solicitante ya pertenece a una empresa activa.'
  if (message.includes('no longer pending')) return 'La solicitud ya fue procesada.'
  if (message.includes('Allowed branch count cannot be lower than active branch count')) {
    return 'El número de sucursales permitidas no puede ser menor que las sucursales que están activas.'
  }
  if (message.includes('Allowed branch count must be between')) {
    return 'El número de sucursales permitidas debe estar entre 1 y 1000.'
  }
  if (message.includes('Subscription date is required')) return 'Selecciona la fecha de suscripción.'
  return message || 'No se pudo completar la operación.'
}

export default function PlatformCompaniesPage() {
  const auth = useAuth()
  const [requests, setRequests] = useState([])
  const [companies, setCompanies] = useState([])
  const [branchCapacityRequests, setBranchCapacityRequests] = useState([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('requests')
  const [editingCompany, setEditingCompany] = useState(null)
  const [subscriptionSaving, setSubscriptionSaving] = useState(false)
  const [capacityBusyId, setCapacityBusyId] = useState(null)
  const [actionMessage, setActionMessage] = useState('')

  const pending = useMemo(
    () => requests.filter((request) => request.status === 'pending'),
    [requests],
  )

  const openCapacityRequests = useMemo(
    () => branchCapacityRequests.filter((request) => ['pending', 'paid', 'code_sent'].includes(request.status)),
    [branchCapacityRequests],
  )

  async function refresh() {
    if (!auth.userContext?.platformAdmin) {
      setLoading(false)
      return
    }

    setLoading(true)
    setError('')
    try {
      const data = await loadPlatformCompanies()
      setRequests(data.requests)
      setCompanies(data.companies)
      setBranchCapacityRequests(data.branchCapacityRequests || [])
    } catch (err) {
      setError(adminError(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [auth.userContext?.platformAdmin])

  async function approve(request) {
    const confirmed = await askConfirmation(
      `¿Aprobar la creación de “${request.companyName}”?\n\nSe creará automáticamente la empresa, su sucursal “${request.primaryBranchName || 'Principal'}”, los roles base y ${request.ownerName} quedará como Owner. La suscripción comenzará hoy y tendrá 1 sucursal permitida inicialmente.`, { title: 'Aprobar empresa', confirmLabel: 'Aprobar empresa', tone: 'warning' })
    if (!confirmed) return

    setBusyId(request.id)
    setError('')
    try {
      const result = await approveCompanyRegistration(request.id)
      await refresh()
      showMessage(
        `Empresa creada correctamente.\n\nEmpresa: ${result?.company_name || request.companyName}\nCódigo de empresa: ${result?.join_code || 'generado'}\nSucursales permitidas: ${result?.allowed_branch_count || 1}`, { title: 'Empresa creada', tone: 'success' }
      )
    } catch (err) {
      setError(adminError(err))
    } finally {
      setBusyId(null)
    }
  }

  async function reject(request) {
    const reason = await askText(
      `Motivo para rechazar la solicitud de “${request.companyName}” (opcional):`,
      '', { title: 'Rechazar empresa', inputLabel: 'Motivo (opcional)', confirmLabel: 'Rechazar', tone: 'error' }
    )
    if (reason === null) return

    setBusyId(request.id)
    setError('')
    try {
      await rejectCompanyRegistration(request.id, reason.trim())
      await refresh()
    } catch (err) {
      setError(adminError(err))
    } finally {
      setBusyId(null)
    }
  }

  async function sendCapacityCode(request) {
    const confirmed = await askConfirmation(
      request.status === 'pending'
        ? `¿Confirmar que el pago de “${request.companyName}” fue recibido y enviar el código por correo al administrador principal?`
        : `¿Generar y enviar un nuevo código de activación para “${request.companyName}”? El código anterior dejará de ser válido.`, { title: 'Enviar código de activación', confirmLabel: 'Enviar código', tone: 'warning' })
    if (!confirmed) return

    setCapacityBusyId(request.id)
    setError('')
    setActionMessage('')
    try {
      const result = await sendBranchCapacityActivationCode(request.id)
      await refresh()
      setActionMessage(
        `Código enviado correctamente a ${result?.ownerEmail || request.ownerEmail}. La ampliación es de +${result?.additionalBranches || request.additionalBranches} sucursal(es).`,
      )
    } catch (err) {
      setError(adminError(err))
    } finally {
      setCapacityBusyId(null)
    }
  }

  async function cancelCapacityRequest(request) {
    const confirmed = await askConfirmation(
      `¿Cancelar la solicitud de ampliación de “${request.companyName}” por +${request.additionalBranches} sucursal(es)?`, { title: 'Cancelar ampliación', confirmLabel: 'Cancelar ampliación', tone: 'error' })
    if (!confirmed) return

    setCapacityBusyId(request.id)
    setError('')
    setActionMessage('')
    try {
      await cancelPlatformBranchCapacityRequest(request.id)
      await refresh()
      setActionMessage('Solicitud de ampliación cancelada.')
    } catch (err) {
      setError(adminError(err))
    } finally {
      setCapacityBusyId(null)
    }
  }

  function capacityStatus(request) {
    if (request.status === 'pending') return { label: 'PENDIENTE DE PAGO', className: 'warn-badge' }
    if (request.status === 'paid') return { label: 'PAGO CONFIRMADO', className: 'warn-badge' }
    if (request.status === 'code_sent') return { label: 'CÓDIGO ENVIADO', className: 'ok-badge' }
    if (request.status === 'activated') return { label: 'ACTIVADA', className: 'ok-badge' }
    return { label: 'CANCELADA', className: '' }
  }

  function openSubscriptionEditor(company) {
    setEditingCompany({
      id: company.id,
      name: company.name,
      subscriptionStartedAt: String(company.subscriptionStartedAt || '').slice(0, 10),
      allowedBranchCount: Number(company.allowedBranchCount || 1),
      activeBranchCount: Number(company.activeBranchCount || 0),
    })
  }

  async function saveSubscription(event) {
    event.preventDefault()
    if (!editingCompany || subscriptionSaving) return

    const allowed = Number(editingCompany.allowedBranchCount)
    if (!editingCompany.subscriptionStartedAt) {
      showMessage('Selecciona la fecha de suscripción.')
      return
    }
    if (!Number.isInteger(allowed) || allowed < 1 || allowed > 1000) {
      showMessage('El número de sucursales permitidas debe ser un entero entre 1 y 1000.')
      return
    }
    if (allowed < Number(editingCompany.activeBranchCount || 0)) {
      showMessage(
        `Esta empresa tiene ${editingCompany.activeBranchCount} sucursales activas. Primero debes desactivar las excedentes o asignar un límite igual o mayor.`,
      )
      return
    }

    setSubscriptionSaving(true)
    setError('')
    try {
      await updatePlatformCompanySubscription({
        restaurantId: editingCompany.id,
        subscriptionStartedAt: editingCompany.subscriptionStartedAt,
        allowedBranchCount: allowed,
      })
      setEditingCompany(null)
      await refresh()
    } catch (err) {
      setError(adminError(err))
    } finally {
      setSubscriptionSaving(false)
    }
  }

  if (!auth.userContext?.platformAdmin) {
    return (
      <section className="view active">
        <Feedback tone="warning">Esta sección es exclusiva de la administración de RestOS+.</Feedback>
      </section>
    )
  }

  return (
    <section className="view active platform-companies-view">
      <div className="hero">
        <div>
          <h2>Administración de empresas</h2>
          <p>Alta de clientes, suscripciones y capacidad de sucursales de cada tenant de RestOS+.</p>
        </div>
        <button className="btn" onClick={refresh} disabled={loading}>↻ Actualizar</button>
      </div>

      {error && <Feedback tone="error">{error}</Feedback>}
      {actionMessage && <Feedback tone="success">{actionMessage}</Feedback>}

      <div className="grid stats">
        <div className="card stat">
          <span className="label">Empresas</span>
          <strong>{companies.length}</strong>
          <small>registradas en RestOS+</small>
        </div>
        <div className="card stat">
          <span className="label">Solicitudes pendientes</span>
          <strong>{pending.length}</strong>
          <small>requieren revisión</small>
        </div>
        <div className="card stat">
          <span className="label">Sucursales activas</span>
          <strong>{companies.reduce((sum, company) => sum + Number(company.activeBranchCount || 0), 0)}</strong>
          <small>entre todas las empresas</small>
        </div>
        <div className="card stat">
          <span className="label">Capacidad contratada</span>
          <strong>{companies.reduce((sum, company) => sum + Number(company.allowedBranchCount || 0), 0)}</strong>
          <small>sucursales permitidas en total</small>
        </div>
      </div>

      <div className="tabs section-gap">
        <button className={tab === 'requests' ? 'active' : ''} onClick={() => setTab('requests')}>
          Solicitudes {pending.length ? `(${pending.length})` : ''}
        </button>
        <button className={tab === 'companies' ? 'active' : ''} onClick={() => setTab('companies')}>
          Empresas ({companies.length})
        </button>
        <button className={tab === 'capacity' ? 'active' : ''} onClick={() => setTab('capacity')}>
          Ampliaciones {openCapacityRequests.length ? `(${openCapacityRequests.length})` : ''}
        </button>
      </div>

      {tab === 'requests' && (
        <div className="card">
          <div className="section-title">
            <div>
              <h3>Solicitudes de nuevas empresas</h3>
              <p className="muted">Solo una aprobación crea realmente el tenant, la sucursal principal y el Owner.</p>
            </div>
          </div>

          {loading ? (
            <div className="empty-inline">Cargando solicitudes…</div>
          ) : pending.length ? (
            <div className="platform-request-list">
              {pending.map((request) => {
                const busy = busyId === request.id
                return (
                  <article className="platform-request-card" key={request.id}>
                    <div className="platform-request-head">
                      <div>
                        <h3>{request.companyName}</h3>
                        <span>{request.legalName || 'Sin razón social registrada'}</span>
                      </div>
                      <span className="badge warn-badge">PENDIENTE</span>
                    </div>

                    <div className="platform-request-grid">
                      <div><small>SOLICITANTE</small><b>{request.ownerName}</b><span>{request.ownerEmail}</span></div>
                      <div><small>NIT / ID FISCAL</small><b>{request.taxId || '—'}{request.verificationDigit ? `-${request.verificationDigit}` : ''}</b></div>
                      <div><small>UBICACIÓN</small><b>{[request.city, request.region, request.country].filter(Boolean).join(' · ') || '—'}</b></div>
                      <div><small>CONTACTO EMPRESA</small><b>{request.companyEmail || '—'}</b><span>{request.companyPhone || '—'}</span></div>
                      <div><small>MONEDA</small><b>{request.currencyCode || '—'}</b></div>
                      <div><small>PRIMERA SUCURSAL</small><b>{request.primaryBranchName || 'Principal'}</b></div>
                      <div><small>SOLICITUD</small><b>{formatDateTime(request.requestedAt)}</b></div>
                    </div>

                    {(request.address || request.taxRegime || request.taxResponsibilities) && (
                      <div className="platform-request-extra">
                        {request.address && <span><b>Dirección:</b> {request.address}</span>}
                        {request.taxRegime && <span><b>Régimen:</b> {request.taxRegime}</span>}
                        {request.taxResponsibilities && <span><b>Responsabilidades:</b> {request.taxResponsibilities}</span>}
                      </div>
                    )}

                    <div className="platform-request-actions">
                      <button className="btn danger-outline" disabled={busy} onClick={() => reject(request)}>
                        Rechazar
                      </button>
                      <button className="btn primary" disabled={busy} onClick={() => approve(request)}>
                        {busy ? 'Procesando…' : '✓ Aprobar y crear empresa'}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="empty-block">No hay solicitudes de empresas pendientes.</div>
          )}
        </div>
      )}

      {tab === 'companies' && (
        <div className="card">
          <div className="section-title">
            <div>
              <h3>Empresas registradas</h3>
              <p className="muted">La plataforma controla la fecha de suscripción y el máximo de sucursales activas de cada empresa.</p>
            </div>
          </div>

          {loading ? (
            <div className="empty-inline">Cargando empresas…</div>
          ) : companies.length ? (
            <div className="platform-company-list">
              {companies.map((company) => {
                const activeBranches = Number(company.activeBranchCount || 0)
                const allowedBranches = Number(company.allowedBranchCount || 1)
                const atLimit = activeBranches >= allowedBranches

                return (
                  <article className="platform-company-card" key={company.id}>
                    <div className="platform-company-head">
                      <div>
                        <h3>{company.name}</h3>
                        <span>{company.legalName || 'Sin razón social'}</span>
                      </div>
                      <span className={`badge ${company.status === 'active' ? 'ok-badge' : ''}`}>
                        {String(company.status || '').toUpperCase()}
                      </span>
                    </div>

                    <div className="platform-company-grid">
                      <div><small>OWNER</small><b>{company.ownerName || '—'}</b><span>{company.ownerEmail || '—'}</span></div>
                      <div><small>FECHA DE SUSCRIPCIÓN</small><b>{formatDate(company.subscriptionStartedAt)}</b><span>inicio del servicio</span></div>
                      <div className={atLimit ? 'platform-limit-cell limit' : 'platform-limit-cell'}>
                        <small>SUCURSALES ACTIVAS</small>
                        <b>{activeBranches}</b>
                        <span>{company.branchCount || 0} registradas</span>
                      </div>
                      <div className={atLimit ? 'platform-limit-cell limit' : 'platform-limit-cell'}>
                        <small>SUCURSALES PERMITIDAS</small>
                        <b>{allowedBranches}</b>
                        <span>{atLimit ? 'límite alcanzado' : `${allowedBranches - activeBranches} disponibles`}</span>
                      </div>
                      <div><small>USUARIOS</small><b>{company.activeUserCount || 0} activos</b></div>
                      <div><small>CÓDIGO EMPRESA</small><b className="company-code">{company.joinCode || '—'}</b></div>
                      <div><small>MONEDA</small><b>{company.currencyCode || '—'}</b></div>
                      <div><small>CREADA</small><b>{formatDateTime(company.createdAt)}</b></div>
                    </div>

                    <div className="platform-company-actions">
                      <button className="btn primary" onClick={() => openSubscriptionEditor(company)}>
                        ⚙ Configurar suscripción
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="empty-block">Todavía no hay empresas registradas.</div>
          )}
        </div>
      )}

      {tab === 'capacity' && (
        <div className="card">
          <div className="section-title">
            <div>
              <h3>Solicitudes de ampliación de sucursales</h3>
              <p className="muted">
                El cliente solicita la ampliación desde RestOS+. Confirma el pago aquí y el sistema enviará el código al correo del administrador principal.
              </p>
            </div>
          </div>

          {loading ? (
            <div className="empty-inline">Cargando solicitudes…</div>
          ) : branchCapacityRequests.length ? (
            <div className="platform-capacity-list">
              {branchCapacityRequests.map((request) => {
                const busy = capacityBusyId === request.id
                const status = capacityStatus(request)
                return (
                  <article className="platform-capacity-card" key={request.id}>
                    <div className="platform-request-head">
                      <div>
                        <h3>{request.companyName}</h3>
                        <span>Solicitud de +{request.additionalBranches} sucursal(es)</span>
                      </div>
                      <span className={`badge ${status.className}`}>{status.label}</span>
                    </div>

                    <div className="platform-company-grid">
                      <div><small>SOLICITADO POR</small><b>{request.requestedByName || '—'}</b><span>{request.requestedByEmail || '—'}</span></div>
                      <div><small>ADMINISTRADOR PRINCIPAL</small><b>{request.ownerName || '—'}</b><span>{request.ownerEmail || '—'}</span></div>
                      <div><small>CAPACIDAD SOLICITADA</small><b>+{request.additionalBranches}</b><span>{request.currentAllowedBranchCount} permitidas actualmente</span></div>
                      <div><small>SUCURSALES ACTIVAS</small><b>{request.currentActiveBranchCount}</b><span>al momento de consultar</span></div>
                      <div><small>SOLICITUD</small><b>{formatDateTime(request.createdAt)}</b><span>{request.requestEmailSentAt ? 'correo al desarrollador enviado' : 'correo pendiente'}</span></div>
                      <div><small>ACTIVACIÓN</small><b>{request.activatedAt ? formatDateTime(request.activatedAt) : '—'}</b><span>{request.activationCodeSentAt ? `código enviado ${formatDateTime(request.activationCodeSentAt)}` : 'sin activar'}</span></div>
                    </div>

                    {['pending', 'paid', 'code_sent'].includes(request.status) && (
                      <div className="platform-request-actions">
                        <button className="btn danger-outline" disabled={busy} onClick={() => cancelCapacityRequest(request)}>
                          Cancelar solicitud
                        </button>
                        <button className="btn primary" disabled={busy} onClick={() => sendCapacityCode(request)}>
                          {busy
                            ? 'Procesando…'
                            : request.status === 'pending'
                              ? '✓ Confirmar pago y enviar código'
                              : '↻ Enviar nuevo código'}
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="empty-block">No hay solicitudes de ampliación de sucursales.</div>
          )}
        </div>
      )}

      {editingCompany && (
        <ModalFrame className="modal open" onClick={() => !subscriptionSaving && setEditingCompany(null)}>
          <form
            className="modal-card platform-subscription-modal"
            onSubmit={saveSubscription}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="section-title">
              <div>
                <span className="developer-console-kicker">CONTROL DE PLATAFORMA</span>
                <h3>Suscripción · {editingCompany.name}</h3>
                <p className="muted">Estos valores solo pueden modificarse desde el portal admin.</p>
              </div>
              <button type="button" className="btn" disabled={subscriptionSaving} onClick={() => setEditingCompany(null)}>×</button>
            </div>

            <div className="platform-subscription-current">
              <div>
                <span>Sucursales activas</span>
                <strong>{editingCompany.activeBranchCount}</strong>
              </div>
              <div>
                <span>Límite actual</span>
                <strong>{editingCompany.allowedBranchCount}</strong>
              </div>
            </div>

            <label className="field">
              <span>Fecha de suscripción</span>
              <input
                type="date"
                value={editingCompany.subscriptionStartedAt}
                onChange={(event) => setEditingCompany((current) => ({
                  ...current,
                  subscriptionStartedAt: event.target.value,
                }))}
                required
              />
            </label>

            <label className="field">
              <span>Número de sucursales permitidas</span>
              <input
                type="number"
                min={Math.max(1, editingCompany.activeBranchCount)}
                max="1000"
                step="1"
                value={editingCompany.allowedBranchCount}
                onChange={(event) => setEditingCompany((current) => ({
                  ...current,
                  allowedBranchCount: event.target.value,
                }))}
                required
              />
              <small className="platform-subscription-help">
                No puede ser menor que las {editingCompany.activeBranchCount} sucursales que están activas.
              </small>
            </label>

            <Feedback tone="info">
              Al alcanzar este límite, la empresa no podrá crear ni reactivar más sucursales.

            </Feedback>

            <div className="platform-subscription-actions">
              <button type="button" className="btn" disabled={subscriptionSaving} onClick={() => setEditingCompany(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn primary" disabled={subscriptionSaving}>
                {subscriptionSaving ? 'Guardando…' : 'Guardar configuración'}
              </button>
            </div>
          </form>
        </ModalFrame>
      )}
    </section>
  )
}
