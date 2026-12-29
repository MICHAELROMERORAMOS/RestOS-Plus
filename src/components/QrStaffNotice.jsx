import React, { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import './QrStaffNotice.css'

// The tables and request queues have their own live counts. Other branch views receive
// a transient notice for new requests, without a second socket or a polling loop.
export default function QrStaffNotice({ locationId, onOpen }) {
  const [notice, setNotice] = useState(null)
  useEffect(() => {
    if (!supabase || !locationId) return
    let active = true
    let channel
    function sync() {
      if (document.visibilityState !== 'visible') {
        if (channel) void supabase.removeChannel(channel)
        channel = null
        return
      }
      if (!channel) channel = supabase.channel('qr:staff:' + locationId, { config: { private: true } })
        .on('broadcast', { event: 'changed' }, ({ payload }) => {
          if (active && payload?.created) setNotice({ message: payload.service ? 'Una mesa solicita atención' : 'Nuevo pedido por confirmar' })
        }).subscribe()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', sync)
      if (channel) void supabase.removeChannel(channel)
    }
  }, [locationId])
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(id)
  }, [notice])
  if (!notice) return null
  return <aside className="qr-staff-toast" role="status">
    <button type="button" onClick={onOpen}><strong>{notice.message}</strong><span>Ver pedidos QR ›</span></button>
    <button type="button" aria-label="Cerrar aviso" onClick={() => setNotice(null)}>×</button>
  </aside>
}
