/**
 * Rutas de autenticación
 *
 * @openapi
 * tags:
 *   - name: Auth
 *     description: Autenticación, registro y recuperación de contraseña
 *
 * components:
 *   schemas:
 *     LoginRequest:
 *       type: object
 *       properties:
 *         username: { type: string, example: admin }
 *         password: { type: string, example: "123456" }
 *     AuthResponse:
 *       type: object
 *       properties:
 *         success: { type: boolean }
 *         token: { type: string }
 *         user: { type: object }
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const { body, validationResult } = require('express-validator');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { getValidId } = require('../utils/helpers');
const { schemas, validate } = require('../security/validation');
const { validatePasswordStrength } = require('../security/password-policy');
const { generateToken } = require('../security/jwt');
const { logAction, AUDIT_ACTIONS } = require('../security/audit');
const { authMiddleware } = require('../middleware/auth');
const { blacklistToken } = require('../security/jwt');
// v12.44.846 (auditoría 2026-11-25, revocación JWT): cierra las sesiones emitidas antes de un cambio de clave
const { revokeUserTokens } = require('../security/jwt');
// v12.44.857 (auditoría 2026-12-28, M9): createLimiter se importa para poder definir AQUÍ un
// limitador propio del registro, separado del de acceso (rate-limiter.js lo edita otro paquete
// de esta fase, así que el límite nuevo nace en este archivo con la fábrica existente).
const { limiters, createLimiter } = require('../middleware/rate-limiter');
// v12.44.857 (auditoría 2026-12-28, M9): el captcha aritmético ya existía para el registro
// público de asistentes (src/security/captcha.js, usado por public.routes.js). Se reutiliza el
// MISMO verificador y el MISMO almacén de tokens (un solo uso, 5 min de caducidad) para no
// inventar un segundo sistema de captcha con reglas distintas.
const { verifyCaptcha } = require('../security/captcha');

const logger = require("../utils/logger");
const router = express.Router();

// ─── v12.44.857 (auditoría 2026-12-28, M9/M10): configuración por variables de entorno ───
// La causa raíz de M9/M10b es "no hay control configurado"; los umbrales NO se dejan a fuego
// en el código: se leen de variables de entorno con estos valores por defecto.
function parseIntEnv(name, defaultValue) {
    const raw = process.env[name];
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

// M9: límite PROPIO del registro de cuentas (10 solicitudes por hora por IP por defecto),
// independiente del authLimiter (5/min) que sigue aplicando debajo a toda la ruta.
const SIGNUP_RATE_MAX = parseIntEnv('SIGNUP_RATE_MAX', 10);
const SIGNUP_RATE_WINDOW_MS = parseIntEnv('SIGNUP_RATE_WINDOW_MS', 60 * 60 * 1000);
const signupRateLimiter = createLimiter({
    windowMs: SIGNUP_RATE_WINDOW_MS,
    max: SIGNUP_RATE_MAX,
    message: { error: 'Demasiadas solicitudes de registro desde esta conexión. Inténtalo de nuevo más tarde.' }
});

// M10b: bloqueo por cuenta. Tras AUTH_LOCKOUT_MAX_ATTEMPTS fallos en una ventana de
// AUTH_LOCKOUT_WINDOW_MS, la cuenta (por nombre intentado, exista o no) queda bloqueada
// durante AUTH_LOCKOUT_DURATION_MS. Contadores EN MEMORIA del proceso (Map con limpieza
// de entradas viejas): suficientes para frenar fuerza bruta dirigida y sin escrituras en
// disco por cada intento; al reiniciar el proceso se limpia solo (peor caso: un atacante
// espera un reinicio, pero el authLimiter por IP de 5/min sigue actuando siempre).
const AUTH_LOCKOUT_MAX_ATTEMPTS = parseIntEnv('AUTH_LOCKOUT_MAX_ATTEMPTS', 8);
const AUTH_LOCKOUT_WINDOW_MS = parseIntEnv('AUTH_LOCKOUT_WINDOW_MS', 15 * 60 * 1000);
const AUTH_LOCKOUT_DURATION_MS = parseIntEnv('AUTH_LOCKOUT_DURATION_MS', 15 * 60 * 1000);
const loginFailures = new Map(); // username intentado -> { count, windowStart, lockedUntil }

function pruneLoginFailures(now) {
    // Limpieza oportunista: se ejecuta cuando el Map crece, borra entradas sin bloqueo
    // activo cuya ventana ya venció (no hay información que conservar a largo plazo).
    for (const [key, entry] of loginFailures) {
        if ((!entry.lockedUntil || entry.lockedUntil <= now) && now - entry.windowStart > AUTH_LOCKOUT_WINDOW_MS) {
            loginFailures.delete(key);
        }
    }
}

function isLoginLocked(username) {
    const entry = loginFailures.get(username);
    if (!entry) return false;
    const now = Date.now();
    return !!(entry.lockedUntil && entry.lockedUntil > now);
}

// B5 (v12.44.859): segundos que faltan para que la cuenta desbloquee; alimenta la cabecera
// Retry-After del 429 (0 si no hay bloqueo activo).
function loginLockRetryAfterSeconds(username) {
    const entry = loginFailures.get(username);
    if (!entry || !entry.lockedUntil) return 0;
    return Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 1000));
}

function registerLoginFailure(username) {
    const now = Date.now();
    let entry = loginFailures.get(username);
    // Si la ventana anterior venció, el conteo empieza de cero (ventana deslizante simple).
    if (!entry || now - entry.windowStart > AUTH_LOCKOUT_WINDOW_MS) {
        entry = { count: 0, windowStart: now, lockedUntil: 0 };
    }
    entry.count += 1;
    if (entry.count >= AUTH_LOCKOUT_MAX_ATTEMPTS) {
        entry.lockedUntil = now + AUTH_LOCKOUT_DURATION_MS;
        entry.count = 0; // al expirar el bloqueo la cuenta arranca limpia
        entry.windowStart = now;
    }
    loginFailures.set(username, entry);
    if (loginFailures.size > 10000) pruneLoginFailures(now);
}

function clearLoginFailures(username) {
    loginFailures.delete(username);
}

// M9: interruptor de registro. Guardado en la tabla `settings` (clave-valor, el mismo
// patrón que usan settings.routes.js y schema.js) con la clave 'signup_enabled'. POR
// DEFECTO ENCENDIDO: si la fila no existe (o llega vacía) el registro funciona, tal
// como exige el hallazgo. Un ADMIN lo conmuta con PUT /api/settings (ruta genérica ya
// existente) sin cambios nuevos en settings.routes.js.
function isSignupEnabled() {
    try {
        const row = db.prepare("SELECT setting_value FROM settings WHERE setting_key = 'signup_enabled'").get();
        if (!row || row.setting_value === null || row.setting_value === undefined || String(row.setting_value).trim() === '') return true;
        const value = String(row.setting_value).trim().toLowerCase();
        return !(['false', '0', 'off', 'no', 'disabled'].includes(value));
    } catch (_) {
        return true; // si la tabla no está lista, no bloqueamos el registro
    }
}

// M10c: códigos TOTP de UN SOLO USO en el acceso. Antes `speakeasy.totp.verify({window:1})`
// aceptaba el mismo código durante ~90 s y un código interceptado servía dos veces. Ahora,
// tras verificar con la MISMA ventana bilateral (comportamiento idéntico para el usuario),
// se guarda una marca usuario+contador- temporal; si el mismo contador ya consumió un
// código con éxito, se rechaza. Limpieza oportunista: la marca solo necesita vivir mientras
// el código siga siendo matemáticamente válido (ventana ±1 → ~90 s; margen por si acaso).
const usedTotpCounters = new Map(); // "userId:contador" -> instante de consumo
const TOTP_USED_TTL_MS = 120 * 1000;
function verifyTotpSingleUse(userId, secretBase32, token, windowSlots) {
    const speakeasy = require('speakeasy');
    const window = Number.isInteger(windowSlots) ? windowSlots : 1;
    // verifyDelta con la misma ventana bilateral que el código antiguo: acepta exactamente
    // los mismos códigos y, además, dice QUÉ contador coincidió para poder consumirlo.
    const delta = speakeasy.totp.verifyDelta({ secret: secretBase32, encoding: 'base32', token: String(token || ''), window });
    if (!delta) return { valid: false, reason: 'invalid' };
    const currentCounter = Math.floor(Date.now() / 1000 / 30);
    const matchedCounter = currentCounter + delta.delta;
    const key = userId + ':' + matchedCounter;
    if (usedTotpCounters.has(key)) return { valid: false, reason: 'used' };
    usedTotpCounters.set(key, Date.now());
    if (usedTotpCounters.size > 5000) {
        const now = Date.now();
        for (const [k, ts] of usedTotpCounters) {
            if (now - ts > TOTP_USED_TTL_MS) usedTotpCounters.delete(k);
        }
    }
    return { valid: true };
}

// C-8 (v12.44.820): escape HTML para plantillas de correo generadas server-side
const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// C-6 (v12.44.820): el código de recuperación de 6 dígitos NUNCA se almacena en claro.
// Se guarda su HMAC-SHA256 firmado con JWT_SECRET: determinista (permite buscarlo por
// índice sin revelarlo) e irreversible ante robo de la BD (sin el secreto no hay tabla
// precomputada posible). El limiter.auth (50/ventana) acota el espacio de prueba.
let resetCodeSecretWarned = false;
function hashCodeResetCode(code) {
    const secret = process.env.JWT_SECRET;
    if (!secret && !resetCodeSecretWarned) {
        resetCodeSecretWarned = true;
        logger.warn('[AUTH] JWT_SECRET no definida: hash de códigos de recuperación con secreto débil (solo desarrollo)');
    }
    return require('crypto').createHmac('sha256', secret || 'check-dev-insecure').update('pwreset:' + code).digest('hex');
}

// C-6: contabiliza un intento fallido y mata el código a los 5 (contra fuerza bruta
// dirigida a un usuario concreto). Devuelve true si el código quedó invalidado.
function registerResetAttempt(resetId) {
    try {
        const row = db.prepare("SELECT attempts FROM password_resets WHERE id = ?").get(resetId);
        if (!row) return false;
        const attempts = (row.attempts || 0) + 1;
        if (attempts >= 5) {
            db.prepare("UPDATE password_resets SET attempts = ?, used = 1 WHERE id = ?").run(attempts, resetId);
            return true;
        }
        db.prepare("UPDATE password_resets SET attempts = ? WHERE id = ?").run(attempts, resetId);
    } catch (_) {}
    return false;
}

// v12.44.846 (auditoría 2026-11-25, S10c): cuenta a la que se dedica un código de recuperación.
// Lee `username` o `email` del cuerpo y lo normaliza igual que se guardan en users.username y en
// password_resets.email (sin espacios y en minúsculas). Devuelve '' si no viene ninguno o si el
// campo viene vacío o sin ser texto: en esos casos la ruta responde 400. Si viene `username`, manda
// sobre `email` (misma prioridad que el código de abajo), de modo que ambos coinciden siempre.
function getResetTargetUsername(body) {
    if (!body || typeof body !== 'object') return '';
    for (const field of ['username', 'email']) {
        if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
        const value = body[field];
        if (typeof value !== 'string') return '';
        const normalized = value.trim().toLowerCase();
        return normalized.length > 0 && normalized.length <= 254 ? normalized : '';
    }
    return '';
}

/**
 * @openapi
 * /api/login:
 *   post:
 *     tags: [Auth]
 *     summary: Iniciar sesión
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username: { type: string }
 *               password: { type: string }
 *     responses:
 *       200:
 *         description: Login exitoso, devuelve token JWT
 *       400:
 *         description: Credenciales inválidas
 */
// v12.44.857 (auditoría 2026-12-28, M10a/b/c/d): handler NUEVO del login. Cambios frente al
// original (que se conserva intacto como loginRouteLegacy, sin montar):
//  - M10a: usuario inexistente y contraseña errónea devuelven EXACTAMENTE el mismo mensaje
//    ("Usuario o contraseña incorrectos") y el mismo código 401; el estado PENDING/SUSPENDED
//    solo se informa DESPUÉS de una contraseña correcta (antes se consultaba antes de la
//    contraseña y delataba que la cuenta existía y en qué estado estaba).
//  - M10b: bloqueo por cuenta tras AUTH_LOCKOUT_MAX_ATTEMPTS fallos (ver config arriba),
//    respondiendo 429 con un mensaje que no dice si la contraseña era correcta.
//  - M10c: el código 2FA verificado con éxito queda consumido (verifyTotpSingleUse).
//  - M10d: el log "[AUTH] Password match: true/false" ya no se escribe (ver más abajo).
function loginRoute(req, res) {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: errors.array()[0].msg });
    try {
        const v = validate(schemas.login, req.body);
        if (!v.valid) return res.status(400).json({ success: false, errors: v.errors });

        let { username } = v.data;
        const { password } = v.data;
        username = username ? username.toLowerCase() : '';

        // M10b: el bloqueo se comprueba ANTES de mirar la base de datos y cuenta también
        // para usuarios inexistentes (así sondear cuentas no revela nada por el tiempo
        // de respuesta ni por los mensajes).
        if (isLoginLocked(username)) {
            logger.warn(`[AUTH] Cuenta bloqueada temporalmente por intentos fallidos: ${username}`);
            logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'account_locked' });
            // B5 (v12.44.859): el 429 del bloqueo lleva Retry-After en segundos
            res.set('Retry-After', String(loginLockRetryAfterSeconds(username)));
            return res.status(429).json({
                success: false,
                message: 'Demasiados intentos fallidos de acceso. Por seguridad, esta cuenta queda bloqueada temporalmente. Inténtalo de nuevo más tarde.'
            });
        }

        logger.info(`[AUTH] Intento de login: ${username}`);

        const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username);

        if (!row) {
            logger.warn(`[AUTH] Usuario no encontrado: ${username}`);
            registerLoginFailure(username);
            logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'user_not_found' });
            // M10a: mismo mensaje y código que para contraseña errónea (ver el else final).
            return res.status(401).json({ success: false, message: 'Usuario o contraseña incorrectos' });
        }

        logger.info(`[AUTH] Usuario encontrado: ${row.username}, status: ${row.status}`);

        // M10d (2026-12-28): el resultado de la comparación ya NO se registra — el log
        // "[AUTH] Password match: …" decía en la consola si la contraseña coincidió y
        // esa información no debe existir fuera del flujo de la propia petición.
        const passwordMatch = bcrypt.compareSync(password, row.password);

        // M10a: el estado de la cuenta SOLO se informa con contraseña correcta
        // (necesario para que quien espera aprobación sepa que debe esperar).
        if (passwordMatch && row.status !== 'APPROVED') {
            logger.warn(`[AUTH] Usuario no aprobado: ${username}`);
            return res.status(401).json({ success: false, message: 'Cuenta no aprobada' });
        }

        // F2 (2026-08): verificación TOTP obligatoria si el usuario activó 2FA
        if (passwordMatch && row.totp_enabled === 1) {
            const totpToken = String(req.body.totp_token || '').trim();
            if (!totpToken) {
                return res.status(401).json({ success: false, requires2FA: true, message: 'Código 2FA requerido' });
            }
            // M10c: verificación con la misma ventana (window:1) pero consumo de un solo uso
            const totpResult = verifyTotpSingleUse(row.id, row.totp_secret, totpToken, 1);
            if (!totpResult.valid) {
                // M10b: un código erróneo o reutilizado también alimenta el bloqueo por
                // cuenta (es fuerza bruta dirigida al factor segundo).
                registerLoginFailure(username);
                logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: totpResult.reason === 'used' ? 'replayed_2fa' : 'invalid_2fa' });
                return res.status(401).json({ success: false, requires2FA: true, message: 'Código 2FA inválido' });
            }
        }

        if (passwordMatch) {
            // M10b: el acceso correcto limpia el historial de fallos de la cuenta
            clearLoginFailures(username);
            const token = generateToken({
                userId: row.id,
                username: row.username,
                role: row.role
            });

            logAction(req, AUDIT_ACTIONS.LOGIN, { username: row.username, role: row.role });

            return res.json({
                success: true,
                token,
                userId: row.id,
                role: row.role,
                username: row.username
            });
        }

        registerLoginFailure(username);
        logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'wrong_password' });
        // M10a: idéntico al caso "usuario no encontrado" en mensaje y código HTTP.
        return res.status(401).json({ success: false, message: 'Usuario o contraseña incorrectos' });
    } catch (error) {
        logger.error('[AUTH] Critical Error during login:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor' });
    }
}

// v12.44.857 (auditoría 2026-12-28, M10): handler ORIGINAL del login. Se conserva íntegro
// y SIN montar por la regla de no borrado (referencia y comparación de comportamiento);
// delata la existencia de cuentas (estado antes de la contraseña), registra
// "Password match" en el log y permite reutilizar un código 2FA. NO usar en producción.
// eslint-disable-next-line no-unused-vars
function loginRouteLegacy(req, res) {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, error: errors.array()[0].msg });
    // ... existing login logic
    try {
        const v = validate(schemas.login, req.body);
        if (!v.valid) return res.status(400).json({ success: false, errors: v.errors });

        let { username, password } = v.data;
        username = username ? username.toLowerCase() : '';

        logger.info(`[AUTH] Intento de login: ${username}`);

        const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username);

        if (!row) {
            logger.warn(`[AUTH] Usuario no encontrado: ${username}`);
            logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'user_not_found' });
            return res.status(401).json({ success: false, message: 'Credenciales inválidas' });
        }

        logger.info(`[AUTH] Usuario encontrado: ${row.username}, status: ${row.status}`);

        if (row.status !== 'APPROVED') {
            logger.warn(`[AUTH] Usuario no aprobado: ${username}`);
            return res.status(401).json({ success: false, message: 'Cuenta no aprobada' });
        }

        const passwordMatch = bcrypt.compareSync(password, row.password);
        logger.info(`[AUTH] Password match: ${passwordMatch}`);

        // F2 (2026-08): verificación TOTP obligatoria si el usuario activó 2FA
        if (passwordMatch && row.totp_enabled === 1) {
            const totpToken = String(req.body.totp_token || '').trim();
            if (!totpToken) {
                return res.status(401).json({ success: false, requires2FA: true, message: 'Código 2FA requerido' });
            }
            const totpOk = require('speakeasy').totp.verify({ secret: row.totp_secret, encoding: 'base32', token: totpToken, window: 1 });
            if (!totpOk) {
                logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'invalid_2fa' });
                return res.status(401).json({ success: false, requires2FA: true, message: 'Código 2FA inválido' });
            }
        }

        if (passwordMatch) {
            const token = generateToken({
                userId: row.id,
                username: row.username,
                role: row.role
            });

            logAction(req, AUDIT_ACTIONS.LOGIN, { username: row.username, role: row.role });

            res.json({
                success: true,
                token,
                userId: row.id,
                role: row.role,
                username: row.username
            });
        } else {
            logAction(req, AUDIT_ACTIONS.LOGIN_FAILED, { username, reason: 'wrong_password' });
            res.status(401).json({ success: false, message: 'Credenciales inválidas' });
        }
    } catch (error) {
        logger.error('[AUTH] Critical Error during login:', error);
        res.status(500).json({ success: false, message: 'Error interno del servidor' });
    }
}

// BLOQUE RETIRADO (v12.44.859, B5): el authLimiter (5/min por dirección) ya no se monta en el
// login — bloqueaba a la sexta persona de una misma red que entrara a la vez. El tope fino por
// dirección del acceso es ahora limiters.login (10/min) y lo monta server.js junto al `auth`
// (50/15 min); la fuerza bruta por cuenta sigue cortada por el bloqueo de más arriba (8 fallos
// en 15 minutos, reiniciado al acertar). El authLimiter se queda para signup, setup/admin y
// delete-account, que siguen estrictos (5/min por dirección).
// router.post('/login', limiters.authLimiter,
//     body('username').isString().trim().notEmpty().withMessage('Usuario requerido'),
//     body('password').isString().notEmpty().withMessage('Contraseña requerida'),
//     loginRoute);
router.post('/login',
    body('username').isString().trim().notEmpty().withMessage('Usuario requerido'),
    body('password').isString().notEmpty().withMessage('Contraseña requerida'),
    loginRoute);

/**
 * @openapi
 * /api/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Cerrar sesión (revocar token)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Sesión cerrada }
 */
// v12.44.857 (auditoría 2026-12-28, M10e): handler NUEVO del logout. El cierre de sesión
// se audita con la constante AUDIT_ACTIONS.LOGOUT (ya existente en src/security/audit.js):
// antes se escribía acción LOGIN con details.action='logout', lo que ensuciaba la
// bitácora de accesos (los reportes de LOGIN contaban también cierres de sesión).
function logoutRoute(req, res) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        blacklistToken(token);
    }
    logAction(req, AUDIT_ACTIONS.LOGOUT, { username: req.user?.username });
    res.json({ success: true, message: 'Sesión cerrada' });
}

// v12.44.857 (auditoría 2026-12-28, M10e): handler ORIGINAL del logout, se conserva sin
// montar por la regla de no borrado. Su defecto: audita el cierre como LOGIN.
// eslint-disable-next-line no-unused-vars
function logoutRouteLegacy(req, res) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        blacklistToken(token);
    }
    logAction(req, AUDIT_ACTIONS.LOGIN, { username: req.user?.username, action: 'logout' });
    res.json({ success: true, message: 'Sesión cerrada' });
}

router.post('/logout', authMiddleware(), logoutRoute);

/**
 * @openapi
 * /api/signup:
 *   post:
 *     tags: [Auth]
 *     summary: Registrar nuevo usuario
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               username: { type: string }
 *               password: { type: string }
 *               display_name: { type: string }
 *     responses:
 *       201: { description: Usuario creado }
 *       400: { description: Error de validación }
 */
// v12.44.857 (auditoría 2026-12-28, M9): estado del registro consultable SIN sesión desde
// la pantalla de acceso. Se crea este endpoint público pequeño porque GET /api/settings
// exige sesión ADMIN (authMiddleware(['ADMIN'])) y no es opción para el login; es la
// opción más simple y segura: expone solo un booleano derivado del ajuste y la marca
// fija de captcha, nunca el resto de ajustes.
router.get('/signup/status', (req, res) => {
    res.json({ enabled: isSignupEnabled(), captcha_required: true });
});

// v12.44.857 (auditoría 2026-12-28, M9): handler ORIGINAL del signup, se conserva íntegro
// y SIN montar por la regla de no borrado. Su hueco: no pedía captcha ni conocía el
// interruptor signup_enabled, así que cualquiera podía fabricar cuentas PENDING a ritmo
// del authLimiter (5/min por IP). NO usar en producción.
// eslint-disable-next-line no-unused-vars
function signupRouteLegacy(req, res) {
    const v = validate(schemas.signup, req.body);
    if (!v.valid) return res.status(400).json({ errors: v.errors });

    const { username, password, display_name } = v.data;

    // L-1A.3 (v12.44.818): aceptación de Términos y Política de Tratamiento obligatoria
    // (Ley 1581 arts. 8-9). Se registra como evidencia en consent_logs.
    const acceptedTerms = req.body.accepted_terms === true || req.body.accepted_terms === 'true';
    if (!acceptedTerms) {
        return res.status(400).json({ errors: ['Debes aceptar los Términos del Servicio y la Política de Tratamiento de Datos Personales'] });
    }

    // v12.44.802 (cierra hueco): se ignora el role que envíe el cliente.
    // Toda cuenta nueva nace PRODUCTOR; el rol real lo asigna un admin
    // desde el panel de usuarios. Nunca se auto-asigna ADMIN vía signup.
    const role = 'PRODUCTOR';

    // v12.44.802: política de contraseñas (rechaza las expuestas en el repo)
    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) return res.status(400).json({ errors: pwCheck.errors });

    try {
        const id = getValidId('users');
        const hashedPassword = bcrypt.hashSync(password, 10);
        db.prepare("INSERT INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(id, username.toLowerCase(), hashedPassword, role, 'PENDING', display_name, new Date().toISOString());

        logAction(req, AUDIT_ACTIONS.USER_CREATED, { username, role });

        // L-1A.3 (v12.44.818): evidencia de la aceptación de T&C + Política de Tratamiento
        try {
            const { sha256Hex } = require('../utils/privacy');
            const tosText = 'Términos del Servicio y Política de Tratamiento de Datos Personales de Check Pro (versión 2026-09, plantilla legal — ver /legal/terminos y /legal/privacidad)';
            db.prepare(`INSERT INTO consent_logs (id, guest_id, event_id, consent_type, consent_given, consent_text, ip_address, user_agent)
                        VALUES (?, ?, 'PLATFORM', 'platform_tos', 1, ?, ?, ?)`)
              .run(uuidv4(), id, `[sha256:${sha256Hex(tosText)}] ${tosText}`, req.ip || '', req.get('User-Agent') || null);
        } catch (_) {}

        res.json({ success: true, message: 'Solicitud enviada. Un administrador debe aprobar tu acceso.' });
    } catch (e) {
        if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Este email ya está registrado' });
        res.status(500).json({ error: 'Error al crear la cuenta' });
    }
}

// v12.44.857 (auditoría 2026-12-28, M9): handler NUEVO del signup. Mantiene TODO el
// comportamiento previo (validación por esquema, T&C obligatorios, rol forzado a
// PRODUCTOR, política de contraseñas, nacimiento PENDING, evidencia de consentimiento)
// y añade, en este orden: interruptor signup_enabled (403 si está apagado) y captcha
// aritmético obligatorio (reutiliza verifyCaptcha de src/security/captcha.js, el mismo
// almacén de un solo uso que el registro público de asistentes).
function signupRoute(req, res) {
    // M9: interruptor del administrador. Ajuste 'signup_enabled' en la tabla settings
    // (por defecto ENCENDIDO: sin fila el registro funciona).
    if (!isSignupEnabled()) {
        return res.status(403).json({
            success: false,
            error: 'El registro de nuevos usuarios está desactivado. Pide acceso a un administrador.'
        });
    }

    const v = validate(schemas.signup, req.body);
    if (!v.valid) return res.status(400).json({ errors: v.errors });

    const { username, password, display_name } = v.data;

    // L-1A.3 (v12.44.818): aceptación de Términos y Política de Tratamiento obligatoria
    // (Ley 1581 arts. 8-9). Se registra como evidencia en consent_logs.
    const acceptedTerms = req.body.accepted_terms === true || req.body.accepted_terms === 'true';
    if (!acceptedTerms) {
        return res.status(400).json({ errors: ['Debes aceptar los Términos del Servicio y la Política de Tratamiento de Datos Personales'] });
    }

    // M9: captcha obligatorio. Los campos no están en schemas.signup (validation.js no es
    // archivo de este paquete), así que se validan a mano aquí: deben llegar como texto.
    // La respuesta lleva captcha_failed:true para que el frontal pida otro desafío
    // (GET /api/captcha) — el token se consume también con respuesta errónea.
    const captchaToken = typeof req.body.captcha_token === 'string' ? req.body.captcha_token.trim() : '';
    const captchaAnswer = typeof req.body.captcha_answer === 'string' ? req.body.captcha_answer.trim() : '';
    if (!captchaToken || !captchaAnswer) {
        return res.status(400).json({ success: false, captcha_failed: true, error: 'Falta el desafío anti-robots: resuelve la pregunta para solicitar el registro.' });
    }
    const captchaCheck = verifyCaptcha(captchaToken, captchaAnswer);
    if (!captchaCheck.valid) {
        return res.status(400).json({ success: false, captcha_failed: true, error: 'Verificación anti-robots inválida o expirada. Solicita un desafío nuevo e inténtalo de nuevo.' });
    }

    // v12.44.802 (cierra hueco): se ignora el role que envíe el cliente.
    // Toda cuenta nueva nace PRODUCTOR; el rol real lo asigna un admin
    // desde el panel de usuarios. Nunca se auto-asigna ADMIN vía signup.
    const role = 'PRODUCTOR';

    // v12.44.802: política de contraseñas (rechaza las expuestas en el repo)
    const pwCheck = validatePasswordStrength(password);
    if (!pwCheck.valid) return res.status(400).json({ errors: pwCheck.errors });

    try {
        const id = getValidId('users');
        const hashedPassword = bcrypt.hashSync(password, 10);
        db.prepare("INSERT INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(id, username.toLowerCase(), hashedPassword, role, 'PENDING', display_name, new Date().toISOString());

        logAction(req, AUDIT_ACTIONS.USER_CREATED, { username, role });

        // L-1A.3 (v12.44.818): evidencia de la aceptación de T&C + Política de Tratamiento
        try {
            const { sha256Hex } = require('../utils/privacy');
            const tosText = 'Términos del Servicio y Política de Tratamiento de Datos Personales de Check Pro (versión 2026-09, plantilla legal — ver /legal/terminos y /legal/privacidad)';
            db.prepare(`INSERT INTO consent_logs (id, guest_id, event_id, consent_type, consent_given, consent_text, ip_address, user_agent)
                        VALUES (?, ?, 'PLATFORM', 'platform_tos', 1, ?, ?, ?)`)
              .run(uuidv4(), id, `[sha256:${sha256Hex(tosText)}] ${tosText}`, req.ip || '', req.get('User-Agent') || null);
        } catch (_) {}

        res.json({ success: true, message: 'Solicitud enviada. Un administrador debe aprobar tu acceso.' });
    } catch (e) {
        if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Este email ya está registrado' });
        res.status(500).json({ error: 'Error al crear la cuenta' });
    }
}

// M9: limitador PROPIO del registro (10/hora por IP por defecto, configurable con
// SIGNUP_RATE_MAX / SIGNUP_RATE_WINDOW_MS) por delante del authLimiter existente
// (5/min), que se conserva: son capas independientes (ráfagas vs. volumen horario).
router.post('/signup', signupRateLimiter, limiters.authLimiter, signupRoute);

// v12.44.857 (auditoría 2026-12-28, M10a): handler NUEVO de solicitud de recuperación.
// La respuesta es IDÉNTICA exista o no el email ("Si el email existe, recibirás un código
// de recuperación"): la versión antigua contestaba "Código enviado por email" solo cuando
// la cuenta existía y eso delataba qué correos están registrados. El envío real del
// correo y todo lo demás se conserva igual.
function passwordResetRequestRoute(req, res) {
    try {
        const v = validate(schemas.passwordResetRequest, req.body);
        if (!v.valid) return res.status(400).json({ errors: v.errors });

        const { username } = v.data;
        const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username.toLowerCase());
        if (!user) return res.json({ success: true, message: 'Si el email existe, recibirás un código de recuperación' });

        // v12.44.846 (auditoría 2026-11-25, S10 — código de recuperación): antes
        // `String(Math.floor(100000 + Math.random() * 900000))`. Math.random() NO es criptográfico:
        // sus salidas son predecibles para quien observa unas cuantas. crypto.randomInt sale del
        // generador seguro del sistema, sin sesgo de redondeo; rango [100000, 1000000) = 6 dígitos.
        const code = String(require('crypto').randomInt(100000, 1000000));
        const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        // C-6 (v12.44.820): hash del código + email ligado + un solo código activo por usuario
        db.prepare("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0").run(user.id);
        db.prepare("INSERT INTO password_resets (id, user_id, code, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(getValidId('password_resets'), user.id, hashCodeResetCode(code), user.username.toLowerCase(), expires, new Date().toISOString());

        let emailSent = false;
        try {
            const emailService = global.emailService;
            if (emailService && typeof emailService.sendEmail === 'function') {
                const html = '<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:20px;background:linear-gradient(135deg,#7c3aed,#3b82f6);border-radius:12px;color:#fff;text-align:center">' +
                    '<h2 style="margin:0 0 10px;font-size:20px">Recuperación de Contraseña</h2>' +
                    '<p style="font-size:14px;opacity:0.9;margin:0 0 20px">Tu código de verificación es:</p>' +
                    '<div style="font-size:36px;font-weight:bold;letter-spacing:8px;background:rgba(255,255,255,0.2);padding:15px;border-radius:8px;margin:0 auto 20px;display:inline-block">' + code + '</div>' +
                    '<p style="font-size:12px;opacity:0.7;margin:0">Válido por 30 minutos</p>' +
                    '<div style="margin-top:20px;padding-top:15px;border-top:1px solid rgba(255,255,255,0.2);font-size:10px;opacity:0.5">Check Pro - Smart Eventos</div></div>';
                emailService.sendEmail({ to: user.username, subject: 'Código de recuperación - Check Pro', html: html, eventId: null })
                    .then(function() { emailSent = true; }).catch(function(err) { logger.error('[PASSWORD_RESET] Error email:', err.message); });
                emailSent = true;
            }
        } catch(e) { logger.error('[PASSWORD_RESET] Error sending email:', e.message); }

        // M10a: la RESPUESTA ya no depende de emailSent (mensaje único para todos, no se
        // delata si la cuenta existe); el resultado del envío queda como evidencia en el
        // log operativo, que es de uso interno y no se expone al cliente.
        logger.info('[PASSWORD_RESET] Solicitud procesada; envío de correo realizado: ' + (emailSent ? 'sí' : 'no'));
        res.json({ success: true, message: 'Si el email existe, recibirás un código de recuperación' });
    } catch(err) { logger.error('[PASSWORD_RESET] Error:', err.message); res.status(500).json({ error: 'Error al procesar solicitud' }); }
}

// v12.44.857 (auditoría 2026-12-28, M10a): handler ORIGINAL de solicitud de recuperación,
// se conserva sin montar por la regla de no borrado. Su defecto: el mensaje variaba según
// existiera la cuenta ("Código enviado por email" / "Código generado...") y delataba
// registros. NO usar en producción.
// eslint-disable-next-line no-unused-vars
function passwordResetRequestRouteLegacy(req, res) {
    try {
        const v = validate(schemas.passwordResetRequest, req.body);
        if (!v.valid) return res.status(400).json({ errors: v.errors });

        const { username } = v.data;
        const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username.toLowerCase());
        if (!user) return res.json({ success: true, message: 'Si el email existe, recibirás un código de recuperación' });

        const code = String(require('crypto').randomInt(100000, 1000000));
        const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString();
        db.prepare("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0").run(user.id);
        db.prepare("INSERT INTO password_resets (id, user_id, code, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(getValidId('password_resets'), user.id, hashCodeResetCode(code), user.username.toLowerCase(), expires, new Date().toISOString());

        let emailSent = false;
        try {
            const emailService = global.emailService;
            if (emailService && typeof emailService.sendEmail === 'function') {
                const html = '<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:20px;background:linear-gradient(135deg,#7c3aed,#3b82f6);border-radius:12px;color:#fff;text-align:center">' +
                    '<h2 style="margin:0 0 10px;font-size:20px">Recuperación de Contraseña</h2>' +
                    '<p style="font-size:14px;opacity:0.9;margin:0 0 20px">Tu código de verificación es:</p>' +
                    '<div style="font-size:36px;font-weight:bold;letter-spacing:8px;background:rgba(255,255,255,0.2);padding:15px;border-radius:8px;margin:0 auto 20px;display:inline-block">' + code + '</div>' +
                    '<p style="font-size:12px;opacity:0.7;margin:0">Válido por 30 minutos</p>' +
                    '<div style="margin-top:20px;padding-top:15px;border-top:1px solid rgba(255,255,255,0.2);font-size:10px;opacity:0.5">Check Pro - Smart Eventos</div></div>';
                emailService.sendEmail({ to: user.username, subject: 'Código de recuperación - Check Pro', html: html, eventId: null })
                    .then(function() { emailSent = true; }).catch(function(err) { logger.error('[PASSWORD_RESET] Error email:', err.message); });
                emailSent = true;
            }
        } catch(e) { logger.error('[PASSWORD_RESET] Error sending email:', e.message); }

        res.json({ success: true, message: emailSent ? 'Código enviado por email' : 'Código generado (configura SMTP para envio automatico)' });
    } catch(err) { logger.error('[PASSWORD_RESET] Error:', err.message); res.status(500).json({ error: 'Error al procesar solicitud' }); }
}

router.post('/password-reset-request', passwordResetRequestRoute);

router.post('/verify-reset-code', (req, res) => {
    const v = validate(schemas.verifyResetCode, req.body);
    if (!v.valid) return res.status(400).json({ errors: v.errors });

    // v12.44.846 (auditoría 2026-11-25, S10c): guard — sin username/email la rama `else` de abajo
    // buscaba el código entre TODAS las solicitudes activas y jamás llamaba a registerResetAttempt():
    // probando códigos sin identificar la cuenta se evadía el bloqueo de 5 intentos. Ahora falta el
    // dato → 400, y la rama sin usuario queda inalcanzable.
    if (!getResetTargetUsername(req.body)) {
        return res.status(400).json({ success: false, error: 'Indica el email de la cuenta para verificar el código' });
    }

    // C-6 (v12.44.820): comparación contra hash HMAC + contador de intentos (máx 5).
    // `username` es opcional: si el wizard lo envía, el código se liga a ese usuario y los
    // intentos fallidos se contabilizan contra ese código concreto.
    const { code } = v.data;
    const username = String(req.body.username || req.body.email || '').trim().toLowerCase();
    const codeHash = hashCodeResetCode(code);
    let reset;
    if (username) {
        reset = db.prepare("SELECT * FROM password_resets WHERE code = ? AND used = 0 AND expires_at > ? AND email = ?")
          .get(codeHash, new Date().toISOString(), username);
        if (!reset) {
            const active = db.prepare("SELECT id FROM password_resets WHERE used = 0 AND expires_at > ? AND email = ? ORDER BY created_at DESC").get(new Date().toISOString(), username);
            if (active && registerResetAttempt(active.id)) {
                return res.status(400).json({ success: false, error: 'Demasiados intentos fallidos: solicita un código nuevo' });
            }
        }
    } else {
        reset = db.prepare("SELECT * FROM password_resets WHERE code = ? AND used = 0 AND expires_at > ?")
          .get(codeHash, new Date().toISOString());
    }

    if (!reset) {
        return res.status(400).json({ success: false, error: 'Código inválido o expirado' });
    }

    res.json({ success: true, valid: true });
});

router.post('/reset-password', (req, res) => {
    const v = validate(schemas.resetPassword, req.body);
    if (!v.valid) return res.status(400).json({ errors: v.errors });

    // v12.44.846 (auditoría 2026-11-25, S10c): guard — sin username/email el código se aceptaba
    // para la cuenta que fuera y nunca se contaban intentos (ver verify-reset-code). Ahora falta
    // el dato → 400, y la rama sin usuario queda inalcanzable.
    const resetTarget = getResetTargetUsername(req.body);
    if (!resetTarget) {
        return res.status(400).json({ error: 'Indica el email de la cuenta para restablecer la contraseña' });
    }

    const { code, new_password } = v.data;

    // v12.44.802: la nueva contraseña no puede ser una de las expuestas
    const pwCheck = validatePasswordStrength(new_password);
    if (!pwCheck.valid) return res.status(400).json({ errors: pwCheck.errors });

    // C-6 (v12.44.820): hash HMAC + intentos + ligado opcional al email solicitado
    const username = String(req.body.username || req.body.email || '').trim().toLowerCase();
    const codeHash = hashCodeResetCode(code);
    let reset;
    if (username) {
        reset = db.prepare("SELECT * FROM password_resets WHERE code = ? AND used = 0 AND expires_at > ? AND email = ?")
          .get(codeHash, new Date().toISOString(), username);
        if (!reset) {
            const active = db.prepare("SELECT id FROM password_resets WHERE used = 0 AND expires_at > ? AND email = ? ORDER BY created_at DESC").get(new Date().toISOString(), username);
            if (active && registerResetAttempt(active.id)) {
                return res.status(400).json({ error: 'Demasiados intentos fallidos: solicita un código nuevo' });
            }
        }
    } else {
        reset = db.prepare("SELECT * FROM password_resets WHERE code = ? AND used = 0 AND expires_at > ?")
          .get(codeHash, new Date().toISOString());
    }

    if (!reset) {
        return res.status(400).json({ error: 'Código inválido o expirado' });
    }

    // v12.44.846 (auditoría 2026-11-25, S10c): el código solo sirve para el usuario indicado. El
    // dueño del código (password_resets.user_id) tiene que ser la cuenta con ese email; si no
    // coincide se responde lo mismo que para un código inválido, sin revelar nada.
    const targetUser = db.prepare("SELECT id FROM users WHERE username = ?").get(resetTarget);
    if (!targetUser || targetUser.id !== reset.user_id) {
        return res.status(400).json({ error: 'Código inválido o expirado' });
    }

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(reset.user_id);
    if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    const hashedPassword = bcrypt.hashSync(new_password, 10);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashedPassword, user.id);
    // v12.44.846 (auditoría 2026-11-25, revocación JWT): resetear la clave cierra todas las sesiones
    // abiertas de la cuenta — los tokens emitidos antes de este instante dejan de valer.
    revokeUserTokens(user.id);
    db.prepare("UPDATE password_resets SET used = 1 WHERE id = ?").run(reset.id);

    logAction(req, AUDIT_ACTIONS.USER_PASSWORD_CHANGED, { userId: user.id });

    res.json({ success: true, message: 'Contraseña actualizada exitosamente' });
});

/**
 * @openapi
 * /api/me:
 *   get:
 *     tags: [Auth]
 *     summary: Obtener perfil del usuario actual
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Datos del usuario }
 *       401: { description: No autenticado }
 */
router.get('/me', authMiddleware(), (req, res) => {
    try {
        const user = db.prepare("SELECT id, username, display_name, phone, role, status, group_id FROM users WHERE id = ?").get(req.userId);
        if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
        
        // Obtener grupos del usuario
        const groups = db.prepare(`
            SELECT g.id, g.name FROM groups g
            JOIN group_users gu ON gu.group_id = g.id
            WHERE gu.user_id = ?
        `).all(req.userId);
        
        // Formatear para el frontend
        res.json({
            id: user.id,
            username: user.username,
            name: user.display_name || user.username,
            role: user.role,
            phone: user.phone || '',
            email: user.username,
            status: user.status,
            group_id: user.group_id,
            groups: groups
        });
    } catch (e) {
        res.status(500).json({ error: 'Error al obtener perfil' });
    }
});

// GET /api/me/export — Portabilidad de datos del usuario de plataforma (ARCO, Ley 1581)
// L-1A/L-3 (v12.44.818): el titular puede descargar sus propios datos y consentimientos.
router.get('/me/export', authMiddleware(), (req, res) => {
    try {
        const user = db.prepare("SELECT id, username, display_name, phone, role, status, group_id, created_at FROM users WHERE id = ?").get(req.userId);
        if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
        let consents = [];
        try {
            consents = db.prepare("SELECT consent_type, consent_given, consent_text, ip_address, created_at FROM consent_logs WHERE guest_id = ? ORDER BY created_at DESC").all(req.userId);
        } catch (_) {}
        res.setHeader('Content-Disposition', 'attachment; filename="mis-datos-checkpro.json"');
        res.json({
            exported_at: new Date().toISOString(),
            format: 'Ley 1581 / GDPR portability (self-service)',
            user: user,
            consents: consents
        });
    } catch (e) { res.status(500).json({ error: 'Error al exportar datos' }); }
});

// PUT /api/me/email - Cambiar email del usuario logueado
// C-8 (v12.44.820): re-verificación de propiedad — el cambio ya NO se aplica de inmediato.
// Se envía un enlace de confirmación al correo NUEVO (token de un solo uso, 24h): solo
// quien reciba ese correo puede completar el cambio. Evita el secuestro de notificaciones
// apuntando la cuenta a un correo ajeno.
router.put('/me/email', authMiddleware(), async (req, res) => {
    try {
        const { email } = req.body;
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Email válido requerido' });
        const newEmail = email.toLowerCase();

        const existing = db.prepare("SELECT id FROM users WHERE username = ? AND id != ?").get(newEmail, req.userId);
        if (existing) return res.status(400).json({ error: 'Este email ya está registrado' });

        const user = db.prepare("SELECT id, display_name FROM users WHERE id = ?").get(req.userId);
        if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

        // Un solo token activo por usuario: los anteriores quedan invalidados
        db.prepare("UPDATE email_change_tokens SET used = 1 WHERE user_id = ? AND used = 0").run(req.userId);
        const token = uuidv4();
        db.prepare("INSERT INTO email_change_tokens (id, user_id, new_email, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(uuidv4(), req.userId, newEmail, token, new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), new Date().toISOString());

        const baseUrl = process.env.APP_URL || (req.protocol + '://' + req.get('host'));
        const confirmUrl = baseUrl + '/api/me/email/confirm?token=' + token;
        let emailSent = false;
        try {
            if (global.emailService && typeof global.emailService.sendEmail === 'function') {
                const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:20px;color:#1e293b">'
                    + '<h2 style="font-size:18px">Confirma tu nuevo correo</h2>'
                    + '<p style="font-size:14px">Hola ' + escHtml(user.display_name || '') + ', recibimos una solicitud para cambiar el correo de tu cuenta Check Pro a <b>' + escHtml(newEmail) + '</b>.</p>'
                    + '<p style="margin:20px 0"><a href="' + confirmUrl + '" style="background:#7c3aed;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Confirmar cambio de correo</a></p>'
                    + '<p style="font-size:12px;color:#64748b">El enlace vence en 24 horas y solo funciona una vez. Si no fuiste tú, ignora este mensaje y tu correo no cambiará.</p></div>';
                await global.emailService.sendEmail({ to: newEmail, subject: 'Confirma tu nuevo correo — Check Pro', html: html, eventId: null });
                emailSent = true;
            }
        } catch (e) { logger.error('[me/email] No se pudo enviar confirmación:', e.message); }

        logAction(req, AUDIT_ACTIONS.USER_UPDATED, { userId: req.userId, action: 'email_change_requested', new_email: newEmail, email_sent: emailSent });

        if (!emailSent) {
            return res.status(503).json({ error: 'No hay servicio de correo configurado: no podemos enviar la confirmación al nuevo email. Configura SMTP e inténtalo de nuevo.' });
        }
        res.json({ success: true, message: 'Te enviamos un enlace de confirmación al nuevo correo. El cambio se aplicará cuando lo confirmes desde ahí (vence en 24 horas).' });
    } catch (e) {
        logger.error('[me/email] Error:', e.message);
        res.status(500).json({ error: 'Error al solicitar el cambio de email' });
    }
});

// GET /api/me/email/confirm?token=... — C-8: aplica el cambio de email tras la prueba de
// posesión del buzón nuevo. Público POR DISEÑO: el token (UUID de un solo uso, 24h) es la
// prueba; responder HTML porque el titular llega desde su cliente de correo.
router.get('/me/email/confirm', (req, res) => {
    const token = String(req.query.token || '');
    const page = (title, body) => '<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>' + title + ' — Check Pro</title></head><body style="font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#e2e8f0"><div style="max-width:460px;padding:40px;text-align:center"><h1 style="font-size:22px">' + title + '</h1><p style="font-size:14px;color:#94a3b8;line-height:1.6">' + body + '</p></div></body></html>';
    try {
        if (!token) return res.status(400).send(page('Enlace inválido', 'Falta el token de confirmación.'));
        const row = db.prepare("SELECT * FROM email_change_tokens WHERE token = ? AND used = 0 AND expires_at > ?").get(token, new Date().toISOString());
        if (!row) return res.status(400).send(page('Enlace inválido o vencido', 'El enlace ya fue usado, venció (24 h) o fue anulado por una solicitud más reciente. Inicia sesión y solicita el cambio de nuevo.'));
        const dup = db.prepare("SELECT id FROM users WHERE username = ? AND id != ?").get(row.new_email, row.user_id);
        if (dup) return res.status(400).send(page('Correo no disponible', 'Ese email ya está en uso por otra cuenta.'));
        db.prepare("UPDATE users SET username = ? WHERE id = ?").run(row.new_email, row.user_id);
        db.prepare("UPDATE email_change_tokens SET used = 1 WHERE id = ?").run(row.id);
        try {
            db.prepare("INSERT INTO audit_logs (id, user_id, user_name, action, details, ip_address) VALUES (?, ?, 'system', 'USER_UPDATED', ?, ?)")
              .run(uuidv4(), row.user_id, JSON.stringify({ action: 'email_change_confirmed', new_email: row.new_email }), req.ip || '');
        } catch (_) {}
        res.send(page('✓ Correo actualizado', 'Tu email ahora es <b>' + row.new_email.replace(/</g, '&lt;') + '</b>. Ya puedes iniciar sesión con él.<br><br><a href="/" style="color:#a78bfa">Ir al inicio de sesión</a>'));
    } catch (e) {
        logger.error('[me/email/confirm] Error:', e.message);
        res.status(500).send(page('Error', 'No se pudo confirmar el cambio. Intenta de nuevo.'));
    }
});

// PUT /api/me/password - Cambiar contraseña del usuario logueado
router.put('/me/password', authMiddleware(), (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Campos requeridos' });
        
        const user = db.prepare("SELECT password FROM users WHERE id = ?").get(req.userId);
        if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });
        
        if (!bcrypt.compareSync(currentPassword, user.password)) {
            return res.status(400).json({ error: 'Contraseña actual incorrecta' });
        }

        // v12.44.802: política de contraseñas (fortaleza + expuestas)
        const pwCheck = validatePasswordStrength(newPassword);
        if (!pwCheck.valid) return res.status(400).json({ error: pwCheck.errors.join('. ') });

        const hashedPassword = bcrypt.hashSync(newPassword, 10);
        db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashedPassword, req.userId);
        // v12.44.846 (auditoría 2026-11-25, revocación JWT): cambiar la clave cierra todas las
        // sesiones de la cuenta. Incluye el token con el que se hace el cambio: después de esto
        // hay que volver a iniciar sesión (los tokens nuevos sí valen).
        revokeUserTokens(req.userId);
        // La marca token_valid_after tiene precisión de 1 segundo: un token emitido en ese mismo
        // segundo no se distingue de uno posterior. El que hizo el cambio se revoca además por su
        // jti (lista negra), así queda muerto siempre, sea cual sea su antigüedad.
        const bearer = req.headers.authorization;
        if (typeof bearer === 'string' && bearer.startsWith('Bearer ')) blacklistToken(bearer.substring(7));
        logAction(req, AUDIT_ACTIONS.USER_PASSWORD_CHANGED, { userId: req.userId });
        
        res.json({ success: true, message: 'Contraseña actualizada' });
    } catch (e) {
        res.status(500).json({ error: 'Error al actualizar contraseña' });
    }
});

// ─── N-3 / B5 (v12.44.819): Borrado de cuenta self-service (Ley 1581 arts. 8-15) ───
// El titular puede eliminar su cuenta sin intermediarios. En lugar de un DELETE físico
// (rompería bitácoras y evidencia de consentimientos, cuya conservación es deber legal),
// se ANONIMIZA la fila: los datos personales se sustituyen por valores no atribuibles y
// la cuenta queda en estado 'DELETED', que el middleware de auth rechaza de inmediato.
router.post('/me/delete-account', limiters.authLimiter, authMiddleware(), (req, res) => {
    try {
        const { password, confirmation } = req.body;
        if (!password) return res.status(400).json({ error: 'Contraseña requerida para confirmar el borrado' });
        if (confirmation !== 'ELIMINAR') return res.status(400).json({ error: 'Debes escribir ELIMINAR para confirmar el borrado definitivo' });

        const user = db.prepare("SELECT id, username, password, role FROM users WHERE id = ?").get(req.userId);
        if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

        if (!bcrypt.compareSync(password, user.password)) {
            logAction(req, AUDIT_ACTIONS.USER_UPDATED, { userId: req.userId, action: 'delete_account_failed' });
            return res.status(401).json({ error: 'Contraseña incorrecta' });
        }

        // Un ADMIN no puede autodestruirse: la plataforma quedaría sin administración.
        // El borrado de un admin se hace desde la gestión de usuarios con otro admin.
        if (user.role === 'ADMIN') {
            return res.status(403).json({ error: 'Una cuenta ADMIN no puede eliminarse a sí misma: usa la gestión de usuarios con otro administrador.' });
        }

        const crypto = require('crypto');
        const anonEmail = `eliminado+${uuidv4()}@anulado.local`;
        const randomPassword = bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10);
        db.prepare(`UPDATE users SET username = ?, display_name = ?, phone = '', password = ?, totp_secret = NULL, totp_enabled = 0, status = 'DELETED' WHERE id = ?`)
          .run(anonEmail, 'Usuario eliminado', randomPassword, req.userId);
        // v12.44.846 (auditoría 2026-11-25, revocación JWT): la cuenta cambia de clave al anonimizarse;
        // se revocan también sus tokens por si un ADMIN la reaprueba más adelante.
        revokeUserTokens(req.userId);
        // El token que hizo el borrado se revoca además por su jti (misma razón que en /me/password).
        const bearer = req.headers.authorization;
        if (typeof bearer === 'string' && bearer.startsWith('Bearer ')) blacklistToken(bearer.substring(7));

        // La bitácora conserva el evento sin datos personales del titular (username previo
        // se registra solo como referencia operativa mínima para soporte/fraude).
        logAction(req, AUDIT_ACTIONS.USER_DELETED, { userId: req.userId, self_service: true, anonymized: true });

        res.json({ success: true, message: 'Cuenta eliminada. Tus datos personales fueron anonimizados; la evidencia de consentimientos se conserva por deber legal (Ley 1581).' });
    } catch (e) {
        logger.error('[me/delete-account] Error:', e.message);
        res.status(500).json({ error: 'Error al eliminar la cuenta' });
    }
});

// v12.44.842 (seguridad — auditoría Sistema #5): confirmación de contraseña para las
// operaciones sensibles de 2FA. Devuelve true si la contraseña del body coincide; si no,
// responde 400/403 y devuelve false.
function confirmPasswordFor2FA(req, res) {
    const password = req.body && req.body.password;
    if (!password || typeof password !== 'string') {
        res.status(400).json({ error: 'Confirma tu contraseña para gestionar la verificación en dos pasos' });
        return false;
    }
    const user = db.prepare("SELECT password FROM users WHERE id = ?").get(req.userId);
    if (!user || !bcrypt.compareSync(password, user.password)) {
        res.status(403).json({ error: 'Contraseña incorrecta' });
        return false;
    }
    return true;
}

// ─── 2FA TOTP (C6-15) ───
router.post('/me/2fa/setup', authMiddleware(), (req, res) => {
    try {
        // v12.44.842 (seguridad): setup REEMPLAZA el secreto TOTP — con una sesión robada
        // bastaba llamarlo para tomar o romper la 2FA de la cuenta. Exige la contraseña.
        if (!confirmPasswordFor2FA(req, res)) return;
        const speakeasy = require('speakeasy');
        const qrcode = require('qrcode');
        const secret = speakeasy.generateSecret({ name: 'Check Pro:' + req.userId });
        db.prepare("UPDATE users SET totp_secret = ? WHERE id = ?").run(secret.base32, req.userId);
        qrcode.toDataURL(secret.otpauth_url, function(err, data) {
            res.json({ success: true, secret: secret.base32, qrCode: data });
        });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

router.post('/me/2fa/verify', authMiddleware(), (req, res) => {
    try {
        const { token } = req.body;
        const user = db.prepare("SELECT totp_secret FROM users WHERE id = ?").get(req.userId);
        if (!user || !user.totp_secret) return res.status(400).json({ error: '2FA no configurado' });
        const verified = require('speakeasy').totp.verify({ secret: user.totp_secret, encoding: 'base32', token: token, window: 1 });
        if (verified) { db.prepare("UPDATE users SET totp_enabled = 1 WHERE id = ?").run(req.userId); res.json({ success: true }); }
        else res.status(400).json({ error: 'Código inválido' });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

router.post('/me/2fa/disable', authMiddleware(), (req, res) => {
    try {
        // v12.44.842 (seguridad): desactivar la 2FA exige confirmar la contraseña
        if (!confirmPasswordFor2FA(req, res)) return;
        db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0 WHERE id = ?").run(req.userId); res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

router.get('/me/2fa/status', authMiddleware(), (req, res) => {
    try {
        const user = db.prepare("SELECT totp_enabled FROM users WHERE id = ?").get(req.userId);
        res.json({ enabled: user?.totp_enabled === 1 });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
