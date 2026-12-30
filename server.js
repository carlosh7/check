// server.js — Check Pro v12.44.775
// Regla de Oro V12 - Sistema Modular con Deep Dark Mode
require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const net = require('net');
require('./database'); // v12.44.849 (auditoría 2026-11-25, I5): importación sin uso (se mantiene la carga: inicializa la BD)
const fs = require('fs');
const helmet = require('helmet');
const logger = require('./src/utils/logger');

// ═══ AUTO-PORT DETECTION ═══
// Si el puerto configurado está ocupado, busca el siguiente libre
function isPortFree(port) {
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => { server.close(); resolve(true); });
        server.listen(port, '0.0.0.0');
    });
}

// v12.44.858 (auditoría 2026-12-28, M4): detectar si corremos dentro de un contenedor.
// El PORQUÉ: dentro del contenedor el puerto publicado por Docker es FIJO
// (127.0.0.1:13000->3000); si la app se cambiara sola a otro puerto, Docker seguiría
// publicando el original y la app parecería caída sin ningún error claro. Detección
// por capas, de la señal más barata a la más costosa: variable explícita
// DOCKER_CONTAINER (permite forzar/simular en cualquier runtime), marcador de Docker
// (/.dockerenv), marcador de Podman (/run/.containerenv) y cgroup como último recurso
// (runtimes que no crean marcadores: containerd/k8s/lxc).
function isRunningInContainer() {
    if (process.env.DOCKER_CONTAINER === '1' || process.env.DOCKER_CONTAINER === 'true') return true;
    try {
        if (fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv')) return true;
    } catch (_) { /* sin acceso a /: se decide con el resto de señales */ }
    try {
        const cgroup = fs.readFileSync('/proc/self/cgroup', 'utf8');
        if (/(^|[^a-zA-Z])(docker|containerd|kubepods|lxc|crio)[^a-zA-Z]/.test(cgroup)) return true;
    } catch (_) { /* sin /proc (p. ej. Windows): no es contenedor */ }
    return false;
}

// v12.44.858 (M4): política ÚNICA de auto-puerto, espejo exacto de la del
// docker-entrypoint.sh (mismas variables, mismos valores). Un solo sentido:
// el entrypoint exporta AUTO_PORT ya decidida y el servidor la respeta; si el
// servidor arranca a mano (`node server.js` en el portátil), decide solo con
// la misma regla. AUTO_PORT=1|true fuerza la búsqueda; AUTO_PORT=0|false
// fuerza el puerto fijo; sin AUTO_PORT el valor por defecto depende del medio:
// ON fuera del contenedor (comodidad del día a día), OFF dentro (el puerto
// publicado no se negocia).
function autoPortEnabled() {
    const explicit = process.env.AUTO_PORT;
    if (explicit === '1' || explicit === 'true') return true;
    if (explicit === '0' || explicit === 'false') return false;
    return !isRunningInContainer();
}

// ─── PORTABILIDAD (multi-servidor) ───
// Recolecta TODOS los orígenes válidos del host: localhost + IPs LAN reales.
// Así la app funciona igual en un laptop, un servidor LAN o Docker, sin editar .env.
function collectLocalOrigins(port) {
    const os = require('os');
    const origins = new Set([
        `http://localhost:${port}`,
        `http://127.0.0.1:${port}`,
        `http://${os.hostname().toLowerCase()}:${port}`
    ]);
    try {
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) {
            for (const iface of (ifaces[name] || [])) {
                // Solo IPv4 no internas (excluye 127.0.0.1 y docker bridges se quedan)
                if (iface.family === 'IPv4' && !iface.internal) {
                    origins.add(`http://${iface.address}:${port}`);
                    origins.add(`https://${iface.address}:${port}`);
                }
            }
        }
    } catch (_) {}
    return Array.from(origins);
}

// ─── POLÍTICA DE ORIGEN COMPARTIDA (Fase 2026-09, P3-5 + CORS LAN) ───
// Una sola función para Express (cors) y Socket.io, evaluada en caliente:
// lee ALLOWED_ORIGINS en cada petición, así el recálculo del arranque
// (collectLocalOrigins) aplica a ambos sin mutar internals de engine.opts.
// El auto-accept de IPs LAN privadas queda controlado por CORS_TRUST_LAN:
// activo por defecto solo fuera de producción; en producción manda la
// whitelist (que ya incluye los orígenes reales del host).
const corsOriginCheck = function (origin, callback) {
    // 1. Permitir peticiones sin origen (apps móviles, Postman o carga directa de assets)
    if (!origin) return callback(null, true);

    // 2. Red local / desarrollo solo si CORS_TRUST_LAN lo permite
    const trustLan = process.env.CORS_TRUST_LAN === 'true' ||
        (process.env.CORS_TRUST_LAN !== 'false' && process.env.NODE_ENV !== 'production');
    const isLocal = trustLan &&
        /^http:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.[0-9.]+|10\.[0-9.]+|172\.[0-9.]+)(:[0-9]+)?$/.test(origin);

    // 3. Whitelist (ALLOWED_ORIGINS): env del usuario + orígenes reales del host
    const isWhitelisted = ALLOWED_ORIGINS.includes(origin);

    if (isLocal || isWhitelisted) {
        callback(null, true);
    } else {
        logger.warn('CORS Bloqueado origin: ' + origin);
        callback(new Error('Not allowed by CORS'));
    }
};

// v12.44.858 (auditoría 2026-12-28, M4): la búsqueda histórica pasa a llamarse
// findAvailablePortLegacy. NO se borra ni cambia su lógica (regla no-borrar): sigue
// siendo el algoritmo de búsqueda del desarrollo local y conserva su reescritura
// de .env fuera de producción, que ahí es la comodidad esperada. La decisión de
// CUÁNDO se usa vive ahora en la versión nueva de más abajo.
async function findAvailablePortLegacy(preferredPort, maxAttempts = 20) {
    for (let i = 0; i < maxAttempts; i++) {
        const candidatePort = preferredPort + i;
        if (await isPortFree(candidatePort)) {
            if (i > 0) {
                logger.warn(`Puerto ${preferredPort} ocupado. Usando puerto ${candidatePort} en su lugar.`);
                // Actualizar .env con el puerto encontrado — SOLO en desarrollo.
                // En producción (contenedor) reescribir .env en runtime es un
                // efecto lateral inesperado; los orígenes se calculan dinámicos abajo.
                if (process.env.NODE_ENV !== 'production') {
                    try {
                        const envPath = path.join(__dirname, '.env');
                        let envContent = fs.readFileSync(envPath, 'utf8');
                        envContent = envContent.replace(/^PORT=.*/m, `PORT=${candidatePort}`);
                        fs.writeFileSync(envPath, envContent);
                        process.env.PORT = String(candidatePort);
                        logger.info(`.env actualizado con PORT=${candidatePort}`);
                    } catch (e) {
                        logger.warn('No se pudo actualizar .env: ' + e.message);
                    }
                } else {
                    process.env.PORT = String(candidatePort);
                }
            }
            return candidatePort;
        }
    }
    logger.error(`No se encontró puerto libre después de ${maxAttempts} intentos desde ${preferredPort}`);
    return preferredPort;
}

// v12.44.858 (M4): versión nueva. No decide el puerto por su cuenta: aplica la
// política compartida con el entrypoint (autoPortEnabled/isRunningInContainer) y
// delega la búsqueda en la función histórica cuando el medio lo permite.
async function findAvailablePort(preferredPort, maxAttempts = 20) {
    if (!autoPortEnabled()) {
        // Modo fijo (contenedor o AUTO_PORT=0): el puerto publicado no se negocia.
        // ANTES la app se "movía" sola a otro puerto y Docker seguía publicando el
        // original: caída silenciosa. Ahora aborta con un mensaje accionable y el
        // reinicio del orquestador lo reintenta cuando el puerto se libere.
        if (!(await isPortFree(preferredPort))) {
            const msg = `Puerto ${preferredPort} ocupado y el puerto NO puede cambiarse ` +
                `(contenedor o AUTO_PORT=0): Docker sigue publicando ${preferredPort}. ` +
                'Libera el puerto o ajusta PORT en la plantilla del stack.';
            logger.error(msg);
            throw new Error(msg);
        }
        return preferredPort;
    }
    if (!isRunningInContainer()) {
        // Desarrollo local (o AUTO_PORT=1 fuera de contenedor): la búsqueda de
        // siempre, intacta, incluida su reescritura de .env fuera de producción.
        return findAvailablePortLegacy(preferredPort, maxAttempts);
    }
    // Contenedor con AUTO_PORT=1 (anulación explícita): se busca libre PERO el .env
    // NUNCA se reescribe desde un contenedor (M4): la plantilla publica un puerto
    // fijo y mutar el .env dejaría un puerto "mentiroso" persistido para el próximo
    // arranque, que es justo el fallo silencioso que este hardening cierra.
    for (let i = 0; i < maxAttempts; i++) {
        const candidatePort = preferredPort + i;
        if (await isPortFree(candidatePort)) {
            if (i > 0) {
                logger.warn(`Puerto ${preferredPort} ocupado. Usando puerto ${candidatePort} en su lugar (AUTO_PORT=1; el .env NO se reescribe en contenedor).`);
            }
            process.env.PORT = String(candidatePort);
            return candidatePort;
        }
    }
    const msg = `Sin puerto libre tras ${maxAttempts} intentos desde ${preferredPort} (contenedor, AUTO_PORT=1).`;
    logger.error(msg);
    throw new Error(msg);
}

// v12.44.858 (M4): export mínimo para pruebas — la política de puerto se verifica
// en Jest sin levantar la app completa (el arranque real quedó protegido con
// require.main === module en el bloque de ARRANQUE DEL SERVIDOR, más abajo).
module.exports.__portPolicy = {
    isPortFree,
    isRunningInContainer,
    autoPortEnabled,
    findAvailablePort,
    findAvailablePortLegacy
};

// Middleware de seguridad
const { csrfMiddleware, securityHeaders, setAllowedOrigins } = require('./src/middleware/csrf');
// --- GZIP COMPRESSION (Performance) ---
const compression = require('compression');

// --- CACHE IN-MEMORY (Performance) ---
const NodeCache = require('node-cache');
const cache = new NodeCache({ stdTTL: 300, checkperiod: 60 });
global.cache = cache;

// --- CACHE UTILITIES ---
const { init: initCache } = require('./src/utils/cache');
// v12.44.858 (auditoría 2026-12-28, A24): Redis solo si está CONFIGURADO (REDIS_HOST). Antes, sin esa
// variable, se intentaba localhost:6379 «por si acaso»: en un equipo con Redis de otro proyecto la app
// lo usaba como caché sin que nadie lo hubiera decidido (y dejaba reintentos programados para siempre).
// .env.example siempre prometió «si no se configura, usa NodeCache en memoria»; ahora es cierto.
const redisConfigurado = Boolean(String(process.env.REDIS_HOST || '').trim());
initCache(cache, redisConfigurado ? {} : { redis: false });
if (redisConfigurado) logger.info('Cache: Redis configurado en REDIS_HOST=' + String(process.env.REDIS_HOST).trim());
else logger.info('Cache: sin REDIS_HOST, se usa la caché en memoria (NodeCache)');

// --- MÓDULOS (Fase 10 - Modularización) ---
const { registerRoutes } = require('./src/routes');
const { init: initSocket } = require('./src/socket'); // el getIO lo usan las rutas vía src/socket

// --- VERSIÓN DINÁMICA V10.3 ---
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;

const app = express();
const server = http.createServer(app);

// Puerto detectado dinámicamente (se resuelve en async startup)
let detectedPort = parseInt(process.env.PORT) || 3000;

// CORS whitelist — se inicializa después de detectar puerto
let ALLOWED_ORIGINS = [];

// Socket.io usa la MISMA política de origen que Express (Fase 2026-09):
// la función evalúa ALLOWED_ORIGINS en caliente, no hace falta el hack de
// mutar io.engine.opts.cors.origin tras el arranque (cerraba una ventana
// inicial con origin:'*').
const io = initSocket(server, { cors: { origin: corsOriginCheck, methods: ['GET', 'POST'] } });

// --- EMAIL SERVICE (Delegado al módulo email.routes.js) ---
global.emailService = null;
try {
    global.emailService = require('./src/utils/email-service');
    logger.info('Email Service inicializado');
} catch (e) {
    logger.warn('Email Service no disponible: ' + e.message);
}


// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): reemplazada por la de email.routes; se mantiene como referencia
function replaceTemplateVariables(template, data) {
    let result = template;
    for (const [key, value] of Object.entries(data)) {
        result = result.replace(new RegExp(`{{${key}}}`, 'g'), value || '');
    }
    return result;
}

// Envío básico de emails transaccionales (wrapper legacy).
// v12.44.804: la migración real ya ocurrió — las rutas usan email-service.js
// directamente (p.ej. auth.routes.js); este wrapper solo se mantiene por
// compatibilidad y delega al mismo servicio. No elimina la simulación previa.

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): sustituida por src/utils/email-service.sendEmail; se mantiene como referencia
async function sendEmail(to, subject, html, options = {}) {
    // Si hay un servicio de email configurado, lo usamos
    if (global.emailService) {
        return global.emailService.sendEmail({ to, subject, html, ...options });
    }
    logger.info('Email simulation (no email service configured):', { to, subject });
    return { success: true, simulated: true };
}

// SERVER V12.2.1 - ARQUITECTURA DISTRIBUIDA Y SEGURA 🛡️🚀
app.use(compression({
    filter: (req, res) => {
        if (req.headers['x-no-compression']) return false;
        // v12.44.852 (P7): delegar en compression.filter (el filtro propio devolvía strings y
        // recomprimía PNG/JPEG/PDF que ya vienen comprimidos)
        return require('compression').filter(req, res);
    },
    level: 6,
    threshold: 1024
}));

// --- HELMET: Security headers mejorados (SEC-012, SEC-013, SEC-024) ---
app.disable('x-powered-by'); // Deshabilitar exposición de tecnología

app.use(helmet({
    // Content Security Policy (CSP) - proteger contra XSS e inyecciones
    // Fase 2026-08: endurecido gradualmente (P2-3): frameSrc acotado, CDNs minimizados.
    // Fase 2026-09 (P2-3 parcial): scriptSrc SIN 'unsafe-inline' — todos los
    // <script> inline de las páginas se externalizaron a /js/pages/*.js.
    // v12.44.810 (P2-3): styleSrc SIN 'unsafe-inline' — los 11 bloques <style>
    // inline se externalizaron a /css/pages/*.css y las ventanas de impresión
    // de gafetes usan CSS externo + @page por CSSOM (no sujeto a CSP).
    // v12.44.811: script-src-attr y style-src-attr ELIMINADOS — los ~835
    // handlers onclick/onchange y los ~950 atributos style (estáticos y
    // generados) se convirtieron a data-act/data-attr procesados por
    // DelegatedEvents.js (delegación + CSSOM), sin eval ni códigos inline.
    contentSecurityPolicy: {
        useDefaults: true,
        directives: {
            defaultSrc: ["'self'"],
            // v12.44.858 (auditoría 2026-12-28, M6): SweetAlert2, jsPDF y autoTable se sirven ya desde
            // /vendor (auto-alojados). Y con A27 también leaflet, quill, html2canvas, html5-qrcode y los
            // generadores de códigos QR de las páginas públicas: cdn.jsdelivr.net sale de scriptSrc y
            // styleSrc porque ya no queda nada que cargar de allí (tests/hardening-qr-2026-12-29.test.js
            // lo vigila). v12.44.859 (Fase 4): las fuentes de Google también se retiraron — Inter,
            // Plus Jakarta Sans, Manrope y Material Symbols se sirven de public/vendor/fonts
            // (hojas /css/fonts.css y /css/fonts-app.css). styleSrc y fontSrc quedan solo con
            // el propio servidor: la aplicación ya no carga nada de fuera. No se ofrece lo que no se usa.
            scriptSrc: ["'self'"],
            styleSrc: ["'self'"],
            fontSrc: ["'self'"],
            imgSrc: ["'self'", "data:", "https:", "blob:"],
            connectSrc: ["'self'", "wss:", "https:"],
            mediaSrc: ["'self'", "https:"],
            objectSrc: ["'none'"],
            // v12.44.852 (F17): el iframe del editor 3D vive en otro puerto/origen (check-3d-planner).
            // PLANNER_3D_ORIGIN=https://…:3001 lo autoriza sin abrir el marco a cualquier origen.
            frameSrc: ["'self'"].concat(String(process.env.PLANNER_3D_ORIGIN || '').trim() ? [process.env.PLANNER_3D_ORIGIN.trim()] : []),
            baseUri: ["'self'"],
            formAction: ["'self'"],
            upgradeInsecureRequests: null
        }
    },
    // HSTS - Deshabilitado (lo maneja nginx si aplica)
    hsts: false,
    // Cross-Origin policies
    crossOriginEmbedderPolicy: false, // Deshabilitado por compatibilidad con fonts
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: false,
    // Denegar embedding en iframes
    frameguard: { action: 'deny' },
    // Prevenir MIME sniffing
    noSniff: true,
    // Origen referrer
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    // XSS filter (legacy pero útil)
    xssFilter: true
}));
// (La política de permisos del navegador —cámara, micrófono— la fija securityHeaders, en src/middleware/csrf.js:
// se monta después de helmet y es la que manda. Allí se permite la cámara al kiosco y al portal, v12.44.858/A27.)
// Remover headers que generan errores en HTTP (requieren HTTPS)
app.use(function (req, res, next) {
    res.removeHeader('Origin-Agent-Cluster');
    next();
});

// Logger estructurado (H-05)
const { requestLogger } = require('./src/middleware/logger');
app.use(requestLogger);

// Request counter para métricas /api/metrics
const { requestCounterMiddleware } = require('./src/routes/stats.routes');
app.use(requestCounterMiddleware);

app.use(cors({
    // Política compartida con Socket.io (Fase 2026-09): ver corsOriginCheck arriba.
    // Antes: regex LAN auto-accept siempre activo (laxo en producción).
    origin: corsOriginCheck,
    credentials: true
}));
// Stripe webhook necesita raw body (antes de express.json)
app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }));
// Deploy webhook necesita raw body para verificar firma GitHub
app.use('/api/deploy/webhook', express.raw({ type: 'application/json' }));
// v12.44.844 (auditoría Pagos #4): el webhook de ecommerce verifica firma HMAC sobre
// el body CRUDO — necesita el body sin parsear, igual que Stripe
app.use('/api/ecommerce/webhook', express.raw({ type: 'application/json' }));

// ⚠️ SECURITY: Limitar tamaño de request JSON para prevenir DoS
app.use(express.json({ limit: '10mb' }));

// --- RATE LIMITING GRANULAR (C8-14) ---
const { limiters } = require('./src/middleware/rate-limiter'); // v12.44.849 (auditoría 2026-11-25, I5): importación sin uso
// v12.44.860 (auditoría 2026-12-28, A34, visto en la validación en vivo): a quién se le cree al calcular la
// dirección del cliente. Antes se confiaba en UN salto (el nginx del servidor); como por delante está
// Cloudflare, la aplicación veía el NODO de Cloudflare como cliente: los topes por dirección se repartían
// entre 4–5 cubos y la auditoría guardaba direcciones de Cloudflare. Ahora sólo se cree en el salto propio
// (redes privadas) y, detrás de él, en los rangos publicados de Cloudflare — ver src/middleware/trust-proxy.js.
// BLOQUE RETIRADO (v12.44.860, A34):
// app.set('trust proxy', 1);
const { trustProxy, renovarRangosCloudflare } = require('./src/middleware/trust-proxy');
app.set('trust proxy', trustProxy);
// La lista de Cloudflare se renueva al arrancar sin bloquear (si falla, queda la incluida en el módulo).
// En la suite de pruebas no: las pruebas no tienen que salir a Internet.
if (process.env.NODE_ENV !== 'test') setTimeout(function () {
    renovarRangosCloudflare().then(function (r) {
        if (r.renovado) console.log('✓ [TRUST-PROXY] rangos de Cloudflare renovados: ' + r.ipv4 + ' IPv4, ' + r.ipv6 + ' IPv6');
        else console.log('ℹ [TRUST-PROXY] se usa la lista de Cloudflare incluida (' + r.motivo + ')');
    }).catch(function () {});
}, 3000).unref();

app.use('/api/', limiters.general);
// v12.44.859 (auditoría 2026-12-28, B5): el acceso lleva DOS topes por dirección: el general
// `auth` (50/15 min) y el nuevo `login` (10/min, antes el tope fino era de 5/min y bloqueaba
// a la sexta persona de una misma red). La fuerza bruta por CUENTA no se duplica aquí: la
// corta el bloqueo de auth.routes.js (8 fallos/15 min por cuenta, reiniciado al acertar).
app.use('/api/login', limiters.auth, limiters.login);
// B5: el estado del registro es una consulta pública de solo lectura (la pide la pantalla de
// acceso de todo el mundo): tope propio y holgado. OJO: el montaje por prefijo de '/api/signup'
// coincidía TAMBIÉN con '/api/signup/status', así que montar el holgado antes no bastaba — el
// `auth` de 50/15 seguía contando las consultas de estado. Se retira el montaje entero: el
// POST /api/signup ya lleva sus topes estrictos dentro del router (authLimiter 5/min por
// dirección + signupRateLimiter 10/h), así que la protección no se debilita, se afina.
// BLOQUE RETIRADO (v12.44.859, B5): app.use('/api/signup', limiters.auth);
app.use('/api/signup/status', limiters.signupStatus);
app.use('/api/setup', limiters.auth);
app.use('/api/password-reset', limiters.auth);
// v12.44.846 (auditoría 2026-11-25, S10b): la ruta real es /api/password-reset-request.
// El montaje anterior no la cubre (path-to-regexp exige '/' o fin de cadena tras el prefijo),
// así que la petición de recuperación quedaba bajo el límite general (10.000/15min).
app.use('/api/password-reset-request', limiters.auth);
// L-4 (v12.44.818): los códigos de recuperación son de 6 dígitos (10^6) — sin este
// límite quedaban bajo el limiter general (10.000) y eran fuerza-bruteables.
app.use('/api/verify-reset-code', limiters.auth);
app.use('/api/reset-password', limiters.auth);
app.use('/api/guests', limiters.guests);
app.use('/api/events', limiters.guests);
app.use('/api/email', limiters.email);
app.use('/api/webhooks', limiters.webhooks_out);
app.use('/api/stats', limiters.stats);
app.use('/api/analytics', limiters.stats);
app.use('/api/reports', limiters.stats);
app.use('/api/bi', limiters.stats);
app.use('/api/health', limiters.stats);
app.use('/api/deploy', limiters.deploy);
app.use('/api/compliance', limiters.compliance);
app.use('/api/raffles', limiters.raffles);
app.use('/api/proposals', limiters.proposals);
app.use('/api/automation', limiters.automation);
app.use('/api/settings', limiters.settings);
app.use('/api/surveys', limiters.surveys);
app.use('/api/polls', limiters.polls);
app.use('/api/leaderboard', limiters.polls);
app.use('/api/sessions', limiters.sessions);
app.use('/api/venues', limiters.venues);
app.use('/api/chatbot', limiters.chatbot);
app.use('/api/api-keys', limiters.apikeys);
app.use('/api/v1', limiters.apiKeyLimit);
app.use('/api/security', limiters.settings);

// --- SEGURIDAD: Headers y CSRF ---
app.use(securityHeaders); // Headers de seguridad
app.use(csrfMiddleware); // Protección CSRF para state-changing requests

// --- ANTI-CACHÉ SOLO PARA INDEX.HTML (siempre debe ser fresco) ---
// BLOQUE RETIRADO (v12.44.859, B4): era el primero de TRES registros de '/' (este, el de
// src/routes/index.js que responde y el del fallback de más abajo). Sus cabeceras quedaban
// sobrescritas por el siguiente registro, así que la respuesta real nunca llevó el «private».
// El registro ÚNICO de '/' vive en src/routes/index.js y fija exactamente las cabeceras que
// se servían de verdad: Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate.
// app.get('/', (req, res, next) => {
//     res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, private');
//     res.setHeader('Pragma', 'no-cache');
//     res.setHeader('Expires', '0');
//     next();
// });

// --- STATIC FILES CON CACHE (versionados con ?v=X.Y.Z) ---
// CSS y JS tienen query string de versión, cacheamos pero permitimos revalidación
app.use('/css', express.static(path.join(__dirname, 'public/css'), {
    maxAge: '1d',
    etag: true,
    lastModified: true
}));

app.use('/js', express.static(path.join(__dirname, 'public/js'), {
    maxAge: '1d',
    etag: true,
    lastModified: true
}));

app.use('/html', express.static(path.join(__dirname, 'public/html'), {
    maxAge: '1d',
    etag: true,
    lastModified: true
}));

// v12.44.858 (auditoría 2026-12-28, M6): librerías de terceros auto-alojadas (SweetAlert2, jsPDF,
// autoTable) con sus licencias. Antes venían de un CDN: si fallaba o estaba bloqueado, el panel se
// quedaba sin avisos y sin exportar a PDF. Se sirven SIN index (nunca listado del directorio).
app.use('/vendor', express.static(path.join(__dirname, 'public/vendor'), {
    maxAge: '1d',
    etag: true,
    lastModified: true,
    index: false,
    dotfiles: 'deny'
}));

// Archivos subidos (logos, etc.)
// BLOQUE RETIRADO (v12.44.859, B4): /uploads se montaba aquí 3 veces (y una cuarta vez en
// src/routes/index.js, la única con protección de recorrido de rutas delante). Cada montaje
// repetía la misma raíz y el que decidía era el PRIMERO, así que las opciones endurecidas y
// el preventPathTraversal del último casi nunca llegaban a actuar. Ahora hay UN SOLO montaje
// en src/routes/index.js, con la protección delante y las mismas raíces en el mismo orden
// (uploads del repo → uploads de DATA_PATH → photos de DATA_PATH), para que la respuesta sea
// idéntica a la de antes: mismo tipo MIME, caché de un día, sin listados y sin '..'.
// v12.44.846 (auditoría 2026-11-25, H5): este montaje se registraba ANTES del de src/routes/index.js
// y anulaba sus opciones endurecidas (index: false, dotfiles: 'deny'). Ahora usa las mismas.
// app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
//     dotfiles: 'deny',
//     index: false,
//     maxAge: '1d'
// }));
// // v12.44.847 (auditoría 2026-11-25, I4): los archivos subidos viven en el volumen de datos: logos en DATA_PATH/uploads y fotos del
// álbum en DATA_PATH/photos. Antes las fotos se guardaban ahí pero se servían desde <repo>/uploads
// (404 en Docker) y los logos se guardaban fuera del volumen.
// if (process.env.DATA_PATH) {
//     const uploadsStatic = { dotfiles: 'deny', index: false, maxAge: '1d' };
//     app.use('/uploads', express.static(path.join(process.env.DATA_PATH, 'uploads'), uploadsStatic));
//     app.use('/uploads/photos', express.static(path.join(process.env.DATA_PATH, 'photos'), uploadsStatic));
// }

// Archivos estáticos raíz — WHITELIST EXPLÍCITA (P0-2 auditoría 2026-08)
// NUNCA servir el directorio raíz del proyecto: expone server.js, package.json,
// docker-compose.yml y (sin DATA_PATH externo) la base de datos completa.
// Solo se sirven los assets públicos declarados aquí. Todo lo demás → 404.
const ROOT_PUBLIC_FILES = {
    'manifest.json': path.join(__dirname, 'manifest.json'),
    'favicon.ico': path.join(__dirname, 'public/favicon.ico'),
    'icon-192.png': path.join(__dirname, 'public/icon-192.png'),
    'icon-512.png': path.join(__dirname, 'public/icon-512.png'),
    'robots.txt': path.join(__dirname, 'public/robots.txt'),
    'sw.js': path.join(__dirname, 'public/js/sw.js')
};
Object.entries(ROOT_PUBLIC_FILES).forEach(([routeName, filePath]) => {
    if (!fs.existsSync(filePath)) return;
    app.get('/' + routeName, (req, res) => {
        // El service worker debe revalidar siempre para que el versionado funcione
        res.setHeader('Cache-Control', routeName === 'sw.js'
            ? 'no-cache, no-store, must-revalidate'
            : 'public, max-age=3600');
        res.sendFile(filePath);
    });
});

// Uploads y middleware de validación se manejan en registerRoutes

// --- SWAGGER UI (importación condicional) ---
let swaggerUi = null;
let swaggerSpec = null;
try {
    swaggerUi = require('swagger-ui-express');
    swaggerSpec = require('./src/docs/swagger').swaggerSpec;
} catch (e) {
    // swagger-ui-express no disponible
}

const isProduction = process.env.NODE_ENV === 'production';
if (!swaggerUi || isProduction) {
    // En producción o sin swagger, devolver 404 para evitar exponer la API
    app.use('/api-docs', (req, res) => {
        res.status(404).json({ error: 'API Docs no disponible en producción' });
    });
    logger.info('Swagger UI deshabilitado en producción');
} else {
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
        customCss: '.swagger-ui .topbar { display: none }',
        customSiteTitle: 'Check Pro API Docs'
    }));
}

// --- MIGRACIONES AUTOMÁTICAS (BL-23) ---
try { require('./src/utils/migrate').runPending(); } catch(e) { logger.error('MIGRATE Error: ' + e.message); }

// --- RUTAS PÚBLICAS DE RULETA (antes del registro de rutas) ---
// Debe estar ANTES de registerRoutes para que tenga prioridad
app.get(/\/wheel\/[^/]+\/public$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'public/html/pages/wheel.html'));
});
app.get(/\/[^/]+\/wheel\/[^/]+\/public$/, (req, res) => {
    res.sendFile(path.join(__dirname, 'public/html/pages/wheel.html'));
});

// --- REGISTRAR RUTAS MODULARES ---
registerRoutes(app);

// --- SPA FALLBACK ---
app.use((req, res, next) => {
    // B3 (v12.44.859): ninguna página real lleva '..' (los navegadores lo normalizan antes de
    // enviar). Antes el fallback respondía index.html con 200 a rutas como /mi-evento/../.env:
    // sin fuga de archivos (el path nunca se abre), pero con un 200 mentiroso. Cae al 404 limpio.
    if (req.path.includes('..')) return next();
    // Rutas para archivos HTML en nueva estructura
    if (req.path === '/registro.html') return res.sendFile(path.join(__dirname, 'public/html/pages/registro.html'));
    if (req.path === '/survey.html') return res.sendFile(path.join(__dirname, 'public/html/pages/survey.html'));
    if (req.path === '/wheel.html') return res.sendFile(path.join(__dirname, 'public/html/pages/wheel.html'));
    if (req.path === '/ticket.html') return res.sendFile(path.join(__dirname, 'public/html/pages/ticket.html'));
    // BLOQUE RETIRADO (v12.44.859, B2): la página toolbar_v16.html era un residuo sin uso
    // (ya no existe en el disco) y esta línea mandaba la URL al manejador de errores en vez
    // del 404 limpio. Ahora cae al final del fallback y responde «Recurso no encontrado».
    // if (req.path === '/toolbar_v16.html') return res.sendFile(path.join(__dirname, 'public/html/pages/toolbar_v16.html'));
    if (req.path === '/app-shell.html') return res.sendFile(path.join(__dirname, 'public/html/app-shell.html'));
    // L-3.2 (v12.44.818): documentos legales públicos del operador (plantillas — completar
    // datos del responsable y validar con abogado; ver docs/LEGAL/)
    if (req.path === '/legal/terminos') return res.sendFile(path.join(__dirname, 'public/html/pages/legal-terminos.html'));
    if (req.path === '/legal/privacidad') return res.sendFile(path.join(__dirname, 'public/html/pages/legal-privacidad.html'));
    if (req.path === '/legal/cookies') return res.sendFile(path.join(__dirname, 'public/html/pages/legal-cookies.html'));
    
    // Ruta raíz (login) cargando desde raíz del proyecto
    // BLOQUE RETIRADO (v12.44.859, B4): la mitad de '/' de esta condición era inalcanzable (el
    // registro único de '/' en src/routes/index.js responde antes) y se retiró; queda /index.html,
    // que sí llega aquí y conserva su Cache-Control: no-cache de siempre.
    if (req.path === '/index.html') {
        // v12.44.824: el HTML SIEMPRE se revalida (sin caché heurística) — así cada
        // deploy con ?v=NUEVO se ve de inmediato en todos los navegadores
        res.set('Cache-Control', 'no-cache');
        return res.sendFile(path.join(__dirname, 'index.html'));
    }
    
    // Solo servir login.html para rutas que no son API/social y que aceptan HTML
    // B2 (v12.44.859): las rutas con '.' son ARCHIVOS, no páginas del SPA — si llegan hasta aquí
    // es que ningún montaje estático las sirvió, o sea que no existen: 404 limpio (el mismo
    // guardia que ya aplicaba el catch-all de src/routes/index.js). Antes de jubilar la línea de
    // toolbar_v16.html esta rama respondía el index a ese archivo retirado.
    if (!req.path.startsWith('/api') && !req.path.startsWith('/socket.io') && !req.path.startsWith('/uploads')) {
        const accept = req.headers.accept || '';
        if (accept.includes('text/html') && !req.path.includes('.')) {
            return res.sendFile(path.join(__dirname, 'index.html'));
        }
    }
    next();
});


// ═══ RUTAS INLINE NECESARIAS (requieren acceso directo a variables de server.js) ═══
// - /                   → SPA root (usa path.join(__dirname, 'index.html'))
// - /:eventName/registro → Registro público (usa path.basename para logos)
// Estas rutas NO pueden migrarse a módulos porque necesitan variables del scope de server.js

// --- ERROR HANDLER GLOBAL (SEC-014) ---
// Prevenir exposición de stack traces en producción
app.use((err, req, res, next) => {
    // Loguear error completo para debugging
    logger.error('Unhandled error', {
        message: err.message,
        stack: process.env.NODE_ENV !== 'production' ? err.stack : undefined,
        path: req.path,
        method: req.method,
        ip: req.ip
    });
    
    // No exponer detalles del error en producción
    const isProduction = process.env.NODE_ENV === 'production';
    
    // Manejar errores específicos
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'JSON inválido' });
    }
    
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Payload demasiado grande' });
    }
    
    if (err.message && err.message.includes('CSV')) {
        return res.status(400).json({ error: err.message });
    }
    
    // Respuesta genérica
    res.status(err.status || 500).json({
        error: isProduction ? 'Error interno del servidor' : err.message,
        ...(isProduction && { code: 'INTERNAL_ERROR' })
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ error: 'Recurso no encontrado' });
});

// ═══ BACKUP AUTOMATIZADO ═══
// v12.44.858 (auditoría 2026-12-28, A24): el planificador de respaldos arranca dentro del bloque
// «arrancar el servidor» (más abajo), junto al puerto. Antes se lanzaba al CARGAR este archivo: como
// ya se puede cargar sin arrancar (require.main === module), un simple `require` creaba un respaldo
// real a los 5 segundos en la carpeta de datos de turno y dejaba un temporizador vivo.
function iniciarPlanificadorDeRespaldos() {
    // Scheduler de backups (cada 6 horas)
    try {
        const { startBackupScheduler } = require('./src/utils/backup');
        startBackupScheduler();
        logger.info('Backup Scheduler inicializado (cada 6 horas)');
    } catch (e) {
        logger.warn('Backup Scheduler no disponible: ' + e.message);
    }
    // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): verificación periódica de que los respaldos restauran
    try {
        const { startBackupVerification } = require('./src/utils/backup');
        startBackupVerification();
        logger.info('Verificador periódico de respaldos inicializado');
    } catch (e) {
        logger.warn('Verificador de respaldos no disponible: ' + e.message);
    }
}

// L-4b (v12.44.820): migrar credenciales Twilio a cifrado en reposo (idempotente)
try {
    const { migrateTwilioSettings } = require('./src/security/encryption');
    const migTw = migrateTwilioSettings();
    if (migTw.twilio > 0) logger.info('Credenciales Twilio cifradas en settings: ' + migTw.twilio);
} catch (e) {
    logger.warn('Migración de credenciales Twilio no ejecutada: ' + e.message);
}

// Limpiar token blacklist cada 6 horas (junto con backups)
try {
    const { cleanBlacklist } = require('./src/security/jwt');
    setInterval(() => {
        const removed = cleanBlacklist();
        if (removed > 0) logger.info(`${removed} tokens expirados eliminados de blacklist`);
    }, 6 * 60 * 60 * 1000).unref(); // v12.44.852 (P11)
    logger.info('Token Blacklist cleanup scheduler iniciado');
} catch (e) {
    logger.warn('Blacklist cleanup no disponible: ' + e.message);
}

// ═══ PLUGIN ENGINE (C11-09) ═══
try {
    const { initPlugins, seedDefaultPlugins } = require('./src/engine/plugin-engine');
    seedDefaultPlugins();
    initPlugins();
    logger.info('Plugin Engine inicializado');
} catch (e) {
    logger.warn('Plugin Engine no disponible: ' + e.message);
}

// ═══ ARRANQUE DEL SERVIDOR (Auto-Port Detection) ═══
// v12.44.858 (auditoría 2026-12-28, M4): el arranque solo ocurre cuando server.js es el
// programa principal (`node server.js`, como hace docker-entrypoint.sh). Un require del
// módulo NO levanta ya el servidor: antes un simple import arrancaba la app y ocupaba
// puerto, lo que además impedía probar la política de forma aislada.
if (require.main === module) {
(async () => {
    const preferredPort = parseInt(process.env.PORT) || 3000;
    // M4: si el puerto es fijo y está ocupado, findAvailablePort rechaza con mensaje
    // claro → salir con error (el restart del orquestador reintenta). Nunca cambiar
    // de puerto por nuestra cuenta en modo fijo.
    try {
        detectedPort = await findAvailablePort(preferredPort);
    } catch (err) {
        logger.error('FATAL al asignar puerto de arranque: ' + err.message);
        try { logger.flushSync(); } catch (_) {} // volcar el log antes de morir
        process.exit(1);
        return; // (process.exit ya cortó; por claridad de flujo)
    }

    // Configurar CORS: env del usuario + orígenes locales reales del host (localhost + IPs LAN)
    // Esto elimina la configuración manual por servidor: cualquier host funciona out-of-the-box.
    const envOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    ALLOWED_ORIGINS = Array.from(new Set([
        ...envOrigins,
        ...collectLocalOrigins(detectedPort)
    ]));
    // Propagar a middleware que leyeron la lista al cargar (csrf.js)
    process.env.ALLOWED_ORIGINS = ALLOWED_ORIGINS.join(',');
    setAllowedOrigins(ALLOWED_ORIGINS);

    // Socket.io ya evalúa la política de origen en caliente (corsOriginCheck):
    // no hace falta propagarle la lista tras el arranque.

    server.listen(detectedPort, '0.0.0.0', () => {
        logger.info(`CHECK PRO V${APP_VERSION} (Enterprise Grade + Backups + Rate Limiting): Puerto ${detectedPort}`);
        logger.info(`URL: http://localhost:${detectedPort}`);
        const lanUrls = collectLocalOrigins(detectedPort)
            .filter(o => !o.includes('localhost') && !o.includes('127.0.0.1'));
        if (lanUrls.length > 0) {
            logger.info(`Acceso en red: ${lanUrls.filter(u => u.startsWith('http://')).join('  ')}`);
        }
        if (detectedPort !== preferredPort) {
            logger.warn(`Puerto original ${preferredPort} estaba ocupado. App disponible en ${detectedPort}`);
        }
    });

    // Respaldo automático (cada 6 horas): solo con el servidor arrancado de verdad.
    iniciarPlanificadorDeRespaldos();

    // ═══ GRACEFUL SHUTDOWN ═══
    const gracefulShutdown = (signal) => {
        logger.info(`${signal} recibido. Cerrando servidor...`);
        // v12.44.853 (P8): volcar el búfer de logs ANTES de salir (la escritura es asíncrona por lotes)
        
        // Detener la llegada de nuevas conexiones
        server.close(() => {
            logger.info('Servidor HTTP cerrado.');
            
            // Cerrar Socket.io
            try { io.close(); } catch(e) {}
            
            // Cerrar conexiones de BD
            try { const { db } = require('./database'); db.close(); } catch(e) {}
            // v12.44.846 (auditoría 2026-11-25, D1): también las BDs por evento, que antes quedaban
            // abiertas (archivos SQLite en modo WAL sin cerrar)
            try { require('./src/utils/database-manager').closeAllConnections(); } catch(e) {}

            // Cerrar Redis si está activo
            // v12.44.846 (auditoría 2026-11-25, D1): antes se llamaba a redis.flush() → FLUSHALL de
            // TODA la instancia de Redis al apagar. Ahora solo se cierra la conexión.
            try { const redis = require('./src/utils/redis-cache'); if (redis.isRedisAvailable()) redis.close(); } catch(e) {}
            
            // Flush de logs
            logger.info('Cleanup completado. Saliendo...');
            process.exit(0);
        });
        
        // Forzar salida después de 10s si no cierra limpiamente
        setTimeout(() => {
            logger.error('Forzando salida después de timeout');
            process.exit(1);
        }, 10000);
    };
    
    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
    
    // Capturar errores no manejados
    process.on('uncaughtException', (err) => {
        // v12.44.852 (P11): tras una excepción no capturada el estado del proceso es indefinido;
        // salir (restart: unless-stopped lo levanta limpio) en vez de seguir sirviendo a medio morir.
        logger.error('Uncaught Exception:', { message: err.message, stack: err.stack }); // escritura sincrónica (nivel error)
        logger.flushSync(); // v12.44.853 (P8): volcar el búfer de logs antes de salir
        process.exit(1);
    });
    process.on('exit', function() { try { require('./src/utils/logger').flushSync(); } catch (_) {} }); // v12.44.853 (P8): último plano
    process.on('unhandledRejection', (reason) => {
        logger.error('Unhandled Rejection:', { reason: String(reason) });
    });
})();
} // v12.44.858 (M4): cierre del guard require.main === module — importar server.js no arranca nada
