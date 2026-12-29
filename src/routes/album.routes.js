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

// Subir foto (público — con guest_token)
router.post('/upload', upload.single('photo'), (req, res) => {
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
