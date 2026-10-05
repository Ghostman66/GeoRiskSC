# Arquitectura técnica — GeoRisk SC

## Principio general

GeoRisk SC es una aplicación web estática. La lógica se ejecuta en el navegador y consume fuentes públicas o servicios de ruteo/geocodificación. No requiere proceso de build para la entrega actual.

## Flujo de arranque

1. `index.html` carga Leaflet, html2canvas y los estilos.
2. `js/app.js` importa `js/cache.js`.
3. Se cargan primero los conjuntos de datos esenciales.
4. El catálogo grande de clientes se carga en segundo plano.
5. Se inicializa el mapa, relieve y controles.
6. Las funciones de ruteo, análisis y reporte se habilitan sobre la misma sesión del mapa.

## Responsabilidades por archivo

### `index.html`
Contiene la semántica de la interfaz: portada, autenticación visual, paneles, mapa, diálogos y contenedores de análisis. Debe evitarse insertar lógica de negocio aquí.

### `css/styles.css`
Contiene el sistema visual completo: variables de marca, layout del mapa, paneles, portada y estilos de impresión/exportación. Los colores CEMEX de referencia son `#0000B3` y `#F22331`.

### `js/app.js`
Es el módulo de orquestación. Mantiene el orden de inicialización actual para preservar compatibilidad. Sus bloques están separados por responsabilidades: datos, mapa, búsqueda, NOM-012, ruteo, auditoría vial, IRA, reporte y herramientas auxiliares.

### `js/cache.js`
Intercepta de forma transparente las consultas a determinados servicios públicos y guarda respuestas válidas en IndexedDB. Un fallo de caché no debe bloquear la petición de red.

### `service-worker.js`
Cachea el shell estático. Los archivos críticos (`index.html`, `styles.css`, `app.js`, `cache.js`) usan network-first para favorecer despliegues recientes.

## Reporte

El reporte se genera en Carta horizontal y debe conservar:

- folio único, fecha y hora exactas;
- mapa del recorrido;
- perfil altimétrico;
- participación IRA;
- puntos críticos con tramo y kilometraje;
- tramos IMT/RNC y tipo de vialidad con km/participación;
- QR de navegación;
- fuentes y notas metodológicas cuando correspondan.

## Criterio de mantenimiento

Para cambios futuros, priorizar modificaciones locales y verificables. Evitar reescrituras amplias del módulo principal si no son necesarias, ya que mapa, capas, búsqueda, ruteo y reporte comparten estado de sesión.
