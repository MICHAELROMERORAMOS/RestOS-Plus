# RestOS+ Android 1.2

Cliente híbrido para el personal. Requiere internet y Android System WebView actualizado. El APK abre https://restosplus.com/ con navegación táctil, sin barra de navegador. El identificador de cliente solo cambia la presentación. Los permisos se verifican en el servicio de RestOS+.

El catálogo y la comanda se muestran juntos a partir de 760 × 480 píxeles CSS. En espacios menores se alternan con «Ver pedido» y «Añadir productos». Al girar la pantalla se conserva la misma sesión de trabajo. El borrador local no sustituye la confirmación de cocina.

## Inicio y menú

Inicio abre Resumen si el usuario tiene permiso y, en caso contrario, el primer módulo habilitado para su trabajo. La toma de pedidos conserva los borradores locales al salir. El menú a pantalla completa agrupa módulos autorizados por función y permite cambiar de sucursal.

## Avisos del turno

Al iniciar sesión con permisos de servicio, caja o preparación, acepta el permiso de notificaciones de Android. En Menú → Avisos de Android se puede pausar o reactivar la recepción en segundo plano. La preferencia queda guardada por usuario y empresa en ese dispositivo. La notificación persistente permite pausar el servicio.

Los avisos de pedidos QR, llamados de mesa, comandas y productos listos usan la conexión de la sucursal activa. Un toque abre el módulo permitido. Si hay una ventana de cobro o edición pendiente, se conserva. Los avisos se eliminan al cambiar de sucursal o finalizar la sesión. La app mantiene el canal operativo con un servicio en primer plano mientras se encuentra minimizada. Requiere conexión. Puede haber demoras si Android suspende el dispositivo o la red. Al cerrar la tarea, forzar la detención o finalizar el proceso, hay que volver a abrir la app. Sin envío externo de push ni reinicio automático.

Antes de publicar una versión, probar con dos dispositivos y usuarios autorizados. Minimizar el receptor, enviar un QR, llamar al mesero y marcar productos como listos desde el otro dispositivo. Comprobar el destino de cada aviso, la petición de permiso, la pausa, la pantalla bloqueada, el cambio de sucursal y el cierre de sesión. El permiso de Android y las restricciones de batería dependen del dispositivo.

## Compilación y pruebas

GitHub Actions ejecuta la compilación de prueba del módulo app con Java 17, Gradle 8.9 y Android SDK 35. El mínimo del instalador es API 24. Para actualizaciones en dispositivos comerciales se requiere una firma estable gestionada por el propietario. No guardar claves de firma en Git.

Antes de distribuir, verificar en una sucursal de pruebas el acceso según el rol, el cambio de sucursal, el giro con un borrador, las alergias, la pérdida de conexión antes de confirmar y el envío de una única comanda. Comprobar la recepción en la estación correspondiente y los importes con la moneda local.
