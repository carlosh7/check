# Evidencia de la Fase 1 — integridad de datos (v12.44.856)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con la
versión 12.44.856 del árbol, con comandos reales. Las capturas de pantalla se guardan en
`scripts/qa/shots/` (carpeta local, fuera del repositorio); aquí quedan los listados de resultados.

## Antes de publicar — en el equipo (instancia local con datos temporales)

| Qué | Comando | Resultado | Archivo |
|-----|---------|-----------|---------|
| Suite completa de pruebas, en serie | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` | **43/43 archivos · 698 pruebas ✓ · 0 fallos** (1 omitida). Eran 621 al cerrar la Fase 0. | — |
| Estilo | `npx eslint <todos los .js tocados>` | 0 errores (162 avisos, ninguno nuevo grave) | — |
| Sintaxis de cada archivo tocado | `node --check` (copias `.mjs` para módulos del navegador) | 23/23 correctos | — |
| Carga de todos los routers | bloque de compuerta de `scripts/qa/deploy.sh` | `GATE_OK routers=54` (53 + pre-inscripciones) | — |
| Navegador real, Fase 1 | `node scripts/qa/validate-browser-fase1.js http://127.0.0.1:3999 scripts/qa/.seed.json` | **25 bien, 0 mal** | `navegador-local-12.44.856.txt` |
| API, Fase 1 | `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js` | **33 PASS · 0 FAIL** | `api-local-12.44.856.txt` |
| Navegador real, regresión de la Fase 0 | `node scripts/qa/validate-browser.js http://127.0.0.1:3999 scripts/qa/.seed.json` | **20 PASS · 0 FAIL** | `navegador-fase0-local-12.44.856.txt` |

Lo que el navegador recorre, clic a clic (como haría el dueño):

1. Entra por el formulario; el panel muestra `V12.44.856`.
2. **Sistema → Equipo**: aparece la franja *"Solicitudes de acceso pendientes"* con el usuario nuevo y el
   botón **APROBAR ACCESO**. Un clic → **un solo** diálogo "¿Confirmar?" → aviso "✓ Listo — El usuario ya
   puede iniciar sesión" → la franja desaparece y el servidor lo tiene como `APPROVED`.
3. **Configuración**: la cabecera muestra el nombre y la fecha del evento (antes "Cargando…").
4. **Ajustes**: interruptor *"Revisión de registros"* → Guardar → aviso "Guardado" → el servidor responde
   `pre_registration_enabled=1` → al recargar Ajustes sigue encendido.
5. **Formulario público** con la revisión encendida: el visitante ve *"Recibimos tu registro. El organizador
   debe aprobarlo."* y la página no se recarga.
6. **Pre-Reg**: lista la solicitud pendiente, luego dos; el contador cuadra.
7. Aprobar (crea el invitado con QR) y rechazar; los filtros *Aprobadas* y *Rechazadas* muestran cada una.
8. El botón "Borrar DB" ya no existe en el panel.
9. Al terminar, el ajuste vuelve a su valor original y el usuario de prueba se elimina.

## Ensayo de despliegue y publicación

(se completa al publicar: ensayo sin servidor, respaldos, huellas y reinicio)

## Después de publicar — en producción

(se completa al validar en vivo)

## Lo que estas pruebas revelaron (y las automáticas no)

- **Deshacer no se veía.** Cambiaba la base de datos pero el servidor seguía entregando el valor anterior
  (caché). Solo apareció probando por la API con la instancia corriendo. → corregido y con prueba que
  falla sin el arreglo.
- **La lista fija del borrado se quedaba corta.** Producción tiene `consent_logs` con `event_id` y no
  estaba en la lista. → el borrado ahora descubre las tablas en la base real.
- **El botón "Aprobar acceso" no se veía en ninguna pantalla.** → franja añadida a Sistema → Equipo.
