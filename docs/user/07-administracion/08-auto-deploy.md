# Despliegue — la receta única

v12.44.858 (auditoría 2026-12-28, B6/M12)

## ¿Cuál es la receta?

Una sola plantilla de despliegue y una sola herramienta de publicación:

1. **Plantilla única:** el `docker-compose.yml` de la raíz del repositorio. Es fiel en
   forma al que hay en producción (`/opt/check/docker-compose.yml` del servidor): el
   puerto solo se publica en `127.0.0.1` (nunca `3000:3000` abierta a internet), mismos
   volúmenes (`./data`, el código y el volumen `node_modules`), mismo usuario
   (`10001:10001`), healthcheck a `/api/health` y límites 1G / 1 CPU. Los secretos van
   en el `.env` (obligatorio, se copia de `.env.example`) — nunca dentro del YAML.
2. **Publicación del día a día:** `scripts/qa/deploy.sh <versión-origen>
   <versión-destino>` — respalda código y bases en el servidor, copia solo los archivos
   que cambiaron, compara huellas y reinicia el contenedor esperando a que esté sano.
   Detalle completo en `WORKFLOW.md` (documento único de la receta) y en
   `scripts/qa/README.md`.

Las antiguas plantillas de Portainer (`portainer-stack.yml`,
`portainer-stack-v2.yml`) y `nginx-stack.yml` **están retiradas**: se guardan como
referencia histórica en `docs/legacy/deploys/` y no deben usarse — publicaban el
puerto a todas las interfaces y usaban volúmenes y mecanismo (git clone con token en
runtime) distintos a producción.

## Reconstrucción de la imagen (cuando cambian el Dockerfile o las dependencias)

No basta con copiar archivos y reiniciar: en producción las dependencias viven en un volumen
(`node_modules`) que tapa las de la imagen. Hay un guion para eso, `scripts/qa/rebuild-image.sh`:
guarda la imagen actual, construye la nueva con la plantilla del servidor (la app sigue corriendo),
renueva el volumen y vuelve a levantar el contenedor (segundos de parada; las bases no se tocan). El
paso a paso, la vuelta atrás y las advertencias están en `WORKFLOW.md`, sección «Reconstrucción de la
imagen». Se usó por primera vez el 29-dic-2026 (v12.44.858).

## Apéndice: el endpoint de auto-deploy con webhook (no es la receta oficial)

La aplicación incluye el endpoint `POST /api/deploy/webhook` (verificado por firma
HMAC-SHA256 del secreto `DEPLOY_WEBHOOK_SECRET` y registrado en `deploy_logs`).
Es una **función existente de la app que se conserva**, pero el flujo para el que se
construyó (que Portainer redeploye el stack al llegar un push de GitHub) pertenecía a
la receta Portainer retirada. Hoy el despliegue oficial es `scripts/qa/deploy.sh` y el
endpoint queda desacoplado de ese flujo; si algún día se quiere automatizar el aviso,
se apoyará en la receta única, no en las plantillas retiradas.

### Estado: DESACTIVADO por defecto (v12.44.859)

El webhook **no hace nada si no se configura**: mientras `DEPLOY_WEBHOOK_SECRET` no
esté definida en el entorno o el `.env`, toda petición a `POST /api/deploy/webhook`
recibe un **503** con el mensaje «Webhook de despliegue desactivado en este servidor»
y no se despliega nada. (Antes de v12.44.859 respondía 401 «Invalid signature», que
confundía: parecía que el secreto de quien llamaba estaba mal, cuando en realidad el
webhook ni siquiera estaba activado en el servidor.)

**Qué hace cuando está activado:** recibe el aviso de un push de GitHub firmado con
HMAC-SHA256, comprueba la firma y, si el push es a la rama principal, dispara el
redeploy (URL de Portainer o script de host, según qué variable esté configurada) y
lo deja anotado en `deploy_logs`. Sin el aviso, nada de esto ocurre.

**Cómo se activa** (solo si algún día se quiere usar):

1. Definir `DEPLOY_WEBHOOK_SECRET` como variable del `.env` (genera una clave larga y
   aleatoria de 32+ caracteres; el mismo secreto se configura en GitHub como "Webhook
   secret" del repositorio — el valor no se comparte en documentos ni mensajes).
2. Definir además `PORTAINER_WEBHOOK_URL` (redeploy por Portainer) o
   `DEPLOY_SCRIPT_PATH` (redeploy por script del host).
3. Reiniciar el contenedor: el arranque muestra `✅ DEPLOY_WEBHOOK_SECRET viene del
   entorno` / `ya está en .env` / `auto-generado en .env`.

Mientras no se configure, el arranque lo dice en claro:
`ℹ️ DEPLOY_WEBHOOK_SECRET no definida: el webhook de despliegue queda DESACTIVADO…`.
Eso es el estado normal esperado, no un fallo.
