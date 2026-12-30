# Cierre de turno

El turno se consulta en una única llamada (`get_shift_workspace`); los 10 cierres recientes se incluyen con el estado actual. La consulta de anteriores usa un cursor de número de turno. No se crean suscripciones adicionales por pantalla ni se consulta periódicamente.

El cierre exige el identificador de turno y la huella de su resumen. Debe confirmarse en el diálogo de RestOS+. Si existen pedidos activos (mesas, rápidos, para llevar o domicilios), reembolsos pendientes, toma de pedido vigente, solicitudes QR sin resolver o solicitudes de atención de visitas vigentes, se detallan los bloqueos; nunca se cobran, cancelan, entregan o liberan automáticamente. Se muestran hasta 40 registros de cada clase, sin limitar los conteos. Las autorizaciones de anulación sin movimiento financiero no modifican un cierre ya realizado; el reembolso real queda registrado en el turno en que se ejecuta.

El cierre registra los importes de pagos y reembolsos del período, métodos, facturas, pedidos cerrados, usuario, fecha, moneda y nota, abre el turno siguiente en el mismo instante y reinicia el contador operativo de turno. El efectivo neto calculado representa únicamente cobros menos devoluciones del sistema; no constituye un conteo físico ni incluye fondos de apertura, gastos o retiros no registrados. Una repetición de una solicitud confirmada devuelve el cierre original. Si cambia el resumen, se exige una confirmación nueva.

La exclusión mutua por sucursal usa bloqueos transaccionales compartidos para operaciones y exclusivos para cerrar. Los conflictos son reintentables; un cierre no bloquea otra sucursal. La fila de evento `shift_close_events` se actualiza una vez por cierre y usa la publicación y canal operativo existentes con RLS por sucursal. Los índices parciales acotan las consultas a operaciones activas y pagos del período.

## Despliegue y reversión

Aplicar la migración antes de publicar la interfaz. Las versiones antiguas de la interfaz reciben una petición de actualización si intentan llamar al cierre sin el identificador confirmado. Actualizar la página antes de cerrar.

Si se necesita revertir, primero suspender temporalmente el cierre (no los pedidos ni la caja) y evaluar las operaciones concurrentes. Revertir la interfaz a su commit anterior y, mediante una nueva migración, retirar los triggers `zz_guard_shift_operation`, los RPC de cierre verificado y de historial, los índices parciales y retirar `shift_close_events` de la publicación. Restaurar las funciones previas desde las migraciones versionadas de turnos, reembolsos, facturas y moneda, conservando el cierre antiguo deshabilitado hasta verificar el procedimiento. No eliminar ni reabrir turnos históricos, ni revertir cobros/facturas. Conservar los datos de eventos mientras se verifica la reversión. Ejecutar `tests/shiftClosing.sql` únicamente en la base de pruebas.
