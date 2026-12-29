# Servicio de mesa por QR

En Configuraciones → Menú QR público, el perfil Básica publica la carta, Intermedia activa la atención con código y Completa agrega solicitudes a revisión. Al aplicar un perfil se conservan las preferencias de autenticación, las funciones individuales y los permisos por mesa. La atención también funciona sin publicar la carta. En Mesas, mantén pulsada una mesa para cambiar su permiso. El enlace general de la sucursal permite leer la carta sin enviar pedidos.

El código de sucursal se muestra en Código QR y dura 20 minutos. El personal puede abrirlo también desde Pedidos QR. Una visita autorizada dura hasta 4 horas y termina al cerrar o liberar la mesa. Cada dispositivo guarda su propia referencia de consulta durante un máximo de 48 horas desde su emisión. La consulta requiere el mismo navegador y, si estaba asociada a un usuario, la misma identidad. Una visita nueva sustituye la referencia anterior. La carta pública se guarda en la pestaña con revisión por sucursal. Los borradores del carrito solo se guardan en la pestaña de esa mesa.

## Operación

- La solicitud se muestra en Pedidos QR. Las mesas muestran el número de solicitudes pendientes. Desde otras vistas de sucursal, el personal con permisos recibe un aviso cuando la pantalla está visible.
- El botón de confirmar valida productos, precios, alérgenos declarados, existencias agregadas y ruta de preparación. Si la cuenta existe añade una ronda. De lo contrario crea la cuenta y la vincula a la mesa dentro de la misma transacción. Los movimientos de inventario se realizan por los disparadores habituales del sistema.
- Si cambió el precio, rechaza la solicitud y avisa al cliente para que revise el importe antes de enviarla de nuevo. Si un mesero está creando una cuenta manual, debe terminar esa operación antes de volver a confirmar.
- Los mensajes privados de Realtime avisan de cambios sin enviar artículos ni credenciales. La aplicación vuelve a leer los datos con los permisos de la visita o sucursal. Ante una desconexión, las vistas activas usan consultas de respaldo y permiten actualizar manualmente.
- Los horarios se comprueban al operar. El trabajo programado `restos_qr_expire_visits` concilia los registros vencidos cada 15 minutos. El vencimiento no genera un cobro ni cancela productos ya enviados.

## Despliegue y verificación

Se aplica primero la migración `20261229222249_qr_visit_and_orders.sql`. Se mantienen los puntos de entrada de la versión anterior para las páginas que ya estaban abiertas. Después se publica la aplicación desde la rama principal. No se regeneran los códigos impresos.

Ejecutar `node --test tests/*.test.js`, `npm run lint:syntax` y `npm run build`. En una base aislada, probar dos navegadores con el mismo QR, dos envíos simultáneos con el mismo identificador, dos aprobaciones, un rechazo, el cierre y una segunda visita. Verificar que antes de aprobar no hay cuenta nueva ni movimiento, que las rondas comparten cuenta, que cada dispositivo ve solo sus propias solicitudes y que cambiar de sucursal impide reutilizar la autorización. Comprobar la carta desactivada, productos agotados, alérgenos y el bloqueo por mesa.

## Reversión

La interfaz anterior funciona con las firmas compatibles de la migración. Para retroceder la interfaz, revertir el commit de esta entrega y publicar por el mismo flujo. Mantener el esquema y el historial de solicitudes. Si hay una incidencia de revisión, se puede detener temporalmente la recepción de pedidos por sucursal desde el perfil Intermedia, conservando la atención. Las solicitudes pendientes se revisan al volver a habilitar los pedidos o se rechazan con aviso al cliente.

Para revertir también la lógica de datos, conciliar primero las solicitudes sin cuenta y las visitas activas. Crear una migración compensatoria con las definiciones anteriores de apertura y envío de `20261118234500_qr_enforce_branch_order_toggle.sql`, revisión y seguimiento de las migraciones QR anteriores y los permisos registrados en la versión anterior. Desprogramar solo el trabajo de QR y retirar los disparadores y la política de avisos de esta entrega cuando ya no existan clientes que los necesiten. Conservar columnas, códigos e historial, sin desinstalar extensiones compartidas. Validar la compensación en una copia antes de aplicarla.
