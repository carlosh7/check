/**
 * Tests de endurecimiento de exportaciones CSV/XLSX — auditoría 2026-12-28, M8 (v12.44.859)
 *
 * El problema: una celda cuyo texto empieza por "=", "+", "-" o "@" (o por tabulador/salto de
 * línea tras espacios) se ejecuta como FÓRMULA al abrir el archivo en Excel/LibreOffice. Un
 * visitante de la página pública que apunta su nombre como `=HYPERLINK("http://malo";"pulsa
 * aquí")` conseguía que el organizador recibiera un enlace malicioso al exportar la lista.
 *
 * Lo que fija este paquete:
 *   U1  — csvCell/csvField/csvRow de src/utils/csv-safe.js: neutralizan (apóstrofo delante) y
 *         entrecomillan; los números reales finitos (importe -5) van sin apóstrofo.
 *   I1  — de verdad, con el servidor: los SIETE exportadores de juegos/encuesta (raffles, slots,
 *         trivias, raspas, fortunas, quizzes, surveys) montados con supertest sobre una base
 *         temporal; cada uno devuelve un CSV con un registro cuyo texto es
 *         `=HYPERLINK("http://malo")` y NINGUNA celda de datos puede empezar por = + - @ sin
 *         apóstrofo delante (fuera de la cabecera).
 *   S1  — barrido estático: todo src/routes/*.routes.js que responda text/csv usa csv-safe;
 *         stats.routes.js queda como EXCEPCIÓN DOCUMENTADA (solo métricas del sistema, sin
 *         texto de usuario) y guests/import exportan XLSX con celdas neutralizadas vía csvCell.
 *
 * La base de datos es temporal (DATA_PATH de test); el test crea sus propios usuarios y eventos.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-hardening-csv-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-hardening-csv-0123456789';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { closeAllConnections } = require('../src/utils/database-manager');
const { generateToken } = require('../src/security/jwt');

const { csvCell, csvField, csvRow } = require('../src/utils/csv-safe');
const rafflesRoutes = require('../src/routes/raffles.routes');
const slotsRoutes = require('../src/routes/slots.routes');
const triviasRoutes = require('../src/routes/trivias.routes');
const raspasRoutes = require('../src/routes/raspas.routes');
const fortunasRoutes = require('../src/routes/fortunas.routes');
const quizzesRoutes = require('../src/routes/quizzes.routes');
const surveysRoutes = require('../src/routes/surveys.routes');

const app = express();
app.use(express.json());
app.use('/api/raffles', rafflesRoutes);
app.use('/api/slots', slotsRoutes);
app.use('/api/trivias', triviasRoutes);
app.use('/api/raspas', raspasRoutes);
app.use('/api/fortunas', fortunasRoutes);
app.use('/api/quizzes', quizzesRoutes);
app.use('/api/events', surveysRoutes);

// El texto malicioso que un visitante escribiría como nombre en la página pública
const MAL = '=HYPERLINK("http://malo")';
// Marcador de neutralización: en el cuerpo SIN comillas, la celda debe verse apóstrofo + =HYPERLINK(
// (el apóstrofo delante es justo lo que impide que Excel ejecute la fórmula).
const MAL_NEUTRALIZADO = "'=HYPERLINK(";

const tag = Date.now();
const qaAdmin = { id: uuidv4(), username: `qa-csv-admin-${tag}@test.local` };
let adminToken = null;

const eventId = uuidv4();
const raffleId = uuidv4();
const slotId = uuidv4();
const triviaId = uuidv4();
const raspaId = uuidv4();
const fortunaId = uuidv4();
const quizId = uuidv4();
const quizQuestionId = uuidv4();
const quizSessionId = uuidv4();
const quizPlayerId = uuidv4();
const quizResponseId = uuidv4();
const tplId = uuidv4();
const tplQuestionId = uuidv4();
const tplResponseId = uuidv4();
const guestId = uuidv4(); // invitado real: survey_responses.guest_id tiene llave foránea

// ── Detector de celdas peligrosas: fuera de la cabecera, ninguna celda de datos puede empezar
// por = + - @ (o tabulador) sin apóstrofo delante. Se quitan las comillas antes de buscar,
// igual que pide el hallazgo M8: (^|[\n,;])(\s*[=+\-@\t\r\n]).
function celdasPeligrosas(body) {
    const malas = [];
    const lineas = String(body).replace(/^\uFEFF/, '').split(/\r?\n/).slice(1); // fuera cabecera
    const re = /(^|[\n,;])(\s*[=+\-@\t\r\n])/;
    lineas.forEach(function(linea, idx) {
        const sinComillas = linea.replace(/"/g, '');
        if (re.test(sinComillas)) malas.push('linea ' + (idx + 2) + ': ' + linea);
    });
    return malas;
}

// El texto malicioso debe haber llegado al archivo YA neutralizado. Como csvField duplica las
// comillas interiores (`""`), se quitan las comillas del cuerpo antes de buscar el apóstrofo.
function cuerpoSinComillas(res) {
    return String(res.text || '').replace(/"/g, '');
}

beforeAll(function() {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA CSV', 'APPROVED', ?)")
        .run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaCsv-' + tag + '!x', 10), now);
    adminToken = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });

    // Evento SIN base propia: todos los datos viven en la maestra
    db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, '2026-12-31', 'Sala QA', 'ACTIVE', ?, 0)")
        .run(eventId, qaAdmin.id, 'QA CSV ' + tag, now);
    db.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, 'Ana QA', 'qr-csv-' + ?, ?)")
        .run(guestId, eventId, tag, now);

    // Ruleta: participante + registro (lead) con nombre malicioso
    db.prepare("INSERT INTO raffles (id, event_id, type, name, status, created_at) VALUES (?, ?, 'wheel', 'QA Ruleta', 'published', ?)").run(raffleId, eventId, now);
    db.prepare("INSERT INTO raffle_participants (id, raffle_id, name, email, phone, source, created_at) VALUES (?, ?, ?, ?, ?, 'manual', ?)")
        .run(uuidv4(), raffleId, MAL, `qa-raffle-${tag}@test.local`, '3001112222', now);
    db.prepare("INSERT INTO raffle_spins (id, raffle_id, winner_name, lead_json, created_at) VALUES (?, ?, 'Ana', ?, ?)")
        .run(uuidv4(), raffleId, JSON.stringify({ name: MAL, email: `qa-lead-${tag}@test.local`, phone: '3003334444' }), now);

    // Tragamonedas: jugada con todos los campos de texto peligrosos
    db.prepare("INSERT INTO slots (id, event_id, name, status, created_at) VALUES (?, ?, 'QA Slots', 'published', ?)").run(slotId, eventId, now);
    db.prepare("INSERT INTO slot_plays (id, slot_id, email, name, apellido, phone, symbols_json, prize_label, prize_type, prize_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(uuidv4(), slotId, `qa-slot-${tag}@test.local`, MAL, ' +SUM(A1)', '3005556666', JSON.stringify(['@cmd', '🍒']), '+SUM(A1)', 'descuento', '-2+3', now);

    // Trivia
    db.prepare("INSERT INTO trivias (id, event_id, name, status, created_at) VALUES (?, ?, 'QA Trivia', 'published', ?)").run(triviaId, eventId, now);
    db.prepare("INSERT INTO trivia_plays (id, trivia_id, email, name, apellido, phone, score, total, passed, prize_label, prize_type, prize_value, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 2, 1, ?, 'punto', '5', ?)")
        .run(uuidv4(), triviaId, `qa-trivia-${tag}@test.local`, MAL, 'Ana', '3007778888', '@cmd', now);

    // Raspa y Gana
    db.prepare("INSERT INTO raspas (id, event_id, name, status, created_at) VALUES (?, ?, 'QA Raspa', 'published', ?)").run(raspaId, eventId, now);
    db.prepare("INSERT INTO raspa_plays (id, raspa_id, email, name, apellido, phone, prize_label, prize_type, prize_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'punto', '5', ?)")
        .run(uuidv4(), raspaId, `qa-raspa-${tag}@test.local`, MAL, 'Ana', '3009990000', '@premio', now);

    // Fortuna
    db.prepare("INSERT INTO fortunas (id, event_id, name, status, created_at) VALUES (?, ?, 'QA Fortuna', 'published', ?)").run(fortunaId, eventId, now);
    db.prepare("INSERT INTO fortuna_plays (id, fortuna_id, email, name, apellido, phone, prize_label, prize_type, prize_value, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'punto', '5', ?)")
        .run(uuidv4(), fortunaId, `qa-fortuna-${tag}@test.local`, MAL, 'Ana', '3001110000', '@premio', now);

    // Quiz en vivo: pregunta con respuesta peligrosa, jugador con apodo peligroso
    db.prepare("INSERT INTO quizzes (id, event_id, name, status, created_at) VALUES (?, ?, 'QA Quiz', 'published', ?)").run(quizId, eventId, now);
    db.prepare("INSERT INTO quiz_questions (id, quiz_id, title, answers_json, order_index, created_at) VALUES (?, ?, 'Pregunta 1', ?, 0, ?)")
        .run(quizQuestionId, quizId, JSON.stringify([{ text: MAL }, { text: 'Ana' }]), now);
    db.prepare("INSERT INTO quiz_sessions (id, quiz_id, event_id, pin, status, created_at) VALUES (?, ?, ?, '123456', 'lobby', ?)")
        .run(quizSessionId, quizId, eventId, now);
    db.prepare("INSERT INTO quiz_players (id, session_id, nickname, points, correct_count, joined_at) VALUES (?, ?, ?, 10, 1, ?)")
        .run(quizPlayerId, quizSessionId, MAL, now);
    db.prepare("INSERT INTO quiz_responses (id, session_id, player_id, question_id, answer_index, is_correct, points, ms_taken, created_at) VALUES (?, ?, ?, ?, 0, 1, 10, 1200, ?)")
        .run(quizResponseId, quizSessionId, quizPlayerId, quizQuestionId, now);

    // Encuesta: respuesta de invitado con texto peligroso
    db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, total_responses, created_at, updated_at) VALUES (?, ?, 'QA Encuesta', '', 'published', 1, ?, ?)")
        .run(tplId, eventId, now, now);
    db.prepare("INSERT INTO survey_questions (id, template_id, type, title, required, order_index, created_at) VALUES (?, ?, 'text', '¿Cómo nos conociste?', 1, 0, ?)")
        .run(tplQuestionId, tplId, now);
    const respuestas = {};
    respuestas[tplQuestionId] = MAL;
    db.prepare("INSERT INTO survey_responses (id, template_id, event_id, guest_id, answers_json, submitted_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(tplResponseId, tplId, eventId, guestId, JSON.stringify(respuestas), now);
});

afterAll(async function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM raffle_participants WHERE raffle_id = ?", raffleId);
    clean("DELETE FROM raffle_spins WHERE raffle_id = ?", raffleId);
    clean("DELETE FROM raffles WHERE id = ?", raffleId);
    clean("DELETE FROM slot_plays WHERE slot_id = ?", slotId);
    clean("DELETE FROM slots WHERE id = ?", slotId);
    clean("DELETE FROM trivia_plays WHERE trivia_id = ?", triviaId);
    clean("DELETE FROM trivias WHERE id = ?", triviaId);
    clean("DELETE FROM raspa_plays WHERE raspa_id = ?", raspaId);
    clean("DELETE FROM raspas WHERE id = ?", raspaId);
    clean("DELETE FROM fortuna_plays WHERE fortuna_id = ?", fortunaId);
    clean("DELETE FROM fortunas WHERE id = ?", fortunaId);
    clean("DELETE FROM quiz_responses WHERE session_id = ?", quizSessionId);
    clean("DELETE FROM quiz_players WHERE session_id = ?", quizSessionId);
    clean("DELETE FROM quiz_sessions WHERE quiz_id = ?", quizId);
    clean("DELETE FROM quiz_questions WHERE quiz_id = ?", quizId);
    clean("DELETE FROM quizzes WHERE id = ?", quizId);
    clean("DELETE FROM survey_responses WHERE template_id = ?", tplId);
    clean("DELETE FROM guests WHERE id = ?", guestId);
    clean("DELETE FROM survey_questions WHERE template_id = ?", tplId);
    clean("DELETE FROM survey_templates WHERE id = ?", tplId);
    clean("DELETE FROM events WHERE id = ?", eventId);
    clean("DELETE FROM users WHERE id = ?", qaAdmin.id);
    closeAllConnections();
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
    // El logger agenda al require un setTimeout de limpieza de logs a los 2000 ms; esperar a que
    // dispare para que Jest no quede colgado un segundo de más (mismo truco que hardening-surveys).
    await new Promise(function(resolve) { setTimeout(resolve, 2200); });
}, 10000);

// ═══════════════════════════════════════════════════════════════════
// U1 — Función compartida del servidor
// ═══════════════════════════════════════════════════════════════════
describe('U1 — csvCell/csvField/csvRow de src/utils/csv-safe.js', () => {
    test('csvCell neutraliza fórmulas con apóstrofo delante', () => {
        expect(csvCell('=HYPERLINK("http://malo")')).toBe("'=HYPERLINK(\"http://malo\")");
        expect(csvCell(' +SUM(A1)')).toBe("' +SUM(A1)");
        expect(csvCell('-2+3')).toBe("'-2+3");
        expect(csvCell('@cmd')).toBe("'@cmd");
        expect(csvCell('\t=1')).toBe("'\t=1");
        expect(csvCell('  \n=2')).toBe("'  \n=2");
    });

    test('csvCell deja intacto el texto normal y NO entrecomilla (eso lo hace csvField)', () => {
        expect(csvCell('Ana')).toBe('Ana');
        expect(csvCell('O"Brien')).toBe('O"Brien');
        expect(csvCell('a,b')).toBe('a,b');
    });

    test('csvCell convierte null/undefined a cadena vacía', () => {
        expect(csvCell(null)).toBe('');
        expect(csvCell(undefined)).toBe('');
    });

    test('csvCell trata los números reales como números (sin apóstrofo)', () => {
        expect(csvCell(42)).toBe('42');
        expect(csvCell(-5)).toBe('-5'); // un importe negativo real no es una fórmula
    });

    test('csvCell sí neutraliza "-5" cuando llega como TEXTO', () => {
        expect(csvCell('-5')).toBe("'-5");
    });

    test('csvField neutraliza Y entrecomilla cuando toca', () => {
        expect(csvField('a,b')).toBe('"a,b"');           // contiene el separador
        expect(csvField('a;b', ';')).toBe('"a;b"');      // separador personalizado ;
        expect(csvField('O"Brien')).toBe('"O""Brien"');  // comilla interior escapada
        expect(csvField('Ana')).toBe('Ana');             // limpio: sin comillas
        expect(csvField('=HYPERLINK("http://malo")')).toBe('"\'=HYPERLINK(""http://malo"")"');
        expect(csvField(-5)).toBe('-5');                 // número real: crudo
    });

    test('csvRow arma una línea completa', () => {
        expect(csvRow(['Ana', '=X', 42])).toBe("Ana,'=X,42");
        expect(csvRow(['a;b', 'c'], ';')).toBe('"a;b";c');
    });
});

// ═══════════════════════════════════════════════════════════════════
// I1 — De verdad, con el servidor: los 7 exportadores de juegos/encuesta
// ═══════════════════════════════════════════════════════════════════
describe('I1 — exportadores de juegos/encuesta no dejan fórmulas vivas en el CSV', () => {
    const auth = () => ({ Authorization: 'Bearer ' + adminToken });

    test('raffles: participantes y leads públicos', async () => {
        const res = await request(app).get(`/api/raffles/${raffleId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO); // el nombre llegó y quedó neutralizado
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('slots: jugadores públicos', async () => {
        const res = await request(app).get(`/api/slots/${slotId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(res.text).toContain("'@cmd");           // combinación de símbolos neutralizada
        expect(res.text).toContain("'+SUM(A1)");       // premio neutralizado
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('trivias: jugadores públicos', async () => {
        const res = await request(app).get(`/api/trivias/${triviaId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('raspas: jugadores públicos', async () => {
        const res = await request(app).get(`/api/raspas/${raspaId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('fortunas: jugadores públicos', async () => {
        const res = await request(app).get(`/api/fortunas/${fortunaId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('quizzes: apodos y respuestas públicas', async () => {
        const res = await request(app).get(`/api/quizzes/${quizId}/export-csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });

    test('surveys: respuestas de invitados y títulos de pregunta', async () => {
        const res = await request(app).get(`/api/events/templates/${tplId}/export/csv`).set(auth());
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(cuerpoSinComillas(res)).toContain(MAL_NEUTRALIZADO);
        expect(celdasPeligrosas(res.text)).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════
// S1 — Barrido estático de src/routes/*.js
// ═══════════════════════════════════════════════════════════════════
describe('S1 — barrido estático: todo exportador de rutas pasa por csv-safe', () => {
    const ROUTES_DIR = path.join(__dirname, '..', 'src', 'routes');
    // EXCEPCIÓN DOCUMENTADA (M8): stats.routes.js responde text/csv pero SOLO vuelca métricas del
    // sistema (conteos y fechas generadas por el propio código, cero texto de usuario), así que no
    // hay superficie de inyección de fórmulas. Queda fuera del requisito a propósito y este test
    // lo deja constado; si algún día exporta texto de usuario, debe migrar a csv-safe.
    const EXCEPCIONES = ['stats.routes.js'];

    test('ningún archivo de rutas responde text/csv sin usar csv-safe (salvo la excepción stats)', () => {
        const archivos = fs.readdirSync(ROUTES_DIR).filter(f => f.endsWith('.routes.js'));
        const exportadoresCsv = [];
        archivos.forEach(function(f) {
            const contenido = fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8');
            if (/setHeader\('Content-Type',\s*'text\/csv/.test(contenido)) exportadoresCsv.push({ f, contenido });
        });
        // El barrido encontró los exportadores conocidos (12 bloques en 10 archivos + stats)
        expect(exportadoresCsv.map(e => e.f).sort()).toEqual([
            'budget.routes.js', 'compliance.routes.js', 'email.routes.js',
            'fortunas.routes.js', 'quizzes.routes.js', 'raffles.routes.js',
            'raspas.routes.js', 'slots.routes.js', 'stats.routes.js',
            'surveys.routes.js', 'trivias.routes.js'
        ].sort());
        exportadoresCsv.forEach(function({ f, contenido }) {
            if (EXCEPCIONES.indexOf(f) > -1) return; // stats: excepción documentada arriba
            expect(contenido).toContain('csv-safe');
            expect(contenido).toMatch(/csvCell|csvField|csvRow/);
        });
        // Y la excepción sigue siendo solo stats (que no se cuelgue nadie después)
        expect(EXCEPCIONES).toEqual(['stats.routes.js']);
    });

    test('los exportadores XLSX (guests, import) neutralizan cada celda con csvCell', () => {
        ['guests.routes.js', 'import.routes.js'].forEach(function(f) {
            const contenido = fs.readFileSync(path.join(ROUTES_DIR, f), 'utf8');
            expect(contenido).toContain('csvCell');
        });
    });
});
