# GeoRisk SC V56 — colores de ruta

Se reemplazó la mezcla de pendiente y altitud absoluta por seis bandas iguales entre la cota mínima y máxima obtenidas para cada ruta.

0 Muy bajo: azul; 1 Bajo: verde; 2 Medio: amarillo; 3 Alto: naranja; 4 Muy alto: rojo; 5 CRÍTICO: morado.

Los límites son mínimo + k × (máximo − mínimo) / 6. Cada intervalo incluye su límite inferior y excluye el superior; el máximo pertenece a IRA 5. Una ruta completamente plana usa IRA 0. Las cotas iguales se clasifican igual, independientemente de la pendiente.

Los cruces de banda se interpolan sobre el trazado original. Se incluyen segmentos cortos; los huecos de datos se muestran en gris sin desplazar los demás colores. La leyenda muestra los límites calculados por ruta. Ejemplo: mínimo 2200 y máximo 2800 m → 2500 m corresponde a IRA 3, naranja. El color de 2500 m depende de los extremos de la ruta seleccionada.

La elevación procede del modelo Terrarium muestreado, no de un levantamiento topográfico; los cruces entre muestras son interpolados. La pendiente se sigue mostrando por separado. Los controles NOM-012, peajes automáticos y clientes de México de V55 se conservan.

Inicio: ejecutar INICIAR_GEORISK.bat o usar scripts/serve_georisk.py.
Validación: npm test. Incluye bandas, límites, ascenso, descenso, pendientes, huecos, tramos cortos, geometría y regresiones de peajes/NOM-012.
