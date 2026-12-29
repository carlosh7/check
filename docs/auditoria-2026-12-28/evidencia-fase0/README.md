# Evidencia de la Fase 0 (auditoría integral del 2026-12-28)

Actas de la validación de la v12.44.855, tal como salieron de las herramientas de `scripts/qa/`.

| Archivo | Qué es |
|---|---|
| `api-produccion-12.44.855.txt` | `scripts/qa/validate-api.js` contra https://chek.smarteventos.co — 34 PASS · 0 FAIL |
| `navegador-produccion-12.44.855.txt` | `scripts/qa/validate-browser.js` contra producción, con Chrome real — 20 PASS · 0 FAIL (y la lista de avisos de consola que se dejaron fuera, con el motivo) |
| `navegador-local-12.44.855.txt` | la misma batería contra una copia local con datos temporales — 20 PASS · 0 FAIL |

Las capturas de pantalla tomadas durante la validación (tarjeta de Kiosco en Ajustes, quiz abierto sin
clave, formulario de registro **antes** del arreglo pidiendo una edad invisible) no se versionan: el
repositorio ignora `*.png`. Se describen en `docs/STATUS_HISTORY.md` (entrada del 2026-12-28).

Los identificadores de eventos, usuarios y claves que aparecen en las actas pertenecen a datos de
prueba ya borrados; ninguna acta contiene una credencial.
