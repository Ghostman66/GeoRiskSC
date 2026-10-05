# GeoRisk SC V48 · Rendimiento + Bodegas

Cambios principales sobre V47:

- GeoRisk SC conserva alta jerarquía visual en la barra superior (36 px en escritorio) sin aumentar la altura de la cabecera.
- Nuevo botón **Bodegas** en la barra superior para mostrar/ocultar los 58 orígenes/bodegas CEMEX.
- El botón Clientes continúa activando/desactivando la capa de clientes en cluster.
- El catálogo de clientes se carga de forma diferida para no competir con el arranque del mapa.
- La construcción de los clusters de clientes se realiza en lotes pequeños durante tiempos ociosos del navegador y el agrupamiento se hace en una sola operación chunked.
- Los popups de clientes usan un único manejador del cluster en lugar de miles de listeners individuales.
- El rango dinámico de altitud usa menos puntos de muestreo y sólo repinta el mapa térmico cuando el rango realmente cambia.
- El recálculo de relieve se difiere tras terminar el movimiento del mapa para reducir trabas al hacer pan/zoom.
- Se mantiene toda la lógica previa: IMT/RNC, velocidad <= 80 km/h, IRA por rango de ruta + altitud absoluta + pendiente, evaluación condicionada de autotransporte y reporte ejecutivo.
