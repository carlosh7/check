#!/bin/sh
# Universal Entrypoint (v12.44.775) — Auto-port detection
#
# v12.44.858 (auditoría 2026-12-28, M4): el puerto ya NO se decide dos veces.
# Dentro de un contenedor el puerto es FIJO (la plantilla publica 13000->3000):
# si está ocupado se aborta con error claro; fuera del contenedor se conserva la
# búsqueda de puerto libre (AUTO_PORT=1|0 fuerza cualquiera de los dos modos).
# El .env NUNCA se reescribe con otro puerto y server.js respeta la decisión de
# este script (mismo criterio en los dos lados). Ver el apartado "2. PUERTO".
#
# v12.44.847 (auditoría 2026-11-25, I7): este script asumía que corría como root y con bash:
#   - usaba /dev/tcp (que solo existe en bash) para comprobar puertos: bajo sh la comprobación
#     fallaba siempre y el puerto "libre" era el primero, fuera o no cierto;
#   - reescribía APP_URL y ALLOWED_ORIGINS del .env a http://localhost en cada arranque;
#   - hacía chmod -R 777 de todos los datos y abortaba si no podía escribir el .env, así que con
#     un usuario sin root el contenedor entraba en bucle de reinicio.
# Ahora: puertos comprobados con node, sin reescribir URLs, sin 777 y sin depender del .env.
set -e

echo "--------------------------------------------------------"
echo "🔍 DIAGNÓSTICO DE ARRANQUE (Check Pro $(node -e "console.log(require('./package.json').version)" 2>/dev/null || echo '?.?.?'))"
echo "⏱️  Hora: $(date)"
echo "👤 Usuario: $(id)"
echo "📁 Directorio actual: $(pwd)"
echo "--------------------------------------------------------"

# 0. Diagnóstico de Persistencia
if [ ! -z "$DATA_PATH" ]; then
    echo "🔨 Verificando persistencia en $DATA_PATH..."
    mkdir -p "$DATA_PATH/system" "$DATA_PATH/events" "$DATA_PATH/uploads" 2>/dev/null || true
    if date > "$DATA_PATH/ESTOY_VIVO.txt" 2>/dev/null; then
        echo "✅ Escritura en el volumen de datos correcta."
    else
        echo "❌ FALLO: No se pudo escribir en $DATA_PATH (revisa el dueño del directorio)."
    fi
    # ANTES: chmod -R 777 "$DATA_PATH" — dejaba la base de datos escribible por cualquier usuario del host.
else
    echo "⚠️ ADVERTENCIA: DATA_PATH no está definida. Usando almacenamiento interno."
    export DATA_PATH=/usr/src/app/data
    mkdir -p "$DATA_PATH/system" "$DATA_PATH/events" "$DATA_PATH/uploads" 2>/dev/null || true
fi

# 1. Verificar archivo .env (sin abortar si no se puede crear: valen las variables de entorno)
if [ ! -f ".env" ]; then
    if cp .env.example .env 2>/dev/null || touch .env 2>/dev/null; then
        echo "✅ Archivo .env creado desde .env.example"
    else
        echo "⚠️ .env no creado (sin permiso): se usarán las variables de entorno"
    fi
fi
# ¿Se puede escribir el .env? Si no, los ajustes de abajo solo informan.
ENV_WRITABLE=0
if [ -f ".env" ] && [ -w ".env" ]; then
    ENV_WRITABLE=1
fi

# ─────────────────────────────────────────────────────────────────────────────
# 2. PUERTO — BLOQUE VIVO (v12.44.858, auditoría 2026-12-28, M4)
# POLÍTICA ÚNICA DE PUERTO (espejo exacto de autoPortEnabled() en server.js):
#   - Dentro de un contenedor el puerto publicado por Docker es FIJO (la plantilla
#     publica 127.0.0.1:13000->3000). Si la app se cambiara sola a otro puerto,
#     Docker seguiría publicando el original: la app parecería caída sin ningún
#     error claro. Aquí el puerto NO cambia JAMÁS: si está ocupado, se aborta con
#     mensaje claro y el restart del orquestador reintenta.
#   - Fuera del contenedor (arranque manual de este script en el portátil) se
#     conserva la búsqueda de puerto libre por comodidad en desarrollo.
#   - AUTO_PORT=1|true fuerza la búsqueda aunque haya contenedor (anulación
#     explícita; el .env NO se reescribe nunca desde un contenedor).
#     AUTO_PORT=0|false fuerza el puerto fijo.
# Al final este script exporta AUTO_PORT ya decidida: server.js la RESPETA y
# nadie vuelve a decidir por su lado (un solo sitio decide, el otro obedece).
# ─────────────────────────────────────────────────────────────────────────────

# Función para verificar si un puerto está ocupado (sale 0 si está ocupado, 1 si está libre)
check_port() {
    node -e "const s=require('net').createServer();s.once('error',()=>process.exit(0));s.listen({port:Number(process.argv[1]),host:'localhost'},()=>s.close(()=>process.exit(1)));" "$1"
}

# Detección de contenedor por capas (POSIX sh, sin /dev/tcp ni arrays):
# marcador de Docker, marcador de Podman, variable explícita y cgroup de último recurso.
IN_CONTAINER=0
if [ -f /.dockerenv ] || [ -f /run/.containerenv ]; then
    IN_CONTAINER=1
elif [ "${DOCKER_CONTAINER:-}" = "1" ] || [ "${DOCKER_CONTAINER:-}" = "true" ]; then
    IN_CONTAINER=1
elif grep -qE '(^|[^a-zA-Z])(docker|containerd|kubepods|lxc|crio)[^a-zA-Z]' /proc/self/cgroup 2>/dev/null; then
    IN_CONTAINER=1
fi

# Valor por defecto según el medio, con anulación explícita por AUTO_PORT.
if [ "${AUTO_PORT:-}" = "1" ] || [ "${AUTO_PORT:-}" = "true" ]; then
    AUTO_PORT_ENABLED=1
elif [ "${AUTO_PORT:-}" = "0" ] || [ "${AUTO_PORT:-}" = "false" ]; then
    AUTO_PORT_ENABLED=0
elif [ "$IN_CONTAINER" = "1" ]; then
    AUTO_PORT_ENABLED=0
else
    AUTO_PORT_ENABLED=1
fi
export AUTO_PORT=$AUTO_PORT_ENABLED

DESIRED_PORT=${PORT:-3000}
# PORT vacío o no numérico → 3000, mismo resultado que parseInt(PORT)||3000 en server.js.
case "$DESIRED_PORT" in
    ''|*[!0-9]*)
        echo "⚠️  PORT='$DESIRED_PORT' no es un número válido; se usa 3000."
        DESIRED_PORT=3000
        export PORT=$DESIRED_PORT
        ;;
esac

if [ "$AUTO_PORT_ENABLED" = "1" ]; then
    # Desarrollo (o anulación explícita): búsqueda del siguiente libre, SIN tocar .env.
    PORT_FOUND=0
    for offset in 0 1 2 3 4 5 6 7 8 9 10; do
        CANDIDATE=$((DESIRED_PORT + offset))
        if ! check_port "$CANDIDATE"; then
            export PORT=$CANDIDATE
            PORT_FOUND=1
            echo "✅ Puerto disponible: $CANDIDATE (AUTO_PORT=1; el .env NO se reescribe)"
            if [ $offset -gt 0 ]; then
                echo "⚠️  Puerto $DESIRED_PORT ocupado. Usando $CANDIDATE en su lugar."
            fi
            break
        fi
    done
    if [ $PORT_FOUND -eq 0 ]; then
        # ANTES seguía "de todas formas" y el fallo aparecía después, dentro de node.
        # Ahora aborta aquí con el motivo claro.
        echo "❌ FATAL (M4): sin puerto libre entre $DESIRED_PORT y $((DESIRED_PORT + 10)) (AUTO_PORT=1)."
        exit 1
    fi
else
    # Contenedor (o AUTO_PORT=0): puerto fijo, inamovible. Ocupado → FATAL claro.
    if check_port "$DESIRED_PORT"; then
        echo "❌ FATAL (M4): el puerto $DESIRED_PORT está ocupado y el puerto NO se puede cambiar (contenedor o AUTO_PORT=0)."
        echo "   Docker sigue publicando $DESIRED_PORT en la plantilla: libera ese puerto dentro del contenedor o ajusta PORT."
        exit 1
    fi
    export PORT=$DESIRED_PORT
    echo "✅ Puerto fijo: $DESIRED_PORT (sin auto-cambio; es el puerto que publica la plantilla)"
fi

# ─────────────────────────────────────────────────────────────────────────────
# BLOQUE RETIRADO (M4) — se conserva COMENTADO por la regla del dueño (no borrar).
# El bloque VIVO es el de arriba. Por qué se retiró este: decidía el puerto por
# su cuenta (PORT, PORT+1, … hasta +10) SIEMPRE, y reescribía PORT= en .env;
# dentro del contenedor eso dejaba la app escuchando en un puerto que Docker no
# publica (caída silenciosa) y un .env mutado con un puerto "mentiroso" para el
# próximo arranque. La búsqueda SOLO tiene sentido fuera del contenedor y la
# decisión ahora es compartida con server.js vía AUTO_PORT.
# ─────────────────────────────────────────────────────────────────────────────
# # 2. Auto-detección de puerto
# # Buscar un puerto libre empezando desde el configurado
# DESIRED_PORT=${PORT:-3000}
# PORT_FOUND=0
#
# for offset in 0 1 2 3 4 5 6 7 8 9 10; do
#     CANDIDATE=$((DESIRED_PORT + offset))
#     if ! check_port $CANDIDATE; then
#         export PORT=$CANDIDATE
#         PORT_FOUND=1
#         echo "✅ Puerto disponible: $CANDIDATE"
#
#         # Actualizar .env con el puerto encontrado (solo si es escribible)
#         if [ "$ENV_WRITABLE" = "1" ]; then
#             sed -i "s/^PORT=.*/PORT=$CANDIDATE/" .env 2>/dev/null || true
#         fi
#
#         # ANTES se reescribían aquí APP_URL y ALLOWED_ORIGINS a http://localhost:<puerto>, lo que
#         # pisaba la URL real del despliegue en cada arranque. Esos valores se respetan.
#
#         if [ $offset -gt 0 ]; then
#             echo "⚠️  Puerto $DESIRED_PORT ocupado. Usando $CANDIDATE en su lugar."
#         fi
#         break
#     fi
# done
#
# if [ $PORT_FOUND -eq 0 ]; then
#     echo "❌ No se encontró puerto libre. Usando $DESIRED_PORT de todas formas."
#     export PORT=$DESIRED_PORT
# fi
# ─────────────────────────────────────────────────────────────────────────────

# 3. Auto-verificación de dependencias
echo "🔍 Verificando dependencias..."
node -e "try { require('better-sqlite3'); console.log('  ✅ better-sqlite3 OK'); } catch(e) { console.error('  ❌ better-sqlite3 MISSING'); process.exit(1); }"
node -e "try { require('express'); console.log('  ✅ express OK'); } catch(e) { console.error('  ❌ express MISSING'); process.exit(1); }"
node -e "try { require('jsonwebtoken'); console.log('  ✅ jsonwebtoken OK'); } catch(e) { console.warn('  ⚠️  jsonwebtoken no disponible'); }" || true

# 4. Auto-generar secrets si faltan
# Solo si no vienen como variable de entorno Y el .env no los tiene. Sin permiso de escritura se avisa
# (ANTES se imprimía "auto-generado" aunque no se hubiera podido escribir).
echo "🔑 Verificando secrets..."
gen_secret() {
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
}
write_secret() {
    # $1 = nombre de la variable, $2 = valor. Devuelve 0 solo si quedó escrito en .env.
    if [ "$ENV_WRITABLE" = "1" ]; then
        if sed -i "s/^$1=.*/$1=$2/" .env 2>/dev/null && grep -q "^$1=$2\$" .env 2>/dev/null; then
            return 0
        fi
        echo "$1=$2" >> .env 2>/dev/null
        return $?
    fi
    return 1
}

for SECRET_NAME in JWT_SECRET ENCRYPTION_KEY; do
    # Valor actual en el entorno (eval indirecto portable en sh)
    eval "SECRET_VALUE=\${$SECRET_NAME:-}"
    if [ ! -z "$SECRET_VALUE" ]; then
        echo "  ✅ $SECRET_NAME viene del entorno"
    elif grep -q "^$SECRET_NAME=.\{32,\}" .env 2>/dev/null; then
        echo "  ✅ $SECRET_NAME ya está en .env"
    elif write_secret "$SECRET_NAME" "$(gen_secret)"; then
        echo "  ✅ $SECRET_NAME auto-generado en .env"
    else
        echo "  ❌ $SECRET_NAME ausente y .env no escribible: defínelo como variable de entorno"
    fi
done

# v12.44.859: DEPLOY_WEBHOOK_SECRET es OPCIONAL — sin ella el webhook de despliegue queda
# desactivado y la ruta /api/deploy/webhook responde 503 "desactivado en este servidor".
# Que simplemente no esté definida NO es un error: aviso informativo, no ❌ (el ❌ queda
# solo para el caso de secreto presente pero débil y sin poder regenerarlo).
if [ ! -z "${DEPLOY_WEBHOOK_SECRET:-}" ]; then
    echo "  ✅ DEPLOY_WEBHOOK_SECRET viene del entorno"
elif grep -q "^DEPLOY_WEBHOOK_SECRET=.\{32,\}" .env 2>/dev/null; then
    echo "  ✅ DEPLOY_WEBHOOK_SECRET ya está en .env"
elif grep -q "^DEPLOY_WEBHOOK_SECRET=." .env 2>/dev/null; then
    if write_secret DEPLOY_WEBHOOK_SECRET "$(gen_secret)"; then
        echo "  ⚠️ DEPLOY_WEBHOOK_SECRET en .env era débil (<32 caracteres): regenerado fuerte"
    else
        echo "  ❌ DEPLOY_WEBHOOK_SECRET en .env es débil (<32 caracteres) y no se pudo regenerar: defínelo como variable de entorno"
    fi
elif write_secret DEPLOY_WEBHOOK_SECRET "$(gen_secret)"; then
    echo "  ✅ DEPLOY_WEBHOOK_SECRET auto-generado en .env"
else
    echo "  ℹ️  DEPLOY_WEBHOOK_SECRET no definida: el webhook de despliegue queda DESACTIVADO (la ruta /api/deploy/webhook responde 503). Defínela en el .env si quieres auto-despliegue desde GitHub."
fi

# 5. Verificar base de datos
echo "🗄️  Verificando base de datos..."
mkdir -p "$DATA_PATH/system" "$DATA_PATH/events" 2>/dev/null || true

# 6. Mostrar resumen
echo ""
echo "========================================================="
echo "🚀 CHECK PRO v$(node -e "console.log(require('./package.json').version)" 2>/dev/null || echo '?.?.?')"
echo "📍 Puerto: $PORT"
echo "📁 Datos: $DATA_PATH"
echo "========================================================="
echo ""

# 7. Iniciar aplicación
# v12.44.847: se arranca node directamente (npm necesita un usuario con entrada en /etc/passwd y
# un HOME; la app puede correr con un uid dedicado que no la tiene).
echo "🚀 Arrancando servidor Node.js en puerto $PORT..."
exec node server.js
