# RestOS+ Android 1.1

Cliente híbrido para el personal. Requiere internet y Android System WebView actualizado. El APK abre https://restosplus.com/ con navegación táctil, sin barra de navegador. El identificador de cliente solo cambia la presentación. Los permisos se verifican en el servicio de RestOS+.

El catálogo y la comanda se muestran juntos a partir de 760 × 480 píxeles CSS. En espacios menores se alternan con «Ver pedido» y «Añadir productos». Al girar la pantalla se conserva la misma sesión de trabajo. El borrador local no sustituye la confirmación de cocina.

## Compilación y pruebas

GitHub Actions ejecuta la compilación de prueba del módulo app con Java 17, Gradle 8.9 y Android SDK 35. El mínimo del instalador es API 24. Para actualizaciones en dispositivos comerciales se requiere una firma estable gestionada por el propietario. No guardar claves de firma en Git.

Antes de distribuir, verificar en una sucursal de pruebas el acceso según el rol, el cambio de sucursal, el giro con un borrador, las alergias, la pérdida de conexión antes de confirmar y el envío de una única comanda. Comprobar la recepción en la estación correspondiente y los importes con la moneda local.
