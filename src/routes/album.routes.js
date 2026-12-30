/**
 * Rutas de Álbum de Fotos Compartido (C11-07)
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const logger = require('../utils/logger'); // B6 (v12.44.859): avisos del optimizador de fotos

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.854 (auditoría 2026-12-28, A8, punto a): comprobación de acceso al evento en la subida con JWT
const { hasEventAccess } = require('../utils/helpers');
const UPLOAD_DIR = process.env.DATA_PATH ? path.join(process.env.DATA_PATH, 'photos') : path.join(__dirname, '../../uploads/photos');
// v12.44.854 (auditoría 2026-12-28, A8, punto c): las fotos de asistentes (guest_token) quedan
// PENDIENTES de aprobación y hoy son accesibles por su URL antes de aprobarse: se guardan en
// photos-pending, carpeta que NO se sirve estáticamente (solo photos/uploads se sirven en server.js).
const PENDING_DIR = process.env.DATA_PATH ? path.join(process.env.DATA_PATH, 'photos-pending') : path.join(__dirname, '../../uploads/photos-pending');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(PENDING_DIR)) fs.mkdirSync(PENDING_DIR, { recursive: true });

const upload = multer({
    storage: multer.diskStorage({
        // v12.44.854 (auditoría 2026-12-28, A8, punto c): si el multipart ya trajo el guest_token,
        // el archivo se guarda directamente en photos-pending (no servida); si los campos llegan
        // después del archivo, el handler de /upload lo mueve a pendientes antes de insertar la fila.
        destination: function(req, file, cb) {
            if (req.body && req.body.guest_token) return cb(null, PENDING_DIR);
            cb(null, UPLOAD_DIR);
        },
        filename: function(req, file, cb) {
        // v12.44.844 (auditoría Invitados #7): extensión BLANCA según mimetype — el nombre
        // original del invitado NO se usa (un .svg pasa el filtro image/* y ejecuta JS)
        const seguras = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
        cb(null, Date.now() + '_' + uuidv4().slice(0, 8) + (seguras[file.mimetype] || '.jpg'));
    }
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: function(req, file, cb) {
        // v12.44.844: whitelist estricta — SVG fuera (puede contener <script>)
        if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) return cb(new Error('Solo imágenes (jpg, png, webp, gif)'), false);
        cb(null, true);
    }
});

// ─── v12.44.859 (auditoría 2026-12-28, B6): optimizador real de las fotos del álbum ───
// El «optimizador» que vivía en src/routes/index.js solo volvía a llamar al middleware de
// subida: las fotos se guardaban tal cual (y sus EXIF — con la ubicación donde se tomó la
// foto, un dato personal — viajaban hasta la carpeta pública). Este es el optimizador de
// verdad, montado SOLO en la subida del álbum: logos, favoritos y fotos de perfil usan otras
// rutas que no pasan por aquí, así que no les afecta.
const MAX_ALBUM_PHOTO_SIDE = 1920;                    // lado mayor máximo (px) de la foto guardada
const MAX_ALBUM_PHOTO_PIXELS = 50 * 1000 * 1000;      // techo de 50 megapíxeles (anti-DoS al decodificar)
const ALBUM_PHOTO_QUALITY = 82;                       // recompresión JPEG/WebP
// Firmas mágicas por mimetype: para separar «declara ser imagen y lo es» de «solo lo declara».
const ALBUM_PHOTO_MAGICS = {
    'image/jpeg': (b) => b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF,
    'image/png': (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47,
    'image/webp': (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
    'image/gif': (b) => b.length >= 4 && b.toString('ascii', 0, 3) === 'GIF'
};

function rechazarNoImagen(req, res) {
    // el archivo ya estaba en disco (multer de disco): se retira antes de responder 400
    if (req.file && req.file.path) { try { fs.unlinkSync(req.file.path); } catch (e) {} }
    return res.status(400).json({ error: 'El archivo no es una imagen válida (jpg, png o webp)' });
}

async function optimizeUploadedImage(req, res, next) {
    if (!req.file) return next();
    // los GIF pasan intactos: sharp no trata bien los animados y redimensionarlos los rompería
    if (req.file.mimetype === 'image/gif') return next();
    let sharp;
    try { sharp = require('sharp'); } catch (e) { logger.warn('[ALBUM] sharp no disponible: la foto se guarda sin optimizar'); return next(); }
    // buffer de memoria o archivo en disco (el álbum usa multer de disco)
    let buffer = req.file.buffer;
    if (!buffer && req.file.path) { try { buffer = fs.readFileSync(req.file.path); } catch (e) { buffer = null; } }
    if (!buffer) return next();
    // un archivo que declara ser imagen pero no tiene su firma → 400 (sin dejar nada en disco)
    const tieneFirma = ALBUM_PHOTO_MAGICS[req.file.mimetype];
    if (!tieneFirma || !tieneFirma(buffer)) return rechazarNoImagen(req, res);
    try {
        // los metadatos se leen SIN techo (solo la cabecera, sin decodificar): así el 400 por
        // megapíxeles es nuestro y no una excepción genérica de sharp
        const meta = await sharp(buffer).metadata();
        if (meta.width && meta.height && (meta.width * meta.height) > MAX_ALBUM_PHOTO_PIXELS) {
            if (req.file.path) { try { fs.unlinkSync(req.file.path); } catch (e) {} }
            return res.status(400).json({ error: 'La imagen supera el máximo de ' + (MAX_ALBUM_PHOTO_PIXELS / 1e6) + ' megapíxeles' });
        }
        // rotar según la orientación EXIF (el giro queda horneado en los píxeles) y NO copiar
        // metadatos: sharp los descarta salvo lo que se pida explícitamente — el EXIF (con la
        // ubicación GPS) se va; solo se conserva el perfil de color, que no es dato personal.
        let pipeline = sharp(buffer, { limitInputPixels: MAX_ALBUM_PHOTO_PIXELS })
            .rotate()
            .resize(MAX_ALBUM_PHOTO_SIDE, MAX_ALBUM_PHOTO_SIDE, { fit: 'inside', withoutEnlargement: true })
            .keepIccProfile();
        // recomprimir SIEMPRE en su propio formato (un logo PNG con transparencia sigue siendo PNG)
        if (req.file.mimetype === 'image/png') pipeline = pipeline.png({ compressionLevel: 9 });
        else if (req.file.mimetype === 'image/webp') pipeline = pipeline.webp({ quality: ALBUM_PHOTO_QUALITY });
        else pipeline = pipeline.jpeg({ quality: ALBUM_PHOTO_QUALITY, mozjpeg: true });
        const optimizado = await pipeline.toBuffer();
        if (req.file.path) {
            // escritura atómica: temp + rename — nunca un archivo a medias servible en disco
            const tmp = req.file.path + '.tmp-' + process.pid + '-' + Date.now();
            fs.writeFileSync(tmp, optimizado);
            fs.renameSync(tmp, req.file.path);
        } else {
            req.file.buffer = optimizado;
        }
        req.file.size = optimizado.length;
        req.file.optimized = true;
        return next();
    } catch (e) {
        // imagen con firma válida pero ilegible (p. ej. JPEG recortado sin datos de imagen):
        // se conserva el original tal como llegaba hasta ahora — el mismo comportamiento de antes.
        logger.warn('[ALBUM] foto no optimizable, se conserva el original: ' + e.message);
        return next();
    }
}

// ─── v12.44.859: el permiso se comprueba ANTES de procesar la foto ───
// El optimizador corre entre la subida y el manejador, así que la imagen se decodificaba, giraba y
// reescalaba ANTES de mirar si quien la mandaba tenía acceso al evento: quien no lo tenía hacía
// gastar procesador al servidor (hasta 50 megapíxeles por intento) y recibía un 400 de «no es una
// imagen» en vez del 403 de siempre (lo detectó la regresión de la Fase 0 en el ensayo de esta fase).
// Esta pieza repite la decisión del manejador —asistente con credencial de ESE evento, u organizador
// con acceso— y no deja pasar a la foto hasta tener el permiso. Las comprobaciones del manejador se
// quedan como estaban: dos puertas, no una.
function authorizeAlbumUpload(req, res, next) {
    try {
        if (!req.file) return next(); // sin archivo: el manejador responde «Archivo requerido»
        const { guest_token, event_id } = req.body || {};
        const retirarArchivo = function() { if (req.file && req.file.path) { try { fs.unlinkSync(req.file.path); } catch (e) {} } };
        if (!event_id) { retirarArchivo(); return res.status(400).json({ error: 'event_id requerido' }); }
        if (guest_token) {
            const found = require('../utils/event-db').findGuestByQrToken(guest_token);
            const guest = found && String(found.guest.event_id) === String(event_id) ? found.guest : null;
            if (!guest) { retirarArchivo(); return res.status(401).json({ error: 'Invitado no válido' }); }
            return next();
        }
        const auth = (req.headers.authorization || '').replace('Bearer ', '');
        const payload = auth ? require('../security/jwt').verifyToken(auth) : null;
        if (!payload) { retirarArchivo(); return res.status(401).json({ error: 'Autenticación requerida' }); }
        const user = db.prepare("SELECT id, role FROM users WHERE id = ?").get(String(payload.userId));
        if (!user || !hasEventAccess(user.id, event_id, user.role)) {
            retirarArchivo();
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
        return next();
    } catch (e) {
        return res.status(500).json({ error: 'Error interno' });
    }
}

// Subir foto (público — con guest_token)
// B6 (v12.44.859): la foto pasa por el optimizador real ANTES de guardarse definitivamente:
// rota por orientación EXIF, retira metadatos (ubicación), limita a 1920 px el lado mayor,
// recompresión en su propio formato, 400 para no-imágenes y para fotos de más de 50 MP.
// v12.44.859: antes del optimizador va la comprobación de permiso (authorizeAlbumUpload).
// BLOQUE RETIRADO (v12.44.859, permiso antes de procesar): router.post('/upload', upload.single('photo'), optimizeUploadedImage, …
router.post('/upload', upload.single('photo'), authorizeAlbumUpload, optimizeUploadedImage, (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'Archivo requerido' });
        const { guest_token, caption, event_id } = req.body;
        if (!event_id) { fs.unlinkSync(req.file.path); return res.status(400).json({ error: 'event_id requerido' }); }

        let guestId = null;
        let approved = 0;
        let filePath = req.file.path;

        if (guest_token) {
            // Flujo asistente (portal): queda pendiente de aprobación
            // v12.44.854 (auditoría 2026-12-28, A12, remate): antes buscaba solo en la maestra; los asistentes
            // creados por el organizador, importados o de Stripe viven SOLO en la BD de su evento y recibían 401.
            const found = require('../utils/event-db').findGuestByQrToken(guest_token);
            const guest = found && String(found.guest.event_id) === String(event_id) ? found.guest : null;
            if (!guest) { fs.unlinkSync(req.file.path); return res.status(401).json({ error: 'Invitado no válido' }); }
            guestId = guest.id;
            // v12.44.854 (auditoría 2026-12-28, A8, punto c): asegurar que la foto del invitado queda
            // en photos-pending (no servida). Si el multipart trajo el archivo antes que los campos,
            // multer la dejó en UPLOAD_DIR: se mueve a pendientes ANTES de responder.
            if (path.dirname(filePath) !== PENDING_DIR) {
                const pendingPath = path.join(PENDING_DIR, req.file.filename);
                fs.renameSync(filePath, pendingPath);
                filePath = pendingPath;
                req.file.path = pendingPath;
            }
            // v12.44.854 (auditoría 2026-12-28, A8, punto d): cuota — máximo 60 fotos pendientes por
            // invitado y 300 por evento; al superarlo se responde 429 borrando el archivo.
            const pendGuest = db.prepare("SELECT COUNT(*) as c FROM event_photos WHERE guest_id = ? AND approved = 0").get(guestId).c;
            const pendEvent = db.prepare("SELECT COUNT(*) as c FROM event_photos WHERE event_id = ? AND approved = 0").get(event_id).c;
            if (pendGuest >= 60 || pendEvent >= 300) {
                fs.unlinkSync(filePath);
                return res.status(429).json({ error: 'Demasiadas fotos pendientes de aprobación' });
            }
        } else {
            // A2 (v12.44.790): flujo organizador — JWT válido → foto publicada directamente
            const auth = (req.headers.authorization || '').replace('Bearer ', '');
            const payload = auth ? require('../security/jwt').verifyToken(auth) : null;
            if (!payload) { fs.unlinkSync(req.file.path); return res.status(401).json({ error: 'Autenticación requerida' }); }
            // v12.44.854 (auditoría 2026-12-28, A8, punto a): un JWT válido no basta — el usuario
            // debe tener acceso al evento del cuerpo. El rol se lee de la tabla users (no del token).
            const user = db.prepare("SELECT id, role FROM users WHERE id = ?").get(String(payload.userId));
            if (!user || !hasEventAccess(user.id, event_id, user.role)) {
                fs.unlinkSync(req.file.path);
                return res.status(403).json({ error: 'No tienes acceso a este evento' });
            }
            // v12.44.854: si por orden del multipart el archivo acabó en photos-pending, se devuelve
            // a UPLOAD_DIR: esta rama publica directamente.
            if (path.dirname(filePath) !== UPLOAD_DIR) {
                const finalPath = path.join(UPLOAD_DIR, req.file.filename);
                fs.renameSync(filePath, finalPath);
                filePath = finalPath;
                req.file.path = finalPath;
            }
            approved = 1;
        }

        const id = uuidv4();
        db.prepare("INSERT INTO event_photos (id, event_id, guest_id, filename, caption, approved) VALUES (?, ?, ?, ?, ?, ?)").run(
            id, event_id, guestId, req.file.filename, caption || '', approved
        );
        res.json({ success: true, id: id, filename: req.file.filename });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Listar fotos aprobadas (público)
router.get('/:eventId', (req, res) => {
    try {
        const photos = db.prepare("SELECT ep.*, g.name as guest_name FROM event_photos ep LEFT JOIN guests g ON g.id = ep.guest_id WHERE ep.event_id = ? AND ep.approved = 1 ORDER BY ep.created_at DESC").all(req.params.eventId);
        photos.forEach(function(p) { p.url = '/uploads/photos/' + p.filename; });
        res.json(photos);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Listar todas las fotos (admin — incluye no aprobadas)
router.get('/:eventId/admin', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const photos = db.prepare("SELECT ep.*, g.name as guest_name FROM event_photos ep LEFT JOIN guests g ON g.id = ep.guest_id WHERE ep.event_id = ? ORDER BY ep.approved ASC, ep.created_at DESC").all(req.params.eventId);
        photos.forEach(function(p) { p.url = '/uploads/photos/' + p.filename; });
        res.json(photos);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Aprobar foto
// v12.44.854 (auditoría 2026-12-28, A8, punto b): aprobar exige acceso al evento (antes solo se
// pedía sesión ADMIN/PRODUCTOR de cualquier evento)
router.patch('/:eventId/:photoId/approve', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const photo = db.prepare("SELECT * FROM event_photos WHERE id = ? AND event_id = ?").get(req.params.photoId, req.params.eventId);
        db.prepare("UPDATE event_photos SET approved = 1 WHERE id = ? AND event_id = ?").run(req.params.photoId, req.params.eventId);
        // v12.44.854 (auditoría 2026-12-28, A8, punto c): al aprobar, la foto pasa de photos-pending
        // (no servida) a UPLOAD_DIR para que su URL pública funcione. Si no existe en pendientes
        // (foto antigua ya guardada en UPLOAD_DIR) se aprueba igual. EXDEV (distinto dispositivo):
        // copiar + borrar como respaldo.
        if (photo && photo.filename) {
            const pendingPath = path.join(PENDING_DIR, photo.filename);
            if (fs.existsSync(pendingPath)) {
                const destPath = path.join(UPLOAD_DIR, photo.filename);
                try {
                    fs.renameSync(pendingPath, destPath);
                } catch (e) {
                    if (e && e.code === 'EXDEV') { fs.copyFileSync(pendingPath, destPath); fs.unlinkSync(pendingPath); }
                    else throw e;
                }
            }
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Rechazar/Eliminar foto
router.delete('/:eventId/:photoId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const photo = db.prepare("SELECT * FROM event_photos WHERE id = ? AND event_id = ?").get(req.params.photoId, req.params.eventId);
        if (photo && photo.filename) {
            // v12.44.854 (auditoría 2026-12-28, A8): las pendientes viven en photos-pending; al
            // rechazar se borran también de ahí para no dejar huérfanos que agoten la cuota.
            const pendingPath = path.join(PENDING_DIR, photo.filename);
            if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
            const filePath = path.join(UPLOAD_DIR, photo.filename);
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        }
        db.prepare("DELETE FROM event_photos WHERE id = ? AND event_id = ?").run(req.params.photoId, req.params.eventId);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

module.exports = router;
// B6 (v12.44.859): el optimizador y sus constantes, para que src/routes/index.js los reexporte
// (delegar en el otro sentido sería una carga circular) y para las pruebas.
module.exports.optimizeUploadedImage = optimizeUploadedImage;
module.exports.MAX_ALBUM_PHOTO_SIDE = MAX_ALBUM_PHOTO_SIDE;
module.exports.MAX_ALBUM_PHOTO_PIXELS = MAX_ALBUM_PHOTO_PIXELS;
