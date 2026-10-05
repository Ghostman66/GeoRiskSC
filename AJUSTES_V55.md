# GeoRisk SC V55 · Peajes automáticos, índice vial y clientes México

## Abrir

Extrae el ZIP completo. Puedes usar Visual Studio Code / Live Server para consultar los catálogos incluidos. Para revisión diaria de precios, instala una vez `python -m pip install -r requirements-peajes.txt`, abre INICIAR_GEORISK.bat o ejecuta `python scripts/serve_georisk.py` y entra a http://localhost:8000.

## Peajes

El importe se calcula automáticamente al analizar la ruta, según C2–C9. Se corrigió Overpass para solicitar coordenadas (out body) y se conserva la identidad de las rutas durante la auditoría de alternativas, evitando dejar el total en “pendiente”.

Fuentes incluidas: 233 tarifas CAPUFE y 115 registros de VíaPass. Los catálogos se consultan sin caché. Se corrigió la lectura de importes del PDF que estaban ligeramente desplazados verticalmente.

México–Toluca tiene un respaldo de puntos de SICT: La Venta, Contadero y La Marquesa T2. El tramo completo frente al acceso parcial de La Venta se infiere por la geometría y los extremos del recorrido. Los accesos de la misma plaza no se cobran dos veces. La cercanía a un punto histórico de SICT no sustituye la validación del acceso y sentido; el resultado se etiqueta como estimado. El corredor no se asigna sólo por escribir “CDMX” y “Toluca”.

Cuando la tarifa de una plaza es única o los tramos posibles cuestan igual para la unidad, se suma automáticamente. Si los precios posibles difieren y no hay identificación suficiente del acceso, se muestra un intervalo. Si alguna plaza no tiene precio, se informa un importe parcial; sin cobertura no se presenta $0 como si la ruta fuera gratis. Los ajustes manuales siguen disponibles como opción.

Se incluye total y desglose en el reporte. La revisión automática de CAPUFE y VíaPass corre al iniciar el servicio y cada 24 horas mientras siga encendido. El enlace externo no se actualiza por sí solo al subir HTML: ejecuta ambos scripts de actualización diariamente en su servidor y sirve los JSON actualizados. No se ha desplegado ningún servidor externo en esta entrega.

Fuentes de tarifas:
- https://pot.capufe.mx/gobmx/Transparencia/Tarifas.html
- https://www.viapass.com.mx/Portal_web/tarifas

Fuentes de ubicación: URLs en data/toll-reference-points.json (SICT, Datos Viales 2023–2025). Esta versión no garantiza cobertura nacional completa de plazas, accesos ni operadores.

## Índice vial / NOM-012

Se eliminó el error que clasificaba tramos sin coincidencia como brecha y los penalizaba dos veces. La consulta y la auditoría ahora utilizan las mismas 32 muestras; la caché distingue rutas alternativas con los mismos extremos.

El índice mide la jerarquía de las vialidades con datos. La cobertura aparece separada; cuando es insuficiente el índice queda pendiente. Las restricciones NOM-012 conservan sus alertas. Un score alto de vialidad no certifica cumplimiento NOM-012 y no se eleva arbitrariamente una ruta con brechas o incompatibilidades reales.

## Clientes

Se filtró cada coordenada contra el límite nacional geoBoundaries gbOpen MEX ADM0, no contra una caja rectangular ni la posición de los clusters. De 23,728 registros, se conservaron 22,869 y se retiraron 859 fuera del polígono o con coordenadas inválidas. Una coordenada incorrecta puede quedar excluida aunque el negocio esté en México: el filtro verifica la ubicación registrada, no el domicilio legal.

Los clientes restantes se mantienen en mapa, buscador y directorio. El polígono simplificado se adjunta como referencia en data/mexico-boundary.json; la depuración se ejecutó con la geometría completa.

Fuente del límite: https://www.geoboundaries.org/api/current/gbOpen/MEX/ADM0/

## Verificación

`npm run test:peajes` no requiere instalar dependencias npm. Comprueba tarifas, rangos, categorías, exclusiones y reporte con DOM simulado; prueba una geometría real obtenida de OSRM para CDMX–Toluca (C5: $367 + $237 = $604 en esa alternativa específica), y verifica que desconocidos no se cuenten como brecha ni eliminen restricciones NOM.

Se revisó sintaxis JS/Python y la consulta de los catálogos. No se completó una prueba visual en navegador en este entorno. Valida el resultado con una ruta operativa conocida antes de publicarlo.
