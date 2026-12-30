/**
 * Database Schema (v12.44.780)
 * All CREATE TABLE + ALTER TABLE + INDEX statements
 * Extracted from database.js for maintainability
 */

const logger = require('./logger');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');

// v12.44.859 (auditoría 2026-12-28, Fase 4): los «ALTER TABLE … ADD COLUMN» envueltos en
// try/catch lanzaban y tragaban un error «duplicate column name» en CADA arranque (46+ por
// apertura). Este ayudante mira el esquema real (PRAGMA table_info) y solo ejecuta el ALTER
// si la columna falta: reabrir la misma base deja 0 sentencias fallidas. database.js y
// database-manager.js lo usan igual (en database-manager hay una copia local para evitar el
// require circular schema <-> database-manager).
function addColumnIfMissing(db, tabla, columna, definicion) {
    const tiene = db.prepare('PRAGMA table_info(' + JSON.stringify(tabla) + ')').all()
        .some(function (c) { return c.name === columna; });
    if (!tiene) db.exec('ALTER TABLE ' + JSON.stringify(tabla) + ' ADD COLUMN ' + JSON.stringify(columna) + ' ' + definicion);
}

/**
 * v12.44.859 (auditoría 2026-12-28, M3): retira la sangría común de todas las líneas de un texto.
 * Se usa al sembrar las políticas de IA: su listado está anidado dentro de initSchema y cada
 * línea arrastraba 4 espacios del código. Las líneas en blanco quedan vacías.
 */
function sinSangriaComun(texto) {
    const lineas = String(texto).split('\n');
    // la primera línea no arrastra la sangría del código (va justo tras el salto de apertura), así
    // que queda fuera del cálculo y se devuelve tal cual
    const conTexto = lineas.slice(1).filter(function (l) { return l.trim() !== ''; });
    if (conTexto.length === 0) return String(texto);
    const comun = conTexto.reduce(function (min, l) {
        const n = l.length - l.replace(/^\s+/, '').length;
        return Math.min(min, n);
    }, Infinity);
    return lineas.map(function (l, i) {
        // las líneas solo con espacios son la sangría de una línea en blanco: quedan vacías
        return i === 0 ? l : (l.trim() === '' ? '' : l.slice(comun));
    }).join('\n');
}

function initSchema(db) {
    // ═══ CREACIÓN DE TABLAS ═══
    
    // 1. Usuarios (RBAC)
    db.exec(`CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE,
        password TEXT,
        role TEXT DEFAULT 'PRODUCTOR',
        role_detail TEXT DEFAULT 'STAFF',
        group_id TEXT,
        status TEXT DEFAULT 'PENDING',
        created_at TEXT
    )`);
    
    // Migración segura: agregar columna status si no existe (para DBs antiguas)
    addColumnIfMissing(db, "users", "status", "TEXT DEFAULT 'PENDING'");
    addColumnIfMissing(db, "users", "role_detail", "TEXT DEFAULT 'STAFF'");
    addColumnIfMissing(db, "users", "group_id", "TEXT");
    addColumnIfMissing(db, "users", "display_name", "TEXT");
    // v12.44.846 (auditoría 2026-11-25, revocación JWT): instante ISO desde el que los tokens del
    // usuario son válidos. Se actualiza al resetear/cambiar la clave y verifyToken rechaza los tokens
    // cuyo `iat` sea anterior (los emitidos antes quedan revocados, los posteriores siguen valiendo).
    // ALTER protegido: las instalaciones existentes ya tienen la tabla users sin esta columna; en una
    // BD nueva el ALTER se aplica justo después del CREATE TABLE de arriba. NULL = sin revocaciones.
    addColumnIfMissing(db, "users", "token_valid_after", "TEXT");
    // v12.44.848 (auditoría 2026-11-25, D9): session_speakers se usa en sesiones y ponentes pero no tenía CREATE TABLE
    // (borrar una sesión o un ponente respondía 500 siempre).
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS session_speakers (
            session_id TEXT NOT NULL,
            speaker_id TEXT NOT NULL,
            created_at TEXT,
            PRIMARY KEY (session_id, speaker_id)
        )`);
    } catch (_) {}
    
    // 2. Eventos (Multitenancy)
    db.exec(`CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT,
        date TEXT,
        location TEXT,
        logo_url TEXT,
        group_id TEXT,
        description TEXT,
        status TEXT DEFAULT 'ACTIVE',
        created_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users (id),
        FOREIGN KEY (group_id) REFERENCES groups (id)
    )`);
    addColumnIfMissing(db, "events", "created_at", "TEXT");
    addColumnIfMissing(db, "events", "end_date", "TEXT");
    addColumnIfMissing(db, "events", "has_wheel", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "events", "has_own_db", "INTEGER DEFAULT 0");
    // 2FA columns (C6-15)
    addColumnIfMissing(db, "users", "totp_secret", "TEXT");
    addColumnIfMissing(db, "users", "totp_enabled", "INTEGER DEFAULT 0");
    
    // Campos de personalización de registro público
    addColumnIfMissing(db, "events", "reg_title", "TEXT");
    addColumnIfMissing(db, "events", "reg_welcome_text", "TEXT");
    addColumnIfMissing(db, "events", "reg_policy", "TEXT");
    addColumnIfMissing(db, "events", "reg_success_message", "TEXT");
    addColumnIfMissing(db, "events", "reg_logo_url", "TEXT");
    addColumnIfMissing(db, "events", "reg_show_phone", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "events", "reg_show_org", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "events", "reg_show_position", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "events", "reg_show_vegan", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "events", "reg_show_dietary", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "events", "badge_config", "TEXT");
    addColumnIfMissing(db, "events", "landing_config", "TEXT");
    // Migration tracking table (C-04). v12.44.859 (M6): definición ÚNICA — antes había dos
    // creaciones con tipos incompatibles (ésta con id TEXT y la de src/utils/migrate.js con
    // id INTEGER PRIMARY KEY AUTOINCREMENT). Gana la forma de migrate.js (su tabla la usan
    // getApplied/markApplied con ORDER BY id); en BDs existentes IF NOT EXISTS no cambia nada.
    try { db.exec("CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, applied_at TEXT DEFAULT (datetime('now')))"); } catch(_) {}
    addColumnIfMissing(db, "events", "reg_show_gender", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "events", "reg_require_agreement", "INTEGER DEFAULT 1");
    // Campos Fase 8: Personalización de Tickets y QR
    addColumnIfMissing(db, "events", "qr_color_dark", "TEXT DEFAULT '#000000'");
    addColumnIfMissing(db, "events", "qr_color_light", "TEXT DEFAULT '#ffffff'");
    addColumnIfMissing(db, "events", "qr_logo_url", "TEXT");
    addColumnIfMissing(db, "events", "ticket_bg_url", "TEXT");
    addColumnIfMissing(db, "events", "ticket_accent_color", "TEXT DEFAULT '#7c3aed'");
    addColumnIfMissing(db, "events", "reg_email_whitelist", "TEXT");
    addColumnIfMissing(db, "events", "reg_email_blacklist", "TEXT");
    addColumnIfMissing(db, "events", "google_account_id", "TEXT");
    addColumnIfMissing(db, "events", "google_auto_sync_mode", "TEXT DEFAULT 'scheduled'");
    addColumnIfMissing(db, "events", "google_sync_interval", "INTEGER DEFAULT 60");
    addColumnIfMissing(db, "events", "google_last_sync_at", "TEXT");
    addColumnIfMissing(db, "events", "google_debounce_until", "TEXT");
    // Payment fields (F3-07)
    addColumnIfMissing(db, "events", "payment_required", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "events", "currency", "TEXT DEFAULT 'USD'");
    addColumnIfMissing(db, "events", "stripe_account", "TEXT");
    addColumnIfMissing(db, "events", "paypal_email", "TEXT");
    // Branding columns (BL-16)
    addColumnIfMissing(db, "events", "custom_css", "TEXT");
    addColumnIfMissing(db, "events", "brand_header_html", "TEXT");
    addColumnIfMissing(db, "events", "brand_footer_html", "TEXT");
    addColumnIfMissing(db, "events", "brand_primary_color", "TEXT DEFAULT '#7c3aed'");
    addColumnIfMissing(db, "events", "brand_logo_url", "TEXT");
    // Map coordinates (BL-21)
    addColumnIfMissing(db, "events", "latitude", "REAL");
    addColumnIfMissing(db, "events", "longitude", "REAL");
    addColumnIfMissing(db, "events", "map_zoom", "INTEGER DEFAULT 14");
    // Music URL (BL-24)
    addColumnIfMissing(db, "events", "music_url", "TEXT");
    // MOVIDO (v12.44.859, auditoría 2026-12-28): la columna otp_code y su índice corrían AQUÍ,
    // antes del CREATE TABLE guests (más abajo), y fallaban en cada arranque («no such table:
    // guests»); hoy viven justo después de esa tabla. La red que los salvaba era la pasada
    // ensureGuestExtendedColumns + la copia del esquema en database.js.
    // Automation rules (C3-06)
    db.exec(`CREATE TABLE IF NOT EXISTS automation_rules (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        trigger_event TEXT NOT NULL,
        conditions_json TEXT,
        actions_json TEXT NOT NULL,
        enabled INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_automation_rules_event ON automation_rules(event_id)"); } catch (_) {}
    // Tenants table (C3-07)
    db.exec(`CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT UNIQUE NOT NULL,
        domain TEXT,
        logo_url TEXT,
        primary_color TEXT DEFAULT '#7c3aed',
        welcome_text TEXT,
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tenants_slug ON tenants(slug)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tenants_domain ON tenants(domain)"); } catch (_) {}
    // MOVIDO (v12.44.859): groups.tenant_id corría AQUÍ, antes del CREATE TABLE groups (más
    // abajo), y fallaba en cada arranque («no such table: groups»); hoy vive tras esa tabla.
    // Video conference (C3-03)
    addColumnIfMissing(db, "events", "video_conference_url", "TEXT");
    // Coupons table (C4-06)
    db.exec(`CREATE TABLE IF NOT EXISTS coupons (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, code TEXT NOT NULL, discount_type TEXT NOT NULL DEFAULT 'percentage', discount_value REAL NOT NULL DEFAULT 0, max_uses INTEGER DEFAULT 0, current_uses INTEGER DEFAULT 0, expires_at TEXT, is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE, UNIQUE(event_id, code))`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_coupons_event ON coupons(event_id)"); } catch (_) {}
    // Performance logs table (C5-12)
    db.exec("CREATE TABLE IF NOT EXISTS performance_logs (id TEXT PRIMARY KEY, operation TEXT, duration_ms INTEGER, details TEXT, created_at TEXT)");
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_perf_logs_created ON performance_logs(created_at)"); } catch (_) {}
    // API Keys (C6-08)
    db.exec(`CREATE TABLE IF NOT EXISTS api_keys (id TEXT PRIMARY KEY, name TEXT NOT NULL, key TEXT UNIQUE NOT NULL, user_id TEXT, permissions TEXT DEFAULT 'read', scopes TEXT, last_used_at TEXT, expires_at TEXT, is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_api_keys_key ON api_keys(key)"); } catch (_) {}
    // v12.44.844 (auditoría Sistema #6): migración — las BD previas no tienen la columna
    // scopes (por eso los scopes NUNCA se guardaban y el chequeo se saltaba siempre)
    addColumnIfMissing(db, "api_keys", "scopes", "TEXT");
    // Guest achievements / gamification (C5-06)
    db.exec(`CREATE TABLE IF NOT EXISTS guest_achievements (id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, event_id TEXT NOT NULL, achievement TEXT NOT NULL, awarded_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (guest_id) REFERENCES guests(id))`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guest_achievements ON guest_achievements(guest_id)"); } catch (_) {}
    // Guest networking profiles (C5-05)
    // MOVIDO (v12.44.859, auditoría 2026-12-28): bio/interests/social_linkedin/photo_url
    // corrían AQUÍ, antes del CREATE TABLE guests, y fallaban en cada arranque («no such
    // table: guests», las salvaba ensureGuestExtendedColumns). Viven ahora tras esa tabla.
    // Public proposals table (BL-20)
    db.exec(`CREATE TABLE IF NOT EXISTS proposals (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        guest_name TEXT NOT NULL,
        guest_email TEXT,
        title TEXT NOT NULL,
        description TEXT,
        votes INTEGER DEFAULT 0,
        status TEXT DEFAULT 'pending',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_proposals_event ON proposals(event_id)"); } catch (_) {}
    // Budget table (BL-18)
    db.exec(`CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        concept TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0,
        category TEXT DEFAULT 'general',
        notes TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_budgets_event ON budgets(event_id)"); } catch (_) {}
    // Speakers table (BL-19)
    db.exec(`CREATE TABLE IF NOT EXISTS speakers (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        bio TEXT,
        photo_url TEXT,
        social_twitter TEXT,
        social_linkedin TEXT,
        social_web TEXT,
        topic TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_speakers_event ON speakers(event_id)"); } catch (_) {}
    
    // 3. Invitados
    db.exec(`CREATE TABLE IF NOT EXISTS guests (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT,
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
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events (id)
    )`);
    
    // OTP code for check-in (BL-14) y Guest networking profiles (C5-05) — MOVIDOS AQUÍ
    // (v12.44.859): corrían antes de este CREATE TABLE y fallaban siempre («no such table:
    // guests»); hoy los completa también ensureGuestExtendedColumns al final por si una
    // instalación existente no los recibió.
    addColumnIfMissing(db, "guests", "otp_code", "TEXT");
    addColumnIfMissing(db, "guests", "bio", "TEXT");
    addColumnIfMissing(db, "guests", "interests", "TEXT");
    addColumnIfMissing(db, "guests", "social_linkedin", "TEXT");
    addColumnIfMissing(db, "guests", "photo_url", "TEXT");
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guests_otp ON guests(otp_code)"); } catch (_) {}

    // Migración V12.44.301: Asegurar columnas unificadas en la tabla guests
    try {
        const columns = db.prepare("PRAGMA table_info(guests)").all().map(c => c.name);
        const required = ['cargo', 'vegano', 'restricciones', 'validated', 'validated_at', 'validated_by', 'unsubscribed', 'unsubscribe_token', 'status', 'category_id', 'waitlist_position', 'promoted_at', 'waitlisted_at'];
        // F4 2026-08: plus-ones
        required.push('parent_guest_id', 'guest_type');
        required.forEach(col => {
            if (!columns.includes(col)) {
                let def = "TEXT";
                if (col === 'status') def = "TEXT DEFAULT 'lead'";
                if (col === 'guest_type') def = "TEXT DEFAULT 'principal'";
                if (col === 'vegano') def = "TEXT DEFAULT 'NO'";
                if (col === 'validated') def = "INTEGER DEFAULT 0";
                if (col.includes('unsubscribed')) def = "INTEGER DEFAULT 0";
                
                db.exec(`ALTER TABLE guests ADD COLUMN ${col} ${def}`);
                logger.info(`[MIGRATION] Columna ${col} añadida a guests`);
            }
        });
    } catch (e) {
        console.error('[MIGRATION] Error migrando tabla guests:', e.message);
    }
    try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_guests_qr_token ON guests(qr_token)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guests_status ON guests(status)"); } catch (_) {}
    
    // Tabla de log de cambios de estado del pipeline
    db.exec(`CREATE TABLE IF NOT EXISTS guest_status_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        guest_id TEXT,
        event_id TEXT,
        from_status TEXT,
        to_status TEXT,
        changed_by TEXT,
        notes TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (guest_id) REFERENCES guests(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_status_log_guest ON guest_status_log(guest_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_status_log_event ON guest_status_log(event_id)"); } catch (_) {}
    
    // Tabla de categorias de invitados por evento
    db.exec(`CREATE TABLE IF NOT EXISTS guest_categories (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        color TEXT DEFAULT '#64748b',
        capacity INTEGER DEFAULT 0,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guest_categories_event ON guest_categories(event_id)"); } catch (_) {}
    
    // Tabla de sesiones
    db.exec(`CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        title TEXT NOT NULL,
        description TEXT,
        date TEXT,
        start_time TEXT,
        end_time TEXT,
        capacity INTEGER DEFAULT 0,
        location TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_sessions_event ON sessions(event_id)"); } catch (_) {}
    addColumnIfMissing(db, "sessions", "layout_id", "TEXT");
    // v12.44.858 (auditoría 2026-12-28, A23): `stream_url` solo la añadía el esquema de las bases de
    // evento (database-manager.js). En una base general creada desde cero faltaba, y crear o editar una
    // sesión de un evento sin base propia respondía 500 («no such column: stream_url»).
    addColumnIfMissing(db, "sessions", "stream_url", "TEXT");
    
    // Tabla de registro de invitados a sesiones
    db.exec(`CREATE TABLE IF NOT EXISTS session_guests (
        id TEXT PRIMARY KEY,
        session_id TEXT,
        guest_id TEXT,
        event_id TEXT,
        seat_id TEXT,
        checked_in INTEGER DEFAULT 0,
        checkin_time TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(session_id, guest_id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_session ON session_guests(session_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_session_guests_guest ON session_guests(guest_id)"); } catch (_) {}
    addColumnIfMissing(db, "session_guests", "seat_id", "TEXT");
    
    // Tabla de planos de sala (seat maps)
    db.exec(`CREATE TABLE IF NOT EXISTS seat_layouts (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        config TEXT NOT NULL DEFAULT '{}',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_seat_layouts_event ON seat_layouts(event_id)"); } catch (_) {}
    
    // 3.1 Pre-Registros (Inscripción previa)
    db.exec(`CREATE TABLE IF NOT EXISTS pre_registrations (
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
        registered_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (event_id) REFERENCES events (id)
    )`);
    addColumnIfMissing(db, "pre_registrations", "gender", "TEXT DEFAULT 'O'");
    addColumnIfMissing(db, "pre_registrations", "dietary_notes", "TEXT");
    addColumnIfMissing(db, "pre_registrations", "position", "TEXT");
    addColumnIfMissing(db, "pre_registrations", "organization", "TEXT");
    // v12.44.856 (auditoría 2026-12-28, A3): la "aprobación de registros" era una carcasa vacía —
    // nadie escribía en pre_registrations y "aprobar" no creaba el invitado. Columnas del contrato
    // de revisión (quién y cuándo revisó, categoría del formulario y created_at explícito) y el
    // AJUSTE por evento, APAGADO por defecto (0 = registro público exactamente como siempre).
    addColumnIfMissing(db, "pre_registrations", "category_id", "TEXT");
    addColumnIfMissing(db, "pre_registrations", "created_at", "TEXT");
    addColumnIfMissing(db, "pre_registrations", "reviewed_at", "TEXT");
    addColumnIfMissing(db, "pre_registrations", "reviewed_by", "TEXT");
    addColumnIfMissing(db, "events", "pre_registration_enabled", "INTEGER NOT NULL DEFAULT 0");
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_prereg_event_email ON pre_registrations(event_id, email)"); } catch (_) {}
    
    // 5. Sugerencias de Invitados
    db.exec(`CREATE TABLE IF NOT EXISTS guest_suggestions (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        guest_id TEXT,
        suggestion TEXT,
        submitted_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id),
        FOREIGN KEY (guest_id) REFERENCES guests(id)
    )`);
    
    // 7. Agenda del Evento
    db.exec(`CREATE TABLE IF NOT EXISTS event_agenda (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        title TEXT NOT NULL,
        description TEXT,
        start_time TEXT,
        end_time TEXT,
        speaker TEXT,
        location TEXT,
        sort_order INTEGER DEFAULT 0,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    addColumnIfMissing(db, "event_agenda", "duration", "TEXT");
    addColumnIfMissing(db, "event_agenda", "created_at", "TEXT");
    addColumnIfMissing(db, "event_agenda", "sort_order", "INTEGER DEFAULT 0");
    
    // 8. Encuestas (legacy - mantener para compatibilidad)
    db.exec(`CREATE TABLE IF NOT EXISTS surveys (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        question TEXT,
        type TEXT DEFAULT 'stars',
        options TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    // 9. Respuestas de Encuestas
    db.exec(`CREATE TABLE IF NOT EXISTS survey_responses (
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
        FOREIGN KEY (event_id) REFERENCES events (id),
        FOREIGN KEY (guest_id) REFERENCES guests (id)
    )`);
    
    addColumnIfMissing(db, "survey_responses", "template_id", "TEXT");
    addColumnIfMissing(db, "survey_responses", "answers_json", "TEXT");
    addColumnIfMissing(db, "survey_responses", "time_spent_seconds", "INTEGER");
    addColumnIfMissing(db, "survey_responses", "device", "TEXT");
    addColumnIfMissing(db, "survey_responses", "ip_address", "TEXT");
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_survey_responses_template ON survey_responses(template_id)"); } catch (_) {}
    
    // ═══ NUEVAS TABLAS: SURVEY TEMPLATES + RAFFLES (V12.45) ═══
    
    db.exec(`CREATE TABLE IF NOT EXISTS survey_templates (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT DEFAULT 'draft',
        total_responses INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    db.exec(`CREATE TABLE IF NOT EXISTS survey_questions (
        id TEXT PRIMARY KEY,
        template_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'short_text',
        title TEXT NOT NULL,
        description TEXT,
        options_json TEXT,
        required INTEGER DEFAULT 1,
        order_index INTEGER DEFAULT 0,
        section TEXT,
        image_url TEXT,
        has_other INTEGER DEFAULT 0,
        conditional_json TEXT,
        created_at TEXT,
        FOREIGN KEY (template_id) REFERENCES survey_templates(id) ON DELETE CASCADE
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_survey_questions_template ON survey_questions(template_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_survey_templates_event ON survey_templates(event_id)"); } catch (_) {}
    
    db.exec(`CREATE TABLE IF NOT EXISTS raffles (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'wheel',
        name TEXT NOT NULL,
        config_json TEXT,
        data_source TEXT DEFAULT 'guests',
        source_template_id TEXT,
        winner_count INTEGER DEFAULT 1,
        total_participants INTEGER DEFAULT 0,
        status TEXT DEFAULT 'draft',
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    db.exec(`CREATE TABLE IF NOT EXISTS raffle_participants (
        id TEXT PRIMARY KEY,
        raffle_id TEXT NOT NULL,
        guest_id TEXT,
        name TEXT,
        email TEXT,
        phone TEXT,
        source TEXT DEFAULT 'guests',
        weight REAL DEFAULT -1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (raffle_id) REFERENCES raffles(id) ON DELETE CASCADE
    )`);
    
    db.exec(`CREATE TABLE IF NOT EXISTS raffle_results (
        id TEXT PRIMARY KEY,
        raffle_id TEXT NOT NULL,
        round INTEGER DEFAULT 1,
        winners_json TEXT NOT NULL DEFAULT '[]',
        total_participants INTEGER DEFAULT 0,
        label TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (raffle_id) REFERENCES raffles(id) ON DELETE CASCADE
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raffles_event ON raffles(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raffle_participants_raffle ON raffle_participants(raffle_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raffle_results_raffle ON raffle_results(raffle_id)"); } catch (_) {}
    
    db.exec(`CREATE TABLE IF NOT EXISTS raffle_spins (
        id TEXT PRIMARY KEY,
        raffle_id TEXT,
        winner_name TEXT,
        ip_address TEXT,
        created_at TEXT,
        FOREIGN KEY (raffle_id) REFERENCES raffles(id)
    )`);
    
    addColumnIfMissing(db, "raffle_spins", "lead_json", "TEXT");
    // v12.44.821: peso de probabilidad por participante (-1 = Auto, 0-100 = % fijado)
    addColumnIfMissing(db, "raffle_participants", "weight", "REAL DEFAULT -1");
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raffle_spins_raffle ON raffle_spins(raffle_id)"); } catch (_) {}
    addColumnIfMissing(db, "raffle_results", "notes", "TEXT");
    addColumnIfMissing(db, "raffle_results", "label", "TEXT");
    addColumnIfMissing(db, "guest_categories", "price", "REAL DEFAULT 0");

    // ── Quiz en vivo (K1 — paridad Kahoot — v12.44.829) ──
    db.exec(`CREATE TABLE IF NOT EXISTS quizzes (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        config_json TEXT,
        status TEXT DEFAULT 'draft',
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);

    // v12.44.854 (auditoría 2026-12-28, C3): clave de edición del enlace — separa el enlace de
    // edición (con clave) del enlace de juego; filas antiguas la reciben por ALTER idempotente.
    addColumnIfMissing(db, "quizzes", "edit_key", "TEXT");

    db.exec(`CREATE TABLE IF NOT EXISTS quiz_questions (
        id TEXT PRIMARY KEY,
        quiz_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'quiz',
        title TEXT NOT NULL,
        media_url TEXT,
        time_limit INTEGER DEFAULT 20,
        points_mode TEXT DEFAULT 'standard',
        answers_json TEXT NOT NULL DEFAULT '[]',
        order_index INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS quiz_sessions (
        id TEXT PRIMARY KEY,
        quiz_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        pin TEXT NOT NULL,
        status TEXT DEFAULT 'lobby',
        current_index INTEGER DEFAULT -1,
        question_started_at TEXT,
        version INTEGER DEFAULT 1,
        config_json TEXT,
        created_at TEXT,
        ended_at TEXT,
        FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS quiz_players (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        nickname TEXT NOT NULL,
        guest_id TEXT,
        points INTEGER DEFAULT 0,
        streak INTEGER DEFAULT 0,
        correct_count INTEGER DEFAULT 0,
        joined_at TEXT,
        last_seen_at TEXT,
        FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS quiz_responses (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        player_id TEXT NOT NULL,
        question_id TEXT NOT NULL,
        answer_index INTEGER,
        is_correct INTEGER DEFAULT 0,
        points INTEGER DEFAULT 0,
        ms_taken INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS quiz_reactions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        player_id TEXT,
        nickname TEXT,
        emoji TEXT,
        created_at TEXT,
        FOREIGN KEY (session_id) REFERENCES quiz_sessions(id) ON DELETE CASCADE
    )`);

    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quizzes_event ON quizzes(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions(quiz_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_sessions_quiz ON quiz_sessions(quiz_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_sessions_pin ON quiz_sessions(pin)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_players_session ON quiz_players(session_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_responses_session ON quiz_responses(session_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_quiz_reactions_session ON quiz_reactions(session_id)"); } catch (_) {}

    // ── Promociones: Ruleta de la Fortuna (P1 — paridad AppSorteos — v12.44.833) ──
    db.exec(`CREATE TABLE IF NOT EXISTS fortunas (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT,
        status TEXT DEFAULT 'draft',
        views INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`)

    // v12.44.854 (auditoría 2026-12-28, C3): clave de edición del enlace — separa el enlace de
    // edición (con clave) del enlace de juego; filas antiguas la reciben por ALTER idempotente.
    addColumnIfMissing(db, "fortunas", "edit_key", "TEXT");

    db.exec(`CREATE TABLE IF NOT EXISTS fortuna_prizes (
        id TEXT PRIMARY KEY,
        fortuna_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'sin_premio',
        label TEXT NOT NULL,
        value TEXT,
        quantity INTEGER,
        chance REAL,
        order_index INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (fortuna_id) REFERENCES fortunas(id) ON DELETE CASCADE
    )`)

    db.exec(`CREATE TABLE IF NOT EXISTS fortuna_plays (
        id TEXT PRIMARY KEY,
        fortuna_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT,
        apellido TEXT,
        phone TEXT,
        custom_json TEXT,
        prize_label TEXT,
        prize_type TEXT,
        prize_value TEXT,
        ip TEXT,
        device_id TEXT,
        created_at TEXT,
        FOREIGN KEY (fortuna_id) REFERENCES fortunas(id) ON DELETE CASCADE
    )`)

    try { db.exec("CREATE INDEX IF NOT EXISTS idx_fortunas_event ON fortunas(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_fortuna_prizes_fortuna ON fortuna_prizes(fortuna_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_fortuna_plays_fortuna ON fortuna_plays(fortuna_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_fortuna_plays_email ON fortuna_plays(email)"); } catch (_) {}

    // ── Promociones: Raspa y Gana (P2 — v12.44.834) ──
    db.exec(`CREATE TABLE IF NOT EXISTS raspas (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT,
        status TEXT DEFAULT 'draft',
        views INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`)
    // v12.44.854 (auditoría 2026-12-28, C3): clave de edición del enlace — separa el enlace de
    // edición (con clave) del enlace de juego; filas antiguas la reciben por ALTER idempotente.
    addColumnIfMissing(db, "raspas", "edit_key", "TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS raspa_prizes (
        id TEXT PRIMARY KEY,
        raspa_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'sin_premio',
        label TEXT NOT NULL,
        value TEXT,
        quantity INTEGER,
        chance REAL,
        order_index INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (raspa_id) REFERENCES raspas(id) ON DELETE CASCADE
    )`)
    db.exec(`CREATE TABLE IF NOT EXISTS raspa_plays (
        id TEXT PRIMARY KEY,
        raspa_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT, apellido TEXT, phone TEXT, custom_json TEXT,
        prize_label TEXT, prize_type TEXT, prize_value TEXT,
        ip TEXT, device_id TEXT, created_at TEXT,
        FOREIGN KEY (raspa_id) REFERENCES raspas(id) ON DELETE CASCADE
    )`)
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raspas_event ON raspas(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raspa_prizes_raspa ON raspa_prizes(raspa_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raspa_plays_raspa ON raspa_plays(raspa_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_raspa_plays_email ON raspa_plays(email)"); } catch (_) {}

    // ── Promociones: Trivia (P3 — v12.44.834) ──
    db.exec(`CREATE TABLE IF NOT EXISTS trivias (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT,
        status TEXT DEFAULT 'draft',
        views INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`)
    // v12.44.854 (auditoría 2026-12-28, C3): clave de edición del enlace — separa el enlace de
    // edición (con clave) del enlace de juego; filas antiguas la reciben por ALTER idempotente.
    addColumnIfMissing(db, "trivias", "edit_key", "TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS trivia_questions (
        id TEXT PRIMARY KEY,
        trivia_id TEXT NOT NULL,
        question TEXT NOT NULL,
        answers_json TEXT NOT NULL DEFAULT '[]',
        correct_index INTEGER DEFAULT 0,
        order_index INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (trivia_id) REFERENCES trivias(id) ON DELETE CASCADE
    )`)
    db.exec(`CREATE TABLE IF NOT EXISTS trivia_plays (
        id TEXT PRIMARY KEY,
        trivia_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT, apellido TEXT, phone TEXT, custom_json TEXT,
        score INTEGER DEFAULT 0, total INTEGER DEFAULT 0, passed INTEGER DEFAULT 0,
        prize_label TEXT, prize_type TEXT, prize_value TEXT,
        ip TEXT, device_id TEXT, created_at TEXT,
        FOREIGN KEY (trivia_id) REFERENCES trivias(id) ON DELETE CASCADE
    )`)
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_trivias_event ON trivias(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_trivia_questions_trivia ON trivia_questions(trivia_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_trivia_plays_trivia ON trivia_plays(trivia_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_trivia_plays_email ON trivia_plays(email)"); } catch (_) {}

    // ── Promociones: Tragamonedas (P4 — v12.44.834) ──
    db.exec(`CREATE TABLE IF NOT EXISTS slots (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        name TEXT NOT NULL,
        config_json TEXT,
        status TEXT DEFAULT 'draft',
        views INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`)
    // v12.44.854 (auditoría 2026-12-28, C3): clave de edición del enlace — separa el enlace de
    // edición (con clave) del enlace de juego; filas antiguas la reciben por ALTER idempotente.
    addColumnIfMissing(db, "slots", "edit_key", "TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS slot_prizes (
        id TEXT PRIMARY KEY,
        slot_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'sin_premio',
        label TEXT NOT NULL,
        value TEXT,
        symbols_json TEXT NOT NULL DEFAULT '[]',
        quantity INTEGER,
        chance REAL,
        order_index INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE
    )`)
    db.exec(`CREATE TABLE IF NOT EXISTS slot_plays (
        id TEXT PRIMARY KEY,
        slot_id TEXT NOT NULL,
        email TEXT NOT NULL,
        name TEXT, apellido TEXT, phone TEXT, custom_json TEXT,
        symbols_json TEXT,
        prize_label TEXT, prize_type TEXT, prize_value TEXT,
        ip TEXT, device_id TEXT, created_at TEXT,
        FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE
    )`)
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_slots_event ON slots(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_slot_prizes_slot ON slot_prizes(slot_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_slot_plays_slot ON slot_plays(slot_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_slot_plays_email ON slot_plays(email)"); } catch (_) {}

    // Transactions table (F3-07)
    db.exec(`CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL,
        guest_id TEXT,
        category_id TEXT,
        amount REAL NOT NULL,
        currency TEXT DEFAULT 'USD',
        provider TEXT NOT NULL,
        provider_txn_id TEXT,
        status TEXT DEFAULT 'pending',
        guest_name TEXT,
        guest_email TEXT,
        metadata_json TEXT,
        created_at TEXT,
        completed_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_event ON transactions(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status)"); } catch (_) {}
    
    // 7. Configuración Global (Legales V10)
    db.exec(`CREATE TABLE IF NOT EXISTS settings (
        setting_key TEXT PRIMARY KEY,
        setting_value TEXT
    )`);
    
    // Cache para settings (evita queries repetidas)
    const _settingsCache = new Map();
    const SETTINGS_CACHE_TTL = 60000; // 1 minuto
    

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): helper de settings dentro de initSchema; disponible para los bloques de seeds
    function getSetting(key) {
        const cached = _settingsCache.get(key);
        if (cached && Date.now() - cached.ts < SETTINGS_CACHE_TTL) {
            return cached.value;
        }
        const row = db.prepare("SELECT setting_value FROM settings WHERE setting_key = ?").get(key);
        const value = row ? row.setting_value : null;
        _settingsCache.set(key, { value, ts: Date.now() });
        return value;
    }
    

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): ídem
    function setSetting(key, value) {
        db.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES (?, ?)").run(key, value);
        _settingsCache.delete(key);
    }
    

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): ídem
    function clearSettingsCache() {
        _settingsCache.clear();
    }
    
    // Semilla de textos legales (V12.1.1 - Profesional)
    const POLICY_TEXT = `<div class="legal-content space-y-4">
        <h2 class="text-xl font-bold text-white border-b border-primary/30 pb-2">POLÍTICA DE TRATAMIENTO DE DATOS PERSONALES</h2>
        <p class="text-sm text-slate-300">En **Check App**, la privacidad y seguridad de su información es nuestra prioridad. Esta política describe cómo recolectamos, usamos y protegemos sus datos bajo los principios de legalidad, finalidad y transparencia.</p>
    
        <h3 class="text-md font-bold text-primary">1. Responsable del Tratamiento</h3>
        <p class="text-xs text-slate-400">El responsable del tratamiento de sus datos es el Organizador del Evento al cual usted se registra, utilizando la plataforma Check App como medio tecnológico de gestión.</p>
    
        <h3 class="text-md font-bold text-primary">2. Finalidad de la Recolección</h3>
        <ul class="list-disc ml-6 text-xs text-slate-400 space-y-1">
            <li>Gestión de registro y acreditación para el evento.</li>
            <li>Envío de confirmaciones, códigos QR y comunicaciones logísticas.</li>
            <li>Generación de estadísticas agregadas para el organizador.</li>
            <li>Gestión de requerimientos especiales (dietas, alergias) para su seguridad.</li>
        </ul>
    
        <h3 class="text-md font-bold text-primary">3. Derechos del Titular</h3>
        <p class="text-xs text-slate-400">Usted tiene derecho a conocer, actualizar y rectificar sus datos personales, así como a solicitar su supresión cuando no exista un deber legal de conservarlos.</p>
    
        <h3 class="text-md font-bold text-primary">4. Seguridad</h3>
        <p class="text-xs text-slate-400">Implementamos medidas técnicas y administrativas para evitar el acceso no autorizado o alteración de su información personal.</p>
    </div>`;
    
    const TERMS_TEXT = `<div class="legal-content space-y-4">
        <h2 class="text-xl font-bold text-white border-b border-primary/30 pb-2">TÉRMINOS Y CONDICIONES DE SERVICIO</h2>
        <p class="text-sm text-slate-300">El acceso y uso de la plataforma Check App implica la aceptación total de los presentes términos por parte del usuario y el organizador.</p>
    
        <h3 class="text-md font-bold text-primary">1. Uso del Servicio</h3>
        <p class="text-xs text-slate-400">Check App es una plataforma de gestión de asistencia. El usuario se compromete a proporcionar información veraz durante el proceso de registro.</p>
    
        <h3 class="text-md font-bold text-primary">2. Responsabilidad del Organizador</h3>
        <p class="text-xs text-slate-400">El Organizador es el único responsable del uso de la información de los invitados, de la logística del evento y del cumplimiento normativo en el recinto.</p>
    
        <h3 class="text-md font-bold text-primary">3. Propiedad Intelectual</h3>
        <p class="text-xs text-slate-400">Todos los derechos sobre el software, diseño y marcas de Check App son propiedad exclusiva del desarrollador.</p>
    
        <h3 class="text-md font-bold text-primary">4. Limitación de Responsabilidad</h3>
        <p class="text-xs text-slate-400">Check App no se hace responsable por interrupciones del servicio derivadas de fallos en proveedores de red o causas de fuerza mayor.</p>
    </div>`;
    
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('policy_data', POLICY_TEXT);
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('terms_conditions', TERMS_TEXT);
    
    // Actualizar si ya existían con el texto provisional (Fuerza actualización v12.1.1)
    db.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value LIKE '%Texto provisional%'").run(POLICY_TEXT, 'policy_data');
    db.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value LIKE '%Texto provisional%'").run(TERMS_TEXT, 'terms_conditions');
    
    // 7.1 Configuración de Visibilidad (V12.2.1)
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('show_legal_login', '1');
    
    // 7.2 Configuración de IA (V12.3.1)
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('ai_enabled', '0'); // v12.44.815: IA deshabilitada por defecto (opt-in, gobernanza SECURITY_IA)
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('ai_openrouter_key', '');
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('ai_model', 'google/gemini-2.0-flash-lite-preview-02-05:free');
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('ai_system_prompt', 'Eres un asistente experto en gestión de eventos para la plataforma Check Pro. Ayudas a redactar correos, analizar datos de invitados y responder dudas logísticas.');
    
    // 7.3 Configuración Google Sheets OAuth (F3-09)
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('google_client_id', '');
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('google_client_secret', '');
    db.prepare(`INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)`).run('google_redirect_uri', '');
    
    // ============================================================
    // 7.3 Políticas de Seguridad IA por defecto (v12.44.624)
    // Basado en: NIST AI RMF, NCSC/CISA Guidelines, MITRE ATLAS,
    //            CrowdStrike "Proteger los Sistemas de IA", OWASP LLM Top 10
    // ============================================================
    
    const defaultAiPolicies = [
        {
            name: 'Uso Aceptable de Herramientas de Inteligencia Artificial',
            description: 'Directrices para el uso seguro, responsable y autorizado de sistemas de IA en la organizacion. Aplica a todo el personal, contratistas y terceros con acceso a la plataforma.',
            content: `POLITICA DE USO ACEPTABLE DE INTELIGENCIA ARTIFICIAL
    
    1. ALCANCE Y PROPOSITO
    Esta politica establece las reglas para el uso de herramientas, modelos y agentes de inteligencia artificial (IA) dentro de la organizacion. Su objetivo es garantizar que la IA se utilice de forma segura, etica, transparente y cumpliendo con la normativa aplicable. Aplica a todos los usuarios, incluyendo personal interno, contratistas, proveedores y cualquier tercero con acceso a los sistemas de la organizacion.
    
    2. AUTORIZACION Y REGISTRO
    2.1. Solo se permite el uso de herramientas, modelos y agentes de IA que hayan sido previamente autorizados e incluidos en el inventario oficial de sistemas de IA aprobados.
    2.2. Cualquier herramienta, extension de navegador, plugin, copiloto o servicio SaaS con capacidades de IA que no figure en el inventario aprobado se considera NO autorizado (Shadow AI).
    2.3. Los usuarios que necesiten utilizar una herramienta de IA no listada deben solicitarlo formalmente al administrador del sistema, quien evaluara los riesgos de seguridad y privacidad antes de autorizarla.
    2.4. Queda prohibida la instalacion o activacion de extensiones de navegador, plugins de IDE, o complementos basados en IA sin la autorizacion explicita del equipo de seguridad.
    
    3. CLASIFICACION Y PROTECCION DE DATOS
    3.1. PROHIBIDO: Ingresar datos personales de invitados (PII: nombres completos, emails, telefonos, direcciones, datos biomedicos), credenciales de acceso, claves de API, tokens de autenticacion, informacion financiera, propiedad intelectual (codigo fuente propietario, algoritmos, secretos comerciales) o cualquier dato clasificado como "Confidencial" o "Restringido" en herramientas de IA externas no autorizadas.
    3.2. DATOS SINTETICOS: Para pruebas, demostraciones y capacitacion con IA, utilizar EXCLUSIVAMENTE datos sinteticos o anonimizados. Queda prohibido el uso de datos reales de invitados, eventos o clientes en entornos de prueba, demostracion o entrenamiento de modelos de IA.
    3.3. MINIMIZACION: Al interactuar con sistemas de IA autorizados, proporcionar unicamente la informacion estrictamente necesaria para la tarea. Evitar incluir contextos completos, historiales de chat extensos o bases de conocimiento enteras cuando solo se requiere una consulta especifica.
    3.4. ENMASCARAMIENTO: Los datos sensibles (emails, telefonos, identificadores numericos, direcciones) deben ser enmascarados, seudonimizados o anonimizados antes de ser enviados a modelos de IA externos o basados en la nube.
    
    4. TRANSPARENCIA Y CONSENTIMIENTO
    4.1. Los invitados y usuarios tienen derecho a saber cuando estan interactuando con un sistema de IA, ya sea un chatbot, un asistente virtual, un sistema de recomendacion o cualquier otro sistema basado en IA.
    4.2. Cuando la IA se utilice para tomar decisiones que afecten a invitados (ejemplo: priorizacion, clasificacion, evaluacion), se debe informar explicitamente al invitado sobre el uso de IA en el proceso y ofrecer la posibilidad de solicitar revision humana.
    4.3. Los invitados deben haber consentido explicitamente al tratamiento de sus datos antes de que estos sean procesados por sistemas de IA. El consentimiento debe ser libre, informado, especifico e inequivoco.
    
    5. EVALUACION DE RIESGOS (Basado en NCSC Secure Design)
    5.1. Todo nuevo caso de uso de IA debe pasar por una evaluacion de riesgos de seguridad antes de ser implementado en produccion.
    5.2. La evaluacion debe incluir:
        a) Identificacion del modelo y proveedor
        b) Datos que seran procesados (tipo, volumen, sensibilidad)
        c) Integraciones con otros sistemas (APIs, bases de datos, servicios externos)
        d) Analisis de vectores de ataque (threat modeling): inyeccion de prompts, envenenamiento de datos, extraccion de informacion del modelo, manipulacion de salidas, escalada de privilegios a traves de agentes
        e) Medidas de mitigacion implementadas
        f) Responsable del caso de uso y del modelo
    5.3. Los casos de uso de IA clasificados como de "Alto Riesgo" (segun criterios NIST AI RMF y Ley de IA de la UE) requieren aprobacion del comite de seguridad antes de su implementacion.
    
    6. PROVEEDORES Y TERCEROS
    6.1. Solo se contrataran servicios de IA de proveedores que cumplan con:
        a) Acuerdos de nivel de servicio (SLA) que incluyan seguridad y privacidad
        b) Politicas de retencion y eliminacion de datos claras
        c) Cumplimiento con regulaciones aplicables (GDPR, Ley de IA UE, CCPA, etc.)
        d) Capacidad de auditabilidad y portabilidad de datos
        e) Sin clausulas que permitan el entrenamiento de modelos con los datos del cliente sin consentimiento explicito
    6.2. Los proveedores de IA deben ser revisados y aprobados por el equipo de seguridad antes de su contratacion.
    
    7. REPORTE DE INCIDENTES
    7.1. Cualquier comportamiento anomalo de un sistema de IA debe ser reportado inmediatamente al equipo de seguridad:
        a) Respuestas inesperadas, ofensivas, o que revelen informacion no autorizada
        b) Intentos de inyeccion de prompts o manipulacion del modelo
        c) Acceso a datos que no corresponden al perfil del usuario
        d) Agentes que realicen acciones no autorizadas o no previstas
        e) Sospecha de que el modelo ha sido comprometido o envenenado
    7.2. El reporte debe incluir: fecha, hora, sistema afectado, descripcion del incidente, pasos para reproducirlo (si aplica) y acciones tomadas.
    
    8. INCUMPLIMIENTO
    El incumplimiento de esta politica puede resultar en:
        a) Suspension temporal o permanente del acceso al sistema
        b) Acciones disciplinarias segun la politica interna de la organizacion
        c) Notificacion a autoridades regulatorias si el incumplimiento resulta en una violacion de datos
        d) Responsabilidad legal por danos causados por el uso no autorizado de IA`
    
        },
        {
            name: 'Gobernanza de Datos y Privacidad en Sistemas de IA',
            description: 'Clasificacion, proteccion, retencion y eliminacion de datos procesados por sistemas de IA. Basado en NIST AI RMF y OWASP LLM Top 10.',
            content: `POLITICA DE GOBERNANZA DE DATOS Y PRIVACIDAD EN SISTEMAS DE IA
    
    1. OBJETIVO Y ALCANCE
    Esta politica establece los principios y procedimientos para la clasificacion, proteccion, retencion, portabilidad y eliminacion de datos procesados por sistemas de inteligencia artificial. Se alinea con el NIST AI Risk Management Framework (AI RMF) en sus cuatro funciones: Govern (Gobernar), Map (Mapear), Measure (Medir) y Manage (Gestionar). Aplica a todos los datos que ingresan, circulan o son generados por sistemas de IA dentro de la organizacion.
    
    2. CLASIFICACION DE DATOS (Basado en NIST AI RMF - Govern)
    2.1. Todos los datos que interactuan con sistemas de IA deben ser etiquetados segun su nivel de sensibilidad:
    
        a) PUBLICO: Informacion que puede ser divulgada sin restricciones. Ejemplo: nombres de eventos publicos, fechas, ubicaciones generales.
        b) INTERNO: Informacion de uso interno que no contiene datos personales ni sensibles. Ejemplo: configuraciones del sistema, estadisticas agregadas.
        c) CONFIDENCIAL: Informacion que contiene datos personales de invitados (PII), datos de clientes, o informacion comercial sensible. Ejemplo: nombres, emails, telefonos, organizaciones, cargos, preferencias alimenticias, restricciones medicas.
        d) RESTRINGIDO: Informacion altamente sensible cuyo acceso o divulgacion no autorizada podria causar danos significativos. Ejemplo: credenciales de acceso, claves de API, tokens de autenticacion, datos biomedicos, informacion financiera, propiedad intelectual.
    
    2.2. Por defecto, todos los datos deben clasificarse como CONFIDENCIAL hasta que se demuestre lo contrario.
    
    3. MAPEO DE DATOS (Basado en NIST AI RMF - Map)
    3.1. Para cada sistema de IA implementado, se debe mantener un mapa de datos que documente:
        a) Que datos ingresa el sistema (origen, tipo, volumen, formato)
        b) Que contexto adicional se anade (bases de conocimiento, historiales, integraciones)
        c) Que datos genera el sistema (respuestas, analiticas, decisiones)
        d) Donde se almacenan los datos (base de datos, logs, cache, vectores)
        e) Por cuanto tiempo se retienen (plazos de retencion)
        f) Quien tiene acceso a los datos en cada etapa
        g) Hacia donde se transmiten los datos (servicios internos, APIs externas, modelos en la nube)
    
    4. MEDICION Y CONTROL (Basado en NIST AI RMF - Measure)
    4.1. Controles de acceso:
        a) Aplicar el principio de minimo privilegio: los sistemas de IA solo deben tener acceso a los datos estrictamente necesarios para su funcion.
        b) Los agentes de IA deben tener identidades unicas con permisos granularizados. Prohibido el uso de cuentas de servicio compartidas o credenciales de administrador para agentes.
        c) Implementar Zero Trust: toda solicitud de acceso a datos por parte de un sistema de IA debe ser autenticada, autorizada y auditada.
        d) Los roles y permisos deben ser asignados a traves de controles de identidad, no embebidos en configuraciones de modelos.
    
    4.2. Consentimiento y procedencia:
        a) Todo dato personal ingresado a un sistema de IA debe tener una procedencia documentada y un consentimiento valido asociado.
        b) Los equipos juridicos y de privacidad deben validar: si se obtuvo el consentimiento, si se permite la retencion, que derechos estan asociados a la reutilizacion o entrenamiento del modelo, y si se aplican controles jurisdiccionales o de transferencia de datos.
        c) Tratar la procedencia de datos como parte de la revision de riesgos y adquisiciones, no solo de la gobernanza de privacidad.
    
    4.3. Evaluacion de Impacto en Privacidad (DPIA):
        a) Antes de implementar cualquier sistema de IA que procese datos personales, se debe realizar una Evaluacion de Impacto en Privacidad (DPIA).
        b) La DPIA debe documentar: el proposito del tratamiento, la base legal, los datos involucrados, los riesgos para los derechos y libertades de las personas, y las medidas de mitigacion implementadas.
        c) Las DPIAs deben ser revisadas y aprobadas por el oficial de privacidad o el equipo legal.
    
    5. RETENCION Y ELIMINACION DE DATOS
    5.1. Plazos maximos de retencion para logs de interacciones con IA:
        a) Prompts de usuario (entrada): maximo 90 dias
        b) Respuestas del modelo (salida): maximo 90 dias
        c) Logs de auditoria de acceso: maximo 1 ano
        d) Datos de entrenamiento personalizados: solo el tiempo necesario para el ajuste del modelo, maximo 30 dias tras completar el entrenamiento
        e) Datos de evaluacion y pruebas: eliminar inmediatamente despues de su uso
    
    5.2. Al cumplirse los plazos de retencion, los datos deben ser eliminados de forma segura:
        a) Datos en BD: DELETE con confirmacion de eliminacion
        b) Archivos: eliminacion segura (sobrescritura o trituracion digital)
        c) Backups: respetar politicas de retencion de backups, pero asegurar que los datos restaurados no excedan los plazos de retencion
    
    5.3. Los invitados tienen derecho a solicitar la eliminacion de sus datos personales de los sistemas de IA (Derecho al Olvido / Supresion):
        a) La solicitud debe ser procesada en un maximo de 30 dias calendario
        b) Incluye: datos de invitados en la BD principal, logs de interacciones con IA, datos en vectores de embeddings (si se usan), datos en caches
        c) Se debe confirmar por escrito al solicitante la eliminacion completa
    
    6. PORTABILIDAD DE DATOS
    6.1. Los invitados tienen derecho a solicitar la exportacion de todos sus datos almacenados, incluyendo aquellos procesados por sistemas de IA.
    6.2. El formato de exportacion debe ser JSON estructurado y legible por maquina.
    6.3. La exportacion debe incluir:
        a) Datos personales del invitado (nombre, email, telefono, organizacion, cargo)
        b) Historial de eventos a los que ha sido invitado
        c) Registro de interacciones con sistemas de IA (prompts y respuestas anonimizados)
        d) Cualquier otro dato generado o procesado por sistemas de IA que este vinculado al invitado
    6.4. La solicitud de portabilidad debe ser procesada en un maximo de 30 dias calendario.
    
    7. ENTRENAMIENTO Y AJUSTE DE MODELOS
    7.1. Si la organizacion entrena o ajusta modelos de IA:
        a) Eliminar toda PII, PHI (informacion medica protegida) e IP (propiedad intelectual) de los conjuntos de entrenamiento
        b) Excluir datos confidenciales o sujetos a regulaciones de los conjuntos de entrenamiento
        c) Usar pipelines de filtrado y validacion manual durante la ingesta de datos de entrenamiento
        d) Documentar el linaje de datos de entrenamiento con fines de auditoria y trazabilidad
        e) Mantener registros inmutables de: datos de entrenamiento utilizados, configuracion del modelo, hiperparametros, metricas de rendimiento, y resultados de evaluaciones
    7.2. Prohibido el entrenamiento de modelos con datos de produccion sin autorizacion explicita y sin el consentimiento de los titulares de los datos.
    
    8. SEGMENTACION DE ENTORNOS
    8.1. Los entornos de IA deben estar claramente segmentados:
        a) DESARROLLO: Solo datos sinteticos o anonimizados. Sin acceso a datos de produccion.
        b) PRUEBAS/STAGING: Solo datos sinteticos. Sin acceso a APIs de produccion.
        c) PRODUCCION: Datos reales con todos los controles de seguridad y privacidad implementados.
    8.2. Prohibido mover datos entre entornos sin autorizacion y sin cumplir con las politicas de clasificacion.`
    
        },
        {
            name: 'Seguridad en Operaciones y Respuesta a Incidentes con IA',
            description: 'Monitoreo en tiempo real, deteccion de amenazas, respuesta a incidentes y Red Teaming para sistemas de IA. Basado en NCSC Secure Operations, MITRE ATLAS y CISA guidelines.',
            content: `POLITICA DE SEGURIDAD EN OPERACIONES Y RESPUESTA A INCIDENTES CON IA
    
    1. OBJETIVO Y ALCANCE
    Esta politica establece los requisitos de monitoreo, deteccion de amenazas, respuesta a incidentes y pruebas de seguridad (Red Teaming) para todos los sistemas de inteligencia artificial implementados en la organizacion. Se basa en las guias de NCSC (National Cyber Security Centre) para Secure Operations, el framework MITRE ATLAS para tacticas adversariales de IA, y las recomendaciones de CISA. Aplica a todos los modelos, agentes, copilotos y sistemas basados en IA en entornos de produccion.
    
    2. LOGGING Y AUDITORIA (Basado en NCSC Secure Operations)
    2.1. Toda interaccion con sistemas de IA debe ser registrada en logs inmutables con la siguiente informacion minima:
        a) Identificador unico de la interaccion (UUID)
        b) Timestamp con precision de milisegundos
        c) Identidad del usuario o sistema que realiza la consulta (user_id, session_id)
        d) Prompt del usuario (texto enviado al modelo)
        e) Contexto adicional enviado al modelo (datos recuperados de bases de conocimiento, integraciones, historial de conversacion)
        f) Respuesta completa del modelo
        g) Modelo utilizado (nombre, version, proveedor)
        h) Tiempo de respuesta (latencia en ms)
        i) Tokens consumidos (input/output)
        j) Resultado de la validacion de seguridad (aprobado/bloqueado/mascarado)
        k) Direccion IP de origen y user-agent
    
    2.2. Datos sensibles en logs:
        a) Los campos que contengan PII (nombres, emails, telefonos) deben ser enmascarados automaticamente en los logs mediante funcion de hashing o seudonimizacion
        b) Las claves de API, tokens y credenciales deben ser completamente removidas de los logs
        c) El enmascaramiento debe ocurrir antes de la persistencia del log, no solo en la visualizacion
    
    2.3. Los logs deben ser:
        a) Inmutables: una vez escritos, no pueden ser modificados ni eliminados antes de su periodo de retencion
        b) Firmados digitalmente o almacenados en sistemas de solo append (append-only)
        c) Accesibles solo para el equipo de seguridad y auditoria
        d) Respaldados con la misma frecuencia que los logs del sistema central
    
    3. MONITOREO Y DETECCION DE AMENAZAS (Basado en MITRE ATLAS)
    3.1. El sistema de monitoreo debe generar alertas automaticas para los siguientes comportamientos anomalos:
    
        a) Volumen anormal de consultas: mas de X consultas por minuto desde una misma IP o usuario (umbral configurable por caso de uso)
        b) Patrones de inyeccion de prompts: cadenas de texto que coincidan con patrones conocidos de jailbreaking, prompt injection, o bypass de instrucciones del sistema (basado en taxonomia de metodos de inyeccion de prompts de CrowdStrike)
        c) Acceso a datos fuera del perfil: consultas que intenten acceder a informacion de invitados, eventos o configuraciones que no correspondan al perfil del usuario autenticado
        d) Ubicaciones geograficas no habituales: accesos desde paises o regiones donde la organizacion no tiene presencia operativa
        e) Intentos de extraccion de informacion del modelo: consultas repetitivas diseñadas para extraer el prompt del sistema, las instrucciones internas, los datos de entrenamiento o la configuracion del modelo (model extraction / inversion)
        f) Manipulacion de salidas: intentos de forzar al modelo a generar contenido prohibido, engañoso, o a suplantar identidades
        g) Llamadas a funciones no autorizadas: agentes que intenten invocar herramientas, APIs o funciones que no estan en su lista de capacidades autorizadas
        h) Encadenamiento no intencionado de tareas: agentes que ejecuten secuencias de acciones que no fueron solicitadas por el usuario
    
    3.2. Los umbrales de alerta deben ser calibrados por caso de uso y revisados trimestralmente.
    
    4. PROTECCION DE DATOS EN TIEMPO REAL (DLP para IA)
    4.1. Antes de enviar datos a un modelo externo, se deben aplicar los siguientes controles en tiempo real:
        a) Inspeccion de contenido: detectar y bloquear el envio de PII, credenciales, claves de API, tokens, informacion financiera o propiedad intelectual
        b) Enmascaramiento automatico: reemplazar datos sensibles con placeholders antes del envio al modelo
        c) Bloqueo contextual: si el prompt contiene una combinacion de datos que sugiere un intento de exfiltracion, la consulta debe ser bloqueada y registrada
    
    4.2. A la salida del modelo:
        a) Inspeccion de respuestas: detectar si el modelo esta revelando informacion que no deberia (datos de entrenamiento, prompts del sistema, informacion de otros usuarios)
        b) Filtrado de contenido sensible: bloquear respuestas que contengan PII no autorizada, credenciales, o informacion confidencial
        c) Validacion de formato: asegurar que la respuesta cumple con el formato esperado y no contiene inyeccion de codigo (HTML, SQL, JavaScript, comandos de sistema)
    
    5. RESPUESTA A INCIDENTES (Basado en MITRE ATLAS y NCSC)
    5.1. Clasificacion de incidentes de IA:
    
        a) INYECCION DE PROMPTS (Prompt Injection / Jailbreaking):
           - Accion inmediata: Bloquear la consulta, notificar al equipo de seguridad, registrar el intento con todos los detalles
           - Accion de remediacion: Revisar y fortalecer las instrucciones del sistema (system prompt), implementar filtros adicionales de entrada, actualizar el modelo si es necesario
           - Tiempo objetivo de respuesta: < 15 minutos
    
        b) FILTRACION DE DATOS (Data Exfiltration):
           - Accion inmediata: Detener el servicio de IA afectado, revisar logs para identificar el alcance de la exposicion, notificar al oficial de privacidad
           - Accion de remediacion: Identificar que datos fueron expuestos, contactar a los afectados si es requerido por ley, implementar controles adicionales de DLP
           - Tiempo objetivo de respuesta: < 1 hora
    
        c) ENVENENAMIENTO DE MODELO (Model Poisoning):
           - Accion inmediata: Detener la inferencia, aislar el modelo comprometido, revisar el pipeline de entrenamiento
           - Accion de remediacion: Revertir a una version anterior del modelo, auditar los datos de entrenamiento recientes, fortalecer los controles de ingesta de datos
           - Tiempo objetivo de respuesta: < 2 horas
    
        d) ESCALADA DE PRIVILEGIOS POR AGENTES (Agent Privilege Escalation):
           - Accion inmediata: Revocar credenciales del agente, detener su ejecucion, auditar todas las acciones realizadas por el agente
           - Accion de remediacion: Revisar y reducir los permisos del agente, implementar controles de acceso adicionales, registrar el incidente
           - Tiempo objetivo de respuesta: < 30 minutos
    
        e) COMPORTAMIENTO ANOMALO DE AGENTE (Agent Behavioral Anomaly):
           - Accion inmediata: Pausar el agente, revisar logs de acciones, identificar la causa raiz
           - Accion de remediacion: Actualizar las reglas de comportamiento del agente, implementar limites de ejecucion, registrar el incidente
           - Tiempo objetivo de respuesta: < 1 hora
    
    5.2. Todos los incidentes de IA deben ser documentados en el sistema de tickets de seguridad.
    
    6. ACTUALIZACIONES Y GESTION DE VULNERABILIDADES
    6.1. Los modelos y componentes de IA deben mantenerse actualizados:
        a) Modelos de IA: actualizar a versiones que corrijan vulnerabilidades de seguridad conocidas en un maximo de 30 dias calendario desde la publicacion del parche
        b) Dependencias de software (librerias, paquetes, frameworks): escanear semanalmente con herramientas como npm audit, pip audit, trivy, snyk o similares
        c) Vulnerabilidades criticas (CVSS >= 9.0): parchar en un maximo de 7 dias calendario
        d) Vulnerabilidades altas (CVSS >= 7.0): parchar en un maximo de 30 dias calendario
        e) Vulnerabilidades medias/bajas: parchar en el ciclo regular de actualizaciones
    
    6.2. Los proveedores de IA deben ser revisados trimestralmente.
    
    7. SEGMENTACION Y AISLAMIENTO
    7.1. Los entornos de IA deben estar estrictamente segmentados:
        a) DESARROLLO: Sin acceso a datos de produccion, sin conexion a APIs de produccion, sin credenciales reales
        b) PRUEBAS (STAGING): Datos sinteticos o anonimizados, conexiones a servicios de prueba, credenciales de prueba
        c) PRODUCCION: Datos reales con controles de seguridad completos, conexiones a servicios de produccion, credenciales con minimo privilegio
    
    7.2. Prohibido usar datos de produccion en entornos de desarrollo o pruebas, compartir credenciales entre entornos, tener acceso a produccion desde entornos de desarrollo, almacenar claves de API/tokens/secretos en el codigo fuente o configuraciones accesibles por el modelo.
    
    8. RED TEAMING Y PRUEBAS DE SEGURIDAD (Basado en MITRE ATLAS y OWASP LLM Top 10)
    8.1. Se deben realizar pruebas de seguridad adversarial (Red Teaming) especificas para IA con una frecuencia minima de cada 6 meses.
    8.2. Escenarios minimos a probar: inyeccion directa de prompts, inyeccion indirecta (via RAG), extraccion de informacion del modelo, manipulacion de salidas, uso indebido de herramientas y agentes, ataques de denegacion de servicio (IA DoS).
    8.3. Las vulnerabilidades descubiertas deben ser registradas en el sistema de seguimiento.
    
    9. INTEGRACION CON EL SOC
    9.1. Las detecciones de seguridad de IA deben integrarse en los flujos de trabajo del SOC existente.
    9.2. Se debe establecer un canal de comunicacion directo entre el equipo de seguridad de IA y el SOC.
    
    10. MEJORA CONTINUA
    10.1. Las politicas, controles y procedimientos de seguridad de IA deben revisarse anualmente como minimo, despues de cada incidente significativo, al implementar nuevos tipos de modelos o agentes, y cuando cambien las regulaciones aplicables.
    10.2. Las lecciones aprendidas deben documentarse y utilizarse para mejorar continuamente la postura de seguridad de IA.`
    
        }
    ];
    
    // MOVIDO (v12.44.859, auditoría 2026-12-28, M3): el seed de políticas IA corría AQUÍ,
    // ANTES de crear la tabla ai_policies (más abajo), y en cada arranque de una base nueva
    // lanzaba 3× «[SEED] Error creando politica IA: no such table». El bloque vive ahora
    // justo después del CREATE TABLE ai_policies (sede única; la copia de database.js se
    // jubiló comentada).

    // Tabla de inventario de sistemas de IA (Shadow AI Detection)
    db.exec(`CREATE TABLE IF NOT EXISTS ai_inventory (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT DEFAULT 'llm',
        provider TEXT,
        description TEXT,
        data_processed TEXT DEFAULT '[]',
        risk_level TEXT DEFAULT 'medium',
        status TEXT DEFAULT 'detected',
        detected_at TEXT,
        last_seen_at TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    
    // Tabla de politicas de uso de IA
    db.exec(`CREATE TABLE IF NOT EXISTS ai_policies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        content TEXT NOT NULL,
        is_active INTEGER DEFAULT 1,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT
    )`);

    // Seed politicas por defecto (solo si no existen) — MOVIDO AQUÍ (v12.44.859, M3):
    // corre ahora DESPUÉS de crear la tabla (antes daba 3× «no such table» y nunca sembraba:
    // en una base nueva sembraba la copia de database.js).
    // v12.44.859 (corrección en integración): este listado vive dentro de initSchema, así que cada
    // línea de sus textos arrastra 4 espacios de sangría del código. Se retira esa sangría común
    // al sembrar para que el texto guardado sea EXACTAMENTE el que sembraba database.js siempre
    // (comprobado línea a línea contra la versión anterior).
    defaultAiPolicies.forEach(function(policy) {
        try {
            const existing = db.prepare("SELECT id FROM ai_policies WHERE name = ?").get(policy.name);
            if (!existing) {
                const pId = uuidv4();
                db.prepare("INSERT INTO ai_policies (id, name, description, content, created_at) VALUES (?, ?, ?, ?, ?)")
                  .run(pId, policy.name, policy.description, sinSangriaComun(policy.content), new Date().toISOString());
                logger.info('[SEED] Politica IA creada:', policy.name);
            }
        } catch(e) {
            console.error('[SEED] Error creando politica IA:', e.message);
        }
    });

    // Tabla de logs de consultas IA (FS-03 AIDR)
    db.exec(`CREATE TABLE IF NOT EXISTS ai_prompt_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        user_name TEXT,
        prompt TEXT NOT NULL,
        response TEXT,
        model TEXT,
        risk_score REAL DEFAULT 0,
        injection_detected INTEGER DEFAULT 0,
        injection_pattern TEXT,
        masked_prompt TEXT,
        masked_response TEXT,
        tokens_used INTEGER DEFAULT 0,
        duration_ms INTEGER DEFAULT 0,
        ip_address TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_prompt_logs_user ON ai_prompt_logs(user_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_prompt_logs_risk ON ai_prompt_logs(risk_score)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_prompt_logs_created ON ai_prompt_logs(created_at DESC)"); } catch (_) {}
    
    // Tabla de alertas de seguridad IA (FS-03 AIDR)
    db.exec(`CREATE TABLE IF NOT EXISTS ai_alerts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'medium',
        title TEXT NOT NULL,
        description TEXT,
        source TEXT,
        user_id TEXT,
        user_name TEXT,
        metadata TEXT,
        acknowledged_by TEXT,
        acknowledged_at TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_ai_alerts_severity ON ai_alerts(severity)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_ai_alerts_created ON ai_alerts(created_at DESC)"); } catch (_) {}
    
    // 8. Logs de Auditoría (V10)
    db.exec(`CREATE TABLE IF NOT EXISTS logs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        action TEXT,
        details TEXT,
        created_at TEXT
    )`);
    
    // 8b. Auditoría Estructurada (V12.3 - Seguridad)
    db.exec(`CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        action TEXT,
        details TEXT,
        ip_address TEXT,
        user_agent TEXT,
        created_at TEXT
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC)"); } catch (_) {}
    
    // 9. Clasificacion de Datos (FS-02 Compliance)
    db.exec(`CREATE TABLE IF NOT EXISTS data_classification (
        id TEXT PRIMARY KEY,
        table_name TEXT NOT NULL,
        column_name TEXT NOT NULL,
        classification TEXT NOT NULL DEFAULT 'internal',
        category TEXT DEFAULT 'general',
        description TEXT,
        is_pii INTEGER DEFAULT 0,
        is_spi INTEGER DEFAULT 0,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        UNIQUE(table_name, column_name)
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_data_class_table ON data_classification(table_name)"); } catch (_) {}
    
    // 10. Logs de Acceso a Datos (FS-02 Compliance - auditoria de lecturas)
    db.exec(`CREATE TABLE IF NOT EXISTS data_access_log (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        user_name TEXT,
        table_name TEXT,
        record_id TEXT,
        action TEXT NOT NULL DEFAULT 'read',
        sensitivity TEXT,
        ip_address TEXT,
        details TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_access_log_user ON data_access_log(user_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_access_log_table ON data_access_log(table_name)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_access_log_created ON data_access_log(created_at DESC)"); } catch (_) {}

    // CONSENT TRACKING (GDPR) — v12.44.859 (auditoría 2026-12-28): la tabla consent_logs nacía
    // en un try/catch vacío dentro de src/routes/compliance.routes.js, así que una base creada
    // con require('./database') NO la tenía. Mismo DDL exacto (columnas e índices) que el
    // router; el router la conserva (IF NOT EXISTS) hasta que el coordinador retire ese bloque.
    db.exec(`CREATE TABLE IF NOT EXISTS consent_logs (
        id TEXT PRIMARY KEY,
        guest_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        consent_type TEXT NOT NULL,
        consent_given INTEGER NOT NULL DEFAULT 0,
        consent_text TEXT,
        ip_address TEXT,
        user_agent TEXT,
        created_at TEXT DEFAULT (datetime('now'))
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_consent_guest ON consent_logs(guest_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_consent_event ON consent_logs(event_id)`);

    // Seed classifications (PII fields)
    (function() {
        const existing = db.prepare("SELECT COUNT(*) as cnt FROM data_classification").get();
        if (existing.cnt === 0) {
            const piiFields = [
                ['guests', 'name', 'confidential', 'identidad', 'Nombre completo del invitado', 1, 0],
                ['guests', 'email', 'confidential', 'contacto', 'Correo electronico del invitado', 1, 0],
                ['guests', 'phone', 'confidential', 'contacto', 'Telefono del invitado', 1, 0],
                ['guests', 'company', 'internal', 'laboral', 'Empresa del invitado', 0, 1],
                ['guests', 'position', 'internal', 'laboral', 'Cargo del invitado', 0, 1],
                ['guests', 'dietary_restrictions', 'internal', 'salud', 'Restricciones alimentarias', 0, 1],
                ['guests', 'special_needs', 'confidential', 'salud', 'Necesidades especiales', 0, 1],
                ['guests', 'notes', 'internal', 'general', 'Notas internas del invitado', 0, 0],
                ['pre_registrations', 'name', 'confidential', 'identidad', 'Nombre del pre-registro', 1, 0],
                ['pre_registrations', 'email', 'confidential', 'contacto', 'Email del pre-registro', 1, 0],
                ['pre_registrations', 'phone', 'confidential', 'contacto', 'Telefono del pre-registro', 1, 0],
                ['users', 'name', 'confidential', 'identidad', 'Nombre del usuario', 1, 0],
                ['users', 'email', 'confidential', 'contacto', 'Email del usuario', 1, 0],
                ['users', 'phone', 'internal', 'contacto', 'Telefono del usuario', 0, 0],
                ['clients', 'name', 'confidential', 'identidad', 'Nombre del cliente', 1, 0],
                ['clients', 'email', 'confidential', 'contacto', 'Email del cliente', 1, 0],
                ['clients', 'phone', 'confidential', 'contacto', 'Telefono del cliente', 1, 0],
                ['clients', 'rfc', 'confidential', 'fiscal', 'RFC del cliente', 0, 1],
                ['groups', 'name', 'internal', 'general', 'Nombre del grupo/empresa', 0, 0],
                ['groups', 'notes', 'internal', 'general', 'Notas del grupo', 0, 0],
                ['groups', 'internal_notes', 'confidential', 'general', 'Notas internas del grupo', 0, 1],
                ['events', 'name', 'public', 'general', 'Nombre del evento', 0, 0],
                ['events', 'location', 'public', 'general', 'Ubicacion del evento', 0, 0],
                ['events', 'notes', 'internal', 'general', 'Notas del evento', 0, 0]
            ];
            const insert = db.prepare("INSERT INTO data_classification (id, table_name, column_name, classification, category, description, is_pii, is_spi) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
            piiFields.forEach(function(f) {
                insert.run(require('uuid').v4(), f[0], f[1], f[2], f[3], f[4], f[5], f[6]);
            });
            logger.info('[COMPLIANCE] Seed classifications: ' + piiFields.length + ' fields');
        }
    })();
    
    // ═══ NUEVAS TABLAS V10.5.3: GRUPOS Y PERMISOS JERÁRQUICOS ═══
    
    // 9. Grupos (cada grupo tiene su propio Producer(es))
    db.exec(`CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        email TEXT,
        phone TEXT,
        status TEXT DEFAULT 'ACTIVE',
        created_at TEXT,
        created_by TEXT
    )`);
    
    // Migraciones para grupos
    addColumnIfMissing(db, "groups", "email", "TEXT");
    addColumnIfMissing(db, "groups", "phone", "TEXT");
    // BLOQUE RETIRADO (v12.44.859, auditoría 2026-12-28): «groups.tenant_id» (C3-07) corría
    // ANTES de este CREATE TABLE groups y falló en TODAS las instalaciones — ninguna base real
    // tiene esa columna (verificado en la huella) y nada del código la lee. Se jubila con
    // comentario; si el feature de tenants llega a usarla, recuperarla AQUÍ (tras la tabla):
    // addColumnIfMissing(db, "groups", "tenant_id", "TEXT");
    
    // Migraciones para users
    addColumnIfMissing(db, "users", "display_name", "TEXT");
    addColumnIfMissing(db, "users", "phone", "TEXT");
    
    // 10. Relación Grupo-Usuario (muchos a muchos) - Productores del grupo
    db.exec(`CREATE TABLE IF NOT EXISTS group_users (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role_in_group TEXT DEFAULT 'PRODUCTOR',
        created_at TEXT,
        FOREIGN KEY (group_id) REFERENCES groups(id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        UNIQUE(group_id, user_id)
    )`);
    
    // 11. Relación Usuario-Evento (muchos a muchos) - Staff/Cliente en eventos
    db.exec(`CREATE TABLE IF NOT EXISTS user_events (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        created_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (event_id) REFERENCES events(id),
        UNIQUE(user_id, event_id)
    )`);
    
    // Migraciones: agregar group_id a tablas existentes si no existen
    addColumnIfMissing(db, "users", "group_id", "TEXT");
    addColumnIfMissing(db, "events", "group_id", "TEXT");
    
    // ═══ TABLA: CUENTAS GOOGLE POR GRUPO (F3-09) ═══
    db.exec(`CREATE TABLE IF NOT EXISTS group_google_accounts (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        label TEXT NOT NULL,
        google_email TEXT,
        refresh_token TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY (group_id) REFERENCES groups(id),
        FOREIGN KEY (created_by) REFERENCES users(id)
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_gga_group ON group_google_accounts(group_id)"); } catch (_) {}
    addColumnIfMissing(db, "group_google_accounts", "spreadsheet_id", "TEXT");
    
    // Tabla de cuentas Google personales por usuario (Parte 1 - F3-09)
    db.exec(`CREATE TABLE IF NOT EXISTS user_google_accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        google_email TEXT,
        refresh_token TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id)
    )`);
    
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_uga_user ON user_google_accounts(user_id)"); } catch (_) {}
    addColumnIfMissing(db, "events", "google_folder_id", "TEXT");
    
    // ═══ NUEVAS TABLAS V12.45: CLIENTES ═══
    
    // Tabla de clientes (pertenecen a una empresa/group)
    db.exec(`CREATE TABLE IF NOT EXISTS clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        phone TEXT,
        group_id TEXT,
        status TEXT DEFAULT 'ACTIVE',
        created_at TEXT,
        created_by TEXT,
        FOREIGN KEY (group_id) REFERENCES groups(id)
    )`);
    
    // Migración V12.44.68+: cambiar company_id a group_id
    try {
        // Verificar si existe la columna company_id
        const columns = db.prepare("PRAGMA table_info(clients)").all();
        const hasCompanyId = columns.some(c => c.name === 'company_id');
        const hasGroupId = columns.some(c => c.name === 'group_id');
        
        if (hasCompanyId && !hasGroupId) {
            db.exec('ALTER TABLE clients ADD COLUMN group_id TEXT');
            db.exec('UPDATE clients SET group_id = company_id WHERE company_id IS NOT NULL');
            logger.info('[MIGRATION] Columna company_id migrada a group_id');
        }
    } catch (e) {
        console.error('[MIGRATION] Error migrando company_id a group_id:', e.message);
    }
    
    // Migración V12.44.67+: Asignar IDs a clientes que tienen id null
    try {
        const clientsWithNullId = db.prepare("SELECT rowid, id, name FROM clients WHERE id IS NULL OR id = ''").all();
        if (clientsWithNullId.length > 0) {
            logger.info('[MIGRATION] Corrigiendo ' + clientsWithNullId.length + ' clientes con id null...');
            for (const client of clientsWithNullId) {
                // Generar ID único que no exista
                let newId;
                let attempts = 0;
                do {
                    newId = uuidv4();
                    const existing = db.prepare("SELECT id FROM clients WHERE id = ?").get(newId);
                    if (!existing) break;
                    attempts++;
                } while (attempts < 10);
                
                db.prepare("UPDATE clients SET id = ? WHERE rowid = ?").run(newId, client.rowid);
                logger.info('[MIGRATION] Cliente ' + client.name + ' recibio nuevo id: ' + newId);
            }
            logger.info('[MIGRATION] Migración de clientes completada');
        }
    } catch (e) {
        console.error('[MIGRATION] Error en migración de clientes:', e.message);
    }
    
    // Migración: Agregar columnas extendidas a clients (organización, cargo, dieta, vegano)
    try {
        const clientCols = db.prepare("PRAGMA table_info(clients)").all().map(function(c) { return c.name; });
        const newCols = [
            ['organization', 'TEXT'],
            ['position', 'TEXT'],
            ['dietary_notes', 'TEXT'],
            ['vegano', 'TEXT DEFAULT \'NO\'']
        ];
        newCols.forEach(function(col) {
            if (!clientCols.includes(col[0])) {
                db.exec("ALTER TABLE clients ADD COLUMN " + col[0] + " " + col[1]);
                logger.info('[MIGRATION] Columna ' + col[0] + ' agregada a clients');
            }
        });
    } catch (e) {
        console.error('[MIGRATION] Error agregando columnas a clients:', e.message);
    }
    
        // Relación Cliente-Evento (muchos a muchos)
    db.exec(`CREATE TABLE IF NOT EXISTS client_events (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        created_at TEXT,
        FOREIGN KEY (client_id) REFERENCES clients(id),
        FOREIGN KEY (event_id) REFERENCES events(id),
        UNIQUE(client_id, event_id)
    )`);
    
    // Relación Cliente-Staff (muchos a muchos) - Staff asignado a clientes
    db.exec(`CREATE TABLE IF NOT EXISTS client_users (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT,
        FOREIGN KEY (client_id) REFERENCES clients(id),
        FOREIGN KEY (user_id) REFERENCES users(id),
        UNIQUE(client_id, user_id)
    )`);
    
    // Las funciones de asistencia han sido unificadas en la tabla 'guests' (V12.44.299)
    
    
    
    
    // 14. Códigos de recuperación de contraseña
    db.exec(`CREATE TABLE IF NOT EXISTS password_resets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        code TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id)
    )`);
    // C-6 (v12.44.820): hardening de códigos de recuperación — hash (no texto claro),
    // contador de intentos (máx 5) y email ligado a la solicitud.
    addColumnIfMissing(db, "password_resets", "email", "TEXT");
    addColumnIfMissing(db, "password_resets", "attempts", "INTEGER DEFAULT 0");
    // C-8 (v12.44.820): re-verificación de propiedad al cambiar email (token al correo nuevo)
    db.exec(`CREATE TABLE IF NOT EXISTS email_change_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        new_email TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used INTEGER DEFAULT 0,
        created_at TEXT
    )`);
    // C-11 (v12.44.820): edad mínima configurable por evento (menores de edad, Ley 1581 art. 7)
    addColumnIfMissing(db, "events", "reg_min_age", "INTEGER DEFAULT 0");
    
    
    
    // 17. Webhooks para integraciones externas (Slack, Discord, etc)
    db.exec(`CREATE TABLE IF NOT EXISTS webhooks (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT, -- HMAC signing secret
        events TEXT NOT NULL, -- JSON array: ["guest.created", "guest.checked_in", "guest.updated", "event.created", "event.updated"]
        headers TEXT, -- JSON object for custom headers
        status TEXT DEFAULT 'ACTIVE', -- ACTIVE, INACTIVE
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    // Migraciones para invitados (Bajas/Unsubscribe)
    addColumnIfMissing(db, "guests", "unsubscribed", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "guests", "unsubscribe_token", "TEXT");
    
    // 18. Suscripciones para notificaciones push (Web Push API)
    db.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
    
    // ═══ MÓDULO DE MAILING (V12.45 - Nuevo) ═══
    
    // Email Accounts (Cuentas SMTP/IMAP)
    db.exec(`CREATE TABLE IF NOT EXISTS email_accounts (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        smtp_host TEXT,
        smtp_port INTEGER DEFAULT 587,
        smtp_user TEXT,
        smtp_password TEXT,
        smtp_ssl INTEGER DEFAULT 0,
        imap_host TEXT,
        imap_port INTEGER DEFAULT 993,
        imap_user TEXT,
        imap_password TEXT,
        imap_ssl INTEGER DEFAULT 1,
        imap_folder TEXT DEFAULT 'INBOX',
        sender_name TEXT,
        sender_email TEXT,
        is_default INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        daily_limit INTEGER DEFAULT 500,
        emails_sent_today INTEGER DEFAULT 0,
        last_sent_date TEXT,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    // Migración agresiva: Si la tabla email_accounts existe con esquema legacy, recrearla
    // Esto es necesario porque ALTER TABLE RENAME COLUMN no funciona bien en todas las versiones de SQLite
    try {
        const columns = db.prepare("PRAGMA table_info(email_accounts)").all();
        const colNames = columns.map(c => c.name);
        // Si tiene columnas legacy (smtp_pass en vez de smtp_password), recrear
        if (colNames.includes('smtp_pass') && !colNames.includes('smtp_password')) {
            logger.info('[MIGRATION] Recreando email_accounts con esquema correcto...');
            db.exec(`ALTER TABLE email_accounts RENAME TO email_accounts_old`);
            db.exec(`CREATE TABLE email_accounts (
                id TEXT PRIMARY KEY,
                event_id TEXT,
                name TEXT NOT NULL,
                smtp_host TEXT,
                smtp_port INTEGER DEFAULT 587,
                smtp_user TEXT,
                smtp_password TEXT,
                smtp_ssl INTEGER DEFAULT 0,
                imap_host TEXT,
                imap_port INTEGER DEFAULT 993,
                imap_user TEXT,
                imap_password TEXT,
                imap_ssl INTEGER DEFAULT 1,
                imap_folder TEXT DEFAULT 'INBOX',
                sender_name TEXT,
                sender_email TEXT,
                is_default INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                daily_limit INTEGER DEFAULT 500,
                emails_sent_today INTEGER DEFAULT 0,
                last_sent_date TEXT,
                created_at TEXT,
                updated_at TEXT,
                FOREIGN KEY (event_id) REFERENCES events(id)
            )`);
            // Copiar datos de la tabla vieja si es posible
            try {
                db.exec(`INSERT INTO email_accounts (id, event_id, name, smtp_host, smtp_port, smtp_user, smtp_password, smtp_ssl, imap_host, imap_port, imap_user, imap_password, imap_ssl, imap_folder, sender_name, sender_email, is_default, is_active, daily_limit, emails_sent_today, last_sent_date, created_at, updated_at)
                    SELECT id, event_id, name, smtp_host, smtp_port, smtp_user, smtp_pass, COALESCE(smtp_use_ssl, 0), imap_host, imap_port, imap_user, imap_pass, COALESCE(imap_use_ssl, 1), COALESCE(imap_folder, 'INBOX'), COALESCE(sender_name, ''), COALESCE(sender_email, ''), COALESCE(is_default, 0), COALESCE(is_active, 1), COALESCE(daily_limit, 500), COALESCE(emails_sent_today, 0), last_sent_date, created_at, updated_at FROM email_accounts_old`);
            } catch(e) { logger.info('[MIGRATION] No se pudieron copiar datos:', e.message); }
            db.exec(`DROP TABLE email_accounts_old`);
            logger.info('[MIGRATION] email_accounts recreada exitosamente');
        }
    } catch(e) {
        logger.info('[MIGRATION email_accounts] Error o tabla no existe:', e.message);
    }
    
    // Migración: Agregar columnas faltantes a email_accounts (tablas existentes de versiones anteriores)
    addColumnIfMissing(db, "email_accounts", "smtp_password", "TEXT");
    addColumnIfMissing(db, "email_accounts", "imap_password", "TEXT");
    addColumnIfMissing(db, "email_accounts", "smtp_ssl", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "email_accounts", "imap_ssl", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "email_accounts", "imap_folder", "TEXT DEFAULT 'INBOX'");
    addColumnIfMissing(db, "email_accounts", "sender_name", "TEXT");
    addColumnIfMissing(db, "email_accounts", "sender_email", "TEXT");
    addColumnIfMissing(db, "email_accounts", "is_default", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "email_accounts", "is_active", "INTEGER DEFAULT 1");
    addColumnIfMissing(db, "email_accounts", "daily_limit", "INTEGER DEFAULT 500");
    addColumnIfMissing(db, "email_accounts", "emails_sent_today", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "email_accounts", "last_sent_date", "TEXT");
    
    // Email Templates (Plantillas de email)
    db.exec(`CREATE TABLE IF NOT EXISTS email_templates (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        subject TEXT,
        body_html TEXT,
        body_text TEXT,
        category TEXT DEFAULT 'general',
        is_system INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    
    // Migración: Agregar columnas faltantes a email_templates (tablas existentes de versiones anteriores)
    addColumnIfMissing(db, "email_templates", "is_system", "INTEGER DEFAULT 0");
    addColumnIfMissing(db, "email_templates", "body_html", "TEXT");
    addColumnIfMissing(db, "email_templates", "category", "TEXT DEFAULT 'general'");
    
    // Email Campaigns (Campañas)
    db.exec(`CREATE TABLE IF NOT EXISTS email_campaigns (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        account_id TEXT,
        name TEXT NOT NULL,
        subject TEXT,
        body_html TEXT,
        status TEXT DEFAULT 'DRAFT',
        recipient_type TEXT DEFAULT 'all',
        recipient_group_id TEXT,
        scheduled_at TEXT,
        started_at TEXT,
        completed_at TEXT,
        total_recipients INTEGER DEFAULT 0,
        sent_count INTEGER DEFAULT 0,
        failed_count INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id),
        FOREIGN KEY (account_id) REFERENCES email_accounts(id)
    )`);
    
    // Email Logs (Logs de emails enviados)
    db.exec(`CREATE TABLE IF NOT EXISTS email_logs (
        id TEXT PRIMARY KEY,
        campaign_id TEXT,
        account_id TEXT,
        recipient_email TEXT,
        recipient_name TEXT,
        subject TEXT,
        status TEXT DEFAULT 'PENDING',
        error_message TEXT,
        sent_at TEXT,
        created_at TEXT,
        FOREIGN KEY (campaign_id) REFERENCES email_campaigns(id)
    )`);
    
    // Email Queue (Cola de emails para procesamiento async)
    db.exec(`CREATE TABLE IF NOT EXISTS email_queue (
        id TEXT PRIMARY KEY,
        campaign_id TEXT,
        account_id TEXT,
        recipient_email TEXT,
        recipient_data TEXT,
        subject TEXT,
        body_html TEXT,
        status TEXT DEFAULT 'PENDING',
        attempts INTEGER DEFAULT 0,
        max_attempts INTEGER DEFAULT 3,
        next_retry TEXT,
        error_message TEXT,
        created_at TEXT,
        processed_at TEXT,
        FOREIGN KEY (campaign_id) REFERENCES email_campaigns(id)
    )`);
    
    // Índices para email
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_accounts_event ON email_accounts(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_accounts_default ON email_accounts(event_id, is_default)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_templates_event ON email_templates(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_templates_category ON email_templates(category)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_campaigns_event ON email_campaigns(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_campaigns_status ON email_campaigns(status)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_logs_campaign ON email_logs(campaign_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_logs_status ON email_logs(status)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_queue_status ON email_queue(status)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_email_queue_campaign ON email_queue(campaign_id)"); } catch (_) {}
    
    // ═══ TOKEN BLACKLIST (JWT revocation) ═══
    db.exec(`CREATE TABLE IF NOT EXISTS token_blacklist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_jti TEXT NOT NULL,
        user_id TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
    )`);
    try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_token_blacklist_jti ON token_blacklist(token_jti)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_token_blacklist_expires ON token_blacklist(expires_at)"); } catch (_) {}
    
    // ═══ F4 2026-08: Features diferenciadoras (idempotente) ═══
    try {
        const evCols = db.prepare("PRAGMA table_info(events)").all().map(c => c.name);
        if (!evCols.includes('plus_one_quota')) {
            db.exec("ALTER TABLE events ADD COLUMN plus_one_quota INTEGER DEFAULT 0");
        }
    } catch (e) { console.warn('[SCHEMA] plus_one_quota:', e.message); }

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
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rfv_guest ON registration_field_values(guest_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_rfv_field ON registration_field_values(field_id)`);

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
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sleads_sponsor ON sponsor_leads(sponsor_id)`);

    // ═══ PUENTES ECOSISTEMA (v12.44.793) ═══
    // Push a asistentes: suscripciones ligadas a guest_id (portal)
    try {
        const psCols = db.prepare("PRAGMA table_info(push_subscriptions)").all().map(c => c.name);
        if (!psCols.includes('guest_id')) {
            db.exec("ALTER TABLE push_subscriptions ADD COLUMN guest_id TEXT");
        }
    } catch (e) { console.warn('[SCHEMA] push guest_id:', e.message); }

    // Ecommerce: mapeo producto de tienda → categoría de boleto
    db.exec(`CREATE TABLE IF NOT EXISTS ecommerce_product_map (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        category_id TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_epmap_conn ON ecommerce_product_map(connection_id)"); } catch(e) {}

    // ═══ ADMIN INICIAL (solo por env explícito — v12.44.802) ═══
    // Sin ADMIN_EMAIL + ADMIN_PASSWORD definidos NO se crea ningún usuario:
    // el primer arranque usa el wizard web (POST /api/setup/admin).
    seedAdminIfConfigured(db);
    
    // ─── Crear tabla de respaldo de configuracion de email (legacy, mantenido para compatibilidad) ───
    // Las tablas smtp_config e imap_config fueron reemplazadas por email_accounts
    // Se mantienen solo para no romper instalaciones existentes que las referencien

    // Semilla de plantillas globales administrativas
    // MOVIDO (v12.44.859, auditoría 2026-12-28): la lista «ÍNDICES ADICIONALES (Performance
    // V12.3)» y su bucle corrían AQUÍ, con 6 tablas aún sin crear (webhook_logs,
    // scheduled_notifications, guest_tags, guest_tag_assignments, crm_contacts, business_rules),
    // así que 6 CREATE INDEX fallaban en cada primer arranque. El bloque vive ahora al FINAL de
    // initSchema, cuando ya existen todas las tablas (la copia de database.js sigue como red,
    // deuda consciente — ver nota de fase).

    
    // ═══ VENUES / ESPACIOS ═══
    db.exec(`CREATE TABLE IF NOT EXISTS venues (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        address TEXT,
        capacity INTEGER DEFAULT 0,
        resources TEXT DEFAULT '[]',
        description TEXT,
        created_at TEXT,
        created_by TEXT
    )`);
    addColumnIfMissing(db, "events", "venue_id", "TEXT");
    // L-2.1 (v12.44.818): token de kiosco por evento (ver public.routes.js kioskTokenOk)
    addColumnIfMissing(db, "events", "kiosk_token", "TEXT");
    
    // ═══ SISTEMA DE AUTO-REPARACIÓN (V12.37.20) ═══
    // Detectar y reparar registros con ID nulo que bloquean la UI
    // BLOQUE RETIRADO (v12.44.859, auditoría 2026-12-28, M5): este IIFE no reparaba nada — solo
    // escribía dos líneas de log («Iniciando...» / «completada») en cada arranque. El chequeo
    // real y barato (PRAGMA quick_check al abrir) vive en database.js.
    // (function repairNullIds() {
    //     try {
    //         logger.info("🔍 Iniciando auto-reparación de base de datos (v12.37.20)...");
    //         // Sistema de reparación genérico - solo para tablas principales
    //         logger.info("✨ Auto-reparación completada.");
    //     } catch (e) {
    //         console.error("❌ Error en auto-reparación:", e.message);
    //     }
    // })();

    // Tabla de logs de webhooks (BL-25)
    db.exec(`CREATE TABLE IF NOT EXISTS webhook_logs (
        id TEXT PRIMARY KEY,
        webhook_id TEXT NOT NULL,
        event_type TEXT,
        request_url TEXT,
        request_headers TEXT,
        request_body TEXT,
        response_status INTEGER,
        response_body TEXT,
        duration_ms INTEGER,
        success INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (webhook_id) REFERENCES webhooks(id) ON DELETE CASCADE
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_webhook_logs_webhook ON webhook_logs(webhook_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_webhook_logs_created ON webhook_logs(created_at)"); } catch (_) {}
    
    // 17b. Deploy logs para auto-deploy con webhooks (C6-14)
    db.exec(`CREATE TABLE IF NOT EXISTS deploy_logs (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        repository TEXT,
        ref TEXT,
        commit_sha TEXT,
        committer TEXT,
        status TEXT NOT NULL DEFAULT 'received',
        portainer_status TEXT,
        error TEXT,
        created_at TEXT
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_deploy_logs_created ON deploy_logs(created_at)"); } catch (_) {}
    
    // Tabla de historial de cambios para undo/redo (C6-06)
    db.exec(`CREATE TABLE IF NOT EXISTS change_log (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        field_name TEXT,
        old_value TEXT,
        new_value TEXT,
        user_id TEXT,
        undone INTEGER DEFAULT 0,
        created_at TEXT,
        FOREIGN KEY (event_id) REFERENCES events(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_change_log_event ON change_log(event_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_change_log_entity ON change_log(entity_type, entity_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_change_log_created ON change_log(created_at)"); } catch (_) {}
    
    // Tabla de plantillas de notificaciones (C8-01)
    db.exec(`CREATE TABLE IF NOT EXISTS notification_templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        icon TEXT DEFAULT '/icon-192.png',
        url TEXT,
        segment TEXT DEFAULT 'all',
        created_by TEXT,
        created_at TEXT,
        updated_at TEXT
    )`);
    
    // Tabla de notificaciones programadas (C8-01)
    db.exec(`CREATE TABLE IF NOT EXISTS scheduled_notifications (
        id TEXT PRIMARY KEY,
        template_id TEXT,
        event_id TEXT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        icon TEXT DEFAULT '/icon-192.png',
        url TEXT,
        segment TEXT DEFAULT 'all',
        status TEXT DEFAULT 'scheduled',
        scheduled_at TEXT,
        sent_at TEXT,
        sent_count INTEGER DEFAULT 0,
        error TEXT,
        created_by TEXT,
        created_at TEXT,
        FOREIGN KEY (template_id) REFERENCES notification_templates(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_sched_notif_status ON scheduled_notifications(status)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_sched_notif_scheduled ON scheduled_notifications(scheduled_at)"); } catch (_) {}
    
    // Ecommerce connections (C8-04)
    db.exec(`CREATE TABLE IF NOT EXISTS ecommerce_connections (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        name TEXT NOT NULL,
        store_url TEXT NOT NULL,
        api_key TEXT,
        api_secret TEXT,
        webhook_secret TEXT,
        is_active INTEGER DEFAULT 1,
        last_sync_at TEXT,
        created_at TEXT
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS ecommerce_products (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        price TEXT DEFAULT '0',
        currency TEXT DEFAULT 'USD',
        mapped_event_id TEXT,
        mapped_category_id TEXT,
        is_active INTEGER DEFAULT 1,
        created_at TEXT,
        updated_at TEXT,
        FOREIGN KEY (connection_id) REFERENCES ecommerce_connections(id)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS ecommerce_sync_logs (
        id TEXT PRIMARY KEY,
        connection_id TEXT NOT NULL,
        event TEXT,
        status TEXT,
        payload TEXT,
        created_at TEXT,
        FOREIGN KEY (connection_id) REFERENCES ecommerce_connections(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_eco_products_conn ON ecommerce_products(connection_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_eco_logs_conn ON ecommerce_sync_logs(connection_id)"); } catch (_) {}
    
    // CRM connections (C8-06)
    db.exec(`CREATE TABLE IF NOT EXISTS crm_connections (
        id TEXT PRIMARY KEY, platform TEXT NOT NULL, name TEXT NOT NULL,
        api_key TEXT, api_secret TEXT, region TEXT DEFAULT 'us',
        is_active INTEGER DEFAULT 1, last_sync_at TEXT, created_at TEXT
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS crm_contacts (
        id TEXT PRIMARY KEY, connection_id TEXT NOT NULL, external_id TEXT,
        name TEXT, email TEXT, phone TEXT, company TEXT, raw_data TEXT, created_at TEXT,
        FOREIGN KEY (connection_id) REFERENCES crm_connections(id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_crm_contacts_email ON crm_contacts(email)"); } catch (_) {}
    
    // Plugin system (C8-09) + Marketplace (C8-10)
    db.exec(`CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY, name TEXT UNIQUE, version TEXT DEFAULT '1.0.0',
        author TEXT, description TEXT, source_url TEXT, permissions TEXT DEFAULT 'read',
        icon TEXT DEFAULT '🧩', hooks TEXT, script TEXT, settings_schema TEXT,
        enabled INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, is_system INTEGER DEFAULT 0, installed_at TEXT
    )`);
    // v12.44.844 (auditoría Sistema #4): migración — BD previas con el esquema pobre
    // v12.44.859: idempotente — el CREATE de arriba ya incluye estas columnas y cada ALTER
    // tragaba «duplicate column name» en cada arranque
    ['enabled INTEGER DEFAULT 0', 'settings_schema TEXT', 'hooks TEXT', 'script TEXT', "icon TEXT DEFAULT '🧩'", 'is_system INTEGER DEFAULT 0'].forEach(col => {
        const sep = col.indexOf(' ');
        addColumnIfMissing(db, "plugins", col.slice(0, sep), col.slice(sep + 1));
    });
    db.exec(`CREATE TABLE IF NOT EXISTS marketplace_listings (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT DEFAULT '1.0.0',
        author TEXT, description TEXT, source_url TEXT, category TEXT DEFAULT 'tools',
        price TEXT DEFAULT 'free', installs INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, created_at TEXT
    )`);
    
    // Pricing tiers (C8-11)
    db.exec(`CREATE TABLE IF NOT EXISTS pricing_tiers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0,
        currency TEXT DEFAULT 'USD', features TEXT DEFAULT '[]',
        max_events INTEGER DEFAULT 0, max_guests_per_event INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, created_at TEXT
    )`);
    
    // Smart tagging (C9-04)
    db.exec(`CREATE TABLE IF NOT EXISTS guest_tags (
        id TEXT PRIMARY KEY, event_id TEXT, name TEXT NOT NULL,
        color TEXT DEFAULT '#0ba5ec', filter_criteria TEXT, created_at TEXT
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS guest_tag_assignments (
        id TEXT PRIMARY KEY, guest_id TEXT NOT NULL, tag_id TEXT NOT NULL,
        UNIQUE(guest_id, tag_id)
    )`);
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tag_assign_guest ON guest_tag_assignments(guest_id)"); } catch (_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_tag_assign_tag ON guest_tag_assignments(tag_id)"); } catch (_) {}
    
    // Business rules (C9-07)
    db.exec(`CREATE TABLE IF NOT EXISTS business_rules (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, event_id TEXT,
        trigger_event TEXT NOT NULL, condition_expr TEXT,
        action_type TEXT NOT NULL, action_config TEXT,
        is_active INTEGER DEFAULT 1, created_at TEXT
    )`);
    
    // Workflows (C9-06)
    db.exec(`CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
        steps TEXT NOT NULL, trigger_event TEXT DEFAULT 'manual',
        is_active INTEGER DEFAULT 1, created_at TEXT
    )`);
    
    // Migracion: encriptar passwords SMTP/IMAP existentes si ENCRYPTION_KEY esta configurada
    try {
        if (process.env.ENCRYPTION_KEY) {
            const { isEncrypted, encryptPassword } = require('../security/encryption');
            const accounts = db.prepare('SELECT id, smtp_password, imap_password FROM email_accounts').all();
            for (const acc of accounts) {
                if (acc.smtp_password && !isEncrypted(acc.smtp_password)) {
                    db.prepare('UPDATE email_accounts SET smtp_password = ? WHERE id = ?').run(encryptPassword(acc.smtp_password), acc.id);
                }
                if (acc.imap_password && !isEncrypted(acc.imap_password)) {
                    db.prepare('UPDATE email_accounts SET imap_password = ? WHERE id = ?').run(encryptPassword(acc.imap_password), acc.id);
                }
            }
            logger.info('✓ Passwords SMTP/IMAP encriptadas en reposo');
        }
    } catch (_) {}
    
    // Importar Database Manager para bases de datos por evento
    require('./database-manager'); // // v12.44.849 (auditoría 2026-11-25, I5): importación sin uso (las 7 funciones importadas aquí no se usaban en este archivo)
    
    // ═══ Tablas del Ciclo 11 (master DB) ═══
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS polls (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, session_id TEXT,
            title TEXT NOT NULL, description TEXT, type TEXT DEFAULT 'single',
            status TEXT DEFAULT 'draft', points INTEGER DEFAULT 10,
            time_limit_seconds INTEGER DEFAULT 0, correct_answer TEXT,
            created_at TEXT, updated_at TEXT
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS poll_options (
            id TEXT PRIMARY KEY, poll_id TEXT NOT NULL, label TEXT NOT NULL,
            order_index INTEGER DEFAULT 0, is_correct INTEGER DEFAULT 0,
            FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS poll_votes (
            id TEXT PRIMARY KEY, poll_id TEXT NOT NULL, guest_id TEXT,
            option_id TEXT, answer_text TEXT, voted_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS leaderboard (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, guest_id TEXT NOT NULL,
            points INTEGER DEFAULT 0, updated_at TEXT DEFAULT (datetime('now')),
            UNIQUE(event_id, guest_id)
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS point_history (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, guest_id TEXT NOT NULL,
            points INTEGER NOT NULL, reason TEXT, reference_id TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS badges (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL,
            description TEXT, icon TEXT DEFAULT '🏆', criteria TEXT,
            points_reward INTEGER DEFAULT 0
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS guest_badges (
            id TEXT PRIMARY KEY, badge_id TEXT NOT NULL, guest_id TEXT NOT NULL,
            earned_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (badge_id) REFERENCES badges(id) ON DELETE CASCADE,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS networking_connections (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, from_guest_id TEXT NOT NULL,
            to_guest_id TEXT NOT NULL, connected_at TEXT DEFAULT (datetime('now')),
            notes TEXT, FOREIGN KEY (from_guest_id) REFERENCES guests(id),
            FOREIGN KEY (to_guest_id) REFERENCES guests(id),
            UNIQUE(event_id, from_guest_id, to_guest_id)
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS event_photos (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, guest_id TEXT,
            filename TEXT, caption TEXT, approved INTEGER DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS certificate_templates (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL,
            config TEXT, created_at TEXT, updated_at TEXT
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS guest_certificates (
            id TEXT PRIMARY KEY, template_id TEXT NOT NULL, event_id TEXT NOT NULL,
            guest_id TEXT NOT NULL, generated_at TEXT DEFAULT (datetime('now')),
            download_count INTEGER DEFAULT 0,
            FOREIGN KEY (guest_id) REFERENCES guests(id)
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_instances (
            id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, event_id TEXT,
            enabled INTEGER DEFAULT 0, settings TEXT,
            installed_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
        )
    `); } catch(_) {}
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS plugin_logs (
            id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, event_id TEXT,
            hook TEXT, status TEXT, message TEXT,
            logged_at TEXT DEFAULT (datetime('now')),
            FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
        )
    `); } catch(_) {}
    // Índices Ciclo 11
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_polls_event ON polls(event_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_poll_options_poll ON poll_options(poll_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_poll_votes_poll ON poll_votes(poll_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_leaderboard_event ON leaderboard(event_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_point_history_guest ON point_history(guest_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_guest_badges_guest ON guest_badges(guest_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_networking_event ON networking_connections(event_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_event_photos_event ON event_photos(event_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_cert_templates_event ON certificate_templates(event_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_instances_plugin ON plugin_instances(plugin_id)"); } catch(_) {}
    try { db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_logs_plugin ON plugin_logs(plugin_id)"); } catch(_) {}

    // ═══ ÍNDICES ADICIONALES (Performance V12.3) — MOVIDO AL FINAL de initSchema (v12.44.859):
    // así corren cuando TODAS las tablas ya existen (6 índices caían por tablas creadas
    // más abajo). Lista intacta; la copia de database.js se conserva (deuda consciente).
const additionalIndices = [
        // Guests - queries frecuentes
        "CREATE INDEX IF NOT EXISTS idx_guests_event_name ON guests(event_id, name COLLATE NOCASE)",
        "CREATE INDEX IF NOT EXISTS idx_guests_event_email ON guests(event_id, email COLLATE NOCASE)",
        "CREATE INDEX IF NOT EXISTS idx_guests_checkin ON guests(event_id, checked_in)",
        "CREATE INDEX IF NOT EXISTS idx_guests_event_newreg ON guests(event_id, is_new_registration)",
        "CREATE INDEX IF NOT EXISTS idx_guests_event_unsub ON guests(event_id, unsubscribed)",
        
        // Events - búsqueda por grupo y fecha
        "CREATE INDEX IF NOT EXISTS idx_events_group ON events(group_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_events_group_created ON events(group_id, created_at DESC)",
        
        // Users - búsqueda por grupo y nombre
        "CREATE INDEX IF NOT EXISTS idx_users_group ON users(group_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_users_group_name ON users(group_id, display_name COLLATE NOCASE, username COLLATE NOCASE)",
        
        // Pre-registrations - por evento, estado y fecha
        "CREATE INDEX IF NOT EXISTS idx_prereg_event_status ON pre_registrations(event_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_prereg_event_status_registered ON pre_registrations(event_id, status, registered_at DESC)",
        
        // Guest suggestions - por evento y fecha
        "CREATE INDEX IF NOT EXISTS idx_guest_suggestions_event_submitted ON guest_suggestions(event_id, submitted_at DESC)",
        
        // Event agenda - por evento y horario
        "CREATE INDEX IF NOT EXISTS idx_event_agenda_event_start ON event_agenda(event_id, start_time)",
        
        // Surveys - por evento
        "CREATE INDEX IF NOT EXISTS idx_surveys_event ON surveys(event_id)",
        
        // Survey responses - por evento
        "CREATE INDEX IF NOT EXISTS idx_survey_responses_event ON survey_responses(event_id)",
        
        // Password resets - por código y usuario
        "CREATE INDEX IF NOT EXISTS idx_password_resets_code ON password_resets(code, expires_at)",
        "CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id, expires_at)",
        
        // Audit logs - por usuario y fecha
        "CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC)",
        
        // Webhooks - por evento y estado
        "CREATE INDEX IF NOT EXISTS idx_webhooks_event_status ON webhooks(event_id, status)",
        "CREATE INDEX IF NOT EXISTS idx_webhooks_status ON webhooks(status)",
        
        // Webhook logs - por webhook
        "CREATE INDEX IF NOT EXISTS idx_webhook_logs_webhook ON webhook_logs(webhook_id)",
        
        // Email queue - por estado y campaña
        "CREATE INDEX IF NOT EXISTS idx_email_queue_status_campaign ON email_queue(status, campaign_id)",
        
        // Email campaigns - por estado y programación
        "CREATE INDEX IF NOT EXISTS idx_email_campaigns_status_scheduled ON email_campaigns(status, scheduled_at)",
        
        // Scheduled notifications - por estado y programación
        "CREATE INDEX IF NOT EXISTS idx_scheduled_notifications_status ON scheduled_notifications(status, scheduled_at)",
        
        // Guest tags - por evento
        "CREATE INDEX IF NOT EXISTS idx_guest_tags_event ON guest_tags(event_id)",
        
        // Guest tag assignments - por guest
        "CREATE INDEX IF NOT EXISTS idx_guest_tag_assignments_guest ON guest_tag_assignments(guest_id)",
        
        // AI prompt logs - por inyección
        "CREATE INDEX IF NOT EXISTS idx_ai_prompt_logs_injection ON ai_prompt_logs(injection_detected)",
        
        // AI alerts - por acknowledged
        "CREATE INDEX IF NOT EXISTS idx_ai_alerts_acknowledged ON ai_alerts(acknowledged_at)",
        
        // Data access log - por fecha
        "CREATE INDEX IF NOT EXISTS idx_data_access_log_created ON data_access_log(created_at)",
        
        // Business rules - por trigger
        "CREATE INDEX IF NOT EXISTS idx_business_rules_trigger ON business_rules(trigger_event)",
        
        // CRM contacts - por email y conexión
        "CREATE INDEX IF NOT EXISTS idx_crm_contacts_email_conn ON crm_contacts(email, connection_id)",
    ];
    
    for (const sql of additionalIndices) {
        try { db.exec(sql); } catch (_) {}
    }
}



/**
 * Siembra un admin inicial SOLO si el operador definió ADMIN_EMAIL y
 * ADMIN_PASSWORD explícitamente en el entorno (automatización headless de
 * Docker/CI). Si falta cualquiera de las dos, no se crea ningún usuario y el
 * primer arranque lo resuelve el wizard web (GET/POST /api/setup).
 *
 * v12.44.802: se eliminaron los fallbacks 'admin@check.com' / 'admin123'
 * (credenciales expuestas en el repo público — hallazgo P1-2 auditoría 2026-08).
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {boolean} true si se creó el admin
 */
function seedAdminIfConfigured(db) {
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!adminEmail || !adminPassword) return false;

    // Nunca sembrar una contraseña expuesta: la política la rechaza siempre
    const { isExposedPassword } = require('../security/password-policy');
    if (isExposedPassword(adminPassword)) {
        logger.warn('[SEED] ADMIN_PASSWORD definida en el entorno es una contraseña expuesta — se ignora el seed. Usa el wizard de primer arranque.');
        return false;
    }

    try {
        const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get();
        if (userCount.count > 0) return false;

        const adminId = uuidv4();
        const adminHash = bcrypt.hashSync(adminPassword, 10);
        db.prepare("INSERT OR IGNORE INTO users (id, username, password, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .run(adminId, adminEmail.toLowerCase(), adminHash, 'ADMIN', 'APPROVED', new Date().toISOString());
        logger.info(`✓ Admin inicial creado desde variables de entorno (${adminEmail.toLowerCase()})`);
        return true;
    } catch (e) {
        logger.error('[SEED] Error sembrando admin inicial:', e.message);
        return false;
    }
}


// v12.44.851 (auditoría 2026-11-25, D6): las BDs maestras existentes traen claves foráneas de poll_votes/leaderboard/point_history
// hacia guests(id); los invitados de eventos con BD propia no están en la maestra y votar o sumar
// puntos fallaba con "FOREIGN KEY constraint failed". Reconstrucción con conservación de filas.
function rebuildGuestFkTables(db) {
    const clean = {
        poll_votes: "CREATE TABLE poll_votes (id TEXT PRIMARY KEY, poll_id TEXT NOT NULL, guest_id TEXT, option_id TEXT, answer_text TEXT, voted_at TEXT DEFAULT (datetime('now')), FOREIGN KEY (poll_id) REFERENCES polls(id) ON DELETE CASCADE",
        leaderboard: "CREATE TABLE leaderboard (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, guest_id TEXT NOT NULL, points INTEGER DEFAULT 0, updated_at TEXT DEFAULT (datetime('now')), UNIQUE(event_id, guest_id)",
        point_history: "CREATE TABLE point_history (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, guest_id TEXT NOT NULL, points INTEGER NOT NULL, reason TEXT, reference_id TEXT, created_at TEXT DEFAULT (datetime('now'))"
    };
    let rebuilt = 0;
    for (const t of Object.keys(clean)) {
        const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?").get(t);
        if (!row || !/REFERENCES\s+guests/i.test(row.sql)) continue;
        db.pragma('foreign_keys = OFF');
        try {
            db.exec('ALTER TABLE ' + t + ' RENAME TO ' + t + '_fk_old');
            db.exec(clean[t] + ')');
            const oldCols = db.prepare('PRAGMA table_info(' + t + '_fk_old)').all().map(function(c) { return c.name; });
            const newCols = db.prepare('PRAGMA table_info(' + t + ')').all().map(function(c) { return c.name; });
            const common = oldCols.filter(function(name) { return newCols.includes(name); });
            db.exec('INSERT INTO ' + t + ' (' + common.join(', ') + ') SELECT ' + common.join(', ') + ' FROM ' + t + '_fk_old');
            const oldCount = db.prepare('SELECT COUNT(*) AS c FROM ' + t + '_fk_old').get().c;
            const newCount = db.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c;
            if (newCount !== oldCount) throw new Error('conteo no cuadra: ' + oldCount + ' -> ' + newCount);
            db.exec('DROP TABLE ' + t + '_fk_old');
            rebuilt++;
        } catch (e) {
            console.error('✗ [' + t + '] reconstrucción fallida: ' + e.message + ' — se conserva la tabla original');
            try { db.exec('DROP TABLE IF EXISTS ' + t); db.exec('ALTER TABLE ' + t + '_fk_old RENAME TO ' + t); } catch (_) {}
        } finally {
            db.pragma('foreign_keys = ON');
        }
    }
    if (rebuilt > 0) console.log('✓ ' + rebuilt + ' tabla(s) de gamificación reconstruidas sin la clave foránea a guests');
    return rebuilt;
}

// v12.44.852 (P1): en una instalación nueva los ALTER de guests corren ANTES del CREATE TABLE y
// fallan en silencio (sin tabla no hay columna): quedan sin otp_code/bio/… y las rutas que las
// usan responden 'no such column'. Esta pasada idempotente se ejecuta tras el esquema completo.
function ensureGuestExtendedColumns(db) {
    for (const colDef of ['otp_code TEXT', 'bio TEXT', 'interests TEXT', 'social_linkedin TEXT', 'photo_url TEXT']) {
        const colName = colDef.split(' ')[0];
        const has = db.prepare('PRAGMA table_info(guests)').all().some(function(c) { return c.name === colName; });
        if (!has) { try { db.exec('ALTER TABLE guests ADD COLUMN ' + colDef); } catch (_) {} }
    }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_guests_otp ON guests(otp_code)'); } catch (_) {}
}

// v12.44.856 (auditoría 2026-12-28, A3): la tabla pre_registraciones vivía completa solo en la
// maestra; en la BD de cada evento (si existe) la creaba database-manager SIN las columnas de
// revisión ni categoría. Al tocar pre-inscripciones sobre la base que corresponda al evento se
// llama a esta función idempotente: CREATE TABLE IF NOT EXISTS con las columnas del contrato
// (para bases que no la tengan) + ALTERs tolerantes (para las que la tienen incompleta).
// Nota: status nace en minúsculas ('pending') para las bases nuevas; las filas legadas de la
// maestra con 'PENDING' se comparan siempre con LOWER(status).
function ensureEventPreRegistrations(conn) {
    if (!conn || typeof conn.exec !== 'function') return;
    conn.exec(`CREATE TABLE IF NOT EXISTS pre_registrations (
        id TEXT PRIMARY KEY,
        event_id TEXT,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        organization TEXT,
        position TEXT,
        gender TEXT DEFAULT 'O',
        dietary_notes TEXT,
        category_id TEXT,
        status TEXT DEFAULT 'pending',
        created_at TEXT,
        reviewed_at TEXT,
        reviewed_by TEXT,
        registered_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
    for (const colDef of ['category_id TEXT', 'created_at TEXT', 'reviewed_at TEXT', 'reviewed_by TEXT']) {
        try { conn.exec('ALTER TABLE pre_registrations ADD COLUMN ' + colDef); } catch (_) {}
    }
    try { conn.exec('CREATE INDEX IF NOT EXISTS idx_prereg_event_email ON pre_registrations(event_id, email)'); } catch (_) {}
    try { conn.exec('CREATE INDEX IF NOT EXISTS idx_prereg_event_status ON pre_registrations(event_id, status)'); } catch (_) {}
}

module.exports = { initSchema, seedAdminIfConfigured, rebuildGuestFkTables, ensureGuestExtendedColumns, ensureEventPreRegistrations, addColumnIfMissing };
