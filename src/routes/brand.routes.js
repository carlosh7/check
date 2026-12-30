/**
 * Rutas PÚBLICAS de marca (branding) del evento — v12.44.859 (auditoría 2026-12-28, Fase 4 / ítem 4)
 *
 * La pestaña Marca guardaba cinco valores (brand_primary_color, brand_logo_url, custom_css,
 * brand_header_html, brand_footer_html) que ninguna página pintaba: el texto de ayuda del
 * editor apuntaba al registro público y este no los aplicaba. Este router es el consumidor
 * público (sin autenticación, como la página de registro que lo llama):
 *   - GET /api/brand/:eventId            → JSON saneado (color, logo, CSS propio, cabecera y pie)
 *   - GET /api/brand/:eventId/custom.css → la hoja propia del evento, como text/css con caché corta
 *
 * El saneado del lado SERVIDOR es la primera barrera: color con expresión regular anclada,
 * logo solo de rutas del propio servidor, hoja CSS retirada si trama cargas externas o
 * scripts. El saneado definitivo del HTML ocurre en el NAVEGADOR con lista blanca
 * (public/js/modules/safe-html.js), que es donde se construye el documento: aquí el
 * header/footer solo se RECORTAN a un tamaño máximo — se sirven tal cual los guardó el
 * organizador para que el saneador del navegador decida etiqueta por etiqueta.
 */
const express = require('express');
const router = express.Router();
const { db } = require('../../database');

// Tope de caracteres para la cabecera y el pie de marca (v12.44.859): más que suficiente para
// un saludo y unas condiciones; evita servir megas de «HTML» malintencionado o basura.
const MAX_BRAND_HTML_CHARS = 5000;
// Tope de bytes de la hoja custom.css (v12.44.859): si el organizador pasa de aquí, la hoja
// entera se retira (una hoja legítima de aspecto no necesita 50 KB).
const MAX_CUSTOM_CSS_BYTES = 50 * 1024;
// Versión para la URL de la hoja (rompe caché del navegador en cada despliegue).
const BRAND_VERSION = '12.44.859';
// Caché pública corta de la hoja: 5 minutos (la marca no cambia cada segundo y el
// organizador puede esperar ese minuto al ajustarla).
const CUSTOM_CSS_CACHE = 'public, max-age=300';
// Comentario con el que se responde una hoja retirada por seguridad.
const HOJA_RETIRADA = '/* hoja retirada por seguridad */';

// Color: SOLO #RRGGBB o #RGB, anclado a ambos extremos. Cualquier otra cosa → null.
const RE_COLOR = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;
// Patrones prohibidos en la hoja CSS: importar hojas ajenas, guiones descriptivos legacy
// que ejecutan código (expression era de IE, -moz-binding de XBL), comportamientos HTM y
// javascript: directo.
const RE_CSS_PROHIBIDO = /@import|javascript:|expression\s*\(|-moz-binding|behavior:/i;

function colorValidoServidor(valor) {
    const texto = String(valor == null ? '' : valor).trim();
    return RE_COLOR.test(texto) ? texto : null;
}

/**
 * Acepta solo rutas del PROPIO servidor (v12.44.859): una imagen de un servidor ajeno
 * delataría la dirección IP de cada visitante al cargarla. Relativas que empiezan por '/'
 * (sin '//' de protocolo-relativo, sin '..' de recorrido y sin '\' de Windows) o absolutas
 * http(s) cuyo host coincida con el de la petición. Cualquier otra cosa → null.
 */
function rutaPropiaServidor(valor, req) {
    const texto = String(valor == null ? '' : valor).trim();
    if (!texto) return null;
    if (texto.charAt(0) === '/') {
        if (texto.charAt(1) === '/') return null;        // //host → cambio de origen disimulado
        if (texto.indexOf('..') !== -1) return null;      // recorrido de directorios
        if (texto.indexOf('\\') !== -1) return null;      // separador de Windows
        return texto;
    }
    try {
        const url = new URL(texto);
        const hostPeticion = req.get('host') || '';
        const hostnamePeticion = req.hostname || '';
        if ((url.protocol === 'http:' || url.protocol === 'https:') &&
            (url.host === hostPeticion || url.hostname === hostnamePeticion)) {
            return texto;
        }
    } catch (e) { /* no era una URL absoluta válida */ }
    return null;
}

/**
 * Objetivo de un url(...) del CSS: solo rutas propias (misma regla que el logo).
 * Devuelve null si el objetivo no es del propio servidor.
 */
function objetivoUrlPropio(objetivo, req) {
    return rutaPropiaServidor(objetivo, req) !== null;
}

/**
 * La hoja se retira ENTERA si contiene un patrón prohibido o un url() ajeno: retirar solo
 * la línea dejaría pasar ofuscaciones multilínea (un @import partido en dos líneas). Una
 * hoja legítima no trae nada de esto; si llega, es un intento — fuera todo.
 */
function hojaCssEsSegura(css, req) {
    const texto = String(css == null ? '' : css);
    if (RE_CSS_PROHIBIDO.test(texto)) return false;
    const reUrl = /url\s*\(\s*(['"]?)([^)'"]*)\1\s*\)/gi;
    let m;
    while ((m = reUrl.exec(texto)) !== null) {
        const objetivo = String(m[2] || '').trim();
        if (!objetivo || !objetivoUrlPropio(objetivo, req)) return false;
    }
    return true;
}

function recortarHtml(valor) {
    const texto = String(valor == null ? '' : valor);
    if (!texto.trim()) return null;
    // Se sirve tal cual lo guardó el organizador (recortado de tamaño): el saneado de verdad
    // lo hace el navegador con lista blanca (safe-html.js), donde se construye el documento.
    return texto.slice(0, MAX_BRAND_HTML_CHARS);
}

// Columnas exactas de la marca: nada más (ni reg_logo_url ni campos de registro, que ya
// entrega GET /api/event/:id).
const SQL_MARCA = 'SELECT id, brand_primary_color, brand_logo_url, custom_css, brand_header_html, brand_footer_html FROM events WHERE id = ?';

function cargarEvento(eventId) {
    const id = String(eventId == null ? '' : eventId).trim();
    if (!id || id.length > 64) return null;
    try {
        return db.prepare(SQL_MARCA).get(id) || null;
    } catch (e) {
        return null;
    }
}

// GET /api/brand/:eventId — JSON saneado para el navegador (la página de registro lo consume)
router.get('/:eventId', (req, res) => {
    const event = cargarEvento(req.params.eventId);
    if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

    const tieneHoja = !!(event.custom_css && String(event.custom_css).trim());
    // res.type/res.setHeader con valores fijos: nada de contenido del organizador en cabeceras
    res.type('application/json');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
        primary_color: colorValidoServidor(event.brand_primary_color),
        logo_url: rutaPropiaServidor(event.brand_logo_url, req),
        has_custom_css: tieneHoja,
        custom_css_url: tieneHoja
            ? '/api/brand/' + encodeURIComponent(String(req.params.eventId).trim()) + '/custom.css?v=' + BRAND_VERSION
            : null,
        header_html: recortarHtml(event.brand_header_html),
        footer_html: recortarHtml(event.brand_footer_html)
    });
});

// GET /api/brand/:eventId/custom.css — la hoja propia del evento, con tipo MIME y caché FIJOS
// (valores constantes en el código: el contenido del organizador nunca llega a una cabecera).
router.get('/:eventId/custom.css', (req, res) => {
    const event = cargarEvento(req.params.eventId);
    if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

    const css = String(event.custom_css == null ? '' : event.custom_css);
    if (!css.trim()) return res.status(404).json({ error: 'El evento no tiene CSS propio' });

    res.type('text/css; charset=utf-8');
    res.setHeader('Cache-Control', CUSTOM_CSS_CACHE);
    res.removeHeader('Pragma'); // el middleware de seguridad la marca no-cache para /api/; la hoja es pública y cacheable

    const excedeTamano = Buffer.byteLength(css, 'utf8') > MAX_CUSTOM_CSS_BYTES;
    if (excedeTamano || !hojaCssEsSegura(css, req)) {
        return res.status(200).send(HOJA_RETIRADA);
    }
    return res.status(200).send(css);
});

module.exports = router;
