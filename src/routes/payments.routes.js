const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const { logAction } = require('../security/audit');
const { triggerWebhooks, WEBHOOK_EVENTS } = require('../utils/webhooks');
const { getEventDb } = require('../utils/event-db');
const logger = require('../utils/logger');
const { limiters } = require('../middleware/rate-limiter');
// v12.44.857 (auditoría 2026-12-28, R2-pagos): la fábrica de limitadores se IMPORTA para crear aquí
// los limitadores propios de este router (el archivo rate-limiter.js lo edita otro paquete de esta
// fase, así que los límites nuevos NACEN en este archivo, con valores por variable de entorno).
const { createLimiter } = require('../middleware/rate-limiter');
// v12.44.857 (auditoría 2026-12-28, R2-pagos): helpers de acceso para las rutas /transactions/:id,
// la MISMA regla que aplica requireEventAccess (ADMIN pasa siempre; el resto necesita acceso al evento).
const { hasEventAccess, castId } = require('../utils/helpers');
// v12.44.863 (auditoría 2026-12-28, A40): fecha del evento del recibo con la zona de la aplicación
const { formatearFecha, formatearFechaHora } = require('../utils/fecha');

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');

// v12.44.857 (auditoría 2026-12-28, R2-pagos): marca temporal de la reserva de confirmación de pago.
// La columna permite reanudar (o ignorar con seguridad) una confirmación que quedó a medias en
// 'processing' si el proceso murió entre las dos bases. ALTER idempotente: si ya existe, se ignora
// (mismo patrón de migraciones inline que usa database.js).
try { db.exec("ALTER TABLE transactions ADD COLUMN processing_started_at TEXT"); } catch (_) {}

const checkoutSessionSchema = z.object({
    name: z.string().min(1, 'Nombre requerido').max(200),
    email: z.string().email('Email inválido'),
    items: z.array(z.object({
        category_id: z.string().min(1),
        quantity: z.number().int().min(1).max(100).optional()
    })).min(1, 'Se requiere al menos un item'),
    coupon_code: z.string().max(50).optional(),
    success_url: z.string().url().optional().or(z.literal('')),
    cancel_url: z.string().url().optional().or(z.literal(''))
});

const checkoutSchema = z.object({
    name: z.string().min(1, 'Nombre requerido').max(200),
    email: z.string().email('Email inválido'),
    category_id: z.string().min(1, 'Categoría requerida')
});
if (!process.env.STRIPE_SECRET_KEY) {
    logger.warn('STRIPE_SECRET_KEY no configurada. Pagos con Stripe no disponibles.');
}
const stripeKey = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeKey ? require('stripe')(stripeKey) : null;

// v12.44.848 (auditoría 2026-11-25, N14): las URLs de retorno tras el pago solo pueden estar en el origen de la propia app o en
// los origenes de PAYMENT_RETURN_ORIGINS (separados por coma). Cualquier otra se sustituye por la
// URL por defecto, para que el pago no redirija a un sitio ajeno.
function safeReturnUrl(url, baseUrl, fallback) {
    if (!url) return fallback;
    try {
        const allowed = [new URL(baseUrl).origin].concat(String(process.env.APP_URL || '').trim() ? [new URL(process.env.APP_URL).origin] : [], String(process.env.PAYMENT_RETURN_ORIGINS || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean).map(function(o) { try { return new URL(o).origin; } catch (e) { return null; } }).filter(Boolean));
        return allowed.includes(new URL(url).origin) ? url : fallback;
    } catch (e) { return fallback; }
}

// ════════════════════════════════════════════════════════════════════
// v12.44.857 (auditoría 2026-12-28, R2-pagos): límites configurables y helpers compartidos
// ════════════════════════════════════════════════════════════════════

// Lee un entero positivo de una variable de entorno (causa raíz configurable, sin valores fijos)
function intEnv(name, def) {
    const n = parseInt(process.env[name], 10);
    return Number.isFinite(n) && n > 0 ? n : def;
}

// Limitador de la validación pública de cupones (por IP). Antes NO tenía ninguno: cualquiera
// podía forzar el cálculo de descuentos sin tope.
//   PAYMENTS_COUPON_VALIDATE_MAX (30) / PAYMENTS_COUPON_VALIDATE_WINDOW_MS (60000)
const couponValidateLimiter = createLimiter({
    windowMs: intEnv('PAYMENTS_COUPON_VALIDATE_WINDOW_MS', 60 * 1000),
    max: intEnv('PAYMENTS_COUPON_VALIDATE_MAX', 30),
    message: { error: 'Demasiadas validaciones de cupón. Espera un momento e inténtalo de nuevo.' }
});

// Limitador de la creación de checkouts (por IP). Antes el checkout insertaba transacciones
// «pending» sin tope: cualquiera podía llenar la base con pagos inventados.
//   PAYMENTS_CHECKOUT_MAX (10) / PAYMENTS_CHECKOUT_WINDOW_MS (60000)
const checkoutLimiter = createLimiter({
    windowMs: intEnv('PAYMENTS_CHECKOUT_WINDOW_MS', 60 * 1000),
    max: intEnv('PAYMENTS_CHECKOUT_MAX', 10),
    message: { error: 'Demasiados intentos de pago. Espera un momento e inténtalo de nuevo.' }
});

// v12.44.857 (auditoría 2026-12-28, R2-pagos): ventana (en minutos) para reutilizar una transacción
// «pending» del mismo comprador (mismo evento + email) en vez de crear otra fila. 0 = desactivado.
//   PAYMENTS_PENDING_DEDUP_MINUTES (10)
const PENDING_DEDUP_MINUTES = (function() {
    const n = parseInt(process.env.PAYMENTS_PENDING_DEDUP_MINUTES, 10);
    return Number.isFinite(n) && n >= 0 ? n : 10;
})();

// v12.44.857 (auditoría 2026-12-28, R2-pagos): tiempo (ms) tras el cual una confirmación atascada
// en 'processing' (proceso muerto a mitad) puede reintentarse por el reenvío de Stripe.
//   PAYMENTS_PROCESSING_STALE_MS (120000)
const PROCESSING_STALE_MS = intEnv('PAYMENTS_PROCESSING_STALE_MS', 120000);

// v12.44.857 (auditoría 2026-12-28, R2-pagos): comprobación de aforo EXTRAÍDA del checkout-session
// (antes solo él la hacía y el checkout antiguo permitía sobreventa ilimitada). El cálculo es el
// MISMO que estaba en línea en el checkout nuevo: cuenta los invitados de la categoría en las DOS
// bases (maestra + base del evento) y suma lo ya metido en el carrito de la misma petición.
function hayAforoCategoria(eventId, cat, cantidad, categoriasYaEnCarrito) {
    if (!cat.capacity || Number(cat.capacity) <= 0) return true;
    const taken = new Set();
    for (const conn of [db, getEventDb(eventId)]) {
        try { conn.prepare("SELECT id FROM guests WHERE event_id = ? AND category_id = ?").all(eventId, cat.id).forEach(function(r) { taken.add(r.id); }); } catch (e) {}
    }
    const enCarrito = (categoriasYaEnCarrito || []).filter(function(id) { return id === cat.id; }).length;
    return taken.size + enCarrito + cantidad <= Number(cat.capacity);
}

// v12.44.857 (auditoría 2026-12-28, R2-pagos): transacción «pending» reciente del mismo comprador
// (mismo evento + email) dentro de la ventana de dedup, para REUTILIZAR la fila en vez de crear
// otra cada vez que el comprador reintenta el checkout.
function txnPendienteReutilizable(eventId, email) {
    if (!PENDING_DEDUP_MINUTES) return null;
    const limite = new Date(Date.now() - PENDING_DEDUP_MINUTES * 60 * 1000).toISOString();
    return db.prepare("SELECT * FROM transactions WHERE event_id = ? AND guest_email = ? AND status = 'pending' AND created_at >= ? ORDER BY created_at DESC LIMIT 1").get(eventId, email, limite) || null;
}

// v12.44.857 (auditoría 2026-12-28, R2-pagos): crear el invitado en la base del EVENTO (los guests
// de eventos con base propia viven ahí). Misma sentencia que usa el webhook legacy.
function crearInvitadoDesdeTxn(txn, catId, now, eventDb) {
    const gId = uuidv4();
    const qrT = uuidv4().replace(/-/g, '').slice(0, 12);
    eventDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, is_new_registration, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'confirmed', ?)").run(gId, txn.event_id, txn.guest_name, txn.guest_email, catId || txn.category_id, qrT, now);
    return gId;
}

// v12.44.857 (auditoría 2026-12-28, R2-pagos): ¿la reserva 'processing' quedó caducada? Solo pasa
// si el proceso murió entre las dos bases y Stripe reenvía el webhook más tarde: entonces se puede
// retomar. Una reserva fresca NO se retoca (eso es exactamente la confirmación simultánea).
function reservaCaducada(txn) {
    if (!txn.processing_started_at) return true;
    const t = new Date(txn.processing_started_at).getTime();
    return !Number.isFinite(t) || (Date.now() - t) > PROCESSING_STALE_MS;
}

// ¿Esta confirmación puede procesarse? 'pending' siempre; 'processing' solo si caducó;
// 'completed'/'failed' nunca (el original lo comprobaba con txn.status === 'pending').
function confirmacionProcesable(txn) {
    if (!txn) return false;
    if (txn.status === 'pending') return true;
    return txn.status === 'processing' && reservaCaducada(txn);
}

// v12.44.857 (auditoría 2026-12-28, R2-pagos): confirmación de pago TODO-O-NADA entre las DOS bases.
// Antes la transacción de la maestra no cubría la base del evento: si algo fallaba después de crear
// el invitado, el pago quedaba «pending» con invitado huérfano, y dos confirmaciones simultáneas
// podían duplicar invitado y cupón (el guard se leía fuera de la transacción).
// Flujo nuevo:
//   (1) RESERVA en la MAESTRA: UPDATE pending→processing con guard «AND status = 'pending'».
//       La primera confirmación que reserva GANA; una simultánea ve changes=0 y sale sin tocar nada
//       (no duplica invitado, ni cupón, ni pago).
//   (2) INVITADOS en la base del EVENTO dentro de SU transacción (eventDb.transaction): si un paso
//       falla ahí, no queda nada escrito en esa base y se devuelve la reserva a 'pending' para que
//       el reenvío de Stripe reprocessé — en la maestra NUNCA llegó a marcarse como pagado.
//   (3) CIERRE en la MAESTRA dentro de db.transaction: consumo del cupón UNA vez + completed con
//       guard «AND status = 'processing'» (el estado previo que corresponde tras la reserva).
//       Si falla, COMPENSACIÓN: se borran los invitados recién creados y la reserva vuelve a
//       'pending' → todo o nada observable, y Stripe reintentará con la fila limpia.
function procesarPagoConfirmado(txnId, stripeEvent) {
    const txn = db.prepare("SELECT * FROM transactions WHERE id = ?").get(txnId);
    if (!confirmacionProcesable(txn)) return null;

    const now = new Date().toISOString();
    // (1) Reserva atómica en la maestra (el guard «AND status = 'pending'» evita duplicados)
    const reserva = db.prepare("UPDATE transactions SET status = 'processing', processing_started_at = ? WHERE id = ? AND status = 'pending'").run(now, txnId);
    if (reserva.changes === 0) return null; // otra confirmación la está llevando o ya terminó

    const eventDb = getEventDb(txn.event_id);
    let meta = {};
    try { meta = JSON.parse(txn.metadata_json || '{}'); if (typeof meta === 'string') meta = JSON.parse(meta); } catch (e) { meta = {}; }

    const idsInvitados = [];
    try {
        // (2) Invitados en la base del evento, TODO o NADA dentro de su propia transacción
        eventDb.transaction(function() {
            const cats = Array.isArray(meta.categories) && meta.categories.length ? meta.categories : [txn.category_id];
            cats.forEach(function(catId) {
                idsInvitados.push(crearInvitadoDesdeTxn(txn, catId, now, eventDb));
            });
            if (!idsInvitados.length) throw new Error('Sin categoría para crear el invitado');
        })();
    } catch (e) {
        // Fallo en la base del evento: devolver la reserva para que el reintento de Stripe funcione
        try { db.prepare("UPDATE transactions SET status = 'pending', processing_started_at = NULL WHERE id = ? AND status = 'processing'").run(txnId); } catch (e2) { logger.error('[PAYMENTS] No se pudo devolver la reserva a pending: ' + e2.message); }
        throw e;
    }

    try {
        // (3) Cierre en la maestra: cupón UNA vez + completed, con guard del estado previo
        db.transaction(function() {
            if (meta.applied_coupon_id) {
                db.prepare("UPDATE coupons SET current_uses = current_uses + 1 WHERE id = ? AND (max_uses = 0 OR current_uses < max_uses)").run(meta.applied_coupon_id);
            }
            const metaMerge = Object.assign({}, meta, { stripe_event: stripeEvent.type, stripe_event_id: stripeEvent.id });
            const cierre = db.prepare("UPDATE transactions SET status = 'completed', completed_at = ?, metadata_json = ?, guest_id = ? WHERE id = ? AND status = 'processing'").run(now, JSON.stringify(metaMerge), idsInvitados[0], txnId);
            if (cierre.changes === 0) throw new Error('La transacción cambió de estado durante la confirmación');
        })();
    } catch (e) {
        // Fallo al cerrar en la maestra: compensación (borrar invitados creados + devolver la reserva)
        try {
            const borrar = eventDb.prepare("DELETE FROM guests WHERE id = ? AND event_id = ?");
            idsInvitados.forEach(function(g) { borrar.run(g, txn.event_id); });
        } catch (e2) { logger.error('[PAYMENTS] No se pudieron compensar los invitados creados: ' + e2.message); }
        try { db.prepare("UPDATE transactions SET status = 'pending', processing_started_at = NULL WHERE id = ? AND status = 'processing'").run(txnId); } catch (e2) { logger.error('[PAYMENTS] No se pudo devolver la reserva a pending: ' + e2.message); }
        throw e;
    }
    return { guestId: idsInvitados[0], txn: txn };
}

// ── Checkout Session (Stripe Checkout redirect) ──
// v12.44.857 (auditoría 2026-12-28, R2-pagos): versión con limitador de tasa (por IP), reutilización
// de la transacción «pending» reciente del mismo comprador y la comprobación de aforo vía el helper
// compartido hayAforoCategoria (mismo cálculo y misma respuesta que antes; el handler original
// queda debajo como checkoutSessionLegacy, sin montar).

router.post('/events/:eventId/checkout-session', checkoutLimiter, async (req, res) => {
    try {
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        // v12.44.848 (auditoría 2026-11-25, N14): sin STRIPE_SECRET_KEY se creaba una transacción «pending» y luego fallaba
        if (!stripe) return res.status(503).json({ error: 'Pagos con tarjeta no configurados: falta STRIPE_SECRET_KEY' });
        if (!event.payment_required) return res.status(400).json({ error: 'Este evento no requiere pago' });

        const parsed = checkoutSessionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { name, email, items, coupon_code, success_url, cancel_url } = parsed.data;

        // Validate all items and build line_items for Stripe
        const lineItems = [];
        let totalAmount = 0;
        const categoriesUsed = [];
        let discountAmount = 0;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            // v12.44.848 (auditoría 2026-11-25, D3): las categorías se crean en la BD del evento, pero se buscaban solo en la maestra → 400.
            const cat = getEventDb(req.params.eventId).prepare("SELECT * FROM guest_categories WHERE id = ? AND event_id = ?").get(item.category_id, req.params.eventId);
            if (!cat) return res.status(400).json({ error: 'Categoría ' + item.category_id + ' no encontrada' });
            if (!cat.price || cat.price <= 0) return res.status(400).json({ error: cat.name + ' no tiene precio' });
            const qty = parseInt(item.quantity) || 1;
            // v12.44.848 (auditoría 2026-11-25, N14): no se controlaba el aforo de la categoría (sobreventa ilimitada)
            // v12.44.857 (auditoría 2026-12-28, R2-pagos): misma comprobación, ahora vía el helper compartido
            // con el checkout antiguo (cálculo y respuesta idénticos a los que había en línea aquí).
            if (!hayAforoCategoria(req.params.eventId, cat, qty, categoriesUsed)) return res.status(400).json({ error: 'No hay disponibilidad suficiente para ' + cat.name });
            lineItems.push({
                price_data: { currency: (event.currency || 'USD').toLowerCase(), product_data: { name: cat.name }, unit_amount: Math.round(cat.price * 100) },
                quantity: qty
            });
            totalAmount += cat.price * qty;
            for (let j = 0; j < qty; j++) categoriesUsed.push(cat.id);
        }

        // Apply coupon if provided
        let appliedCouponId = null;
        if (coupon_code) {
            const coupon = db.prepare("SELECT * FROM coupons WHERE event_id = ? AND code = UPPER(?) AND is_active = 1").get(req.params.eventId, coupon_code);
            if (!coupon) return res.status(400).json({ error: 'Cupón no válido' });
            if (coupon.max_uses > 0 && coupon.current_uses >= coupon.max_uses) return res.status(400).json({ error: 'Cupón agotado' });
            if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) return res.status(400).json({ error: 'Cupón expirado' });
            if (coupon.discount_type === 'percentage') discountAmount = totalAmount * (coupon.discount_value / 100);
            else discountAmount = Math.min(coupon.discount_value, totalAmount);
            appliedCouponId = coupon.id;
            // v12.44.844 (auditoría Pagos #3): el uso YA NO se consume al crear el checkout
            // (un carrito abandonado quemaba el cupón); se incrementa UNA vez al completarse
            // el pago, en el webhook, leyendo applied_coupon_id del metadata.
        }

        const finalAmount = Math.max(0, totalAmount - discountAmount);
        // v12.44.857 (auditoría 2026-12-28, R2-pagos): se REUTILIZA la pendiente reciente del mismo
        // comprador (mismo evento + email) en vez de crear otra fila «pending» por cada intento.
        const reutilizable = txnPendienteReutilizable(req.params.eventId, email);
        let transactionId;
        const metadataNuevo = JSON.stringify({ items: items, categories: categoriesUsed, coupon: coupon_code, discount: discountAmount, applied_coupon_id: appliedCouponId });
        if (reutilizable) {
            transactionId = reutilizable.id;
            db.prepare("UPDATE transactions SET amount = ?, guest_name = ?, guest_email = ?, metadata_json = ? WHERE id = ?").run(finalAmount, name, email, metadataNuevo, transactionId);
        } else {
            transactionId = uuidv4();
            db.prepare("INSERT INTO transactions (id, event_id, amount, currency, provider, status, guest_name, guest_email, metadata_json, created_at) VALUES (?, ?, ?, ?, 'stripe', 'pending', ?, ?, ?, ?)").run(
                transactionId, req.params.eventId, finalAmount, event.currency || 'USD', name, email, metadataNuevo, new Date().toISOString()
            );
        }

        const baseUrl = (req.headers['x-forwarded-proto'] || 'http') + '://' + req.get('host');
        // v12.44.848 (auditoría 2026-11-25, N14): success_url y cancel_url aceptaban cualquier origen (redirección abierta tras pagar)
        const sUrl = safeReturnUrl(success_url, baseUrl, baseUrl + '/registro.html?event=' + req.params.eventId + '&txn=' + transactionId + '&success=1&cart=1');
        const cUrl = safeReturnUrl(cancel_url, baseUrl, baseUrl + '/registro.html?event=' + req.params.eventId + '&cancel=1');

        // v12.44.844 (auditoría Pagos #1): el descuento AHORA viaja al cargo de Stripe —
        // antes el cupón solo vivía en la BD local y Stripe cobraba el TOTAL completo.
        let stripeDiscountId = null;
        if (appliedCouponId && discountAmount > 0) {
            try {
                const descuento = finalAmount <= 0
                    ? { percent_off: 100, duration: 'once' }
                    : { amount_off: Math.round(discountAmount * 100), currency: (event.currency || 'USD').toLowerCase(), duration: 'once' };
                const sc = await stripe.coupons.create(descuento);
                stripeDiscountId = sc.id;
            } catch (e) {
                logger.error('[PAYMENTS] Cupón de Stripe no creado (se cobra sin descuento): ' + e.message);
            }
        }
        try {
            const sessionParams = {
                payment_method_types: ['card'],
                line_items: lineItems,
                mode: 'payment',
                success_url: sUrl + '&session_id={CHECKOUT_SESSION_ID}',
                cancel_url: cUrl,
                metadata: { transaction_id: transactionId, event_id: req.params.eventId, guest_name: name, guest_email: email }
            };
            if (stripeDiscountId) sessionParams.discounts = [{ coupon: stripeDiscountId }];
            const session = await stripe.checkout.sessions.create(sessionParams);
            db.prepare("UPDATE transactions SET provider_txn_id = ? WHERE id = ?").run(session.id, transactionId);
            res.json({ success: true, provider: 'stripe', url: session.url, sessionId: session.id, transactionId: transactionId });
        } catch (err) {
            db.prepare("UPDATE transactions SET status = 'failed', metadata_json = ? WHERE id = ?").run(JSON.stringify({ error: err.message }), transactionId);
            res.status(500).json({ error: 'Error al crear sesión: ' + err.message });
        }
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: checkout-session sin limitador ni dedup de pendientes; sustituido por la versión de v12.44.857
async function checkoutSessionLegacy(req, res) {
    try {
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        // v12.44.848 (auditoría 2026-11-25, N14): sin STRIPE_SECRET_KEY se creaba una transacción «pending» y luego fallaba
        if (!stripe) return res.status(503).json({ error: 'Pagos con tarjeta no configurados: falta STRIPE_SECRET_KEY' });
        if (!event.payment_required) return res.status(400).json({ error: 'Este evento no requiere pago' });

        const parsed = checkoutSessionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { name, email, items, coupon_code, success_url, cancel_url } = parsed.data;

        // Validate all items and build line_items for Stripe
        const lineItems = [];
        let totalAmount = 0;
        const categoriesUsed = [];
        let discountAmount = 0;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            // v12.44.848 (auditoría 2026-11-25, D3): las categorías se crean en la BD del evento, pero se buscaban solo en la maestra → 400.
            const cat = getEventDb(req.params.eventId).prepare("SELECT * FROM guest_categories WHERE id = ? AND event_id = ?").get(item.category_id, req.params.eventId);
            if (!cat) return res.status(400).json({ error: 'Categoría ' + item.category_id + ' no encontrada' });
            if (!cat.price || cat.price <= 0) return res.status(400).json({ error: cat.name + ' no tiene precio' });
            const qty = parseInt(item.quantity) || 1;
            // v12.44.848 (auditoría 2026-11-25, N14): no se controlaba el aforo de la categoría (sobreventa ilimitada)
            if (cat.capacity && Number(cat.capacity) > 0) {
                const taken = new Set();
                for (const conn of [db, getEventDb(req.params.eventId)]) {
                    try { conn.prepare("SELECT id FROM guests WHERE event_id = ? AND category_id = ?").all(req.params.eventId, cat.id).forEach(function(r) { taken.add(r.id); }); } catch (e) {}
                }
                const inCart = categoriesUsed.filter(function(id) { return id === cat.id; }).length;
                if (taken.size + inCart + qty > Number(cat.capacity)) return res.status(400).json({ error: 'No hay disponibilidad suficiente para ' + cat.name });
            }
            lineItems.push({
                price_data: { currency: (event.currency || 'USD').toLowerCase(), product_data: { name: cat.name }, unit_amount: Math.round(cat.price * 100) },
                quantity: qty
            });
            totalAmount += cat.price * qty;
            for (let j = 0; j < qty; j++) categoriesUsed.push(cat.id);
        }

        // Apply coupon if provided
        let appliedCouponId = null;
        if (coupon_code) {
            const coupon = db.prepare("SELECT * FROM coupons WHERE event_id = ? AND code = UPPER(?) AND is_active = 1").get(req.params.eventId, coupon_code);
            if (!coupon) return res.status(400).json({ error: 'Cupón no válido' });
            if (coupon.max_uses > 0 && coupon.current_uses >= coupon.max_uses) return res.status(400).json({ error: 'Cupón agotado' });
            if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) return res.status(400).json({ error: 'Cupón expirado' });
            if (coupon.discount_type === 'percentage') discountAmount = totalAmount * (coupon.discount_value / 100);
            else discountAmount = Math.min(coupon.discount_value, totalAmount);
            appliedCouponId = coupon.id;
            // v12.44.844 (auditoría Pagos #3): el uso YA NO se consume al crear el checkout
            // (un carrito abandonado quemaba el cupón); se incrementa UNA vez al completarse
            // el pago, en el webhook, leyendo applied_coupon_id del metadata.
        }

        const finalAmount = Math.max(0, totalAmount - discountAmount);
        const transactionId = uuidv4();
        (event.currency || 'USD').toLowerCase();
        db.prepare("INSERT INTO transactions (id, event_id, amount, currency, provider, status, guest_name, guest_email, metadata_json, created_at) VALUES (?, ?, ?, ?, 'stripe', 'pending', ?, ?, ?, ?)").run(
            transactionId, req.params.eventId, finalAmount, event.currency || 'USD', name, email, JSON.stringify({ items: items, categories: categoriesUsed, coupon: coupon_code, discount: discountAmount, applied_coupon_id: appliedCouponId }), new Date().toISOString()
        );

        const baseUrl = (req.headers['x-forwarded-proto'] || 'http') + '://' + req.get('host');
        // v12.44.848 (auditoría 2026-11-25, N14): success_url y cancel_url aceptaban cualquier origen (redirección abierta tras pagar)
        const sUrl = safeReturnUrl(success_url, baseUrl, baseUrl + '/registro.html?event=' + req.params.eventId + '&txn=' + transactionId + '&success=1&cart=1');
        const cUrl = safeReturnUrl(cancel_url, baseUrl, baseUrl + '/registro.html?event=' + req.params.eventId + '&cancel=1');

        // v12.44.844 (auditoría Pagos #1): el descuento AHORA viaja al cargo de Stripe —
        // antes el cupón solo vivía en la BD local y Stripe cobraba el TOTAL completo.
        let stripeDiscountId = null;
        if (appliedCouponId && discountAmount > 0) {
            try {
                const descuento = finalAmount <= 0
                    ? { percent_off: 100, duration: 'once' }
                    : { amount_off: Math.round(discountAmount * 100), currency: (event.currency || 'USD').toLowerCase(), duration: 'once' };
                const sc = await stripe.coupons.create(descuento);
                stripeDiscountId = sc.id;
            } catch (e) {
                logger.error('[PAYMENTS] Cupón de Stripe no creado (se cobra sin descuento): ' + e.message);
            }
        }
        try {
            const sessionParams = {
                payment_method_types: ['card'],
                line_items: lineItems,
                mode: 'payment',
                success_url: sUrl + '&session_id={CHECKOUT_SESSION_ID}',
                cancel_url: cUrl,
                metadata: { transaction_id: transactionId, event_id: req.params.eventId, guest_name: name, guest_email: email }
            };
            if (stripeDiscountId) sessionParams.discounts = [{ coupon: stripeDiscountId }];
            const session = await stripe.checkout.sessions.create(sessionParams);
            db.prepare("UPDATE transactions SET provider_txn_id = ? WHERE id = ?").run(session.id, transactionId);
            res.json({ success: true, provider: 'stripe', url: session.url, sessionId: session.id, transactionId: transactionId });
        } catch (err) {
            db.prepare("UPDATE transactions SET status = 'failed', metadata_json = ? WHERE id = ?").run(JSON.stringify({ error: err.message }), transactionId);
            res.status(500).json({ error: 'Error al crear sesión: ' + err.message });
        }
    } catch (err) { res.status(500).json({ error: err.message }); }
}

// ── Checkout: crear intención de pago (legacy) ──
// v12.44.857 (auditoría 2026-12-28, R2-pagos): el checkout antiguo NO validaba el aforo de la
// categoría (sobreventa ilimitada) ni tenía limitador. La versión nueva de abajo replica la MISMA
// comprobación que el checkout-session (helper compartido) y añade los topes. El original queda
// aquí como función sin montar.

router.post('/events/:eventId/checkout', checkoutLimiter, (req, res) => {
    try {
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        // v12.44.848 (auditoría 2026-11-25, N14): sin STRIPE_SECRET_KEY se creaba una transacción «pending» y luego fallaba
        if (!stripe) return res.status(503).json({ error: 'Pagos con tarjeta no configurados: falta STRIPE_SECRET_KEY' });
        if (!event.payment_required) return res.status(400).json({ error: 'Este evento no requiere pago' });

        const parsed = checkoutSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { name, email, category_id } = parsed.data;

        // v12.44.848 (auditoría 2026-11-25, D3): la categoría se busca en la BD del evento (donde se crea)
        const category = getEventDb(req.params.eventId).prepare("SELECT * FROM guest_categories WHERE id = ? AND event_id = ?").get(category_id, req.params.eventId);
        if (!category) return res.status(400).json({ error: 'Categoría no encontrada' });
        if (!category.price || category.price <= 0) return res.status(400).json({ error: 'Esta categoría no tiene precio configurado' });

        // v12.44.857 (auditoría 2026-12-28, R2-pagos): MISMA comprobación de aforo que el checkout
        // nuevo (helper compartido), con el MISMO código y mensaje que él usa (400).
        if (!hayAforoCategoria(req.params.eventId, category, 1, [])) {
            return res.status(400).json({ error: 'No hay disponibilidad suficiente para ' + category.name });
        }

        const transactionId = uuidv4();
        const amount = Math.round(category.price * 100); // cents
        const currency = (event.currency || 'USD').toLowerCase();

        // v12.44.857 (auditoría 2026-12-28, R2-pagos): si el mismo comprador (mismo evento + email)
        // ya tiene una «pending» reciente, se REUTILIZA esa fila en vez de crear otra — sin esto,
        // reintentar el checkout llenaba la base de transacciones pendientes inventadas.
        const reutilizable = txnPendienteReutilizable(req.params.eventId, email);
        let txnIdParaPago = transactionId;
        if (reutilizable) {
            txnIdParaPago = reutilizable.id;
            db.prepare("UPDATE transactions SET category_id = ?, amount = ?, guest_name = ? WHERE id = ?").run(category_id, category.price, name, txnIdParaPago);
        } else {
            db.prepare("INSERT INTO transactions (id, event_id, category_id, amount, currency, provider, status, guest_name, guest_email, created_at) VALUES (?, ?, ?, ?, ?, 'stripe', 'pending', ?, ?, ?)").run(
                txnIdParaPago, req.params.eventId, category_id, category.price, event.currency || 'USD', name, email, new Date().toISOString()
            );
        }

        stripe.paymentIntents.create({
            amount: amount,
            currency: currency,
            metadata: { transaction_id: txnIdParaPago, event_id: req.params.eventId, category_id: category_id, guest_name: name, guest_email: email }
        }).then(function(paymentIntent) {
            db.prepare("UPDATE transactions SET provider_txn_id = ? WHERE id = ?").run(paymentIntent.id, txnIdParaPago);
            res.json({
                success: true,
                provider: 'stripe',
                clientSecret: paymentIntent.client_secret,
                transactionId: txnIdParaPago,
                amount: category.price,
                currency: event.currency || 'USD'
            });
        }).catch(function(err) {
            db.prepare("UPDATE transactions SET status = 'failed', metadata_json = ? WHERE id = ?").run(JSON.stringify({ error: err.message }), txnIdParaPago);
            res.status(500).json({ error: 'Error al crear el pago: ' + err.message });
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: checkout antiguo sin aforo ni limitador; sustituido por la versión de v12.44.857
function checkoutLegacy(req, res) {
    try {
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(req.params.eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        // v12.44.848 (auditoría 2026-11-25, N14): sin STRIPE_SECRET_KEY se creaba una transacción «pending» y luego fallaba
        if (!stripe) return res.status(503).json({ error: 'Pagos con tarjeta no configurados: falta STRIPE_SECRET_KEY' });
        if (!event.payment_required) return res.status(400).json({ error: 'Este evento no requiere pago' });

        const parsed = checkoutSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { name, email, category_id } = parsed.data;

        // v12.44.848 (auditoría 2026-11-25, D3): la categoría se busca en la BD del evento (donde se crea)
        const category = getEventDb(req.params.eventId).prepare("SELECT * FROM guest_categories WHERE id = ? AND event_id = ?").get(category_id, req.params.eventId);
        if (!category) return res.status(400).json({ error: 'Categoría no encontrada' });
        if (!category.price || category.price <= 0) return res.status(400).json({ error: 'Esta categoría no tiene precio configurado' });

        const transactionId = uuidv4();
        const amount = Math.round(category.price * 100); // cents
        const currency = (event.currency || 'USD').toLowerCase();

        db.prepare("INSERT INTO transactions (id, event_id, category_id, amount, currency, provider, status, guest_name, guest_email, created_at) VALUES (?, ?, ?, ?, ?, 'stripe', 'pending', ?, ?, ?)").run(
            transactionId, req.params.eventId, category_id, category.price, event.currency || 'USD', name, email, new Date().toISOString()
        );

        stripe.paymentIntents.create({
            amount: amount,
            currency: currency,
            metadata: { transaction_id: transactionId, event_id: req.params.eventId, category_id: category_id, guest_name: name, guest_email: email }
        }).then(function(paymentIntent) {
            db.prepare("UPDATE transactions SET provider_txn_id = ? WHERE id = ?").run(paymentIntent.id, transactionId);
            res.json({
                success: true,
                provider: 'stripe',
                clientSecret: paymentIntent.client_secret,
                transactionId: transactionId,
                amount: category.price,
                currency: event.currency || 'USD'
            });
        }).catch(function(err) {
            db.prepare("UPDATE transactions SET status = 'failed', metadata_json = ? WHERE id = ?").run(JSON.stringify({ error: err.message }), transactionId);
            res.status(500).json({ error: 'Error al crear el pago: ' + err.message });
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
}

// ── Webhook Stripe ──
// v12.44.857 (auditoría 2026-12-28, R2-pagos): la confirmación ahora pasa por
// procesarPagoConfirmado(), que es TODO-O-NADA entre la maestra y la base del evento y tiene
// guard contra confirmaciones simultáneas. La verificación de firma con cuerpo crudo, el cálculo
// de precios y los estados NO cambian. El handler original queda debajo como webhookStripeLegacy.

router.post('/webhooks/stripe', limiters.webhookLimiter, (req, res) => {
    const sig = req.headers['stripe-signature'];
    const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
    // // v12.44.850 (auditoría 2026-11-25, I8): sin secreto es configuración pendiente (400, no 500: un 500 hace que Stripe reintente sin fin)
    if (!endpointSecret) return res.status(400).json({ error: 'Stripe webhook secret no configurado' });

    try {
        var event2 = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    } catch (err) {
        logger.error('[PAYMENTS] Stripe webhook signature verification failed: ' + err.message);
        return res.status(400).send('Signature verification failed');
    }

    const eventData = event2.data.object;
    const meta = eventData.metadata || {};

    // v12.44.857 (auditoría 2026-12-28, R2-pagos): checkout.session.completed y payment_intent.succeeded
    // comparten el mismo camino de confirmación (los dos crean invitados desde la transacción; la
    // única diferencia era carrito multi-item vs. categoría única, y procesarPagoConfirmado cubre
    // ambos via metadata_json.categories con fallback a txn.category_id, igual que las dos ramas viejas).
    if (event2.type === 'checkout.session.completed' || event2.type === 'payment_intent.succeeded') {
        var txnId = meta.transaction_id;
        if (txnId) {
            try {
                const resultado = procesarPagoConfirmado(txnId, event2);
                if (resultado) {
                    // v12.44.844 (auditoría Pagos #5): orden REAL de la firma
                    // triggerWebhooks(eventType, data, eventId)
                    try { triggerWebhooks(WEBHOOK_EVENTS.PAYMENT_COMPLETED, { transactionId: txnId, guestId: resultado.guestId, amount: resultado.txn.amount, currency: resultado.txn.currency, name: resultado.txn.guest_name, email: resultado.txn.guest_email }, resultado.txn.event_id); } catch (e) { logger.error('[PAYMENTS] Error trigger webhook: ' + e.message); }
                    try { logAction(req, 'PAYMENT_COMPLETED', { eventId: resultado.txn.event_id, transactionId: txnId, guestId: resultado.guestId, amount: resultado.txn.amount }); } catch (e) { logger.error('[PAYMENTS] Error log action: ' + e.message); }
                    logger.info('[PAYMENTS] Pago completado: ' + txnId + ' - Guest creado: ' + resultado.guestId);
                }
            } catch (e) {
                // v12.44.857: la confirmación falló a mitad (fallo de BD, guard del cierre…).
                // Se responde 500 para que Stripe REENVÍE el webhook: procesarPagoConfirmado ya
                // compensó (todo o nada), así que el reintento parte de una fila limpia en 'pending'.
                logger.error('[PAYMENTS] Error al confirmar el pago ' + txnId + ' (se responde 500 para que Stripe reintente): ' + e.message);
                return res.status(500).json({ error: 'Error al confirmar el pago: ' + e.message });
            }
        }
    }

    res.json({ received: true });
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: webhook con confirmación NO atómica entre las dos bases; sustituido por la versión de v12.44.857
function webhookStripeLegacy(req, res) {
    const sig = req.headers['stripe-signature'];
    const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
    // // v12.44.850 (auditoría 2026-11-25, I8): sin secreto es configuración pendiente (400, no 500: un 500 hace que Stripe reintente sin fin)
    if (!endpointSecret) return res.status(400).json({ error: 'Stripe webhook secret no configurado' });

    try {
        var event2 = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
    } catch (err) {
        logger.error('[PAYMENTS] Stripe webhook signature verification failed: ' + err.message);
        return res.status(400).send('Signature verification failed');
    }

    const eventData = event2.data.object;
    const meta = eventData.metadata || {};

    // Handle checkout.session.completed (Stripe Checkout)
    function createGuestFromTxn(txn, catId, now, eventDb) {
        const gId = uuidv4(); const qrT = uuidv4().replace(/-/g, '').slice(0, 12);
        eventDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, is_new_registration, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'confirmed', ?)").run(gId, txn.event_id, txn.guest_name, txn.guest_email, catId || txn.category_id, qrT, now);
        return gId;
    }

    if (event2.type === 'checkout.session.completed') {
        var txnId = meta.transaction_id;
        if (txnId) {
            var txn = db.prepare("SELECT * FROM transactions WHERE id = ?").get(txnId);
            if (txn && txn.status === 'pending') {
                var now = new Date().toISOString();
                var eventDb = getEventDb(txn.event_id);
                let firstGuestId = null;

                // Check if cart (multiple items) or single item
                let meta2
                try { meta2 = JSON.parse(txn.metadata_json || '{}'); if (typeof meta2 === 'string') meta2 = JSON.parse(meta2); } catch(e) { meta2 = {}; }
                (meta2 && meta2.categories) || (meta2.data && meta2.data.object && meta2.data.object.metadata);

                // v12.44.844 (auditoría Pagos #2 y #7): crear invitados, MERGE del metadata
                // (antes se pisaba con el evento crudo de Stripe, perdiendo la traza del
                // cupón), consumir el cupón UNA vez y marcar completed — TODO atómico.
                // Antes: completed ANTES de crear invitados y sin transacción — un fallo
                // dejaba pago sin ticket irrecuperable (el guard pending bloqueaba reintentos).
                db.transaction(() => {
                    if (txn.metadata_json) {
                        const parsed = JSON.parse(txn.metadata_json);
                        const cats = parsed.categories || [];
                        cats.forEach(function(catId) {
                            const gId = createGuestFromTxn(txn, catId, now, eventDb);
                            if (!firstGuestId) firstGuestId = gId;
                        });
                    }

                    if (!firstGuestId) {
                        firstGuestId = createGuestFromTxn(txn, txn.category_id, now, eventDb);
                    }

                    if (meta2.applied_coupon_id) {
                        db.prepare("UPDATE coupons SET current_uses = current_uses + 1 WHERE id = ? AND (max_uses = 0 OR current_uses < max_uses)").run(meta2.applied_coupon_id); // v12.44.848 (auditoría 2026-11-25, D11)
                    }
                    const metaMerge = Object.assign({}, meta2, { stripe_event: event2.type, stripe_event_id: event2.id });
                    db.prepare("UPDATE transactions SET status = 'completed', completed_at = ?, metadata_json = ?, guest_id = ? WHERE id = ?").run(now, JSON.stringify(metaMerge), firstGuestId, txnId);
                })();
                // v12.44.844 (auditoría Pagos #5): orden REAL de la firma
                // triggerWebhooks(eventType, data, eventId) — antes el UUID entraba como tipo
                // de evento y PAYMENT_COMPLETED nunca se disparaba.
                try { triggerWebhooks(WEBHOOK_EVENTS.PAYMENT_COMPLETED, { transactionId: txnId, guestId: firstGuestId, amount: txn.amount, currency: txn.currency, name: txn.guest_name, email: txn.guest_email }, txn.event_id); } catch(e) { logger.error('[PAYMENTS] Error trigger webhook: ' + e.message); }
                try { logAction(req, 'PAYMENT_COMPLETED', { eventId: txn.event_id, transactionId: txnId, guestId: firstGuestId, amount: txn.amount }); } catch(e) { logger.error('[PAYMENTS] Error log action: ' + e.message); }
                logger.info('[PAYMENTS] Checkout completado: ' + txnId);
            }
        }
    }

    if (event2.type === 'payment_intent.succeeded') {
        var txnId = meta.transaction_id;

        if (txnId) {
            txn = db.prepare("SELECT * FROM transactions WHERE id = ?").get(txnId);
            if (txn && txn.status === 'pending') {
                now = new Date().toISOString();

                // v12.44.844 (auditoría Pagos #2): atómico — invitado + completed juntos
                let metaLocal = {};
                try { metaLocal = JSON.parse(txn.metadata_json || '{}'); if (typeof metaLocal === 'string') metaLocal = JSON.parse(metaLocal); } catch(e) { metaLocal = {}; }
                const guestId = uuidv4();
                const qrToken = uuidv4().replace(/-/g, '').slice(0, 12);
                eventDb = getEventDb(txn.event_id);
                const metaMerge2 = Object.assign({}, metaLocal, { stripe_event: event2.type, stripe_event_id: event2.id });
                db.transaction(() => {
                    eventDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, is_new_registration, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'confirmed', ?)").run(
                        guestId, txn.event_id, txn.guest_name, txn.guest_email, txn.category_id, qrToken, now
                    );
                    if (metaLocal.applied_coupon_id) {
                        db.prepare("UPDATE coupons SET current_uses = current_uses + 1 WHERE id = ? AND (max_uses = 0 OR current_uses < max_uses)").run(metaLocal.applied_coupon_id); // v12.44.848 (auditoría 2026-11-25, D11)
                    }
                    db.prepare("UPDATE transactions SET status = 'completed', completed_at = ?, metadata_json = ?, guest_id = ? WHERE id = ?").run(now, JSON.stringify(metaMerge2), guestId, txnId);
                })();

                // v12.44.844 (auditoría Pagos #5): argumentos en orden real
                try { triggerWebhooks(WEBHOOK_EVENTS.PAYMENT_COMPLETED, { transactionId: txnId, guestId: guestId, amount: txn.amount, currency: txn.currency, name: txn.guest_name, email: txn.guest_email }, txn.event_id); } catch(e) {}
                try { logAction(req, 'PAYMENT_COMPLETED', { eventId: txn.event_id, transactionId: txnId, guestId: guestId, amount: txn.amount }); } catch(e) {}

                logger.info('[PAYMENTS] Pago completado: ' + txnId + ' - Guest creado: ' + guestId);
            }
        }
    }

    res.json({ received: true });
}

// ── Listar transacciones ──

router.get('/events/:eventId/transactions', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const txs = db.prepare("SELECT * FROM transactions WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId);
        res.json(txs);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// v12.44.857 (auditoría 2026-12-28, R2-pagos): control de acceso para UNA transacción. Antes
// cualquier PRODUCTOR con sesión podía leer la transacción (con datos de comprador) de cualquier
// evento. El evento de la transacción se resuelve de la fila y se aplica la MISMA regla que
// requireEventAccess (ADMIN pasa siempre; el resto necesita acceso al evento: dueño, asignado o
// su grupo). Un id con formato inválido responde 400 antes de tocar la base.
function requireTransactionAccess(req, res, next) {
    const id = String(req.params.id || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return res.status(400).json({ error: 'ID de transacción inválido' });
    }
    const txn = db.prepare("SELECT * FROM transactions WHERE id = ?").get(id);
    if (!txn) return res.status(404).json({ error: 'Transacción no encontrada' });
    if (req.userRole !== 'ADMIN') {
        const eventId = castId('events', txn.event_id);
        if (!eventId || !hasEventAccess(req.userId, eventId, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
    }
    req.transaction = txn;
    next();
}

router.get('/transactions/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), requireTransactionAccess, (req, res) => {
    try {
        res.json(req.transaction);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: lectura de transacción sin control de acceso al evento; sustituida por la versión de v12.44.857
function getTransactionLegacy(req, res) {
    try {
        const txn = db.prepare("SELECT * FROM transactions WHERE id = ?").get(req.params.id);
        if (!txn) return res.status(404).json({ error: 'Transacción no encontrada' });
        res.json(txn);
    } catch (err) { res.status(500).json({ error: err.message }); }
}

// ─── Receipt PDF (C4-07) ───
// v12.44.857 (auditoría 2026-12-28, R2-pagos): el recibo expone los MISMOS datos de comprador que
// GET /transactions/:id, así que también pasa por requireTransactionAccess (400 id inválido,
// 404 si no existe, 403 sin acceso al evento). El PDF y sus encabezados de respuesta no cambian.

router.get('/transactions/:id/receipt', authMiddleware(['ADMIN', 'PRODUCTOR']), requireTransactionAccess, (req, res) => {
    try {
        const txn = db.prepare("SELECT t.*, e.name as event_name, e.date as event_date, e.location as event_location FROM transactions t JOIN events e ON t.event_id = e.id WHERE t.id = ?").get(req.params.id);
        if (!txn) return res.status(404).json({ error: 'Transacción no encontrada' });

        const { jsPDF } = require('jspdf');
        const doc = new jsPDF();

        // Colors
        const primary = [124, 58, 237];
        doc.setFillColor(primary[0], primary[1], primary[2]);
        doc.rect(0, 0, 210, 35, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(22);
        doc.text('RECIBO DE PAGO', 15, 20);
        doc.setFontSize(10);
        doc.text('Check Pro - Smart Eventos', 15, 30);

        doc.setTextColor(60, 60, 60);
        doc.setFontSize(16);
        doc.text('Comprobante de pago', 15, 50);

        doc.setFontSize(10);
        doc.text('Folio: ' + txn.id, 15, 62);
        // BLOQUE RETIRADO (v12.44.863, A40): doc.text('Fecha: ' + new Date(txn.created_at).toLocaleString('es-MX'), 15, 70); — hora del proceso (UTC): 5 horas atrasada.
        doc.text('Fecha: ' + formatearFechaHora(txn.created_at), 15, 70);
        doc.text('Estado: ' + (txn.status === 'completed' ? '✅ Pagado' : txn.status), 15, 78);

        // Event info
        doc.setFontSize(12);
        doc.text('Evento: ' + (txn.event_name || ''), 15, 92);
        doc.setFontSize(10);
        // BLOQUE RETIRADO (v12.44.863, A40): new Date(txn.event_date).toLocaleDateString() pintaba con
        // la zona del proceso (UTC en producción): el recibo mostraba el día cambiado. Ahora usa la
        // zona de la aplicación (APP_TIMEZONE).
        // doc.text('Fecha evento: ' + (txn.event_date ? new Date(txn.event_date).toLocaleDateString() : '-'), 15, 100);
        doc.text('Fecha evento: ' + (txn.event_date ? formatearFecha(txn.event_date) : '-'), 15, 100);
        doc.text('Ubicación: ' + (txn.event_location || '-'), 15, 108);

        // Guest info
        doc.setFontSize(12);
        doc.text('Cliente:', 15, 124);
        doc.setFontSize(10);
        doc.text('Nombre: ' + (txn.guest_name || '-'), 15, 132);
        doc.text('Email: ' + (txn.guest_email || '-'), 15, 140);

        // Amount
        doc.setFontSize(16);
        doc.setTextColor(primary[0], primary[1], primary[2]);
        doc.text('Total pagado: $' + parseFloat(txn.amount || 0).toFixed(2) + ' ' + (txn.currency || 'USD'), 15, 160);

        doc.setTextColor(100);
        doc.setFontSize(8);
        doc.text('Este comprobante fue generado electrónicamente por Check Pro.', 15, 280);

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename=recibo_' + txn.id.slice(0, 8) + '.pdf');
        res.send(Buffer.from(doc.output('arraybuffer')));
    } catch(err) { logger.error('[RECEIPT] Error: ' + err.message); res.status(500).json({ error: err.message }); }
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: recibo sin control de acceso al evento; sustituido por la versión de v12.44.857
function receiptLegacy(req, res) {
    try {
        const txn = db.prepare("SELECT t.*, e.name as event_name, e.date as event_date, e.location as event_location FROM transactions t JOIN events e ON t.event_id = e.id WHERE t.id = ?").get(req.params.id);
        if (!txn) return res.status(404).json({ error: 'Transacción no encontrada' });

        const { jsPDF } = require('jspdf');
        const doc = new jsPDF();
        doc.text('RECIBO DE PAGO', 15, 20);
        res.setHeader('Content-Type', 'application/pdf');
        res.send(Buffer.from(doc.output('arraybuffer')));
    } catch(err) { logger.error('[RECEIPT] Error: ' + err.message); res.status(500).json({ error: err.message }); }
}

// ─── Coupons (C4-06) ───

router.get('/events/:eventId/coupons', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try { res.json(db.prepare("SELECT * FROM coupons WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId)); } catch(err) { res.status(500).json({ error: err.message }); }
});

router.post('/events/:eventId/coupons', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { code, discount_type, discount_value, max_uses, expires_at } = req.body;
        if (!code || !discount_value) return res.status(400).json({ error: 'Código y valor requeridos' });
        const id = require('uuid').v4();
        db.prepare("INSERT INTO coupons (id, event_id, code, discount_type, discount_value, max_uses, expires_at) VALUES (?, ?, UPPER(?), ?, ?, ?, ?)").run(id, req.params.eventId, code, discount_type || 'percentage', parseFloat(discount_value) || 0, parseInt(max_uses) || 0, expires_at || null);
        res.json({ success: true, id: id });
    } catch(err) {
        // A7: código duplicado → respuesta clara en vez de 500 genérico
        if (String(err.message).includes('UNIQUE')) {
            return res.status(409).json({ error: 'Ya existe un cupón con ese código en este evento' });
        }
        res.status(500).json({ error: err.message });
    }
});

router.put('/events/:eventId/coupons/:couponId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const d = req.body;
        db.prepare("UPDATE coupons SET code = COALESCE(UPPER(?), code), discount_type = COALESCE(?, discount_type), discount_value = COALESCE(?, discount_value), max_uses = COALESCE(?, max_uses), expires_at = COALESCE(?, expires_at), is_active = COALESCE(?, is_active) WHERE id = ? AND event_id = ?").run(
            d.code || null, d.discount_type || null, d.discount_value != null ? parseFloat(d.discount_value) : null, d.max_uses != null ? parseInt(d.max_uses) : null, d.expires_at || null, d.is_active !== undefined ? (d.is_active ? 1 : 0) : null, req.params.couponId, req.params.eventId
        );
        res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

router.delete('/events/:eventId/coupons/:couponId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try { db.prepare("DELETE FROM coupons WHERE id = ? AND event_id = ?").run(req.params.couponId, req.params.eventId); res.json({ success: true }); } catch(err) { res.status(500).json({ error: err.message }); }
});

// Validate and apply coupon (public)
// v12.44.857 (auditoría 2026-12-28, R2-pagos): ruta pública SIN limitador → ahora lleva uno por IP
// (PAYMENTS_COUPON_VALIDATE_MAX / PAYMENTS_COUPON_VALIDATE_WINDOW_MS). La lógica y el formato de la
// respuesta no cambian. El original queda debajo como validateCouponLegacy, sin montar.
router.post('/events/:eventId/coupons/validate', couponValidateLimiter, (req, res) => {
    try {
        const { code, items } = req.body;
        if (!code) return res.json({ valid: false, error: 'Código requerido' });
        const coupon = db.prepare("SELECT * FROM coupons WHERE event_id = ? AND code = UPPER(?) AND is_active = 1").get(req.params.eventId, code);
        if (!coupon) return res.json({ valid: false, error: 'Cupón no válido' });
        if (coupon.max_uses > 0 && coupon.current_uses >= coupon.max_uses) return res.json({ valid: false, error: 'Cupón agotado' });
        if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) return res.json({ valid: false, error: 'Cupón expirado' });

        let total = 0;
        if (items && Array.isArray(items)) {
            items.forEach(function(item) {
                const cat = getEventDb(req.params.eventId).prepare("SELECT price FROM guest_categories WHERE id = ? AND event_id = ?").get(item.category_id, req.params.eventId);
                if (cat) total += (cat.price || 0) * (parseInt(item.quantity) || 1);
            });
        }

        let discount = 0;
        if (coupon.discount_type === 'percentage') discount = total * (coupon.discount_value / 100);
        else discount = Math.min(coupon.discount_value, total);

        res.json({ valid: true, coupon: { id: coupon.id, code: coupon.code, discount_type: coupon.discount_type, discount_value: coupon.discount_value }, total: total, discount: discount, finalTotal: Math.max(0, total - discount) });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: validación pública de cupón sin limitador; sustituida por la versión de v12.44.857
function validateCouponLegacy(req, res) {
    try {
        const { code, items } = req.body;
        if (!code) return res.json({ valid: false, error: 'Código requerido' });
        const coupon = db.prepare("SELECT * FROM coupons WHERE event_id = ? AND code = UPPER(?) AND is_active = 1").get(req.params.eventId, code);
        if (!coupon) return res.json({ valid: false, error: 'Cupón no válido' });
        if (coupon.max_uses > 0 && coupon.current_uses >= coupon.max_uses) return res.json({ valid: false, error: 'Cupón agotado' });
        if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) return res.json({ valid: false, error: 'Cupón expirado' });

        let total = 0;
        if (items && Array.isArray(items)) {
            items.forEach(function(item) {
                const cat = getEventDb(req.params.eventId).prepare("SELECT price FROM guest_categories WHERE id = ? AND event_id = ?").get(item.category_id, req.params.eventId);
                if (cat) total += (cat.price || 0) * (parseInt(item.quantity) || 1);
            });
        }

        let discount = 0;
        if (coupon.discount_type === 'percentage') discount = total * (coupon.discount_value / 100);
        else discount = Math.min(coupon.discount_value, total);

        res.json({ valid: true, coupon: { id: coupon.id, code: coupon.code, discount_type: coupon.discount_type, discount_value: coupon.discount_value }, total: total, discount: discount, finalTotal: Math.max(0, total - discount) });
    } catch(err) { res.status(500).json({ error: err.message }); }
}

module.exports = { router, getEventDb };
