FUENTE RNC / IMT
================

La integración de Tramos IMT de esta versión fue construida a partir del archivo:
  red_vial.csv
incluido en la base RNC_CSV (2).zip proporcionada para GeoRisk SC.

No se duplica el CSV original de ~445 MB dentro de esta carpeta para mantener el paquete operativo ligero.
El archivo utilizado por la aplicación es:
  data/rnc_red_vial_index.json

Para regenerarlo con una versión nueva de red_vial.csv:
  python scripts/build_rnc_index.py --source "C:\ruta\red_vial.csv"

Regla aplicada:
  si VELOCIDAD > 80 km/h => GeoRisk usa 80 km/h.
