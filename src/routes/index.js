/**
 * Índice de rutas
 * Carga todas las rutas del sistema
 */

const logger = require('../utils/logger');
const express = require('express');
const multer = require('multer');
let imageUploadMiddleware;
try {
    const imgOpt = require('../middleware/imageOptimizer');
    imageUploadMiddleware = imgOpt.imageUploadMiddleware;
} catch (e) {
    logger.warn('⚠️ Optimización de imágenes no disponible (sharp no instalado)');
    imageUploadMiddleware = (req, res, next) => next();
}
const authRoutes = require('./auth.routes');
const setupRoutes = require('./setup.routes'); // Wizard de primer arranque (v12.44.802)
const usersRoutes = require('./users.routes');
const eventsRoutes = require('./events.routes');
const guestsRoutes = require('./guests.routes');
const emailRoutes = require('./email.routes'); // MÓDULO DE MAILING (V12.45)
const groupsRoutes = require('./groups.routes');
const clientsRoutes = require('./clients.routes'); // NUEVO: Módulo de Clientes
const surveysRoutes = require('./surveys.routes');
const settingsRoutes = require('./settings.routes');
const publicRoutes = require('./public.routes');
const versionRoutes = require('./version.routes');
const webhooksRoutes = require('./webhooks.routes');
const pushRoutes = require('./push.routes');
const statsRoutes = require('./stats.routes');
const importRoutes = require('./import.routes');
const sessionsRoutes = require('./sessions.routes');
const seatLayoutsRoutes = require('./seat-layouts.routes');
const aiSecurityRoutes = require('./ai-security.routes');
const complianceRoutes = require('./compliance.routes');
const venuesRoutes = require('./venues.routes');
const googleRoutes = require('./google.routes');
const rafflesRoutes = require('./raffles.routes');
const quizzesRoutes = require('./quizzes.routes');
const fortunasRoutes = require('./fortunas.routes');
const raspasRoutes = require('./raspas.routes');
const triviasRoutes = require('./trivias.routes');
const slotsRoutes = require('./slots.routes');
const paymentsRoutes = require('./payments.routes').router;
const smsRoutes = require('./sms.routes');
const budgetRoutes = require('./budget.routes');
const speakersRoutes = require('./speakers.routes');
const proposalsRoutes = require('./proposals.routes');
const automationRoutes = require('./automation.routes');
const tenantsRoutes = require('./tenants.routes');
const chatbotRoutes = require('./chatbot.routes');
const apikeysRoutes = require('./apikeys.routes');
const deployRoutes = require('./deploy.routes');
const changesRoutes = require('./changes.routes');
const ecommerceRoutes = require('./ecommerce.routes');
const crmRoutes = require('./crm.routes');
const ecosystemRoutes = require('./ecosystem.routes');
const intelligenceRoutes = require('./intelligence.routes');
const automationV2Routes = require('./automation-v2.routes');
const pollsRoutes = require('./polls.routes');
const leaderboardRoutes = require('./leaderboard.routes');
const certificatesRoutes = require('./certificates.routes');
const networkingRoutes = require('./networking.routes');
const albumRoutes = require('./album.routes');
const landingRoutes = require('./landing.routes');
const pluginsRoutes = require('./plugins.routes');

// Configuración segura de multer (memoryStorage para import/export)
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB máximo
        files: 1 // Solo 1 archivo a la vez
    },
    fileFilter: (req, file, cb) => {
        // Tipos de archivo permitidos
        const allowedMimes = [
            'image/jpeg', 'image/png', 'image/gif', 'image/webp',
            'application/pdf',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/csv'
        ];
        
        if (allowedMimes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Tipo de archivo no permitido'), false);
        }
    }
});

// Middleware para optimizar imágenes automáticamente

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): middleware preparado para optimizar imágenes; sin montar aún
function optimizeUploadedImage(req, res, next) {
    if (!req.file) return next();
    
    // Solo optimizar imágenes (no PDFs, Excels, etc.)
    const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!imageTypes.includes(req.file.mimetype)) return next();
    
    // Aplicar optimización
    imageUploadMiddleware(req, res, next);
}

// Middleware de protección path traversal
function preventPathTraversal(req, res, next) {
    const filePath = req.path;
    // Verificar si contiene sequences de path traversal
    if (filePath.includes('..') || filePath.includes('%2e%2e') || filePath.includes('//')) {
        logger.warn(`[SECURITY] Path traversal attempt detected: ${filePath}`);
        return res.status(403).json({ error: 'Acceso denegado' });
    }
    next();
}

function registerRoutes(app, rootDir) {
    const path = require('path');
    rootDir = rootDir || __dirname + '/../..';
    
    // SPA Routes (index.html, registro.html)
    app.get('/', (req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(path.join(rootDir, 'index.html'));
    });
    
    app.get('/calendar', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/calendar.html'));
    });
    
    app.get('/:eventName/registro', (req, res) => {
        res.sendFile(path.join(rootDir, 'registro.html'));
    });
    
    // Static files - CON protección path traversal
    app.use('/uploads', 
        preventPathTraversal,
        express.static(path.join(rootDir, 'uploads'), {
            dotfiles: 'deny', // Denegar archivos que empiezan con .
            index: false, // No servir index.html de directorios
            maxAge: '1d'
        })
    );
    
    // Auth (login, signup, password reset)
    app.use('/api', authRoutes);

    // Setup wizard de primer arranque (v12.44.802) — solo útil sin usuarios
    app.use('/api/setup', setupRoutes);

    // Version and health (público)
    app.use('/api', versionRoutes);

    // Public routes (unsubscribe, captcha, public-register)
    app.use('/api', publicRoutes);
    
    // Users
    app.use('/api/users', usersRoutes);
    
    // Groups
    app.use('/api/groups', groupsRoutes);
    
    // Clients (V12.45)
    app.use('/api/clients', clientsRoutes);
    
    // Events
    app.use('/api/events', eventsRoutes);

    // v12.44.856 (auditoría 2026-12-28, A3): pre-inscripciones con aprobación por evento. Se monta
    // DESPUÉS del router de eventos (mismo prefijo /api/events): el primero que coincide atiende, así
    // que las rutas viejas de events.routes (GET /:id/pre-registrations y PUT /pre-registrations/:id/status)
    // se retiraron de ese router (sus handlers quedan como …Legacy sin montar) y estas sí se alcanzan.
    const preregistrationsRoutes = require('./preregistrations.routes');
    app.use('/api/events', preregistrationsRoutes);

    // Surveys (encuestas, sugerencias, agenda - montadas en /api/events/:eventId/...)
    app.use('/api/events', surveysRoutes);

    // F4 2026-08: reg-fields, sponsors/leads (montadas en /api/events/:eventId/...)
    try {
        const f4Routes = require('./f4.routes');
        app.use('/api/events', f4Routes);
    } catch (e) {
        logger.error('[F4] Rutas no disponibles: ' + e.message);
    }
    
    // Guests
    app.use('/api/guests', guestsRoutes);
    
    // Email (Módulo de Mailing V12.45)
    app.use('/api/email', emailRoutes);
    
// Settings
app.use('/api/settings', settingsRoutes);

// Sessions
app.use('/api/sessions', sessionsRoutes);

// Seat layouts
app.use('/api/seat-layouts', seatLayoutsRoutes);

// AI Security
app.use('/api/security', aiSecurityRoutes);

// Compliance & Data Governance (FS-02)
app.use('/api/compliance', complianceRoutes);

    // Webhooks (integraciones externas)
    app.use('/api/webhooks', webhooksRoutes);
    
    // Push notifications (Web Push API)
    app.use('/api/push', pushRoutes.router);
    app.use('/api/venues', venuesRoutes);

    // Payments (F3-07)
    app.use('/api', paymentsRoutes);

    // SMS (BL-13)
    app.use('/', smsRoutes);
    // Budget (BL-18)
    app.use('/api', budgetRoutes);
    // Speakers (BL-19)
    app.use('/api', speakersRoutes);
    // Proposals (BL-20)
    app.use('/api', proposalsRoutes);
    // Automation (C3-06)
    app.use('/api', automationRoutes);
    // Tenants / Multi-tenant (C3-07)
    app.use('/', tenantsRoutes);
    // Chatbot (C4-08)
    app.use('/', chatbotRoutes);
    // API Keys (C6-08)
    app.use('/', apikeysRoutes);
    // Deploy webhook (C6-14)
    app.use('/api', deployRoutes);
    // Change history undo/redo (C6-06)
    app.use('/api', changesRoutes);
    // Ecommerce integrations (C8-04)
    app.use('/api/ecommerce', ecommerceRoutes);
    // CRM integrations (C8-06)
    app.use('/api', crmRoutes);
    // v12.44.848 (auditoría 2026-11-25, N6): GET /api/plugins lo tapaba ecosystemRoutes (montado antes en /api) y devolvía un
    // listado reducido. El router de plugins se monta primero.
    app.use('/api/plugins', pluginsRoutes);

    // Plugin system + Marketplace + Pricing (C8-09/10/11)
    app.use('/api', ecosystemRoutes);
    // Intelligence: tagging, prediction, recommendations (C9-03/04/05)
    app.use('/api', intelligenceRoutes);
    // Automation v2: business rules, workflows, sync (C9-06/07/02)
    app.use('/api', automationV2Routes);

    // Google Sheets Integration (F3-09)
    app.use('/api/google', googleRoutes.router);

    // Raffles / Sorteos (V12.45)
    app.use('/api/raffles', rafflesRoutes);

    // Quizzes / Quiz en vivo estilo Kahoot (K1 — v12.44.829)
    app.use('/api/quizzes', quizzesRoutes);

    // Promociones: Ruleta de la Fortuna (P1 — v12.44.833)
    app.use('/api/fortunas', fortunasRoutes);
    // Promociones: Raspa y Gana (P2), Trivia (P3), Tragamonedas (P4) — v12.44.834
    app.use('/api/raspas', raspasRoutes);
    app.use('/api/trivias', triviasRoutes);
    app.use('/api/slots', slotsRoutes);

    // Polls / Live Polling (C11-01)
    app.use('/api/polls', pollsRoutes);

    // Leaderboard / Insignias (C11-01)
    app.use('/api/leaderboard', leaderboardRoutes);

    // Certificados / Certificates (C11-08)
    app.use('/api/certificates', certificatesRoutes);
    app.use('/api/networking', networkingRoutes);
    app.use('/api/album', albumRoutes);
    app.use('/api/landing', landingRoutes);

    googleRoutes.startSyncWorker();

    // Stats (Dashboard Analítica)
    app.use('/api', statsRoutes);
    
    // Import/Export (V12.44.38)
    app.use('/api/import', upload.single('file'), importRoutes);
    app.use('/api/export', importRoutes);
    
    // Rutas públicas para páginas standalone
    app.get('/:slug/raffle/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/wheel.html'));
    });
    // Quiz en vivo (K1 — v12.44.829): pantalla del anfitrión y vista del jugador
    app.get('/:slug/quiz/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/quiz.html'));
    });
    app.get('/:slug/quiz/:id/play', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/quiz.html'));
    });
    // Promociones: Ruleta de la Fortuna (P1 — v12.44.833): editor y página de juego
    app.get('/:slug/fortuna/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/fortuna.html'));
    });
    app.get('/:slug/fortuna/:id/jugar', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/fortuna-play.html'));
    });
    app.get('/:slug/raspa/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/raspa.html'));
    });
    app.get('/:slug/raspa/:id/jugar', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/raspa-play.html'));
    });
    app.get('/:slug/trivia/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/trivia.html'));
    });
    app.get('/:slug/trivia/:id/jugar', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/trivia-play.html'));
    });
    app.get('/:slug/tragamonedas/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/slot.html'));
    });
    app.get('/:slug/tragamonedas/:id/jugar', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/slot-play.html'));
    });
    app.get('/:slug/survey/:id', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/survey.html'));
    });
    app.get('/:slug/landing', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/landing.html'));
    });
    app.get('/:slug/portal', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/portal.html'));
    });
    app.get('/:slug/kiosko', (req, res) => {
        res.sendFile(path.join(rootDir, 'public/html/pages/kiosk.html'));
    });

    // SPA Catch-all: Cualquier ruta que no sea API sirve index.html
    // Esto permite que las rutas como /system/email, /event-config/123 funcionen
    app.use((req, res, next) => {
        // Ignorar si ya hay respuesta o es una ruta de API/archivos
        if (req.path.startsWith('/api/') || req.path.startsWith('/css/') || 
            req.path.startsWith('/js/') || req.path.startsWith('/html/') ||
            req.path.startsWith('/uploads/') || req.path.startsWith('/socket.io/') ||
            req.path.includes('.') || req.method !== 'GET') {
            return next();
        }
        
        // Para todas las demás rutas GET, servir index.html (SPA)
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(path.join(rootDir, 'index.html'));
    });

    logger.info('✓ Rutas registradas (modulares)');
}

module.exports = { registerRoutes };
