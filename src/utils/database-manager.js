/**
 * Database Manager - Sistema de Gestión de Múltiples Bases de Datos
 * 
 * Este módulo permite crear y gestionar bases de datos independientes por evento.
 * Cada evento puede tener su propia base de datos para aislar sus datos.
 */

const logger = require('./logger');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

// Directorio de datos (V12.44.341 - Soporte para persistencia absoluta externa)
// DATA_PATH en portainer es /usr/src/app/persistence, entonces las BDs de eventos van en /usr/src/app/persistence/events
const DATA_DIR = process.env.DATA_PATH ? path.resolve(process.env.DATA_PATH, 'events') : path.resolve(__dirname, '../../data/events');
const EVENTS_DIR = DATA_DIR;
logger.info('[DB-MANAGER] Directorio de eventos configurado en:', EVENTS_DIR);

// Cache de conexiones activas (max 50, purge cada 10 min)
const connectionCache = new Map();
const MAX_CONNECTIONS = 50;
setInterval(() => {
    if (connectionCache.size > MAX_CONNECTIONS) {
        const entries = [...connectionCache.entries()];
        const toClose = entries.slice(0, connectionCache.size - MAX_CONNECTIONS);
        for (const [id, conn] of toClose) {
            try { conn.close(); } catch(e) {}
            connectionCache.delete(id);
        }
    }
}, 600000).unref();

/**
 * Asegurar que el directorio de eventos exista
 */
function ensureEventsDir() {
    if (!fs.existsSync(EVENTS_DIR)) {
        try {
            fs.mkdirSync(EVENTS_DIR, { recursive: true });
            logger.info('✓ Directorio de eventos creado/verificado:', EVENTS_DIR);
        } catch (e) {
            console.error('✗ ERROR CRÍTICO creando directorio de eventos:', EVENTS_DIR, e.message);
            // Si falla, intentamos usar una ruta local como último recurso para evitar crash, 
            // aunque no sea persistente fuera del contenedor.
        }
    }
}

/**
 * Obtener la ruta de la base de datos de un evento
 * @param {string} eventId - ID del evento
 * @returns {string} Ruta de la base de datos
 */
function getEventDbPath(eventId) {
    const dbPath = path.join(EVENTS_DIR, `${eventId}.db`);
    // logger.info(`[DB-MANAGER] Ruta calculada para ${eventId}: ${path.resolve(dbPath)}`);
    return dbPath;
}

// v12.44.854 (auditoría 2026-12-28, hallazgo de integración): columnas de `guests` que la maestra tiene
// y una base de evento antigua puede no tener (llegaron en la v12.44.852). Idempotente: se mira el
// esquema real y se añade solo lo que falte, una por una, para que un fallo en una no frene las demás.
const GUEST_EVENT_COLUMNS = ['otp_code TEXT', 'bio TEXT', 'interests TEXT', 'social_linkedin TEXT', 'photo_url TEXT', 'unsubscribed INTEGER DEFAULT 0', 'unsubscribe_token TEXT'];
function ensureGuestColumns(db) {
    if (!db) return 0;
    let added = 0;
    for (const colDef of GUEST_EVENT_COLUMNS) {
        const colName = colDef.split(' ')[0];
        try {
            const has = db.prepare("PRAGMA table_info(guests)").all().some(c => c.name === colName);
            if (!has) { db.exec('ALTER TABLE guests ADD COLUMN ' + colDef); added++; }
        } catch (e) {
            logger.warn('[DB-MANAGER] No se pudo añadir la columna guests.' + colName + ': ' + e.message);
        }
    }
    return added;
}

/**
 * Verificar si existe una base de datos para un evento
 * @param {string} eventId - ID del evento
 * @returns {boolean}
 */
// v12.44.859 (auditoría 2026-12-28, Fase 4): copia local del ayudante de src/utils/schema.js
// (mismo nombre y comportamiento; se duplica para evitar el require circular
// schema <-> database-manager). Añade la columna solo si falta: los ALTER de apertura dejan
// de lanzar «duplicate column name» tragado en cada conexión a base de evento.
function addColumnIfMissing(db, tabla, columna, definicion) {
    const tiene = db.prepare('PRAGMA table_info(' + JSON.stringify(tabla) + ')').all()
        .some(function (c) { return c.name === columna; });
    if (!tiene) db.exec('ALTER TABLE ' + JSON.stringify(tabla) + ' ADD COLUMN ' + JSON.stringify(columna) + ' ' + definicion);
}

/**
 * Verificar si existe una base de datos para un evento
 * @param {string} eventId - ID del evento
 * @returns {boolean}
 */
function eventDatabaseExists(eventId) {
    const dbPath = getEventDbPath(eventId);
    const exists = fs.existsSync(dbPath);
    // v12.44.859 (M2): 3 líneas por llamada que se disparaba varias veces por petición pasan a
    // debug (con NODE_ENV=production el logger no las escribe; lo extraordinario sigue en warn/error)
    logger.debug('[DB-EXISTS] Verificando DB para evento:', eventId);
    logger.debug('[DB-EXISTS] Ruta:', dbPath);
    logger.debug('[DB-EXISTS] Existe:', exists);
    return exists;
}

/**
 * Obtener una conexión a la base de datos de un evento (con cache)
 * @param {string} eventId - ID del evento
 * @returns {Database|null} Conexión a la base de datos o null si no existe
 */
function getEventConnection(eventId) {
    if (!eventId) return null;
    
    // Verificar si ya hay una conexión en cache
    if (connectionCache.has(eventId)) {
        const cachedConn = connectionCache.get(eventId);
        // v12.44.852 (P10): LRU — refrescar el orden para que la depuración no cierre conexiones activas
        connectionCache.delete(eventId);
        connectionCache.set(eventId, cachedConn);
        return cachedConn;
    }
    
    // Verificar si existe la base de datos
    if (!eventDatabaseExists(eventId)) {
        return null;
    }
    
    try {
        const dbPath = getEventDbPath(eventId);
        const db = new Database(dbPath);
        
        // Configurar modo WAL para mejor rendimiento
        db.pragma('journal_mode = WAL');
        db.pragma('foreign_keys = ON');
        
        // Guardar en cache
        connectionCache.set(eventId, db);
        
        // --- AUTO-REPARACIÓN (V12.44.335) ---
        repairEventDatabase(db, eventId);
        
        // --- MIGRACIONES GLOBALES (se ejecutan siempre al abrir BD de evento) ---
        try {
            const cols = db.prepare("PRAGMA table_info(guests)").all().map(c => c.name);
            if (!cols.includes('status')) {
                db.exec("ALTER TABLE guests ADD COLUMN status TEXT DEFAULT 'lead'");
            }
            if (!cols.includes('category_id')) {
                db.exec("ALTER TABLE guests ADD COLUMN category_id TEXT");
            }
            if (!cols.includes('waitlist_position')) {
                db.exec("ALTER TABLE guests ADD COLUMN waitlist_position INTEGER");
                db.exec("ALTER TABLE guests ADD COLUMN promoted_at TEXT");
                db.exec("ALTER TABLE guests ADD COLUMN waitlisted_at TEXT");
            }
        } catch (_) {}
        // v12.44.854 (auditoría 2026-12-28, hallazgo de integración): las columnas de la v12.44.852 solo se
        // añadían al CREAR la base y solo si además faltaba guest_type. Cualquier base creada antes no las
        // recibía nunca (128 de 137 bases de este equipo) y las rutas que las usan reventaban con
        // "no such column": baja por correo, envío de campañas, OTP. Se completan aquí, en cada apertura.
        ensureGuestColumns(db);
        try {
            db.exec(`CREATE TABLE IF NOT EXISTS guest_status_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                guest_id TEXT,
                event_id TEXT,
                from_status TEXT,
                to_status TEXT,
                changed_by TEXT,
                notes TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )`);
            db.exec("CREATE INDEX IF NOT EXISTS idx_status_log_guest ON guest_status_log(guest_id)");
        } catch (_) {}
        try {
            db.exec(`CREATE TABLE IF NOT EXISTS guest_categories (
                id TEXT PRIMARY KEY,
                event_id TEXT,
                name TEXT NOT NULL,
                color TEXT DEFAULT '#64748b',
                capacity INTEGER DEFAULT 0,
                sort_order INTEGER DEFAULT 0,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )`);
            db.exec("CREATE INDEX IF NOT EXISTS idx_guest_categories_event ON guest_categories(event_id)");
        } catch (_) {}
        try {
            db.exec(`CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY, event_id TEXT, title TEXT NOT NULL,
                description TEXT, date TEXT, start_time TEXT, end_time TEXT,
                capacity INTEGER DEFAULT 0, location TEXT, sort_order INTEGER DEFAULT 0,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )`);
            db.exec("CREATE INDEX IF NOT EXISTS idx_sessions_event ON sessions(event_id)");
            // v12.44.859: idempotentes (antes reintentaban el ALTER en cada apertura y tragaban
            // «duplicate column name»; createEventTables ya crea estas columnas)
            addColumnIfMissing(db, "sessions", "layout_id", "TEXT");
            addColumnIfMissing(db, "sessions", "stream_url", "TEXT");
        } catch (_) {}
        try {
            db.exec(`CREATE TABLE IF NOT EXISTS session_guests (
                id TEXT PRIMARY KEY, session_id TEXT, guest_id TEXT, event_id TEXT,
                seat_id TEXT,
                checked_in INTEGER DEFAULT 0, checkin_time TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(session_id, guest_id)
            )`);
            db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_session ON session_guests(session_id)");
            db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_guest ON session_guests(guest_id)");
            addColumnIfMissing(db, "session_guests", "seat_id", "TEXT");
        } catch (_) {}
        try {
            db.exec(`CREATE TABLE IF NOT EXISTS seat_layouts (
                id TEXT PRIMARY KEY, event_id TEXT, name TEXT NOT NULL,
                config TEXT NOT NULL DEFAULT '{}', created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )`);
            db.exec("CREATE INDEX IF NOT EXISTS idx_seat_layouts_event ON seat_layouts(event_id)");
        } catch (_) {}
        
        // v12.44.859 (M2): rutinario y varias veces por petición → debug
        logger.debug('✓ Conexión a base de datos del evento:', eventId);
        return db;
    } catch (error) {
        const errorMsg = `✗ Error al conectar con base de datos del evento ${eventId}: ${error.message}${error.code ? ' ('+error.code+')' : ''}`;
        console.error(errorMsg);
        // Guardar el último error para diagnóstico
        global.lastDbError = errorMsg;
        return null;
    }
}

/**
 * Crear una nueva base de datos para un evento
 * @param {string} eventId - ID del evento
 * @returns {Database|null} Conexión creada o null si falló
 */
function createEventDatabase(eventId) {
    if (!eventId) {
        console.error('✗ Event ID requerido para crear base de datos');
        return null;
    }
    
    // Verificar si ya existe
    if (eventDatabaseExists(eventId)) {
        logger.info('⚠ La base de datos del evento ya existe:', eventId);
        return getEventConnection(eventId);
    }
    
    ensureEventsDir();
    
    const dbPath = getEventDbPath(eventId);
    
    try {
        const db = new Database(dbPath);
        
        // Configurar modo WAL
        db.pragma('journal_mode = WAL');
        db.pragma('foreign_keys = ON');
        
        // Crear tablas específicas del evento
        createEventTables(db, eventId);
        
        // Guardar en cache
        connectionCache.set(eventId, db);
        
        // --- AUTO-REPARACIÓN (V12.44.335) ---
        repairEventDatabase(db, eventId);
        
        logger.info('✓ Base de datos del evento creada:', eventId);
        return db;
    } catch (error) {
        const errorMsg = `✗ Error al crear base de datos del evento ${eventId}: ${error.message}${error.code ? ' ('+error.code+')' : ''}`;
        console.error(errorMsg);
        global.lastDbError = errorMsg;
        return null;
    }
}

/**
 * Crear las tablas para una base de datos de evento
 * @param {Database} db - Conexión a la base de datos
 * @param {string} eventId - ID del evento
 */
function createEventTables(db, eventId) {
    // Tabla de invitados del evento
    db.exec(`
        CREATE TABLE IF NOT EXISTS guests (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            name TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            organization TEXT,
            position TEXT,
            cargo TEXT,
            gender TEXT DEFAULT 'O',
            dietary_notes TEXT,
            restricciones TEXT,
            vegano TEXT DEFAULT 'NO',
            status TEXT DEFAULT 'lead',
            category_id TEXT,
            waitlist_position INTEGER,
            promoted_at TEXT,
            waitlisted_at TEXT,
            is_new_registration INTEGER DEFAULT 0,
            checked_in INTEGER DEFAULT 0,
            checkin_time TEXT,
            qr_token TEXT UNIQUE,
            validated INTEGER DEFAULT 0,
            validated_at TEXT,
            validated_by TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);
    
    // v12.44.859 (Fase 4): bandera para crear el índice único de asientos AL FINAL de esta
    // función (cuando session_guests ya existe); antes se intentaba AQUÍ, antes del CREATE,
    // y fallaba en cada base de evento nueva («no such table: main.session_guests»).
    let faltaGuestType = true;
    // Migracion: agregar columna status si no existe (eventos pre-existentes)
    try {
        const columns = db.prepare("PRAGMA table_info(guests)").all().map(c => c.name);
        faltaGuestType = !columns.includes('guest_type');
        if (!columns.includes('status')) {
            db.exec("ALTER TABLE guests ADD COLUMN status TEXT DEFAULT 'lead'");
        }
        // F4 2026-08: plus-ones en event DBs
        if (!columns.includes('parent_guest_id')) {
            db.exec("ALTER TABLE guests ADD COLUMN parent_guest_id TEXT");
        }
        if (!columns.includes('guest_type')) {
            db.exec("ALTER TABLE guests ADD COLUMN guest_type TEXT DEFAULT 'principal'");
            // v12.44.852 (P2): columnas que la maestra tiene y las BDs de evento no (otp_code se usa
            // en check-in con OTP; unsubscribed en el mailing; seat_id en sesiones)
            // v12.44.854: la lista vive en GUEST_EVENT_COLUMNS y la misma función corre al abrir bases antiguas
            ensureGuestColumns(db);
            // MOVIDO (v12.44.859): el CREATE UNIQUE INDEX idx_session_guests_seat de aquí abajo
            // (bloque final de índices) — corría ANTES de crear session_guests y fallaba siempre.
        }
        // F4 2026-08: campos personalizados + sponsors/leads también viven en el event DB
        db.exec(`CREATE TABLE IF NOT EXISTS registration_fields (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            label TEXT NOT NULL,
            field_type TEXT NOT NULL DEFAULT 'text',
            options_json TEXT,
            required INTEGER DEFAULT 0,
            show_if_field_id TEXT,
            show_if_value TEXT,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now'))
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS registration_field_values (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            field_id TEXT NOT NULL,
            value TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS sponsors (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            name TEXT NOT NULL,
            tier TEXT DEFAULT 'standard',
            booth TEXT,
            contact_email TEXT,
            logo_url TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS sponsor_leads (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            sponsor_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            notes TEXT,
            scanned_at TEXT DEFAULT (datetime('now'))
        )`);
    } catch (_) {}

    
    // Tabla de log de cambios de estado del pipeline
    db.exec(`
        CREATE TABLE IF NOT EXISTS guest_status_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guest_id TEXT,
            event_id TEXT,
            from_status TEXT,
            to_status TEXT,
            changed_by TEXT,
            notes TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_status_log_guest ON guest_status_log(guest_id)"); } catch (_) {}
    
    // Tabla de categorias de invitados
    db.exec(`
        CREATE TABLE IF NOT EXISTS guest_categories (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            name TEXT NOT NULL,
            color TEXT DEFAULT '#64748b',
            capacity INTEGER DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guest_categories_event ON guest_categories(event_id)"); } catch (_) {}
    
    // Tabla de sesiones
    db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            title TEXT NOT NULL,
            description TEXT,
            date TEXT,
            start_time TEXT,
            end_time TEXT,
            capacity INTEGER DEFAULT 0,
            location TEXT,
            layout_id TEXT,
            stream_url TEXT,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_sessions_event ON sessions(event_id)"); } catch (_) {}
    
    // Tabla de registro de invitados a sesiones
    db.exec(`
        CREATE TABLE IF NOT EXISTS session_guests (
            id TEXT PRIMARY KEY,
            session_id TEXT,
            guest_id TEXT,
            event_id TEXT,
            seat_id TEXT,
            checked_in INTEGER DEFAULT 0,
            checkin_time TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(session_id, guest_id)
        )
    `);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_session ON session_guests(session_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_guest ON session_guests(guest_id)"); } catch (_) {}
    
    // Tabla de planos de sala (seat maps)
    db.exec(`
        CREATE TABLE IF NOT EXISTS seat_layouts (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            name TEXT NOT NULL,
            config TEXT NOT NULL DEFAULT '{}',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_seat_layouts_event ON seat_layouts(event_id)"); } catch (_) {}
    
    // Tabla de pre-registros
    db.exec(`
        CREATE TABLE IF NOT EXISTS pre_registrations (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT,
            organization TEXT,
            position TEXT,
            gender TEXT DEFAULT 'O',
            dietary_notes TEXT,
            status TEXT DEFAULT 'PENDING',
            registered_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
    `);

    // Tabla de encuestas
    db.exec(`
        CREATE TABLE IF NOT EXISTS surveys (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            question TEXT,
            type TEXT DEFAULT 'stars',
            options TEXT
        )
    `);
    
    // Tabla de respuestas de encuestas
    db.exec(`
        CREATE TABLE IF NOT EXISTS survey_responses (
            id TEXT PRIMARY KEY,
            template_id TEXT,
            event_id TEXT,
            guest_id TEXT,
            answers_json TEXT,
            responses_json TEXT,
            time_spent_seconds INTEGER,
            device TEXT,
            ip_address TEXT,
            submitted_at TEXT,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    
    // Tabla de encuestas en vivo (C11-01 Gamificación)
    db.exec(`
        CREATE TABLE IF NOT EXISTS polls (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            session_id TEXT,
            title TEXT NOT NULL,
            description TEXT,
            type TEXT DEFAULT 'single',
            status TEXT DEFAULT 'draft',
            points INTEGER DEFAULT 10,
            time_limit_seconds INTEGER DEFAULT 0,
            correct_answer TEXT,
            created_at TEXT,
            updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS poll_options (
            id TEXT PRIMARY KEY,
            poll_id TEXT NOT NULL,
            label TEXT NOT NULL,
            order_index INTEGER DEFAULT 0,
            is_correct INTEGER DEFAULT 0,
            FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS poll_votes (
            id TEXT PRIMARY KEY,
            poll_id TEXT NOT NULL,
            guest_id TEXT,
            option_id TEXT,
            answer_text TEXT,
            voted_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS leaderboard (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            points INTEGER DEFAULT 0,
            updated_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (guest_id) REFERENCES guests(id),
            UNIQUE(event_id, guest_id)
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS point_history (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            points INTEGER NOT NULL,
            reason TEXT,
            reference_id TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS badges (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT,
            icon TEXT DEFAULT '🏆',
            criteria TEXT,
            points_reward INTEGER DEFAULT 0
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS guest_badges (
            id TEXT PRIMARY KEY,
            badge_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            earned_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (badge_id) REFERENCES badges(id) ON DELETE CASCADE,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    // Tabla de plugins del marketplace (C11-09)
    db.exec(`
        CREATE TABLE IF NOT EXISTS plugins (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            version TEXT DEFAULT '1.0.0',
            author TEXT,
            icon TEXT DEFAULT '🧩',
            hooks TEXT,
            script TEXT,
            settings_schema TEXT,
            enabled INTEGER DEFAULT 0,
            is_system INTEGER DEFAULT 0,
            installed_at TEXT DEFAULT (datetime('now'))
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_instances (
            id TEXT PRIMARY KEY,
            plugin_id TEXT NOT NULL,
            event_id TEXT,
            enabled INTEGER DEFAULT 0,
            settings TEXT,
            installed_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_logs (
            id TEXT PRIMARY KEY,
            plugin_id TEXT NOT NULL,
            event_id TEXT,
            hook TEXT,
            status TEXT,
            message TEXT,
            logged_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
        )
    `);
    // Tabla de álbum de fotos (C11-07)
    db.exec(`
        CREATE TABLE IF NOT EXISTS event_photos (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            guest_id TEXT,
            filename TEXT,
            caption TEXT,
            approved INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    // Tabla de conexiones de networking (C11-04)
    db.exec(`
        CREATE TABLE IF NOT EXISTS networking_connections (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            from_guest_id TEXT NOT NULL,
            to_guest_id TEXT NOT NULL,
            connected_at TEXT DEFAULT (datetime('now')),
            notes TEXT,
            FOREIGN KEY (from_guest_id) REFERENCES guests(id),
            FOREIGN KEY (to_guest_id) REFERENCES guests(id),
            UNIQUE(event_id, from_guest_id, to_guest_id)
        )
    `);
    // Tabla de plantillas de certificados (C11-08)
    db.exec(`
        CREATE TABLE IF NOT EXISTS certificate_templates (
            id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL,
            name TEXT NOT NULL,
            config TEXT,
            created_at TEXT,
            updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS guest_certificates (
            id TEXT PRIMARY KEY,
            template_id TEXT NOT NULL,
            event_id TEXT NOT NULL,
            guest_id TEXT NOT NULL,
            generated_at TEXT DEFAULT (datetime('now')),
            download_count INTEGER DEFAULT 0,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    // Tabla de agenda del evento
    db.exec(`
        CREATE TABLE IF NOT EXISTS event_agenda (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            title TEXT NOT NULL,
            description TEXT,
            start_time TEXT,
            end_time TEXT,
            speaker TEXT,
            location TEXT,
            duration TEXT,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT
        )
    `);
    
    // Tabla de sugerencias de invitados
    db.exec(`
        CREATE TABLE IF NOT EXISTS guest_suggestions (
            id TEXT PRIMARY KEY,
            event_id TEXT,
            guest_id TEXT,
            suggestion TEXT,
            submitted_at TEXT,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `);
    
    // Tabla de templates de encuesta
    db.exec(`
        CREATE TABLE IF NOT EXISTS survey_templates (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
            title TEXT NOT NULL, description TEXT,
            status TEXT DEFAULT 'draft', total_responses INTEGER DEFAULT 0,
            created_at TEXT, updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS survey_questions (
            id TEXT PRIMARY KEY, template_id TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'short_text', title TEXT NOT NULL,
            description TEXT, options_json TEXT,
            required INTEGER DEFAULT 1, order_index INTEGER DEFAULT 0,
            section TEXT, image_url TEXT,
            has_other INTEGER DEFAULT 0, conditional_json TEXT,
            created_at TEXT,
            FOREIGN KEY (template_id) REFERENCES survey_templates(id) ON DELETE CASCADE
        )
    `);
    // Tabla de sorteos
    db.exec(`
        CREATE TABLE IF NOT EXISTS raffles (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'wheel', name TEXT NOT NULL,
            config_json TEXT, data_source TEXT DEFAULT 'guests',
            source_template_id TEXT, winner_count INTEGER DEFAULT 1,
            total_participants INTEGER DEFAULT 0, status TEXT DEFAULT 'draft',
            created_at TEXT, updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS raffle_participants (
            id TEXT PRIMARY KEY, raffle_id TEXT NOT NULL,
            guest_id TEXT, name TEXT, email TEXT, phone TEXT,
            source TEXT DEFAULT 'guests', weight REAL DEFAULT -1,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (raffle_id) REFERENCES raffles(id) ON DELETE CASCADE
        )
    `);
    // v12.44.821: peso de probabilidad (-1 = Auto, 0-100 = % fijado)
    // v12.44.859: idempotente — el CREATE de arriba ya incluye weight y el ALTER tragaba
    // «duplicate column name» en cada creación
    addColumnIfMissing(db, "raffle_participants", "weight", "REAL DEFAULT -1");
    db.exec(`
        CREATE TABLE IF NOT EXISTS raffle_results (
            id TEXT PRIMARY KEY, raffle_id TEXT NOT NULL,
            round INTEGER DEFAULT 1, winners_json TEXT NOT NULL DEFAULT '[]',
            total_participants INTEGER DEFAULT 0, label TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (raffle_id) REFERENCES raffles(id) ON DELETE CASCADE
        )
    `);
    // ── Quiz en vivo (K1, paridad Kahoot — v12.44.829) ──
    db.exec(`
        CREATE TABLE IF NOT EXISTS quizzes (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
            name TEXT NOT NULL, description TEXT,
            config_json TEXT, status TEXT DEFAULT 'draft',
            created_at TEXT, updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS quiz_questions (
            id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'quiz',
            title TEXT NOT NULL, media_url TEXT,
            time_limit INTEGER DEFAULT 20,
            points_mode TEXT DEFAULT 'standard',
            answers_json TEXT NOT NULL DEFAULT '[]',
            order_index INTEGER DEFAULT 0,
            created_at TEXT,
            FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS quiz_sessions (
            id TEXT PRIMARY KEY, quiz_id TEXT NOT NULL, event_id TEXT NOT NULL,
            pin TEXT NOT NULL, status TEXT DEFAULT 'lobby',
            current_index INTEGER DEFAULT -1,
            question_started_at TEXT, version INTEGER DEFAULT 1,
            config_json TEXT,
            created_at TEXT, ended_at TEXT,
            FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS quiz_players (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
            nickname TEXT NOT NULL, guest_id TEXT,
            points INTEGER DEFAULT 0, streak INTEGER DEFAULT 0,
            correct_count INTEGER DEFAULT 0,
            joined_at TEXT, last_seen_at TEXT,
            FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS quiz_responses (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
            player_id TEXT NOT NULL, question_id TEXT NOT NULL,
            answer_index INTEGER, is_correct INTEGER DEFAULT 0,
            points INTEGER DEFAULT 0, ms_taken INTEGER DEFAULT 0,
            created_at TEXT,
            FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS quiz_reactions (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
            player_id TEXT, nickname TEXT, emoji TEXT,
            created_at TEXT,
            FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
        )
    `);
    // ── Promociones: Ruleta de la Fortuna (P1 — paridad AppSorteos — v12.44.833) ──
    db.exec(`
        CREATE TABLE IF NOT EXISTS fortunas (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
            name TEXT NOT NULL, config_json TEXT,
            status TEXT DEFAULT 'draft', views INTEGER DEFAULT 0,
            created_at TEXT, updated_at TEXT
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS fortuna_prizes (
            id TEXT PRIMARY KEY, fortuna_id TEXT NOT NULL,
            type TEXT NOT NULL DEFAULT 'sin_premio',
            label TEXT NOT NULL, value TEXT,
            quantity INTEGER, chance REAL,
            order_index INTEGER DEFAULT 0,
            created_at TEXT,
            FOREIGN KEY (fortuna_id) REFERENCES fortunas(id) ON DELETE CASCADE
        )
    `);
    db.exec(`
        CREATE TABLE IF NOT EXISTS fortuna_plays (
            id TEXT PRIMARY KEY, fortuna_id TEXT NOT NULL,
            email TEXT NOT NULL, name TEXT, apellido TEXT, phone TEXT,
            custom_json TEXT, prize_label TEXT, prize_type TEXT, prize_value TEXT,
            ip TEXT, device_id TEXT, created_at TEXT,
            FOREIGN KEY (fortuna_id) REFERENCES fortunas(id) ON DELETE CASCADE
        )
    `);
    // ── Promociones: Raspa y Gana (P2) + Trivia (P3) + Tragamonedas (P4) — v12.44.834 ──
    db.exec(`CREATE TABLE IF NOT EXISTS raspas (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, config_json TEXT, status TEXT DEFAULT 'draft', views INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS raspa_prizes (id TEXT PRIMARY KEY, raspa_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'sin_premio', label TEXT NOT NULL, value TEXT, quantity INTEGER, chance REAL, order_index INTEGER DEFAULT 0, created_at TEXT, FOREIGN KEY (raspa_id) REFERENCES raspas(id) ON DELETE CASCADE)`);
    db.exec(`CREATE TABLE IF NOT EXISTS raspa_plays (id TEXT PRIMARY KEY, raspa_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT, apellido TEXT, phone TEXT, custom_json TEXT, prize_label TEXT, prize_type TEXT, prize_value TEXT, ip TEXT, device_id TEXT, created_at TEXT, FOREIGN KEY (raspa_id) REFERENCES raspas(id) ON DELETE CASCADE)`);
    db.exec(`CREATE TABLE IF NOT EXISTS trivias (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, config_json TEXT, status TEXT DEFAULT 'draft', views INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS trivia_questions (id TEXT PRIMARY KEY, trivia_id TEXT NOT NULL, question TEXT NOT NULL, answers_json TEXT NOT NULL DEFAULT '[]', correct_index INTEGER DEFAULT 0, order_index INTEGER DEFAULT 0, created_at TEXT, FOREIGN KEY (trivia_id) REFERENCES trivias(id) ON DELETE CASCADE)`);
    db.exec(`CREATE TABLE IF NOT EXISTS trivia_plays (id TEXT PRIMARY KEY, trivia_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT, apellido TEXT, phone TEXT, custom_json TEXT, score INTEGER DEFAULT 0, total INTEGER DEFAULT 0, passed INTEGER DEFAULT 0, prize_label TEXT, prize_type TEXT, prize_value TEXT, ip TEXT, device_id TEXT, created_at TEXT, FOREIGN KEY (trivia_id) REFERENCES trivias(id) ON DELETE CASCADE)`);
    db.exec(`CREATE TABLE IF NOT EXISTS slots (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, config_json TEXT, status TEXT DEFAULT 'draft', views INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT)`);
    db.exec(`CREATE TABLE IF NOT EXISTS slot_prizes (id TEXT PRIMARY KEY, slot_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'sin_premio', label TEXT NOT NULL, value TEXT, symbols_json TEXT NOT NULL DEFAULT '[]', quantity INTEGER, chance REAL, order_index INTEGER DEFAULT 0, created_at TEXT, FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE)`);
    db.exec(`CREATE TABLE IF NOT EXISTS slot_plays (id TEXT PRIMARY KEY, slot_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT, apellido TEXT, phone TEXT, custom_json TEXT, symbols_json TEXT, prize_label TEXT, prize_type TEXT, prize_value TEXT, ip TEXT, device_id TEXT, created_at TEXT, FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE)`);
    // Transactions table (F3-07)
    // v12.44.859: idempotente (sin «duplicate column name» tragado)
    addColumnIfMissing(db, "guest_categories", "price", "REAL DEFAULT 0");
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS transactions (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
            guest_id TEXT, category_id TEXT,
            amount REAL NOT NULL, currency TEXT DEFAULT 'USD',
            provider TEXT NOT NULL, provider_txn_id TEXT,
            status TEXT DEFAULT 'pending',
            guest_name TEXT, guest_email TEXT,
            metadata_json TEXT,
            created_at TEXT, completed_at TEXT
        )`); // v12.44.846 (auditoría 2026-11-25, D8): sin la clave foránea a guests(event_id) (no es clave única → "foreign key mismatch")
    // v12.44.848 (auditoría 2026-11-25, D9): session_speakers se usa en sesiones y ponentes pero no tenía CREATE TABLE.
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS session_speakers (
            session_id TEXT NOT NULL,
            speaker_id TEXT NOT NULL,
            created_at TEXT,
            PRIMARY KEY (session_id, speaker_id)
        )`);
    } catch (_) {}
    } catch (_) {}
    // Crear índices para mejor rendimiento
    const indices = [
        "CREATE INDEX IF NOT EXISTS idx_guests_event_id ON guests(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_guests_qr_token ON guests(qr_token)",
        "CREATE INDEX IF NOT EXISTS idx_guests_checked_in ON guests(checked_in)",
        "CREATE INDEX IF NOT EXISTS idx_pre_registrations_event ON pre_registrations(event_id)",

        "CREATE INDEX IF NOT EXISTS idx_surveys_event ON surveys(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_survey_responses_event ON survey_responses(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_survey_responses_template ON survey_responses(template_id)",
        "CREATE INDEX IF NOT EXISTS idx_event_agenda_event ON event_agenda(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_guests_event ON guests(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_guests_email ON guests(email)",
        "CREATE INDEX IF NOT EXISTS idx_survey_questions_template ON survey_questions(template_id)",
        "CREATE INDEX IF NOT EXISTS idx_survey_templates_event ON survey_templates(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_polls_event ON polls(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_poll_options_poll ON poll_options(poll_id)",
        "CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes(poll_id)",
        "CREATE INDEX IF NOT EXISTS idx_poll_votes_guest ON poll_votes(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_leaderboard_event ON leaderboard(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_point_history_guest ON point_history(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_guest_badges_guest ON guest_badges(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_plugin_instances_plugin ON plugin_instances(plugin_id)",
        "CREATE INDEX IF NOT EXISTS idx_plugin_instances_event ON plugin_instances(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_plugin_logs_plugin ON plugin_logs(plugin_id)",
        "CREATE INDEX IF NOT EXISTS idx_event_photos_event ON event_photos(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_networking_event ON networking_connections(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_networking_from ON networking_connections(from_guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_networking_to ON networking_connections(to_guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_cert_templates_event ON certificate_templates(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_guest_certificates_guest ON guest_certificates(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_raffles_event ON raffles(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_raffle_participants_raffle ON raffle_participants(raffle_id)",
        "CREATE INDEX IF NOT EXISTS idx_raffle_results_raffle ON raffle_results(raffle_id)",
        // BLOQUE RETIRADO (v12.44.859): idx_raffle_spins_raffle sobre raffle_spins — esa tabla
        // NO existe en las bases de evento (solo en la maestra), así que este índice fallaba
        // en silencio («no such table») en cada creación. Si algún día se crea la tabla aquí,
        // recuperar esta línea.
        // "CREATE INDEX IF NOT EXISTS idx_raffle_spins_raffle ON raffle_spins(raffle_id)",
        // Quiz en vivo (K1 — v12.44.829)
        "CREATE INDEX IF NOT EXISTS idx_quizzes_event ON quizzes(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions(quiz_id)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_sessions_quiz ON quiz_sessions(quiz_id)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_sessions_pin ON quiz_sessions(pin)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_players_session ON quiz_players(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_responses_session ON quiz_responses(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_quiz_reactions_session ON quiz_reactions(session_id)",
        "CREATE INDEX IF NOT EXISTS idx_fortunas_event ON fortunas(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_fortuna_prizes_fortuna ON fortuna_prizes(fortuna_id)",
        "CREATE INDEX IF NOT EXISTS idx_fortuna_plays_fortuna ON fortuna_plays(fortuna_id)",
        "CREATE INDEX IF NOT EXISTS idx_fortuna_plays_email ON fortuna_plays(email)",
        "CREATE INDEX IF NOT EXISTS idx_raspas_event ON raspas(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_raspa_prizes_raspa ON raspa_prizes(raspa_id)",
        "CREATE INDEX IF NOT EXISTS idx_raspa_plays_raspa ON raspa_plays(raspa_id)",
        "CREATE INDEX IF NOT EXISTS idx_trivias_event ON trivias(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_trivia_questions_trivia ON trivia_questions(trivia_id)",
        "CREATE INDEX IF NOT EXISTS idx_trivia_plays_trivia ON trivia_plays(trivia_id)",
        "CREATE INDEX IF NOT EXISTS idx_slots_event ON slots(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_slot_prizes_slot ON slot_prizes(slot_id)",
        "CREATE INDEX IF NOT EXISTS idx_slot_plays_slot ON slot_plays(slot_id)",
        "CREATE INDEX IF NOT EXISTS idx_transactions_event ON transactions(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status)",
        // Performance indexes (C2-09)
        "CREATE INDEX IF NOT EXISTS idx_guests_name ON guests(name)",
        "CREATE INDEX IF NOT EXISTS idx_guests_organization ON guests(organization)",
        "CREATE INDEX IF NOT EXISTS idx_guests_category ON guests(category_id)",
        "CREATE INDEX IF NOT EXISTS idx_guests_created ON guests(created_at)",
        "CREATE INDEX IF NOT EXISTS idx_sessions_event ON sessions(event_id)",
        "CREATE INDEX IF NOT EXISTS idx_session_guests_guest ON session_guests(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_guest_status_log_guest ON guest_status_log(guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_guest_categories_event ON guest_categories(event_id)",
        // Composite indexes for common queries (P-02)
        "CREATE INDEX IF NOT EXISTS idx_networking_from_to ON networking_connections(event_id, from_guest_id, to_guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_leaderboard_event_guest ON leaderboard(event_id, guest_id)",
        "CREATE INDEX IF NOT EXISTS idx_point_history_event_guest ON point_history(event_id, guest_id)",
        // BLOQUE RETIRADO (v12.44.859): idx_proposals_event_status sobre proposals — la tabla NO
        // existe en bases de evento; el índice fallaba en silencio en cada creación.
        // "CREATE INDEX IF NOT EXISTS idx_proposals_event_status ON proposals(event_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_pre_registrations_event_status ON pre_registrations(event_id, status)",
        // BLOQUE RETIRADO (v12.44.859): idx_password_resets_code_used sobre password_resets —
        // la tabla NO existe en bases de evento; el índice fallaba en silencio en cada creación.
        // "CREATE INDEX IF NOT EXISTS idx_password_resets_code_used ON password_resets(code, used)",
        "CREATE INDEX IF NOT EXISTS idx_guest_badges_guest_badge ON guest_badges(guest_id, badge_id)"
    ];

    for (const sql of indices) {
        try { db.exec(sql); } catch (_) {}
    }

    // v12.44.859: índice único de asientos (P5, v12.44.852) — MOVIDO AQUÍ: antes corría antes
    // de crear session_guests y fallaba en TODA base de evento nueva, dejando las bases sin la
    // garantía de asiento no repetido. Solo se intenta cuando la base es nueva/migrada
    // (faltaGuestType) para no avisar en cada reapertura; si hay duplicados históricos, la
    // creación falla y queda avisada (comportamiento previsto desde v12.44.852).
    if (faltaGuestType) {
        addColumnIfMissing(db, "session_guests", "seat_id", "TEXT"); // bases previas sin la columna
        try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_session_guests_seat ON session_guests(session_id, seat_id)'); } catch (e) {
            logger.warn('[DB-MANAGER] Índice único de asientos no creado (¿duplicados históricos?): ' + e.message);
        }
    }

    logger.info('✓ Tablas del evento creadas:', eventId);
}

/**
 * Repara el esquema de una base de datos de evento si tiene restricciones corruptas
 * @param {Database} db - Conexión a la base de datos
 * @param {string} eventId - ID del evento
 */
function repairEventDatabase(db, eventId) {
    try {
        // 0. Verificar versión del esquema (User Version)
        // Esto evita que el sistema intente reparar en cada recarga.
        const currentVersion = db.pragma('user_version', { simple: true });
        // v12.44.846 (auditoría 2026-11-25, D8): la clave foránea de transactions apuntaba a guests(event_id),
        // que no es clave única. SQLite responde "foreign key mismatch" y ningún DELETE FROM guests se podía
        // preparar en la BD del evento (el borrado de asistentes daba 500). Se reconstruye sin esa clave.
        // Corre siempre (una consulta barata a sqlite_master) y recrea transactions si faltara.
        const badFkTables = db.prepare(`
            SELECT name FROM sqlite_master
            WHERE type='table' AND sql LIKE '%REFERENCES guests(event_id)%'
        `).all();
        const txMissing = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='transactions'").get();
        const ssMissing = !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_speakers'").get();
        if (badFkTables.length > 0 || txMissing || ssMissing) {
            db.pragma('foreign_keys = OFF');
            db.transaction(() => {
                for (const row of badFkTables) {
                    const table = row.name;
                    db.exec('ALTER TABLE ' + table + ' RENAME TO ' + table + '_fk_old');
                    createEventTables(db, eventId);
                    const newCols = db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name);
                    const oldCols = db.prepare('PRAGMA table_info(' + table + '_fk_old)').all().map(c => c.name);
                    const commonCols = oldCols.filter(c => newCols.includes(c));
                    if (commonCols.length > 0) {
                        const colsStr = commonCols.join(', ');
                        db.exec('INSERT INTO ' + table + ' (' + colsStr + ') SELECT ' + colsStr + ' FROM ' + table + '_fk_old');
                    }
                    const oldCount = db.prepare('SELECT COUNT(*) AS c FROM ' + table + '_fk_old').get().c;
                    const newCount = newCols.length > 0 ? db.prepare('SELECT COUNT(*) AS c FROM ' + table).get().c : -1;
                    if (newCount !== oldCount) {
                        // La tabla nueva no se creó o el conteo no cuadra: se restaura la original (sin pérdida).
                        if (newCols.length > 0) db.exec('DROP TABLE ' + table);
                        db.exec('ALTER TABLE ' + table + '_fk_old RENAME TO ' + table);
                        console.error('✗ [REPAIR] No se pudo reconstruir ' + table + ' en el evento ' + eventId + ': se conserva la tabla original.');
                        continue;
                    }
                    db.exec('DROP TABLE ' + table + '_fk_old');
                    console.warn('⚠️ [REPAIR] Tabla ' + table + ' reconstruida sin la clave foránea inválida en el evento ' + eventId);
                }
                if (txMissing || ssMissing) createEventTables(db, eventId);
            })();
            db.pragma('foreign_keys = ON');
        }

        if (currentVersion >= 338) {
            // logger.info(`[MIGRATION] Saltando reparación de ${eventId}, esquema ya validado (v${currentVersion})`);
            return;
        }


        // 1. Detectar si existe el problema de la llave foránea fantasma mediante SQL RAW
        // Esto es infalible porque lee el código fuente original de la base de datos
        const poisonedTables = db.prepare(`
            SELECT name, sql 
            FROM sqlite_master 
            WHERE type='table' 
            AND sql LIKE '%REFERENCES events(id)%'
        `).all();

        if (poisonedTables.length > 0) {
            console.warn(`⚠️ [REPAIR] Detectadas ${poisonedTables.length} tablas con SQL corrupto en evento ${eventId}. Iniciando auto-sanación...`);

            // v12.44.859 (M14): los pragmas foreign_keys VAN FUERA de la transacción — dentro de
            // una transacción ese pragma es un no-op en SQLite (mismo patrón correcto del bloque 1).
            // DESACTIVAR FK temporalmente para poder renombrar y recrear tablas sin errores
            db.pragma('foreign_keys = OFF');
            db.transaction(() => {
                for (const row of poisonedTables) {
                    const table = row.name;
                    logger.info(`🔧 [REPAIR] Reconstruyendo tabla: ${table}`);

                    // 1. Renombrar tabla vieja
                    db.exec(`ALTER TABLE ${table} RENAME TO ${table}_old`);

                    // 2. Recrear tablas usando la función estándar (v12.44.334+ ya no tiene las FKs)
                    // Nota: createEventTables usa CREATE TABLE IF NOT EXISTS
                    // Como acabamos de renombrar la original, esto creará una NUEVA tabla limpia.
                    createEventTables(db, eventId);

                    // 3. Migrar datos de forma robusta
                    const columns = db.prepare(`PRAGMA table_info(${table}_old)`).all().map(c => c.name);
                    const newCols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
                    const commonCols = columns.filter(c => newCols.includes(c));

                    if (commonCols.length > 0) {
                        const colsStr = commonCols.join(', ');
                        db.exec(`INSERT INTO ${table} (${colsStr}) SELECT ${colsStr} FROM ${table}_old`);
                        logger.info(`✅ [REPAIR] Migrados ${commonCols.length} campos en tabla ${table}`);
                    }

                    // 4. ELIMINAR tabla vieja
                    db.exec(`DROP TABLE ${table}_old`);
                }

                // 2. Marcar como reparada (User Version 338)
                db.pragma('user_version = 338');
            })();
            // REACTIVAR FK (fuera de la transacción: así sí surte efecto)
            db.pragma('foreign_keys = ON');

            logger.info(`✅ [REPAIR] Auto-sanación completada para evento ${eventId}. Las restricciones rotas han sido eliminadas.`);
        } else {
            // Si no estaba envenenada pero no tenía versión, marcarla para el futuro
            db.pragma('user_version = 338');
        }
    } catch (error) {
        console.error(`✗ [REPAIR] Falló la auto-sanación de ${eventId}:`, error.message);
    }
}

/**
 * Eliminar la base de datos de un evento
 * @param {string} eventId - ID del evento
 * @returns {boolean} true si se eliminó correctamente
 */
function deleteEventDatabase(eventId) {
    if (!eventId) {
        console.error('✗ Event ID requerido para eliminar base de datos');
        return false;
    }
    
    // Cerrar conexión si está en cache
    if (connectionCache.has(eventId)) {
        const db = connectionCache.get(eventId);
        try {
            db.close();
        } catch (_) {}
        connectionCache.delete(eventId);
    }
    
    const dbPath = getEventDbPath(eventId);
    
    if (!fs.existsSync(dbPath)) {
        logger.info('⚠ La base de datos del evento no existe:', eventId);
        return false;
    }
    
    try {
        fs.unlinkSync(dbPath);
        logger.info('✓ Base de datos del evento eliminada:', eventId);
        return true;
    } catch (error) {
        console.error('✗ Error al eliminar base de datos del evento:', eventId, error.message);
        return false;
    }
}

/**
 * Obtener lista de bases de datos de eventos existentes
 * @returns {string[]} Array de IDs de eventos con base de datos
 */
function getEventDatabases() {
    ensureEventsDir();
    
    const files = fs.readdirSync(EVENTS_DIR);
    return files
        .filter(f => f.endsWith('.db'))
        .map(f => f.replace('.db', ''));
}

/**
 * Cerrar todas las conexiones en cache
 */
function closeAllConnections() {
    for (const [eventId, db] of connectionCache) {
        try {
            db.close();
            logger.info('✓ Conexión cerrada:', eventId);
        } catch (_) {}
    }
    connectionCache.clear();
}

/**
 * Obtener información de la base de datos de un evento
 * @param {string} eventId - ID del evento
 * @returns {object|null} Información de la base de datos
 */
function getEventDatabaseInfo(eventId) {
    const dbPath = getEventDbPath(eventId);
    
    if (!fs.existsSync(dbPath)) {
        return null;
    }
    
    try {
        const stats = fs.statSync(dbPath);
        return {
            eventId,
            path: dbPath,
            size: stats.size,
            created: stats.birthtime,
            modified: stats.mtime
        };
    } catch (error) {
        console.error('✗ Error al obtener info de base de datos:', error.message);
        return null;
    }
}

/**
 * v12.44.859: ¿la aplicación tiene esta BD de evento abierta (conexión en caché)?
 * Solo consulta: no la abre si no lo está (getEventConnection sí la abriría).
 * Lo usa el respaldo (src/utils/backup.js) para no tocarle los archivos de trabajo
 * (-wal/-shm) a una BD que está en uso.
 * @param {string} eventId - ID del evento
 * @returns {boolean}
 */
function hasEventConnection(eventId) {
    return !!eventId && connectionCache.has(eventId);
}

// Inicializar directorio de eventos
ensureEventsDir();

// Exportar funciones
module.exports = {
    getEventDbPath,
    eventDatabaseExists,
    getEventConnection,
    createEventDatabase,
    deleteEventDatabase,
    getEventDatabases,
    closeAllConnections,
    getEventDatabaseInfo,
    hasEventConnection,
    ensureEventsDir
};