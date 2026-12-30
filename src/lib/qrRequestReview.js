// Only staff receive these fields. The public menu receives a generic pause flag.
export function reviewTarget(request) {
  const number = request.preparationNumber ? ` n.º ${request.preparationNumber}` : ''
  switch (request.accountState) {
    case 'open':
      return { label: number ? `Se añadirá al pedido${number}` : 'Se añadirá a la cuenta abierta', blocked: false }
    case 'settling':
      return {
        label: `${number ? 'Pedido' + number + ' pagado' : 'Cuenta pagada'}. Revisa las entregas y el cierre en Mesas. Cuando quede libre, pide al cliente una nueva solicitud.`,
        blocked: true,
      }
    case 'opening':
      return { label: 'El personal está abriendo la cuenta. Pulsa Actualizar cuando termine.', blocked: true }
    case 'unavailable':
      return { label: 'La cuenta cambió o ya no admite pedidos. Revisa la mesa antes de continuar.', blocked: true }
    default:
      return { label: '', blocked: false }
  }
}

export function qrStaffError(error, reviewing = false) {
  const message = error?.message || ''
  if (error?.code === '23505' || /one_active_order_per_table/i.test(message)) {
    return 'La mesa ya tiene una cuenta. Actualiza las solicitudes y revisa la cuenta antes de confirmar.'
  }
  if (['40001', '40P01', '55P03'].includes(error?.code)) {
    return 'Otra operación está actualizando la mesa. Espera un momento y vuelve a intentarlo.'
  }
  if (error?.code === '42501') return 'No tienes permiso para gestionar las solicitudes de esta sucursal.'
  if (/^Table (is being opened|session is no longer active)/i.test(message)) {
    return 'El estado de la mesa cambió. Actualiza las solicitudes antes de confirmar.'
  }
  if (error?.code === 'P0001' && message && !/duplicate key|violates|constraint|SQLSTATE|relation |permission denied/i.test(message)) {
    return message
  }
  return reviewing
    ? 'No se pudo verificar el resultado. Actualiza las solicitudes antes de volver a intentarlo.'
    : 'No se pudieron cargar las solicitudes. Revisa la conexión y pulsa Actualizar.'
}
