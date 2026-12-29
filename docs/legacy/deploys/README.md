# Plantillas de despliegue RETIRADAS (referencia histórica)

v12.44.858 (auditoría 2026-12-28, B6/M12)

**Estas plantillas NO se usan.** No despliegues nada con ellas: se conservan aquí
como referencia histórica, tal como estaban cuando se retiraron.

## Cuál se usa ahora

Una sola receta, en un solo sitio:

- **Plantilla única:** `docker-compose.yml` en la raíz del repositorio, fiel en forma
  al `docker-compose.yml` real de producción del servidor (`/opt/check/docker-compose.yml`):
  puerto publicado solo en `127.0.0.1`, mismos volúmenes, mismo usuario
  (`10001:10001`), healthcheck a `/api/health` y límites 1G / 1 CPU. La configuración
  sensible vive en el `.env` del servidor (véase `.env.example`), nunca dentro del YAML.
- **Despliegue del día a día:** `scripts/qa/deploy.sh` (copia solo los archivos que
  cambiaron, respalda, compara huellas y reinicia el contenedor).
- **Documento único de la receta:** `WORKFLOW.md`.

## Qué eran y por qué se retiraron (hallazgos B6 y M12 de docs/AUDITORIA-2026-12-28.md)

| Archivo | Qué era | Motivo del retiro |
|---------|---------|-------------------|
| `portainer-stack.yml` | Stack de Portainer que levantaba la app sobre imagen `node:20-slim`, sin construir imagen propia: clonaba el repo con un token de GitHub pegado como placeholder (`TOKEN_AQUI`) y hacía `npm install` en cada arranque. También arrancaba `check-3d-planner` (proyecto aparte). | Receta distinta a producción (B6); puerto publicado `3000:3000` a todas las interfaces (M12); placeholder de token en el YAML; ruta de datos `/home/data_check` que ya no es la de producción. |
| `portainer-stack-v2.yml` | Versión 2 del anterior (v12.44.804): token por variable de entorno `GITHUB_PAT`, Node 22, sin `chmod 777`. Sustituyó a la v1 en su momento. | Mismos motivos: receta Portainer con git-clone en runtime, `3000:3000` público (M12) y volúmenes distintos a producción (B6). |
| `nginx-stack.yml` | Solo el contenedor `nginx-proxy-manager` (proxy del servidor), sin la app. | No es despliegue de la app; quedaba como receta suelta que contribuyó a la confusión de recetas (B6). El proxy de producción ya está montado en el servidor. |

Riesgo que motivó el retiro: cualquiera de estas plantillas aplicada sobre una
instalación expone el puerto de la app a internet (`3000:3000` sin `127.0.0.1`)
y con volúmenes/usuario distintos a los de producción, rompiendo la uniformidad
del despliegue (orden de uniformidad del dueño, 16-nov-2026).
