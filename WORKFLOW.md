# Flujo de Trabajo — Check (despliegue único)

v12.44.858 (auditoría 2026-12-28, B6/M12): hay **UNA sola receta de despliegue**.
Las plantillas alternativas (`portainer-stack.yml`, `portainer-stack-v2.yml`,
`nginx-stack.yml`) se retiraron a `docs/legacy/deploys/` y NO se usan.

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
- **Herramienta de publicación:** `scripts/qa/deploy.sh` (véase `scripts/qa/README.md`).

## La receta única (arranque desde cero, local o servidor)

```bash
# 1. Crear el .env a partir del ejemplo y rellenar los secretos
cp .env.example .env

# 2. Construir imagen y arrancar (el .env es obligatorio; sin él no arranca)
docker compose up -d --build

# 3. Comprobar salud y versión
docker compose ps
curl http://localhost:13000/api/health
```

Requisito previo, una sola vez por host (la app corre como el usuario
`10001:10001` desde v12.44.847): `chown -R 10001:10001 data/`.

## Ciclo de Trabajo Completo

```
[AGENTE] Edita código → Commit + Push + Tag → [USUARIO] scripts/qa/deploy.sh → [USUARIO] Valida en chek.smarteventos.co
```

El despliegue del día a día lo hace `scripts/qa/deploy.sh <versión-origen>
<versión-destino>` (antes `--dry-run` para ensayar): respalda código y bases en el
servidor, copia SOLO los archivos que cambiaron entre los dos tags (nunca
`docker-compose.yml` ni documentación), compara huellas md5, reinicia el contenedor y
espera a que esté sano y sirva la versión nueva.

> Nota: la plantilla `docker-compose.yml` quedó excluida de esa copia por decisión del
> dueño: el `docker-compose.yml` de `/opt/check` se gestiona a mano en el servidor.
> Con B6 ambos son ahora iguales en forma, pero la copia automática sigue desactivada.

## Checklist para el Agente

### Antes de editar
- [ ] Leer archivos relevantes del proyecto
- [ ] Entender el objetivo del cambio
- [ ] Explicar plan al usuario y esperar confirmación

### Durante la edición
- [ ] Seguir convenciones del código existente
- [ ] No forzar cambios sin preguntar
- [ ] Informar progreso al usuario

### Al finalizar cambios de código
- [ ] **Version bump** en `package.json` (incrementar solo Z: X.Y.Z → X.Y.Z+1)
- [ ] **Actualizar** `app-shell.html` → texto de versión visible
- [ ] **Actualizar** `index.html` → `?v=X.Y.Z` en CSS + versión visible
- [ ] **Commit** con mensaje descriptivo:
      ```bash
      git add .
      git commit -m "descripción del cambio (vX.Y.Z)"
      ```
- [ ] **Push** a origin main:
      ```bash
      git push origin main
      ```
- [ ] **Tag** (si hubo version bump):
      ```bash
      git tag vX.Y.Z HEAD
      git push origin vX.Y.Z
      ```
- [ ] **Informar al usuario** que los cambios están listos para desplegar con
      `scripts/qa/deploy.sh`
- [ ] **Especificar** versión actual, cambios realizados, URL para pruebas
- [ ] **(Opcional) Validar postura de seguridad IA** si el cambio involucra funcionalidad de IA: revisar `docs/SECURITY_IA.md` para verificar que no se introducen nuevas brechas

## Reconstrucción de la imagen (cuando cambian dependencias o Dockerfile)

Se hace con **`scripts/qa/rebuild-image.sh`** desde el equipo (trabaja por `ssh contabo`, como `deploy.sh`).
Ejecutada por primera vez el 29-dic-2026 (v12.44.858, auditoría 2026-12-28, M5).

Por qué hace falta: en producción las dependencias de Node viven en un **volumen con nombre
(`check_node_modules`)** montado sobre `/usr/src/app/node_modules`. Ese volumen tapa las dependencias
de la imagen: reconstruir la imagen, o copiar archivos y reiniciar, **no cambia** lo que corre. Para
que una reconstrucción surta efecto hay que renovar el volumen.

```bash
# 1) Copiar los archivos SIN reiniciar (respalda código y bases, copia lo cambiado —incluido
#    package-lock.json— y compara huellas; el contenedor sigue con lo de antes)
scripts/qa/deploy.sh <versión-anterior> <versión-nueva> --sin-reiniciar

# 2) Ensayar sin tocar nada: comprueba que en el servidor está el candado de versiones de esta
#    versión y muestra lo que haría (imagen, volumen real, órdenes)
scripts/qa/rebuild-image.sh <versión-nueva> --dry-run

# 3) De verdad
scripts/qa/rebuild-image.sh <versión-nueva>
```

Qué hace el guion, en orden:

1. Comprueba que `package.json`, `package-lock.json` y `Dockerfile` del servidor son idénticos a los del
   equipo (si no, no empieza: el `npm ci` de la imagen se ceñirá a ese candado).
2. Guarda la imagen actual con una etiqueta de respaldo (`check-check-app:backup-<fecha>`).
3. `docker compose build` en `/opt/check`, con la plantilla **del servidor** (no se toca nunca). La app
   sigue corriendo durante la construcción: aquí no hay caída.
4. Para y quita el contenedor, borra **solo** el volumen de dependencias y lo levanta de nuevo; el volumen
   nuevo se llena con las dependencias de la imagen nueva. `./data` (las bases) no se toca. La parada
   dura segundos.
5. Espera a que el contenedor esté sano y sirva la versión, y comprueba desde dentro: versión de Node,
   nº de paquetes, que no haya herramientas de desarrollo, y errores de arranque en la bitácora.

**Volver atrás** (el guion escribe las órdenes con los nombres reales al terminar):

```bash
sudo -n docker tag check-check-app:backup-<fecha> check-check-app:latest
# restaurar el código del respaldo más reciente: ~/check-backups/<versión>-<fecha>/ → /opt/check
cd /opt/check && sudo -n docker stop check-app && sudo -n docker rm check-app \
  && sudo -n docker volume rm check_node_modules && sudo -n docker compose up -d
```

Advertencias:

- El `Dockerfile` instala **solo dependencias de producción** (`npm ci --omit=dev`) y la construcción
  falla si `package-lock.json` no cuadra con `package.json`: nunca un `npm install` de repuesto.
- La imagen anterior queda guardada con su etiqueta de respaldo; cuando la nueva lleve unos días bien,
  se puede borrar con `docker rmi check-check-app:backup-<fecha>`.
- Si una actualización de dependencias trae cambios que exijan migrar datos, revisar antes sus notas:
  `./data` no se toca, pero el código nuevo corre sobre los datos existentes.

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
        │ (bases, subidas)│ │ (dependencias; se   │
        │                │  │  refresca solo con  │
        │                │  │  la receta anterior)│
        └────────────────┘  └─────────────────────┘
```

## Notas Importantes

- **Proxy:** no forma parte de la plantilla. El nginx-proxy-manager del servidor es
  quien publica la app; cada entorno local administra el suyo.
- **Persistencia:** las bases de datos viven en `./data` del directorio de despliegue
  (`/opt/check/data` en producción), montado como `/usr/src/app/persistence`.
- **Credenciales:** no existen credenciales precargadas (retiradas en v12.44.802); el
  asistente de primer arranque crea el administrador. Nada de secretos en el repo: el
  `.env` está fuera del control de versiones.
