# Herramientas de publicación y validación (`scripts/qa`)

Ciclo de cada versión de Check. Todo se ejecuta en el equipo local; GitHub solo guarda código.

| Paso | Comando | Qué hace |
|------|---------|----------|
| 1. Compuerta | `npx jest --runInBand …` + `npx eslint src tests server.js` | Suite completa y lint antes de nada |
| 2. Versión | `node scripts/bump-version.js` | Sube el último dígito en todas las referencias |
| 3. Prueba con navegador (local) | `scripts/qa/local-up.sh` → `node scripts/qa/validate-browser.js http://127.0.0.1:3999` → `scripts/qa/local-up.sh stop` | Levanta una copia con datos temporales y recorre la interfaz con Chrome real |
| 4. Publicación | `git commit`, `git tag vX.Y.Z`, `git push origin main vX.Y.Z` | — |
| 5. Despliegue | `scripts/qa/deploy.sh <versión-anterior> <versión-nueva>` (antes: `… --dry-run` para ensayar sin tocar el servidor) | Compuerta de sintaxis y carga de routers → respaldo del código y de las bases → copia solo lo cambiado (nunca `docker-compose.yml`) → compara huellas → reinicia y espera "sano" |
| 6. Validación en vivo | `scripts/qa/validate-api.js` y `scripts/qa/validate-browser.js https://chek.smarteventos.co <seed>` | Contra producción, con datos de prueba |
| 7. Limpieza | borrar el evento y los usuarios `qa-*@test.local` | Producción debe quedar como estaba |
| — Comprobación de la compuerta | `scripts/qa/test-deploy-gate.sh` | Demuestra que el despliegue aborta con archivos rotos |

Ayudas que se ejecutan **dentro del contenedor** (`ssh contabo "sudo -n docker exec -i -e VAR=… check-app node -" < archivo`):
`predeploy-snapshot.js`, `mint-token.js` (`MINT_USER`), `qa-user.js` (`MODE=create|delete QA_USER=qa-…@test.local QA_ROLE=`),
`qa-pass.js`, `qa-guest.js`.

Requisitos: `playwright` (ya en devDependencies) y Google Chrome en el equipo. Ningún script guarda secretos.
