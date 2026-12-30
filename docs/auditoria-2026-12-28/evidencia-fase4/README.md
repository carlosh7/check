# Evidencia de la Fase 4 — esquema, bitácora, frontal y residuos (v12.44.859 → v12.44.861)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales el 2026-12-29 y el 2026-12-30. Las capturas de pantalla quedan en `scripts/qa/shots/` (carpeta
local, fuera del repositorio); aquí están los listados de resultados. Ninguno contiene claves ni tokens; la
dirección pública del equipo de validación se sustituyó por `<dirección-real-redactada>`.

## Cómo se trabajó

La fase salió en **tres versiones**, cada una por lo que apareció al validar la anterior **en vivo**:

1. **v12.44.859** (commit `a75bc2a`, etiqueta `v12.44.859`): lo previsto en el plan de la Fase 4 — esquema,
   bitácora, exports del navegador, frontal (un clic = una ejecución, nombres pintados como texto), funciones del
   panel sin pantalla, fuentes de Google retiradas, kiosco y networking con sus códigos, registro con la marca del
   evento, residuos de SQLite y suite autosuficiente. Seis agentes por dominio (paquetes con archivos dueños) y el
   agente principal integrando. El estado por olas quedó en `docs/auditoria-2026-12-28/fase4/`.
2. **v12.44.860** (commit `8b7d342`, etiqueta `v12.44.860`): **A34** (la dirección del cliente era la de un nodo de
   Cloudflare; topes por dirección re-dimensionados; el jugador del cuestionario deja de sondear cada 1,2 s) y
   **A35** (los avisos en tiempo real del cuestionario nunca salieron).
3. **v12.44.861** (commit `157177e`, etiqueta `v12.44.861`): **A36** (guardar los datos de un evento le borraba
   la fecha si ésta no tenía hora).

La herramienta de agentes de esta sesión no permite fijar el modelo.

## 1.ª versión (v12.44.859)

| Qué | Dónde | Resultado | Archivo |
|-----|-------|-----------|---------|
| Suite completa sobre el árbol | equipo | 72/72 · 1136 ✓ | `suite-arbol-12.44.859.txt` |
| Suite sobre una copia limpia (sin `.env`, sin `.git`) | equipo | 72/72 · 1135 ✓ · 2 saltadas (la que necesita `.git` y la visual, que necesita un servidor vivo) | `suite-copia-limpia-12.44.859.txt` |
| Estilo de los archivos tocados | equipo | 0 errores (avisos: bucles con `await` en pruebas) | `lint-12.44.859.txt` |
| Despliegue (5 pasos) | → producción | completo; contenedor sano; versión servida 12.44.859 | `despliegue-12.44.859.txt` |
| Ronda final del ensayo (API F0–F4, navegador F0–F4) | contenedor local | API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador F0 20/20, F1 26/26, F2 18/18, F3 27/27, F4 29/29 (algunos guiones se repitieron sueltos tras corregir el conductor; ver `scripts/qa/README.md`) | `ensayo-resumen-12.44.859.txt` |
| Validación en producción | https://chek.smarteventos.co | API F0 34/34, F1 33/33, F2 38/38, **F4 34/35** · navegador F0 20/20, F1 26/26, F2 18/18, F3 27/27, F4 29/29 | `produccion-resumen-12.44.859.txt`, `produccion-*-12.44.859.txt` |

El paso que falló en producción fue el 26 del API de la Fase 4: el 11.ᵉʳ y el 12.ᵉʳ acceso fallido desde una misma
dirección debían recibir 429 y pasaron. **Ese «mal» era de verdad** y abrió A34 (más abajo).

## 2.ª versión (v12.44.860) — A34 y A35

| Qué | Dónde | Resultado | Archivo |
|-----|-------|-----------|---------|
| Código viejo de confianza en proxys, con los casos de la prueba | equipo | 3 de 5 casos de producción devuelven el **nodo de Cloudflare** | `rojo-codigo-viejo-direccion.js.txt` |
| Suite completa | equipo | 73/73 · 1160 ✓ (24 pruebas nuevas) | `suite-12.44.860.txt` |
| Auditoría con la dirección correcta (6 casos de cadena simulados) y tope de acceso con nodos rotando | contenedor local | 6/6 direcciones correctas · 10 admitidos y 429 en el 11.ᵉʳ y 12.ᵉʳ | `ensayo-auditoria-proxy.txt` |
| A35: el aviso por el canal de tiempo real, antes y después de corregir la ruta | contenedor local | antes: el aviso NO llega, la pregunta tarda 10,4 s · después: llega 0,1 s después de pulsar y la pregunta en 0,0 s | `ensayo-quiz-diag.txt`, `ensayo-quiz-diag2.txt` |
| Partida completa con 3 jugadores (uno sin canal) | contenedor local | pregunta en 67–81 ms con canal (1,4 s sin canal) · 11 consultas por jugador con canal frente a 36 sin · sin 429 | `ensayo-quiz-sondeo.txt` |
| Ronda de regresión del ensayo | contenedor local | API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador F0 20/20, F1 26/26, F2 18/18, F3 27/27, F4 29/29 · cuestionario 14/14 | `ensayo-resumen-12.44.860.txt`, `ensayo-repeticion-12.44.860.txt` |
| Despliegue | → producción | completo · lista de Cloudflare renovada desde el servidor (15 IPv4, 7 IPv6) · 0 errores | `despliegue-12.44.860.txt` |
| Dirección real con cabecera fingida, a mano | producción | 3 filas de auditoría con la dirección real; ninguna fingida, ninguna de Cloudflare | `produccion-direccion-real-a-mano-12.44.860.txt` |
| Ronda en producción | https://chek.smarteventos.co | **paso 26 ✓ (`401×10, 429, 429`)** · API F0 34/34, F1 33/33, F2 38/38, F4 34/35 · navegador F0 20/20, F2 18/18, F3 27/27, F4 29/29, cuestionario 14/14 · **F1 25/26** | `produccion-resumen-12.44.860.txt`, `produccion-*-12.44.860.txt` |

Los dos «mal» de esta ronda:

- API F4, paso 21: **falso positivo del guion**. El desglose por eventos del CSV de métricas lista los eventos que
  tienen asistentes; el evento de la semilla («QA F4 produccion (borrar)») conservaba asistentes de la validación
  anterior y su nombre casaba con el patrón de «nombre de asistente». La comprobación se afinó para mirar sólo
  donde aparecerían datos de asistentes.
- Navegador F1, paso 3: **de verdad** → A36.

## 3.ª versión (v12.44.861) — A36

| Qué | Dónde | Resultado | Archivo |
|-----|-------|-----------|---------|
| Reproducción en navegador real, antes del arreglo | contenedor local | el formulario muestra la fecha **vacía**; al guardar se envía `date: ""` (HTTP 200) y **el evento pierde su fecha** | `ensayo-a36-antes-del-arreglo.txt` |
| La misma reproducción, después del arreglo | contenedor local | el formulario muestra «2027-05-01T00:00»; guardar la conserva | `ensayo-a36-despues.txt` |
| Suite completa | equipo | **74/74 · 1172 ✓** (10 pruebas nuevas) | `suite-12.44.861.txt` |
| Ronda del ensayo, con el evento de prueba en fecha **sin hora** | contenedor local | API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador **F1 28/28** (con los pasos nuevos 3b y 3c), F0 20/20, F2 18/18, F3 27/27, F4 29/29 · cuestionario 14/14 | `ensayo-resumen-12.44.861.txt` |
| Despliegue | → producción | completo · 28 archivos · 0 errores | `despliegue-12.44.861.txt` |
| Ronda en producción | https://chek.smarteventos.co | **dirección real 8/8** · API **F4 35/35**, F0 34/34, F1 33/33, F2 38/38 · navegador **F1 28/28** (3b: «2027-02-14T00:00»; 3c: guardar conserva la fecha), F0 20/20, F2 18/18, F3 27/27, F4 29/29 · cuestionario 14/14 | `produccion-resumen-12.44.861.txt`, `produccion-*-12.44.861.txt` |

Notas honestas de esta ronda:

- El navegador F3 del ensayo dio 26/27 dos veces (una vez el paso 18, otra el 23: los dos de **cámara fingida**) y
  27/27 a la tercera. Es la intermitencia ya anotada en la Fase 4; no cambia con esta versión (la página del kiosco
  no se toca).
- El navegador F1 del ensayo dio 25/28 la primera vez por **datos que dejé yo** al depurar A36 (8 pre-registros
  pendientes en el evento de ensayo); limpiados, 28/28.
- El contador de los resúmenes (`N bien`) suma también la línea final «✅ … N/N» de algunos guiones; la cifra que
  vale es la del propio guion.

## Cierre

| Qué | Resultado | Archivo |
|-----|-----------|---------|
| Estado de producción antes de la limpieza | 3 eventos (2 reales + el de prueba) · 2 usuarios de prueba | `cierre-estado-antes.json` |
| Borrado del evento y de los usuarios de prueba | DELETE 200 · luego 404 · el archivo de su base desaparece · 2 usuarios borrados | `cierre-borrado-*.txt` |
| Estado de producción después | 2 eventos reales · ningún usuario de prueba · queda `e2e-prod@test.local` pendiente (de antes; decisión del dueño) | `cierre-estado-despues.json` |
| Bases reales: antes de la Fase 4 y al cerrar | **idénticas**: maestra (versión 339, 116 tablas) · «Matrimonio de cami» (versión 338, 978 invitados, integridad ok, 34 columnas de `guests`) · «TEST-PROMOS-834» | `cierre-bases-reales-antes-fase4.json`, `cierre-bases-reales-al-cerrar.json` |
