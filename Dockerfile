# syntax=docker/dockerfile:1
# Check Pro — imagen de producción en dos etapas (v12.44.858 · auditoría 2026-12-28, M5)
#
# Antes la imagen era de una sola etapa e instalaba dentro TODO: las herramientas de desarrollo
# (jest, playwright, eslint…) y los compiladores (python3, make, g++). Resultado: 2,26 GB y cientos
# de paquetes que la app no usa, cada uno una superficie más que vigilar en `npm audit`.
# Ahora la etapa `deps` instala SOLO las dependencias de producción (npm ci --omit=dev, ceñido al
# candado de versiones package-lock.json) y la etapa `runtime` copia ese resultado sobre una base
# limpia de Node. La app corre igual: mismo usuario 10001, mismo arranque (docker-entrypoint.sh),
# puerto 3000 dentro del contenedor.
#
# Cuando cambien package.json / package-lock.json hay que RECONSTRUIR la imagen y renovar el
# volumen de node_modules (scripts/qa/rebuild-image.sh): con copiar archivos y reiniciar no basta,
# porque el volumen tapa las dependencias de la imagen.

# ── Etapa 1: dependencias de producción ────────────────────────────────────────────────────────
FROM node:22-slim AS deps
WORKDIR /usr/src/app

# Compiladores por si algún módulo nativo no trae binario para esta plataforma y hay que compilarlo.
# No llegan a la imagen final.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
# `postinstall` (scripts/bootstrap-env.js) prepara el .env a partir de .env.example.
COPY .env.example .env.example
COPY scripts/bootstrap-env.js scripts/bootstrap-env.js

# Solo las dependencias de producción y siempre con el candado de versiones: si package-lock.json no
# cuadra con package.json la construcción falla aquí (nunca un `npm install` de repuesto, que
# instalaría versiones distintas de las probadas). El paso `prepare` (gancho de git para quien
# desarrolla) se quita SOLO dentro de esta etapa: sin las herramientas de desarrollo no tiene sentido.
RUN npm pkg delete scripts.prepare \
    && npm ci --omit=dev --no-audit --no-fund

# ── Etapa 2: la imagen que corre ──────────────────────────────────────────────────────────────
FROM node:22-slim AS runtime
WORKDIR /usr/src/app

# v12.44.847 (auditoría 2026-11-25, I2): la app corría como root. Usuario propio, sin shell ni
# contraseña (uid fijo para poder darle la propiedad del volumen de datos desde el host:
# chown -R 10001:10001 <datos>).
RUN groupadd -g 10001 checkapp && useradd -u 10001 -g checkapp -M -s /usr/sbin/nologin -d /usr/src/app checkapp

# Dependencias ya instaladas en la etapa 1 (solo producción), con la app como dueña.
COPY --from=deps --chown=10001:10001 /usr/src/app/node_modules ./node_modules

# La aplicación (el .env no entra: .dockerignore; en el arranque se crea desde .env.example si falta).
COPY --chown=10001:10001 . .
RUN chmod +x docker-entrypoint.sh \
    && mkdir -p data/system data/events data/uploads \
    && chown -R 10001:10001 /usr/src/app/data

# Comprobaciones dentro de la imagen final, con el usuario de la app: las críticas fallan la
# construcción; las opcionales solo avisan (igual que en la receta anterior).
USER checkapp
RUN node -e "try { require('better-sqlite3'); console.log('✅ better-sqlite3 OK'); } catch(e) { console.error('❌ better-sqlite3 MISSING: ' + e.message); process.exit(1); }"
RUN node -e "try { require('express'); console.log('✅ express OK'); } catch(e) { console.error('❌ express MISSING'); process.exit(1); }"
RUN node -e "try { require('jsonwebtoken'); console.log('✅ jsonwebtoken OK'); } catch(e) { console.error('❌ jsonwebtoken MISSING'); process.exit(1); }"
# sharp transforma imágenes (escáner de códigos, fotos, logos): se comprueba con una imagen real, así
# se detecta también si faltara alguna biblioteca del sistema.
RUN node -e "require('sharp')({ create: { width: 4, height: 4, channels: 3, background: '#ff0000' } }).png().toBuffer().then(b => { console.log('✅ sharp OK (' + b.length + ' bytes)'); }).catch(e => { console.error('❌ sharp FAIL: ' + e.message); process.exit(1); })"
RUN node -e "try { require('googleapis'); console.log('✅ googleapis OK'); } catch(e) { console.error('❌ googleapis MISSING'); process.exit(1); }"
RUN node -e "try { require('exceljs'); console.log('✅ exceljs OK'); } catch(e) { console.error('❌ exceljs MISSING'); process.exit(1); }"
RUN node -e "try { require('web-push'); console.log('✅ web-push OK'); } catch(e) { console.warn('⚠️ web-push no disponible'); }" || true
RUN node -e "try { require('jspdf'); console.log('✅ jspdf OK'); } catch(e) { console.warn('⚠️ jspdf no disponible (el panel lo carga desde /vendor)'); }" || true
# Las herramientas de desarrollo NO deben estar en la imagen final.
RUN node -e "for (const m of ['jest', 'playwright', 'eslint', 'supertest']) { try { require.resolve(m); console.error('❌ herramienta de desarrollo dentro de la imagen: ' + m); process.exit(1); } catch (_) {} } console.log('✅ sin herramientas de desarrollo')" \
    && ! command -v g++ >/dev/null && ! command -v make >/dev/null && ! command -v python3 >/dev/null && echo "✅ sin compiladores"

# Puerto de la app dentro del contenedor (la plantilla de despliegue publica otro en el servidor).
EXPOSE 3000

# Health check — pregunta cada 30s; usa el puerto que la app diga en el momento de arrancar.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "require('http').get('http://localhost:' + (process.env.PORT || 3000) + '/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1) }).on('error', () => process.exit(1))"

# Arranque (inicialización y servidor)
ENTRYPOINT ["./docker-entrypoint.sh"]
