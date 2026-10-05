# GeoRisk SC V59

Ver AJUSTES_V59.md para la portada compacta sin desplazamiento.

# GeoRisk SC V58

Ver AJUSTES_V58.md para el criterio IRA y la cobertura de peajes.

# GeoRisk SC V57

Ver AJUSTES_V57.md para la portada corregida y las fotografías 4K.

# GeoRisk SC V56

Ver AJUSTES_V56.md para la corrección de colores de ruta.

# GeoRisk SC V55

Lee **AJUSTES_V55.md**. Incluye peajes automáticos, corrección del índice vial y catálogo de clientes dentro de México.

# GeoRisk SC V50 — icono de salir

- Restituye el botón de cerrar sesión dentro de la barra superior.
- El botón permanece como último control a la derecha y ya no se mueve fuera del contenedor.
- Mantiene los ajustes de V49: clusters por cercanía a bodega, IMT/RNC, IRA operativo, límite 80 km/h y optimizaciones de rendimiento.

# GeoRisk SC V49 · Cluster por bodega + IMT reforzado

Versión enfocada en tres ajustes operativos:

1. Barra superior contenida: GeoRisk SC conserva la mayor jerarquía visual y todos los elementos de navegación permanecen dentro de la cabecera.
2. Clientes por cercanía: los pines y clusters toman el color del origen/bodega CEMEX más cercano usando únicamente familias de azul y rojo alineadas con la identidad de CEMEX.
3. Match IMT/RNC reforzado: red_vial.csv sigue siendo la fuente técnica. El cruce considera código, nombre exacto, nombre normalizado, tokens distintivos y compatibilidad de tipo vial. La velocidad sigue limitada a 80 km/h cuando la fuente es mayor.

El color del cluster se calcula respecto al origen CEMEX más cercano al centro geográfico del cluster. El popup de cada cliente indica la bodega/origen más cercano y distancia aproximada.


## V51 · Servicios en ruta
- Clientes: se restauró el cluster clásico, sin colores por cercanía de bodega.
- Nuevo botón **Servicios**: muestra gasolineras de OpenStreetMap/Overpass cerca de la ruta seleccionada.
- Las gasolineras se ordenan por km aproximado de recorrido y se filtran a un corredor de hasta ~3.2 km.
- Precio de diésel: GeoRisk intenta enlazar únicamente el XML público de precios reportados por permisionarios que publica/enlaza la CNE. Si la fuente no responde, CORS bloquea la consulta o no existe match suficientemente cercano, **no se muestra ningún precio ni estimación**.
- La consulta de servicios y precios es bajo demanda para proteger el rendimiento inicial.

## V53 - Ajustes solicitados
- Se retiró el módulo de gasolineras / combustible (UI, consultas y referencias CNE).
- Se conserva la integración RNC/IMT y se incluye `data_source/RNC_CSV_COMPLETO.zip` como copia íntegra del archivo 2 proporcionado.
- Portada: se añadió una regla final para impedir que estilos/maquetas históricas se filtren debajo de la fotografía.
- Reporte: se eliminó el dato duplicado "Tipo de camino" del bloque de información general; se sustituyó por pendiente máxima y un resumen visual de ganancia, pérdida y puntos críticos.
- Perfil altimétrico: ahora usa gradiente por nivel de elevación.
- Se retiró la leyenda textual "No recomendada para autotransporte"; las condiciones de validación vial/NOM-012 se mantienen sin esa frase.
