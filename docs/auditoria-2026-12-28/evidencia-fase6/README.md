# Evidencia de la Fase 6 — documentación, cierre y la fecha de los eventos (v12.44.863 → v12.44.864)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales el 2026-12-30. Ningún archivo contiene claves ni tokens; las direcciones internas del laboratorio
se sustituyeron por `<ip-tailscale>` y la dirección pública del equipo de validación por `<ip-publica>`.

## Cómo se trabajó

Salió en **dos versiones el mismo día**. La **v12.44.863** (commit `9b04b56`) traía la documentación puesta al día
y el arreglo de las fechas de los eventos (**A39–A41**) — y **rompió el panel en producción durante 18 minutos**
(**A42**). La **v12.44.864** (commit `1ce291f`) es el arreglo urgente. La herramienta de agentes de esta sesión no
permite fijar el modelo.

## Evidencias

| Qué | Dónde | Resultado | Archivo |
|-----|-------|-----------|---------|
| Suite completa sobre el árbol (863) | equipo | 77/77 · 1256 ✓ (1 saltada) | `suite-arbol-12.44.863.txt` |
| Despliegue de la 863 (ensayo en seco y real) | servidor | versión servida 12.44.863 a las 21:06 UTC | `despliegue-dry-run-12.44.863.txt`, `despliegue-12.44.863.txt` |
| **A40 en producción: el calendario del evento real, antes y después** | producción | `.ics` de «Matrimonio de cami» (guardado `2026-09-11T18:00`): antes `DTSTART:20260911T180000Z` (la 1 p.m. de Colombia), después `…T230000Z` (las 6 p.m.) | `calendario-antes-despues.txt` |
| **La incidencia (A42)** | producción | navegadores de la ronda en 0: «does not provide an export named 'fechaDeEvento'», «App is not defined»; con la 864, 9/9 | `incidencia-12.44.863.txt` |
| Suite completa sobre el árbol (864) | equipo | **78/78 · 1261 ✓** (1 saltada) | `suite-arbol-12.44.864.txt` |
| Despliegue de la 864 | servidor | versión servida 12.44.864 a las 21:24 UTC, 0 errores de arranque | `despliegue-12.44.864.txt` |
| Ronda de regresión (la de siempre + calendario, respaldos y fecha en navegador) | producción | todo en verde; navegador F4 29/29 (28/29 en la primera pasada por la cámara simulada; 29/29 al repetir) | `produccion-regresion-12.44.864.txt` y un archivo por guion (`produccion-…-12.44.864.txt`) |
| Cierre: producción limpia y bases reales intactas | producción | evento y usuarios de prueba borrados; bases idénticas a la foto de antes | al final de `produccion-regresion-12.44.864.txt` |

## Dos cosas que conviene saber al leer estas evidencias

- **La incidencia la destapó esta misma validación**, tres minutos después del desplegar la 863: por eso las
  evidencias de esa versión mezclan lo que salió bien (versión servida, calendario del evento real) con lo que
  salió mal (el panel). No se maquilla: está tal como lo registraron los guiones.
- **El paso 16 del navegador F4** usa una cámara simulada; falla de forma intermitente desde la Fase 4. La lectura
  con una cámara física no está verificada.
