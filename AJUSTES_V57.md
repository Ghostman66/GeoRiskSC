# GeoRisk SC V57 — portada

Se corrigió el bloque inferior de la portada: las capacidades, el título, las siete gerencias y los créditos se distribuyen en filas independientes. Las tarjetas tienen una fotografía y una franja de texto separadas; se eliminan tamaños diminutos, superposiciones y textos sobre la fotografía.

Se sustituyeron las miniaturas de 200 × 105 por siete fotografías de Unsplash en 3840 × 2160 px y versiones optimizadas de 1280 × 720 px. Se usa la versión 4K en pantallas amplias o con densidad alta; el resto carga la versión ligera. Autor, ubicación, fuente y licencia están en assets/fotografias-portada.json. Los textos se renderizan como HTML y mantienen nitidez al aumentar la pantalla. El fondo principal conserva la imagen anterior.

Se comprobó la portada en Chromium a 1920 × 1080, 1366 × 768, 3840 × 2160 y 390 × 844. Los bloques inferiores no se superponen ni desbordan horizontalmente. En pantallas pequeñas se permite desplazamiento para mostrar todas las gerencias.

Conserva los colores IRA de V56, peajes, clientes de México y NOM-012.

Inicio: INICIAR_GEORISK.bat o scripts/serve_georisk.py.
