# Flujo de Trabajo — Check (despliegue único)

v12.44.863 (auditoría 2026-12-28, cierre): hay **UNA sola receta de despliegue**.
Las plantillas alternativas (`portainer-stack.yml`, `portainer-stack-v2.yml`,
`nginx-stack.yml`) se retiraron a `docs/legacy/deploys/` y NO se usan.

> Este documento es la versión legible del ciclo. La referencia exacta — comando por comando,
> con las reglas que dejó cada fase — es [`scripts/qa/README.md`](scripts/qa/README.md).

## Descripción del Entorno

- **Producción:** VPS (Contabo), código en `/opt/check`, desplegado con el
  `docker-compose.yml` de ese directorio y la app servida en
  `https://chek.smarteventos.co` a través del **nginx-proxy-manager** del mismo
  servidor.
- **Puerto:** el contenedor publica SOLO en `127.0.0.1:13000` del host (M12:
  nunca `3000:3000` a todas las interfaces). El proxy es quien lo publica a internet.
- **Plantilla única:** `docker-compose.yml` de la raíz del repositorio, fiel en forma
  a la de producción (mismo puerto en `127.0.0.1`, mismos volúmenes, mismo usuario
  `10001:10001`, healthcheck a `/api/health`, límites 1G / 1 CPU). Sin secretos dentro:
  la configuración vive en el `.env` (obligatorio; véase `.env.example`).
- **Diferencias permitidas por variables (no por recetas):** `HOST_PORT` (default
  13000 como producción), `NODE_ENV` (default `production`; en local poner
  `development` en el `.env` si se quiere), `ALLOWED_ORIGINS` / `APP_URL` (defaults de
  localhost; en producción los define el `.env` del servidor con el dominio real).
- **Herramientas de publicación:** `scripts/qa/deploy.sh`, `scripts/qa/rebuild-image.sh`,
  `scripts/qa/local-up.sh` y los guiones `validate-*` (todos documentados en
  `scripts/qa/README.md`).

## La receta única (arranque desde cero, local o servidor)

```bash
# 1. Crear el .env a partir del ejemplo y rellenar los secretos
cp .env.example .env

# 2. Dar la carpeta de datos al usuario del contenedor (una sola vez por host;
#    la app corre como 10001:10001 desde v12.44.847)
chown -R 10001:10001 data/

# 3. Construir imagen y arrancar (el .env es obligatorio; sin él no arranca)
docker compose up -d --build

# 4. Comprobar salud y versión
docker compose ps
curl http://localhost:13000/api/health
```

El primer administrador lo crea el **asistente de primer arranque** al abrir la app
(no hay credenciales precargadas desde v12.44.802), o de forma headless con
`ADMIN_EMAIL` + `ADMIN_PASSWORD` en el `.env`.

## Ciclo de Trabajo Completo (cada versión)

```
1. Compuerta        suite en serie + eslint de lo tocado
2. Versión          node scripts/bump-version.js (antes --dry-run)
3. Ensayo           scripts/qa/local-up.sh + guiones de navegador y API en local
4. Publicación      git commit + tag vX.Y.Z + push
5. Despliegue       scripts/qa/deploy.sh <origen> <destino> --dry-run  (ensayo)
                    scripts/qa/deploy.sh <origen> <destino>           (de verdad)
6. Validación       guiones de API y navegador contra producción + validate-respaldos.js
7. Limpieza         borrar eventos y usuarios de prueba; qa-state.js para la foto final
```

- **1. Compuerta** (nada se publica sin ella):
  ```bash
  NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand
  npx eslint <los .js tocados>
  ```
  La suite es autosuficiente: no necesita `.env` y no toca `data/` del desarrollador.
- **2. Versión:** `node scripts/bump-version.js` sube el último dígito y actualiza TODAS las
  referencias (`package.json`, `app-shell.html`, `index.html`, páginas, `?v=` de `public/js`,
  `src/docs/swagger.js`). Nunca se edita la versión a mano archivo por archivo. Desde la v12.44.864
  incluye las importaciones entre módulos (`import … from './x.js?v='`): `/js` se cachea un día en el
  navegador y en Cloudflare, y un módulo viejo en caché dejó el panel sin arrancar (A42). La prueba
  `tests/hardening-modulos-version-2026-12-30.test.js` lo exige.
- **3. Ensayo:** `scripts/qa/local-up.sh` levanta una copia con datos temporales en
  `127.0.0.1:3999` y escribe el seed en `scripts/qa/.seed.json` (fuera del repo); se corre
  `node scripts/qa/validate-browser.js http://127.0.0.1:3999` y los guiones de fase que
  apliquen; se para con `scripts/qa/local-up.sh stop`. Para ensayar la IMAGEN (cuando cambian
  dependencias o `Dockerfile`) hay una receta con contenedor y plantilla del repo —
  véase `scripts/qa/README.md`, fase 3.
- **4–5. Publicación y despliegue:** el tag siempre antes de desplegar (`deploy.sh` copia lo
  que cambió ENTRE DOS TAGS y su compuerta local carga los routers antes de tocar nada).
  Siempre `--dry-run` primero: lista los archivos y pasa la compuerta sin tocar el servidor.
  Para un segundo commit dentro de la misma versión: `scripts/qa/deploy.sh <versión> HEAD`.
- **6. Validación en vivo:** los guiones de API con tokens acuñados dentro del contenedor
  (`mint-token.js`) y los de navegador contra la URL de producción; `validate-respaldos.js`
  para la capa de respaldos. La versión esperada se lee de `package.json`.
- **7. Limpieza:** producción debe quedar como estaba (eventos y usuarios `qa-*@test.local`
  borrados; `qa-state.js` da la foto final).

### Si cambian dependencias o el Dockerfile

Copiar y reiniciar **no basta**: en producción las dependencias viven en un volumen con
nombre (`check_node_modules`) que tapa las de la imagen. Orden:

```bash
scripts/qa/deploy.sh <origen> <destino> --sin-reiniciar   # copia sin reiniciar
scripts/qa/rebuild-image.sh <destino> --dry-run           # ensayo
scripts/qa/rebuild-image.sh <destino>                     # de verdad
```

`rebuild-image.sh` comprueba que los candados del servidor son idénticos a los del equipo,
guarda la imagen en uso con etiqueta de respaldo ANTES de construir, reconstruye con la
plantilla del servidor (la app sigue corriendo durante la construcción), renueva el volumen
de dependencias y recrea el contenedor esperando salud y versión. Las órdenes de vuelta
atrás las escribe el propio guion al terminar. Detalle paso a paso: `scripts/qa/README.md`.

## Qué NUNCA se hace

- **Compilar en GitHub Actions.** Congelado por orden del dueño (2026-11-02): ni builds, ni
  tests que compilan, ni imágenes, ni releases; ningún agente reactiva los workflows. Toda
  compilación sale en las máquinas propias.
- **Sobrescribir el `docker-compose.yml` del servidor.** `deploy.sh` nunca lo copia; el de
  `/opt/check` se gestiona a mano (misma forma que el del repo).
- **Tocar la carpeta `data/` del desarrollador.** La suite y los ensayos usan carpetas
  temporales; los datos de ensayo con dueño `10001` se borran con un contenedor como root,
  no a mano.
- **`git stash`, `git checkout`, `git reset`** cuando hay varios agentes en el mismo árbol:
  guardan o cambian el trabajo de los demás. Para comparar «sin mi cambio», copia el archivo
  a `/tmp`, prueba y restaura comparando la huella.
- **`pkill -f` o «el primero de la lista»** para detener procesos de prueba: por su pid
  exacto (`kill <pid>`); se mató por error un proceso de otro agente.
- **Editar archivos versionados entre el tag y el despliegue:** `deploy.sh` copia lo que hay
  en el árbol de trabajo aunque la lista salga de los tags (los guiones de `scripts/qa/`
  sí quedan fuera de la copia).

## Reglas de versionado

- La versión se **lee siempre** de `package.json`; nunca se asume.
- Solo se incrementa el **último dígito** (Z): `12.44.862 → 12.44.863`. Jamás el medio (Y).
- Cada versión lleva su **tag git** `vX.Y.Z`, creado en el commit de la versión y empujado:
  ```bash
  git tag vX.Y.Z HEAD
  git push origin vX.Y.Z
  ```
- **Nunca se salta el secuencial de tags** (verificar antes con
  `git tag --sort=-version:refname | head -5`). Los guiones de despliegue y validación
  comparan dos etiquetas: un hueco rompe la copia de archivos cambiados.
- Si la compuerta falla, no se publica «a medias»: se arregla y se reintenta la compuerta.

## Los topes por dirección (importante para los guiones)

Los topes de peticiones cuentan **por dirección del visitante** y también alcanzan a quien
valida a mano:

- **Entrar** (`POST /api/login`) lleva dos topes por dirección a la vez: **10 accesos por minuto**
  y **50 cada 15 minutos** (`src/middleware/rate-limiter.js`). **Registrarse** es más estricto:
  5 por minuto y 10 por hora. Desde la v12.44.860 la dirección es la del **visitante real**
  (antes era la de un nodo de Cloudflare, repartida entre unos cinco), así que los topes
  cuentan de verdad: deja **65 segundos** entre guiones que inician sesión y cabe UNA pasada
  de cada guion cada 15 minutos. Los tokens acuñados dentro del contenedor
  (`scripts/qa/mint-token.js`) no gastan el tope de acceso. En local, reinicia la instancia
  (`local-up.sh stop` + arranque) para vaciar los contadores.
- Dos guiones seguidos comparten el cubo: deja **pasar un minuto** entre guiones, o el
  segundo recibirá un 429 que no es de la aplicación.
- Los contadores viven en el proceso: `docker restart` del contenedor de ensayo los vacía.
- Defaults (configurables en el `.env`): `RATE_LIMIT_GENERAL_MAX` (60 000 por cuarto de
  hora), `RATE_LIMIT_PUBLIC_MAX` (2 500), `OTP_RATE_MAX` (200) — dimensionados tras A34 para
  la multitud de un evento.

## Checklist para el Agente

### Antes de editar
- [ ] Leer archivos relevantes del proyecto (`docs/ROADMAP.md` primero)
- [ ] Entender el objetivo del cambio
- [ ] Explicar plan al usuario y esperar confirmación

### Durante la edición
- [ ] Seguir convenciones del código existente
- [ ] No forzar cambios sin preguntar
- [ ] Informar progreso al usuario

### Al finalizar cambios de código
- [ ] **Compuerta** en verde (suite en serie + eslint de lo tocado)
- [ ] **`node scripts/bump-version.js`** (solo el último dígito; cubre todas las referencias)
- [ ] **Commit** con mensaje descriptivo:
      ```bash
      git add .
      git commit -m "tipo: descripcion del cambio (vX.Y.Z)"
      ```
- [ ] **Push** a origin main:
      ```bash
      git push origin main
      ```
- [ ] **Tag** y push del tag:
      ```bash
      git tag vX.Y.Z HEAD
      git push origin vX.Y.Z
      ```
- [ ] **Desplegar** con `scripts/qa/deploy.sh <origen> <destino>` (antes `--dry-run`) y
      **validar en vivo** con los guiones de `scripts/qa/`
- [ ] **Especificar** versión actual, cambios realizados, URL para pruebas
- [ ] **(Opcional)** si el cambio toca funcionalidad de IA, revisar `docs/SECURITY_IA.md`

## Plantillas retiradas

`portainer-stack.yml`, `portainer-stack-v2.yml` y `nginx-stack.yml` viven en
`docs/legacy/deploys/` con su explicación (por qué se retiraron y cuál se usa).
No despliegues con ellas: sus puertos (`3000:3000` a todas las interfaces), volúmenes
(`/home/data_check`) y mecanismo (git clone con token en runtime) ya no corresponden
a producción.

## Diagrama de Arquitectura

```
                       internet
                          │
                 ┌────────▼─────────┐
                 │ nginx-proxy-man. │  (mismo servidor, ya montado)
                 │  80/443          │
                 └────────┬─────────┘
                          │ red interna del servidor
              host: 127.0.0.1:13000   ← SOLO localhost (M12)
                          │
              ┌───────────▼────────────┐
              │  contenedor check-app  │
              │  usuario 10001:10001   │
              │  Node 22, :3000        │
              │  salud /api/health     │
              │  límites 1G / 1 CPU    │
              └───────┬────────┬───────┘
                      │        │
        ┌─────────────▼──┐  ┌──▼──────────────────┐
        │ ./data         │  │ volumen node_modules│
        │ (bases, subidas│  │ (dependencias; se   │
        │  y respaldos)  │  │  renueva solo con   │
        │                │  │  rebuild-image.sh)  │
        └────────────────┘  └─────────────────────┘
```

## Notas Importantes

- **Proxy:** no forma parte de la plantilla. El nginx-proxy-manager del servidor es
  quien publica la app; cada entorno local administra el suyo. Tras cambiar de proxy o
  red de distribución, correr `scripts/qa/validate-proxy.js` (la dirección real del
  visitante depende de `src/middleware/trust-proxy.js`).
- **Persistencia:** las bases de datos viven en `./data` del directorio de despliegue
  (`/opt/check/data` en producción), montado como `/usr/src/app/persistence`. Los
  respaldos de la app viven dentro de esa carpeta (`system/backups`).
- **Credenciales:** no existen credenciales precargadas (retiradas en v12.44.802); el
  asistente de primer arranque crea el administrador. Nada de secretos en el repo: el
  `.env` está fuera del control de versiones.
- **Webhook de despliegue (`/api/deploy/webhook`):** sin `DEPLOY_WEBHOOK_SECRET` definida
  está DESACTIVADO (responde 503). El despliegue oficial es `scripts/qa/deploy.sh`.
