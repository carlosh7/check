# Evidencia de la Fase 5 — respaldo fuera del servidor (v12.44.862)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales el 2026-12-30. Ningún archivo contiene claves ni tokens; las direcciones internas de la red del
laboratorio se sustituyeron por `<ip-tailscale>` y la dirección pública del equipo de validación por
`<ip-publica-del-visitante>`.

## Cómo se trabajó

Salió en **una versión** (commit `bb66839`, etiqueta `v12.44.862`), construida por dos agentes —uno para la
retención, los manifiestos de huellas, la verificación periódica y la herramienta de restauración; otro para el
arrastre al MacBook del laboratorio y su instalación— e integrada por el agente principal. La herramienta de
agentes de esta sesión no permite fijar el modelo.

Antes de diseñar se hizo **reconocimiento** de lo que ya había montado en el servidor y en el MacBook: por eso la
fase terminó en **tres capas** (aplicación cada 6 h → MacBook cada 3 h → paquete diario del laboratorio, que ya
existía y no se toca) en vez de «una copia externa».

## Evidencias

| Qué | Dónde | Resultado | Archivo |
|-----|-------|-----------|---------|
| Reconocimiento antes de diseñar | servidor y MacBook | qué respaldos había, quién los hacía, cuánto ocupaban | `reconocimiento-servidor.txt`, `reconocimiento-macbook.txt` |
| Suite completa sobre el árbol | equipo | **76/76 · 1225 ✓** (1 saltada) | `suite-arbol-12.44.862.txt` |
| Ensayo de respaldos en un contenedor local con la plantilla del repo | equipo | **12/12**: 23 juegos, 58 archivos, 58 huellas bien, 10 instantáneas predeploy (tope), restauración real | `ensayo-respaldos.txt` |
| Ensayo de la cadena completa en local, sin red (arrastre a una carpeta) | equipo | 23 juegos, 82 archivos, 58 huellas bien al verificar con `sha256sum -c` | `ensayo-cadena-local.txt` |
| Despliegue (ensayo en seco y real) | servidor | 0 líneas con error · versión servida 12.44.862 | `despliegue-dry-run-12.44.862.txt`, `despliegue-12.44.862.txt` |
| El usuario de sólo lectura no puede hacer nada más que leer esa carpeta (9 pruebas) | servidor | shell, orden, sftp, scp, escribir, leer fuera, subir por encima: todas rechazadas; la misma llave por la dirección pública: rechazada | `servidor-acceso-denegado.txt` |
| Primera verificación automática de la aplicación | servidor | OK en 330 ms (2 archivos restaurables) | `servidor-verificacion-12.44.862.txt` |
| Instalación del arrastre en el MacBook | MacBook | temporizador habilitado y activo | `macbook-instalacion.txt` |
| Primera y segunda pasada del arrastre | MacBook | 36 juegos, 11,2 MB, verificación del servidor en verde | `macbook-primera-pasada.txt`, `macbook-segunda-pasada.txt` |
| Validación en vivo de respaldos | producción + MacBook | **17/17** (12 del servidor y 5 del MacBook): restauración real de la base maestra y del evento real de 978 invitados; 77 huellas bien; instantáneas predeploy 21 → 10 | `produccion-respaldos-12.44.862.txt` |
| Ronda de regresión (la misma que la Fase 4) | producción | dirección real 9/9 · API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador F0 20/20, F1 28/28, F2 18/18, F3 27/27, F4 29/29 · cuestionario 14/14 | `produccion-regresion-12.44.862.txt` y un archivo por guion (`produccion-…-12.44.862.txt`) |
| Cierre: producción limpia y bases reales intactas | producción | evento y usuarios de prueba borrados; bases idénticas a la foto del cierre de la Fase 4 | `cierre-antes-de-borrar.json`, `cierre-estado-al-cerrar.json`, `cierre-bases-reales-al-cerrar.json` |

## Dos cosas que conviene saber al leer estas evidencias

- El **paso 1 del navegador de la Fase 1 falló una vez** en la ronda: leyó la versión del panel antes de que se
  pintara. Se repitió solo dos veces y dio 28/28; el paso se endureció después (v12.44.863). El detalle está en
  `produccion-regresion-12.44.862.txt` y las dos repeticiones en `produccion-browser-f1-rep1/rep2-…`.
- El **paso 3 de ese mismo guion destapó A39** (la fecha sin hora pintada un día antes): decía «13 de febrero de
  2027» para un evento del 14 y había pasado como bueno porque sólo comprobaba que hubiera una fecha. Se corrige
  en la v12.44.863.
