import { useEffect } from 'react'
import { subscribeQrSignal } from '../lib/qrChanges.js'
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
        channel?.()
        channel = null
        return
      }
      if (!channel) channel = subscribeQrSignal(supabase, 'qr:staff:' + locationId, ({ payload }) => {
          if (active && payload?.created) notify(payload.service ? 'Una mesa solicita atención' : 'Nuevo pedido por confirmar', {
            tone: 'info', title: 'Pedidos QR', scope, duration: 8000, action: { label: 'Ver pedidos QR', run: onOpen },
          })
        })
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', sync)
      channel?.()
      clearScopedToasts(scope)
    }
  }, [locationId])
  return null
}
