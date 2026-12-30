import { useEffect } from 'react'
import { supabase } from '../lib/supabase.js'
import { notify, clearScopedToasts } from '../lib/userFeedback.js'

// Reuse the existing private subscription; the notification host adds no traffic.
export default function QrStaffNotice({ locationId, onOpen }) {
  useEffect(() => {
    if (!supabase || !locationId) return
    let active = true
    let channel
    const scope = 'qr-staff:' + locationId
    function sync() {
      if (document.visibilityState !== 'visible') {
        if (channel) void supabase.removeChannel(channel)
        channel = null
        return
      }
      if (!channel) channel = supabase.channel('qr:staff:' + locationId, { config: { private: true } })
        .on('broadcast', { event: 'changed' }, ({ payload }) => {
          if (active && payload?.created) notify(payload.service ? 'Una mesa solicita atención' : 'Nuevo pedido por confirmar', {
            tone: 'info', title: 'Pedidos QR', scope, duration: 8000, action: { label: 'Ver pedidos QR', run: onOpen },
          })
        }).subscribe()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', sync)
      if (channel) void supabase.removeChannel(channel)
      clearScopedToasts(scope)
    }
  }, [locationId])
  return null
}
