# Integración RNC / IMT · V49

- Fuente de atributos: `red_vial.csv` de la Red Nacional de Caminos.
- Campos integrados: ID_RED, TIPO_VIAL, NOMBRE, CODIGO, COND_PAV, RECUBRI, CARRILES, ESTATUS, CONDICION, NIVEL, PEAJE, ADMINISTRA, JURISDI, CIRCULA, ESCALA_VIS, VELOCIDAD, UNION_INI, UNION_FIN, LONGITUD, ANCHO, FECHA_ACT y CALIREPR.
- Regla operativa: valores de VELOCIDAD mayores a 80 km/h se usan como 80 km/h.
- Matching reforzado: código/ref, nombre exacto, normalización de prefijos viales, similitud por tokens y compatibilidad de jerarquía/tipo vial.
- Se conserva un nivel de confianza (alta, media o contextual). Si la coincidencia no supera el umbral, el tramo permanece visible sin inventar atributos RNC.
