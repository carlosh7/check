/**
 * Hardening del esquema — Fase 4 de la auditoría 2026-12-28 (v12.44.859).
 *
 * Fija los arreglos medidos sobre una base general y una base de evento creadas desde cero:
 *  - `consent_logs` nace en el esquema (schema.js) con el DDL exacto que tenía el router de
 *    compliance (antes solo existía si algo cargaba ese router, dentro de un try vacío).
 *  - Cargar el módulo de base de datos NO lanza NINGUNA sentencia SQL que falle (antes fallaban
 *    en silencio ~46 ALTER por «duplicate column name», 5 ALTER de guests y 7 índices por
 *    correr antes de su tabla, y el seed de políticas IA consultaba `ai_policies` antes de
 *    crearla). Se comprueba instrumentando Database.prototype.exec/prepare en la primera carga
 *    y en la segunda (misma carpeta de datos: reabrir una base existente tampoco falla).
 *  - El arranque no imprime «[SEED] Error» ni el log vacío de la «auto-reparación v12.37.20».
 *  - Crear una base de evento y reabrirla tampoco tiene fallos silenciosos (antes: ALTER
 *    duplicados de sessions/session_guests en cada apertura, ALTER de raffle_participants
 *    duplicado y 3 índices sobre tablas que no existen en bases de evento, y el índice único
 *    de asientos intentado antes de crear session_guests).
 *  - Huella: tablas, columnas e índices son los mismos de antes (v12.44.859) salvo lo
 *    intencional: `consent_logs` (+2 índices), `_migrations` con id INTEGER (definición única,
 *    la de src/utils/migrate.js) e `idx_session_guests_seat` en bases de evento nuevas.
 *
 * La huella compacta se generó el 2026-12-30 con un volcado de sqlite_master sobre el código
 * v12.44.859 ANTES del hardening (nombres de tabla + nº de columnas + índices + seeds).
 */
require('dotenv').config();

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
jest.setTimeout(120000);

const HUELLA_ANTES = {"general":{"tablas":["_migrations","ai_alerts","ai_inventory","ai_policies","ai_prompt_logs","api_keys","audit_logs","automation_rules","badges","budgets","business_rules","certificate_templates","change_log","client_events","client_users","clients","coupons","crm_connections","crm_contacts","data_access_log","data_classification","deploy_logs","ecommerce_connections","ecommerce_product_map","ecommerce_products","ecommerce_sync_logs","email_accounts","email_campaigns","email_change_tokens","email_logs","email_queue","email_templates","event_agenda","event_photos","events","fortuna_plays","fortuna_prizes","fortunas","group_google_accounts","group_users","groups","guest_achievements","guest_badges","guest_categories","guest_certificates","guest_status_log","guest_suggestions","guest_tag_assignments","guest_tags","guests","leaderboard","logs","marketplace_listings","networking_connections","notification_templates","password_resets","performance_logs","plugin_instances","plugin_logs","plugins","point_history","poll_options","poll_votes","polls","pre_registrations","pricing_tiers","proposals","push_subscriptions","quiz_players","quiz_questions","quiz_reactions","quiz_responses","quiz_sessions","quizzes","raffle_participants","raffle_results","raffle_spins","raffles","raspa_plays","raspa_prizes","raspas","registration_field_values","registration_fields","scheduled_notifications","seat_layouts","session_guests","session_speakers","sessions","settings","slot_plays","slot_prizes","slots","speakers","sponsor_leads","sponsors","survey_questions","survey_responses","survey_templates","surveys","tenants","token_blacklist","transactions","trivia_plays","trivia_questions","trivias","user_events","user_google_accounts","users","venues","webhook_logs","webhooks","workflows"],"cols":{"_migrations":3,"ai_alerts":12,"ai_inventory":11,"ai_policies":7,"ai_prompt_logs":15,"api_keys":10,"audit_logs":7,"automation_rules":8,"badges":7,"budgets":7,"business_rules":9,"certificate_templates":6,"change_log":11,"client_events":4,"client_users":4,"clients":12,"coupons":10,"crm_connections":9,"crm_contacts":9,"data_access_log":10,"data_classification":10,"deploy_logs":10,"ecommerce_connections":10,"ecommerce_product_map":5,"ecommerce_products":11,"ecommerce_sync_logs":6,"email_accounts":23,"email_campaigns":17,"email_change_tokens":7,"email_logs":10,"email_queue":14,"email_templates":10,"event_agenda":11,"event_photos":7,"events":59,"fortuna_plays":13,"fortuna_prizes":9,"fortunas":9,"group_google_accounts":9,"group_users":5,"groups":8,"guest_achievements":5,"guest_badges":4,"guest_categories":8,"guest_certificates":6,"guest_status_log":8,"guest_suggestions":5,"guest_tag_assignments":3,"guest_tags":6,"guests":34,"leaderboard":5,"logs":5,"marketplace_listings":11,"networking_connections":6,"notification_templates":10,"password_resets":8,"performance_logs":5,"plugin_instances":6,"plugin_logs":7,"plugins":15,"point_history":7,"poll_options":5,"poll_votes":6,"polls":12,"pre_registrations":15,"pricing_tiers":10,"proposals":9,"push_subscriptions":7,"quiz_players":9,"quiz_questions":10,"quiz_reactions":6,"quiz_responses":9,"quiz_sessions":11,"quizzes":9,"raffle_participants":9,"raffle_results":8,"raffle_spins":6,"raffles":12,"raspa_plays":13,"raspa_prizes":9,"raspas":9,"registration_field_values":6,"registration_fields":10,"scheduled_notifications":15,"seat_layouts":5,"session_guests":8,"session_speakers":3,"sessions":13,"settings":2,"slot_plays":14,"slot_prizes":10,"slots":9,"speakers":11,"sponsor_leads":6,"sponsors":8,"survey_questions":13,"survey_responses":10,"survey_templates":8,"surveys":5,"tenants":9,"token_blacklist":5,"transactions":14,"trivia_plays":16,"trivia_questions":7,"trivias":9,"user_events":4,"user_google_accounts":6,"users":13,"venues":8,"webhook_logs":11,"webhooks":10,"workflows":7},"indices":["idx_access_log_created","idx_access_log_table","idx_access_log_user","idx_ai_alerts_acknowledged","idx_ai_alerts_created","idx_ai_alerts_severity","idx_ai_prompt_logs_injection","idx_api_keys_key","idx_audit_action","idx_audit_created","idx_audit_logs_user_created","idx_audit_user","idx_automation_rules_event","idx_budgets_event","idx_business_rules_trigger","idx_cert_templates_event","idx_change_log_created","idx_change_log_entity","idx_change_log_event","idx_coupons_event","idx_crm_contacts_email","idx_crm_contacts_email_conn","idx_data_access_log_created","idx_data_class_table","idx_deploy_logs_created","idx_eco_logs_conn","idx_eco_products_conn","idx_email_accounts_default","idx_email_accounts_event","idx_email_campaigns_event","idx_email_campaigns_status","idx_email_campaigns_status_scheduled","idx_email_logs_campaign","idx_email_logs_status","idx_email_queue_campaign","idx_email_queue_status","idx_email_queue_status_campaign","idx_email_templates_category","idx_email_templates_event","idx_epmap_conn","idx_event_agenda_event_start","idx_event_photos_event","idx_events_group","idx_events_group_created","idx_fortuna_plays_email","idx_fortuna_plays_fortuna","idx_fortuna_prizes_fortuna","idx_fortunas_event","idx_gga_group","idx_guest_achievements","idx_guest_badges_guest","idx_guest_categories_event","idx_guest_suggestions_event_submitted","idx_guest_tag_assignments_guest","idx_guest_tags_event","idx_guests_checkin","idx_guests_event_email","idx_guests_event_name","idx_guests_event_newreg","idx_guests_event_unsub","idx_guests_otp","idx_guests_qr_token","idx_guests_status","idx_leaderboard_event","idx_networking_event","idx_password_resets_code","idx_password_resets_user","idx_perf_logs_created","idx_plugin_instances_plugin","idx_plugin_logs_plugin","idx_point_history_guest","idx_poll_options_poll","idx_poll_votes_poll","idx_polls_event","idx_prereg_event_email","idx_prereg_event_status","idx_prereg_event_status_registered","idx_prompt_logs_created","idx_prompt_logs_risk","idx_prompt_logs_user","idx_proposals_event","idx_quiz_players_session","idx_quiz_questions_quiz","idx_quiz_reactions_session","idx_quiz_responses_session","idx_quiz_sessions_pin","idx_quiz_sessions_quiz","idx_quizzes_event","idx_raffle_participants_raffle","idx_raffle_results_raffle","idx_raffle_spins_raffle","idx_raffles_event","idx_raspa_plays_email","idx_raspa_plays_raspa","idx_raspa_prizes_raspa","idx_raspas_event","idx_rfv_field","idx_rfv_guest","idx_sched_notif_scheduled","idx_sched_notif_status","idx_scheduled_notifications_status","idx_seat_layouts_event","idx_session_guests_guest","idx_session_guests_session","idx_sessions_event","idx_sleads_sponsor","idx_slot_plays_email","idx_slot_plays_slot","idx_slot_prizes_slot","idx_slots_event","idx_speakers_event","idx_status_log_event","idx_status_log_guest","idx_survey_questions_template","idx_survey_responses_event","idx_survey_responses_template","idx_survey_templates_event","idx_surveys_event","idx_tag_assign_guest","idx_tag_assign_tag","idx_tenants_domain","idx_tenants_slug","idx_token_blacklist_expires","idx_token_blacklist_jti","idx_transactions_event","idx_transactions_status","idx_trivia_plays_email","idx_trivia_plays_trivia","idx_trivia_questions_trivia","idx_trivias_event","idx_uga_user","idx_users_group","idx_users_group_name","idx_webhook_logs_created","idx_webhook_logs_webhook","idx_webhooks_event_status","idx_webhooks_status"],"seeds":{"settings":10,"ai_policies":3,"data_classification":24,"users":0}},"evento":{"tablas":["badges","certificate_templates","event_agenda","event_photos","fortuna_plays","fortuna_prizes","fortunas","guest_badges","guest_categories","guest_certificates","guest_status_log","guest_suggestions","guests","leaderboard","networking_connections","plugin_instances","plugin_logs","plugins","point_history","poll_options","poll_votes","polls","pre_registrations","quiz_players","quiz_questions","quiz_reactions","quiz_responses","quiz_sessions","quizzes","raffle_participants","raffle_results","raffles","raspa_plays","raspa_prizes","raspas","registration_field_values","registration_fields","seat_layouts","session_guests","session_speakers","sessions","slot_plays","slot_prizes","slots","sponsor_leads","sponsors","survey_questions","survey_responses","survey_templates","surveys","transactions","trivia_plays","trivia_questions","trivias"],"cols":{"badges":7,"certificate_templates":6,"event_agenda":11,"event_photos":7,"fortuna_plays":13,"fortuna_prizes":9,"fortunas":8,"guest_badges":4,"guest_categories":8,"guest_certificates":6,"guest_status_log":8,"guest_suggestions":5,"guests":34,"leaderboard":5,"networking_connections":6,"plugin_instances":6,"plugin_logs":7,"plugins":12,"point_history":7,"poll_options":5,"poll_votes":6,"polls":12,"pre_registrations":11,"quiz_players":9,"quiz_questions":10,"quiz_reactions":6,"quiz_responses":9,"quiz_sessions":11,"quizzes":8,"raffle_participants":9,"raffle_results":7,"raffles":12,"raspa_plays":13,"raspa_prizes":9,"raspas":8,"registration_field_values":6,"registration_fields":10,"seat_layouts":5,"session_guests":8,"session_speakers":3,"sessions":13,"slot_plays":14,"slot_prizes":10,"slots":8,"sponsor_leads":6,"sponsors":8,"survey_questions":13,"survey_responses":10,"survey_templates":8,"surveys":5,"transactions":14,"trivia_plays":16,"trivia_questions":7,"trivias":8},"indices":["idx_cert_templates_event","idx_event_agenda_event","idx_event_photos_event","idx_fortuna_plays_email","idx_fortuna_plays_fortuna","idx_fortuna_prizes_fortuna","idx_fortunas_event","idx_guest_badges_guest","idx_guest_badges_guest_badge","idx_guest_categories_event","idx_guest_certificates_guest","idx_guest_status_log_guest","idx_guests_category","idx_guests_checked_in","idx_guests_created","idx_guests_email","idx_guests_event","idx_guests_event_id","idx_guests_name","idx_guests_organization","idx_guests_qr_token","idx_leaderboard_event","idx_leaderboard_event_guest","idx_networking_event","idx_networking_from","idx_networking_from_to","idx_networking_to","idx_plugin_instances_event","idx_plugin_instances_plugin","idx_plugin_logs_plugin","idx_point_history_event_guest","idx_point_history_guest","idx_poll_options_poll","idx_poll_votes_guest","idx_poll_votes_poll","idx_polls_event","idx_pre_registrations_event","idx_pre_registrations_event_status","idx_quiz_players_session","idx_quiz_questions_quiz","idx_quiz_reactions_session","idx_quiz_responses_session","idx_quiz_sessions_pin","idx_quiz_sessions_quiz","idx_quizzes_event","idx_raffle_participants_raffle","idx_raffle_results_raffle","idx_raffles_event","idx_raspa_plays_raspa","idx_raspa_prizes_raspa","idx_raspas_event","idx_seat_layouts_event","idx_session_guests_guest","idx_session_guests_session","idx_sessions_event","idx_slot_plays_slot","idx_slot_prizes_slot","idx_slots_event","idx_status_log_guest","idx_survey_questions_template","idx_survey_responses_event","idx_survey_responses_template","idx_survey_templates_event","idx_surveys_event","idx_transactions_event","idx_transactions_status","idx_trivia_plays_trivia","idx_trivia_questions_trivia","idx_trivias_event"],"seeds":null}};

// Columnas exactas de consent_logs (contrato del router de compliance, v12.44.820)
const COLS_CONSENT_LOGS = ['id', 'guest_id', 'event_id', 'consent_type', 'consent_given', 'consent_text', 'ip_address', 'user_agent', 'created_at'];

const resultado = {};
let dataDir = null;

// Envuelve Database.prototype.exec/prepare para registrar cada sentencia que falle (la
// instrumentación dura solo durante la carga; luego se restaura el método original).
function instrumentar(colector) {
    const Database = require('better-sqlite3');
    const originales = {};
    for (const metodo of ['exec', 'prepare']) {
        originales[metodo] = Database.prototype[metodo];
        Database.prototype[metodo] = function (sql, ...resto) {
            try { return originales[metodo].call(this, sql, ...resto); }
            catch (e) {
                colector.push({
                    metodo,
                    sql: String(sql).replace(/\s+/g, ' ').trim().slice(0, 160),
                    error: e.message
                });
                throw e;
            }
        };
    }
    return function restaurar() {
        Database.prototype.exec = originales.exec;
        Database.prototype.prepare = originales.prepare;
    };
}

// Captura lo que el módulo escribe en consola durante la carga (seeds, «auto-reparación», ...)
function capturarConsola() {
    const lineas = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    console.log = (...a) => lineas.push(a.map(String).join(' '));
    console.error = (...a) => lineas.push(a.map(String).join(' '));
    console.warn = (...a) => lineas.push(a.map(String).join(' '));
    return function restaurar() {
        console.log = orig.log;
        console.error = orig.error;
        console.warn = orig.warn;
        return lineas;
    };
}

// Carga limpia de ./database con DATA_PATH dado y fallos de SQL acumulados en colector
// v12.44.859 (integración): el valor anterior de DATA_PATH se guarda para restaurarlo al terminar; en la
// pasada completa (--runInBand) la variable es del proceso y las pruebas siguientes usarían esta carpeta.
const prevDataPath = process.env.DATA_PATH;
function cargarBase(dirDatos, colector) {
    jest.resetModules();
    process.env.DATA_PATH = dirDatos;
    const restaurarDb = instrumentar(colector);
    const restaurarConsola = capturarConsola();
    let mod;
    try {
        mod = require('../database');
    } finally {
        restaurarDb();
    }
    return { mod, consola: restaurarConsola() };
}

// Huella compacta de una conexión: tabla -> nº columnas, y lista de índices
function huellaDe(conn) {
    const tablas = {};
    for (const t of conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
        tablas[t.name] = conn.prepare('PRAGMA table_info("' + String(t.name).replace(/"/g, '""') + '")').all().length;
    }
    const indices = conn.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all().map(r => r.name);
    return { tablas, indices };
}

beforeAll(function () {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fase4-esquema-'));

    // 1ª carga: crea la base general desde cero
    resultado.fallos1 = [];
    resultado.carga1 = cargarBase(dataDir, resultado.fallos1);

    // 2ª carga: REABRE la misma base (misma carpeta de datos)
    resultado.fallos2 = [];
    resultado.carga2 = cargarBase(dataDir, resultado.fallos2);

    // Base de evento: creación y segunda apertura, con instrumentación activa
    const manager = require('../src/utils/database-manager');
    resultado.fallosEventoCreacion = [];
    const restaurarCreacion = instrumentar(resultado.fallosEventoCreacion);
    try { manager.createEventDatabase('evt-f4-esquema'); } finally { restaurarCreacion(); }
    manager.closeAllConnections();
    resultado.fallosEventoReapertura = [];
    const restaurarApertura = instrumentar(resultado.fallosEventoReapertura);
    let connEvento;
    try { connEvento = manager.getEventConnection('evt-f4-esquema'); } finally { restaurarApertura(); }

    resultado.huellaGeneral = huellaDe(resultado.carga2.mod.db);
    resultado.huellaEvento = huellaDe(connEvento);
});

afterAll(function () {
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (_) {}
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
    if (prevDataPath === undefined) delete process.env.DATA_PATH; else process.env.DATA_PATH = prevDataPath;
});

test('consent_logs existe en una base general nueva, con las columnas e índices de hoy', function () {
    const db = resultado.carga1.mod.db;
    const cols = db.prepare('PRAGMA table_info(consent_logs)').all().map(c => c.name);
    expect(cols).toEqual(COLS_CONSENT_LOGS);
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='consent_logs' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all().map(r => r.name);
    expect(idx).toEqual(['idx_consent_event', 'idx_consent_guest']);
});

test('primera carga de la base general: 0 sentencias SQL fallan', function () {
    expect(resultado.fallos1).toEqual([]);
});

test('segunda carga (misma carpeta de datos): 0 sentencias SQL fallan', function () {
    expect(resultado.fallos2).toEqual([]);
});

test('el arranque de una base nueva no imprime [SEED] Error ni la «auto-reparación»', function () {
    const texto = resultado.carga1.consola.join('\n');
    expect(texto).not.toContain('[SEED] Error');
    expect(texto).not.toContain('auto-reparación');
});

test('el seed de políticas de IA queda sembrado (3 políticas) sin errores', function () {
    const db = resultado.carga1.mod.db;
    expect(db.prepare('SELECT COUNT(*) AS c FROM ai_policies').get().c).toBe(HUELLA_ANTES.general.seeds.ai_policies);
});

// v12.44.859 (integración): el seed se mudó de database.js a schema.js, donde el listado va anidado
// dentro de initSchema y cada línea arrastraba 4 espacios de sangría del código. El texto que se
// guarda debe ser EXACTAMENTE el que sembraba siempre database.js (huellas md5 de su contenido),
// sin sangría de código.
test('el texto sembrado de las políticas de IA es el de siempre, sin la sangría del código', function () {
    const crypto = require('crypto');
    const esperadas = {
        'Gobernanza de Datos y Privacidad en Sistemas de IA': 'c3973c40a0696232dcd3cc910c4d035b',
        'Seguridad en Operaciones y Respuesta a Incidentes con IA': '9dce5b9f2606d776a02f31d4fd18eb0f',
        'Uso Aceptable de Herramientas de Inteligencia Artificial': '2ab097a9f2ea9a646e4c572155d0e320'
    };
    const filas = resultado.carga1.mod.db.prepare('SELECT name, content FROM ai_policies ORDER BY name').all();
    expect(filas.length).toBe(3);
    filas.forEach(function (f) {
        expect(Object.keys(esperadas)).toContain(f.name);
        const md5 = crypto.createHash('md5').update(f.content).digest('hex');
        // mensaje con el nombre de la política: si falla, se sabe cuál cambió
        expect({ nombre: f.name, md5: md5 }).toEqual({ nombre: f.name, md5: esperadas[f.name] });
    });
});

test('base de evento: la creación no deja fallos silenciosos', function () {
    expect(resultado.fallosEventoCreacion).toEqual([]);
});

test('base de evento: la segunda apertura tampoco deja fallos silenciosos', function () {
    expect(resultado.fallosEventoReapertura).toEqual([]);
});

test('huella general: mismas tablas de antes salvo consent_logs (intencional)', function () {
    const esperadas = HUELLA_ANTES.general.tablas.concat(['consent_logs']).sort();
    expect(Object.keys(resultado.huellaGeneral.tablas).sort()).toEqual(esperadas);
});

test('huella general: mismo nº de columnas por tabla (salvo consent_logs=9)', function () {
    const actual = resultado.huellaGeneral.tablas;
    for (const [tabla, esperado] of Object.entries(HUELLA_ANTES.general.cols)) {
        expect({ tabla, columnas: actual[tabla] }).toEqual({ tabla, columnas: esperado });
    }
    expect(actual.consent_logs).toBe(COLS_CONSENT_LOGS.length);
});

test('huella general: mismos índices de antes más los 2 de consent_logs', function () {
    const esperados = HUELLA_ANTES.general.indices.concat(['idx_consent_guest', 'idx_consent_event']).sort();
    expect(resultado.huellaGeneral.indices.sort()).toEqual(esperados);
});

test('huella general: seeds intactos (settings, data_classification)', function () {
    const db = resultado.carga2.mod.db;
    expect(db.prepare('SELECT COUNT(*) AS c FROM settings').get().c).toBe(HUELLA_ANTES.general.seeds.settings);
    expect(db.prepare('SELECT COUNT(*) AS c FROM data_classification').get().c).toBe(HUELLA_ANTES.general.seeds.data_classification);
});

test('_migrations tiene definición única con id INTEGER (la forma de src/utils/migrate.js)', function () {
    const col = resultado.carga2.mod.db.prepare('PRAGMA table_info(_migrations)').all().find(c => c.name === 'id');
    expect(col.type).toBe('INTEGER');
    expect(col.pk).toBe(1);
});

test('huella de base de evento: mismas tablas y columnas de antes', function () {
    expect(Object.keys(resultado.huellaEvento.tablas).sort()).toEqual(HUELLA_ANTES.evento.tablas);
    for (const [tabla, esperado] of Object.entries(HUELLA_ANTES.evento.cols)) {
        expect({ tabla, columnas: resultado.huellaEvento.tablas[tabla] }).toEqual({ tabla, columnas: esperado });
    }
});

test('huella de base de evento: índices de antes más idx_session_guests_seat (intencional)', function () {
    const esperados = HUELLA_ANTES.evento.indices.concat(['idx_session_guests_seat']).sort();
    expect(resultado.huellaEvento.indices.sort()).toEqual(esperados);
});
