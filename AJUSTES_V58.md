# GeoRisk SC V58 — peajes e IRA

## Peajes
Respaldo local: compilación Datos Viales México 2025 (333 plazas únicas) de ubicaciones SICT/IMT, publicada por iChocko/Datos-Viales-SICT bajo CC BY 4.0. La compilación no es oficial ni exhaustiva; origen, alcance y licencia en data/toll-locations-source.json. Se conservan las referencias de accesos de México–Toluca.

La detección local usa la geometría completa y una tolerancia de 75 m. OSM incluye ahora nodos, vías y relaciones con sus centros, con más tiempo de respuesta. Se evitan duplicados y se completan nombres genéricos con referencias muy próximas. Las tarifas son CAPUFE/VíaPass, por ejes. Se comprobó Tepotzotlán C5 = $517 sobre una geometría local que atraviesa la plaza; esto no reproduce la ruta exacta de la captura.

Si falta tarifa o el acceso es ambiguo, aparece pendiente o intervalo, nunca cero inventado. Si OSM falla o sigue consultando, se identifica el importe como subtotal. La cobertura de ubicaciones no es exhaustiva: no se puede garantizar haber localizado todas las plazas de cualquier ruta. Las tarifas se siguen actualizando con los scripts y el servidor de inicio.

## IRA
Escala = máximo(600 m, altitud máxima − altitud mínima).
IRA = mínimo(5, piso(6 × (altitud − altitud mínima) / escala)).

Desnivel total de 60 m: IRA 0; de 180 m: IRA 0–1; de 299 m: IRA 0–2. Con más de 600 m se divide el rango real en seis intervalos. Una ruta casi plana ya no se vuelve morada por definición. La leyenda muestra la escala efectiva.

IRA_MIN_ELEVATION_SPAN_METERS en js/app.js permite ajustar la calibración. Los 600 m son un parámetro de GeoRisk, no un umbral de seguridad validado ni una regla NOM-012. La pendiente conserva sus datos y alertas; NOM-012 y la validación vial son independientes. Se conserva la geometría y los colores 0 azul, 1 verde, 2 amarillo, 3 naranja, 4 rojo, 5 morado.

## Validación
npm test: poco desnivel, límites, seis colores, pendientes independientes, huecos, tramos cortos, geometría, base nacional, varias plazas, Tepotzotlán, casetas fuera de ruta, duplicados y geometrías OSM con centro. Se conservan pruebas anteriores de NOM-012 y precios. La revisión automática bloqueó una prueba externa con OSRM por posible divulgación de coordenadas; las nuevas comprobaciones son locales.

## Inicio
INICIAR_GEORISK.bat o scripts/serve_georisk.py. Incluye la portada corregida y las fotografías 4K de V57.
