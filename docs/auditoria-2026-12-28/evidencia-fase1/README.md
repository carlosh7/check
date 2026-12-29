# Evidencia de la Fase 1 — integridad de datos (v12.44.856)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales. Las capturas de pantalla se guardan en `scripts/qa/shots/` (carpeta local, fuera del
repositorio); aquí quedan los listados de resultados. Ningún listado contiene claves ni tokens.

## Antes de publicar — en el equipo (instancia local con datos temporales)

| Qué | Comando | Resultado | Archivo |
|-----|---------|-----------|---------|
| Suite completa de pruebas, en serie | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` | **43/43 archivos · 698 pruebas ✓ · 0 fallos** (1 omitida). Eran 621 al cerrar la Fase 0. | — |
| Estilo | `npx eslint <todos los .js tocados>` | 0 errores (162 avisos) | — |
| Sintaxis de cada archivo tocado | `node --check` (copias `.mjs` para módulos del navegador) | 23/23 correctos | — |
| Carga de todos los routers | bloque de compuerta de `scripts/qa/deploy.sh` | `GATE_OK routers=54` (53 + pre-inscripciones) | — |
| Navegador real, Fase 1 | `node scripts/qa/validate-browser-fase1.js http://127.0.0.1:3999 scripts/qa/.seed.json` | 25/25 en la primera pasada; **26/26** tras corregir el guion (ver "Aprender de los propios errores") | `navegador-local-12.44.856.txt` |
| API, Fase 1 | `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js` | **33 PASS · 0 FAIL** | `api-local-12.44.856.txt` |
| Navegador real, regresión de la Fase 0 | `node scripts/qa/validate-browser.js http://127.0.0.1:3999 scripts/qa/.seed.json` | **20 PASS · 0 FAIL** | `navegador-fase0-local-12.44.856.txt` |

Lo que el navegador recorre, clic a clic (como haría el dueño):

1. Entra por el formulario; el panel muestra `V12.44.856`.
2. **Sistema → Equipo**: aparece la franja *"Solicitudes de acceso pendientes"* con el usuario nuevo y el
   botón **APROBAR ACCESO**. Un clic → **un solo** diálogo "¿Confirmar?" → aviso "✓ Listo — El usuario ya
   puede iniciar sesión" → el usuario desaparece de la franja y el servidor lo tiene como `APPROVED`.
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

```
scripts/qa/deploy.sh 12.44.855 12.44.856 --dry-run
  ▸ 37 archivos a desplegar (docker-compose.yml no está en la lista)
  ▸ compuerta local: GATE_OK routers=54
  ✓ ensayo (v12.44.855 → v12.44.856): lista y compuerta locales correctas; no se tocó el servidor.

scripts/qa/deploy.sh 12.44.855 12.44.856
  ▸ 4) huella md5 (local vs servidor): archivos con huella distinta: 0
  ▸ 5) reinicio del contenedor: contenedor sano a los ~24 s · estado=running salud=healthy usuario=10001:10001
     errores de arranque en la bitácora: líneas con error: 0
  ✓ versión servida en chek.smarteventos.co: 12.44.856 (esperada 12.44.856)
  ✓ despliegue v12.44.856 completo. Respaldo: ~/check-backups/v12.44.856-20261228-230459 en el servidor.
```

Commit `5fb9fd4` · etiqueta `v12.44.856` · `git push origin main` y `git push origin v12.44.856`.

## Después de publicar — en producción (https://chek.smarteventos.co)

Con dos usuarios de prueba temporales (`qa-f1-admin-…@test.local`, `qa-f1-prod-…@test.local`) y eventos de
prueba, todo retirado al final.

| Qué | Comando | Resultado | Archivo |
|-----|---------|-----------|---------|
| API, regresión de la Fase 0 | `BASE=https://chek.smarteventos.co ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api.js` | **34 PASS · 0 FAIL** (ahora comprueba también que borrar el evento retira sus consentimientos) | `api-fase0-regresion-produccion-12.44.856.txt` |
| API, Fase 1 | `… node scripts/qa/validate-api-fase1.js` | **33 PASS · 0 FAIL** | `api-produccion-12.44.856.txt` |
| Navegador real, regresión de la Fase 0 | `node scripts/qa/validate-browser.js https://chek.smarteventos.co <seed>` | **20 PASS · 0 FAIL** | `navegador-fase0-produccion-12.44.856.txt` |
| Navegador real, Fase 1 | `node scripts/qa/validate-browser-fase1.js https://chek.smarteventos.co <seed>` | **26 bien · 0 mal** (2ª pasada; la 1ª fue 23/2 por un error del guion, véase abajo) | `navegador-produccion-12.44.856.txt` |
| Borrado con datos creados desde el navegador | `DELETE /api/events/<id>` + `qa-guest.js MODE=list-orphans` | 2 eventos borrados (200 → 404) · **0 tablas con filas, de 51 revisadas · consent_logs = 0** | — |

Estado final de producción (`qa-state.js`, solo lectura):

```
versión 12.44.856 · salud {"status":"ok"}
eventos:  Matrimonio de cami (base propia) · TEST-PROMOS-834          → los 2 de siempre
usuarios: ADMIN:APPROVED=1 · ADMIN:PENDING=1 · PRODUCTOR:APPROVED=1   → los 3 de siempre
usuarios de prueba: ninguno
```

Únicas 2 líneas de error en la bitácora del contenedor tras el despliegue: `GET /api/health/full → 503`
desde Cloudflare, dos veces, durante los primeros segundos del reinicio (el chequeo externo de salud
preguntando antes de que el servidor terminara de arrancar).

## Aprender de los propios errores (todo antes de dar la fase por buena)

1. **Deshacer no se veía.** Cambiaba la base de datos pero el servidor seguía entregando el valor anterior
   (caché). Solo apareció probando por la API con la instancia corriendo. → Corregido, con prueba que
   **falla sin el arreglo** (se ejecutó con el arreglo desactivado para comprobarlo).
2. **La lista fija del borrado se quedaba corta.** Producción tiene `consent_logs` con `event_id` y no
   estaba en la lista. → El borrado descubre las tablas en la base real.
3. **El botón "Aprobar acceso" no se veía en ninguna pantalla.** → Franja añadida a Sistema → Equipo.
4. **Error con efecto en producción, corregido y revertido:** en la primera pasada del guion de navegador,
   el clic en "Aprobar acceso" iba a *el primero* de la franja. En producción había **dos** pendientes —el
   usuario de prueba y la cuenta de pruebas que ya existía (`e2e-prod@test.local`, administradora
   pendiente)— y se aprobó esta última sin querer. Se detectó en el mismo instante (el guion informó que
   *su* usuario seguía pendiente), se comprobó el estado real y se **devolvió a "pendiente"** (su estado
   anterior), 1 fila cambiada. Esa cuenta no se usó para nada más. El guion ahora localiza el botón por el
   id del usuario de prueba y **comprueba que ningún otro usuario cambia de estado** durante la prueba
   (paso 2h: "5 usuarios comparados"). El dueño sigue decidiendo qué hacer con esa cuenta.
5. **Una prueba nueva dada verde sin reproducir el fallo:** en las pruebas automáticas la caché no está
   arrancada, así que la prueba de "deshacer + caché" pasaba siempre. → Se arranca la caché en esa prueba
   (sin Redis) y se verificó el rojo sin el arreglo.
6. **Dos pruebas antiguas daban por bueno un deshacer que no restauraba nada** (usaban un invitado
   inventado). → Actualizadas para comprobar el dato real.
