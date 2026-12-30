// validate-api-fase4.js — validación EN VIVO por la API de lo cerrado en la Fase 4 de la auditoría 2026-12-28
// (esquema, bitácora, rutas, imágenes, topes, exportaciones, kiosco, estadísticas, marca):
//   1  rutas del servidor: el registro por alias abre (antes 404), la pantalla de acceso conserva sus
//      cabeceras, la política de contenido ya no ofrece servidores de fuentes, y la página jubilada da 404
//   2  base propia obligatoria: un evento se crea con base propia aunque se pida lo contrario (M16)
//   3  kiosco (A28): entiende los tres códigos (credencial, billete digital, portal) y rechaza sin su clave
//   4  álbum: una foto de 4000×3000 con metadatos se guarda a 1920 px de lado, sin ubicación, y SE SIRVE
//      por su dirección /uploads/photos/<archivo>
//   5  exportaciones: el Excel de invitados y el CSV de estadísticas neutralizan celdas-fórmula (M8)
//   6  estadísticas (BI): las cifras cuentan los invitados que viven en la base del evento, y el CSV
//      de métricas no lleva nombres de asistentes
//   7  textos legales: lo que se guarda por la API es lo que se lee (misma clave)
//   8  marca del evento: se guarda y se sirve saneada (color válido, logo solo del propio servidor,
//      hoja de estilos propia sin @import ni recursos ajenos)
//   9  webhook de despliegue: desactivado en el servidor → 503 con mensaje claro (antes 401)
//   10 tope del estado del registro: 60 consultas seguidas nunca dan 429
//   11 tope del acceso por dirección: 10 por minuto (antes 5) — AL FINAL, porque gasta el minuto
//   12 limpieza: evento, foto y textos legales como estaban; sin filas del evento en la base general
// Uso: BASE=https://chek.smarteventos.co EXPECT=12.44.859 ADMIN_TOKEN=… node scripts/qa/validate-api-fase4.js
// Crea un evento "QA auditoria F4 (borrar)", un segundo evento para la clave ajena, asistentes y una foto;
// todo se borra al final. No imprime tokens ni contraseñas.
// Topes que respeta: el acceso 10 por minuto y 50 por 15 minutos por dirección (aquí 12 intentos fallidos
// al final). Con los demás guiones, deja un minuto entre uno y otro.
/* global FormData, Blob -- globales de Node 22 (subida de la foto de prueba) */
/* eslint-disable no-await-in-loop -- los pasos van en orden y a propósito */
const BASE = process.env.BASE || 'https://chek.smarteventos.co';
const EXPECT = (process.env.EXPECT || require('../../package.json').version).replace(/^v/, '');
const A = process.env.ADMIN_TOKEN;
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const QA_DIR = __dirname;
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const esLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE);
const creados = { evento: null, evento2: null, foto: null, legales: null };
let IDEVENTO = '';    // el identificador del evento de prueba, para contar sus filas tras borrarlo
const ts = Date.now();

if (!A) { console.error('Falta ADMIN_TOKEN (token de sesión de un administrador de prueba).'); process.exit(2); }

async function req(method, pathname, { token, body, headers = {}, raw = false, form = null } = {}) {
    const h = { ...headers };
    let payload;
    if (form) { payload = form; } else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    if (token) h['Authorization'] = 'Bearer ' + token;
    const res = await fetch(BASE + pathname, { method, headers: h, body: payload, signal: AbortSignal.timeout(60000) });
    if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, data, headers: res.headers, text };
}

function ultimaJson(texto) {
    // eslint-disable-next-line no-control-regex -- quita los colores de la bitácora del contenedor
    const lineas = String(texto).split('\n').map(l => l.replace(/\x1b\[[0-9;]*m/, '').trim()).filter(Boolean).reverse();
    for (const l of lineas) { try { return JSON.parse(l); } catch (e) {} }
    throw new Error('sin JSON en la salida: ' + String(texto).slice(-160));
}
// Filas que quedan con el event_id en TODAS las tablas de la maestra (en producción, dentro del contenedor).
function huérfanos(eventId) {
    const { execFileSync } = require('child_process');
    const guion = fs.readFileSync(path.join(QA_DIR, 'qa-guest.js'));
    // QA_CONTAINER=<nombre>: ensayo en el Docker local. La carpeta de datos es del usuario del contenedor
    // (10001), así que el conteo no puede hacerse desde el equipo: se pregunta dentro, como en producción.
    const contenedor = process.env.QA_CONTAINER || '';
    if (contenedor) {
        return ultimaJson(execFileSync('docker', ['exec', '-i', '-e', 'MODE=list-orphans', '-e', 'EVENT=' + eventId, contenedor, 'node', '-'], { input: guion, encoding: 'utf8' }));
    }
    if (esLocal) {
        const env = Object.assign({}, process.env, { DATA_PATH: process.env.QA_DATA_DIR || '/tmp/check-local-qa', NODE_ENV: 'production', MODE: 'list-orphans', EVENT: eventId });
        return ultimaJson(execFileSync('node', ['-'], { cwd: path.join(QA_DIR, '..', '..'), env, input: guion, encoding: 'utf8' }));
    }
    return ultimaJson(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e MODE=list-orphans -e EVENT=' + eventId + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}

async function limpiar() {
    const log = [];
    try {
        if (creados.foto && creados.evento) {
            const d = await req('DELETE', '/api/album/' + creados.evento + '/' + creados.foto, { token: A });
            log.push('foto ' + d.status);
        }
        if (creados.evento2) { const d = await req('DELETE', '/api/events/' + creados.evento2, { token: A }); log.push('evento2 ' + d.status); }
        if (creados.evento) { const d = await req('DELETE', '/api/events/' + creados.evento, { token: A }); log.push('evento ' + d.status); }
        if (creados.legales) {
            // los textos legales vuelven exactamente a como estaban
            for (const tipo of ['policy', 'terms']) {
                const previo = creados.legales[tipo === 'policy' ? 'legal_policy' : 'legal_terms'];
                if (previo !== undefined) await req('PUT', '/api/settings/legal', { token: A, body: { type: tipo, content: previo } });
            }
            log.push('legales restaurados');
        }
    } catch (err) { log.push('error: ' + err.message); }
    return log.join(' · ');
}

(async () => {
    try {
        // ── 0. versión servida
        const v = await req('GET', '/api/app-version');
        check(String(v.data.version).replace(/^v/, '') === EXPECT, '0. versión servida', v.data.version + ' (esperada ' + EXPECT + ')');

        // ── 1. rutas del servidor (B2, B3, B4 y política de contenido)
        const reg = await req('GET', '/mi-evento/registro', { headers: { Accept: 'text/html' } });
        check(reg.status === 200 && /<title>Registro/i.test(String(reg.text)), '1. el registro por alias /<algo>/registro abre (antes daba 404)', 'HTTP ' + reg.status);
        const raiz = await req('GET', '/', { headers: { Accept: 'text/html' } });
        const cc = raiz.headers.get('cache-control') || '';
        check(raiz.status === 200 && cc === 'no-store, no-cache, must-revalidate, proxy-revalidate', '2. la pantalla de acceso conserva sus cabeceras anti-caché', cc);
        const csp = raiz.headers.get('content-security-policy') || '';
        const directivas = Object.fromEntries(csp.split(';').map(s => s.trim().split(/\s+/)).filter(a => a[0]).map(a => [a[0], a.slice(1)]));
        const estilo = (directivas['style-src'] || []).join(' ');
        const fuentes = (directivas['font-src'] || []).join(' ');
        check(estilo === "'self'" && fuentes === "'self'", '3. la política de contenido solo permite hojas y fuentes del propio servidor (antes: fuentes de Google)', 'style-src ' + estilo + ' · font-src ' + fuentes);
        const jubilada = await req('GET', '/toolbar_v16.html', { headers: { Accept: 'text/html' } });
        check(jubilada.status === 404 && /Recurso no encontrado/.test(String(jubilada.text)), '4. la página jubilada toolbar_v16.html responde 404 limpio', 'HTTP ' + jubilada.status);

        // ── 10 (aquí, antes de gastar topes). el estado del registro no cuenta para ningún tope corto
        let c429 = 0; let ultimoEstado = 0;
        for (let i = 0; i < 60; i++) { const s = await req('GET', '/api/signup/status'); if (s.status === 429) c429++; ultimoEstado = s.status; }
        check(c429 === 0 && ultimoEstado === 200, '5. 60 consultas seguidas al estado del registro: ninguna da 429 (antes compartía el tope de 50 por 15 min)', c429 + ' bloqueos de 60');

        // ── 2. material de prueba y base propia obligatoria (M16)
        const e = await req('POST', '/api/events', { token: A, body: { name: 'QA auditoria F4 (borrar) ' + ts, date: '2027-06-01T19:00:00.000Z', location: 'QA', description: 'evento de prueba Fase 4', has_own_db: 0 } });
        if (!e.data.eventId) { ko('6. crear evento de prueba', JSON.stringify(e.data).slice(0, 160)); throw new Error('stop'); }
        const E = e.data.eventId; creados.evento = E; IDEVENTO = E;
        const KT = e.data.kioskToken || '';
        const ev = await req('GET', '/api/events/' + E, { token: A });
        const tienePropia = ev.data.has_own_db === 1 || ev.data.has_own_db === '1' || ev.data.event && ev.data.event.has_own_db === 1;
        check(!!tienePropia && !!KT, '6. un evento creado pidiendo «sin base propia» nace con base propia y con clave de kiosco (M16: la casilla no tenía efecto)', 'has_own_db=' + JSON.stringify(ev.data.has_own_db) + ' · clave ' + (KT ? 'sí' : 'NO'));

        // asistentes de prueba (el alta devuelve su qr_token: es el código de la credencial impresa)
        const nuevo = async (nombre) => {
            const r = await req('POST', '/api/events/' + E + '/attendance', { token: A, body: { name: nombre, organization: 'QA' } });
            return { id: r.data.id, qr: r.data.qrToken, status: r.status };
        };
        const gA = await nuevo('QA F4 Credencial');
        const gB = await nuevo('QA F4 Billete');
        const gC = await nuevo('QA F4 Portal');
        const gM = await nuevo('=HYPERLINK("http://mal")');
        check([gA, gB, gC, gM].every(g => g.status < 300 && g.id && g.qr), '7. cuatro asistentes de prueba dados de alta (uno con nombre-fórmula)', [gA, gB, gC, gM].map(g => g.status).join(','));
        const KH = KT ? { 'x-kiosk-token': KT } : {};

        // ── 3. kiosco: los tres códigos (A28)
        const c1 = await req('POST', '/api/kiosk/checkin', { headers: KH, body: { guest_token: gA.qr } });
        check(c1.status === 200 && c1.data.success === true, '8. el kiosco registra la entrada con el código de la CREDENCIAL impresa (el de siempre)', 'HTTP ' + c1.status + ' ' + String(c1.data.guest && c1.data.guest.name));
        const c2 = await req('POST', '/api/kiosk/checkin', { headers: KH, body: { guest_token: JSON.stringify({ g: gB.id, e: E }) } });
        check(c2.status === 200 && c2.data.success === true, '9. el kiosco registra la entrada con el código del BILLETE digital (antes: «Invitado no encontrado»)', 'HTTP ' + c2.status + ' ' + String(c2.data.guest && c2.data.guest.name));
        const c3 = await req('POST', '/api/kiosk/checkin', { headers: KH, body: { guest_token: '/api/guests/by-id/' + gC.id } });
        check(c3.status === 200 && c3.data.success === true, '10. el kiosco registra la entrada con el código antiguo del PORTAL (por identificador)', 'HTTP ' + c3.status + ' ' + String(c3.data.guest && c3.data.guest.name));
        const sinClave = await req('POST', '/api/kiosk/checkin', { body: { guest_token: JSON.stringify({ g: gM.id, e: E }) } });
        check(sinClave.status === 403, '11. sin la clave del kiosco, un código por identificador se rechaza (403)', 'HTTP ' + sinClave.status);
        const e2 = await req('POST', '/api/events', { token: A, body: { name: 'QA auditoria F4b (borrar) ' + ts, date: '2027-06-02T19:00:00.000Z', location: 'QA' } });
        if (e2.data.eventId) {
            creados.evento2 = e2.data.eventId;
            const ajena = await req('POST', '/api/kiosk/checkin', { headers: { 'x-kiosk-token': e2.data.kioskToken }, body: { guest_token: JSON.stringify({ g: gM.id, e: E }) } });
            check(ajena.status === 403, '12. con la clave del kiosco de OTRO evento también se rechaza (403)', 'HTTP ' + ajena.status);
        } else ko('12. segundo evento de prueba', JSON.stringify(e2.data).slice(0, 120));
        const repetido = await req('POST', '/api/kiosk/checkin', { headers: KH, body: { guest_token: gA.qr } });
        check(repetido.status === 200 && repetido.data.alreadyCheckedIn === true, '13. volver a pasar la misma credencial no duplica: ya estaba dentro', 'HTTP ' + repetido.status + ' alreadyCheckedIn=' + repetido.data.alreadyCheckedIn);

        // ── 4. álbum: optimización de verdad y dirección de la foto
        const sharp = require('sharp');
        let original;
        try { original = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 196, g: 98, b: 61 } } }).withExif({ IFD0: { Artist: 'QA F4', Copyright: 'QA F4', ImageDescription: 'con metadatos de prueba' } }).jpeg({ quality: 96 }).toBuffer(); }
        catch (err) { original = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: { r: 196, g: 98, b: 61 } } }).jpeg({ quality: 96 }).toBuffer(); }
        const form = new FormData();
        form.append('event_id', E);
        form.append('photo', new Blob([original], { type: 'image/jpeg' }), 'qa-f4-foto.jpg');
        const up = await req('POST', '/api/album/upload', { token: A, form });
        // La API responde { success, id, filename } (el nombre del archivo, arriba). BLOQUE RETIRADO (v12.44.859):
        // por un paréntesis mal puesto, la dirección salía vacía aunque la subida hubiera ido bien.
        // const fotoUrl = up.data && (up.data.url || up.data.photo && up.data.photo.url || (up.data.photo && up.data.photo.filename) ? '/uploads/photos/' + up.data.photo.filename : '');
        const nombreFoto = up.data && (up.data.filename || up.data.photo && up.data.photo.filename) || '';
        const fotoUrl = up.data && up.data.url ? up.data.url : (nombreFoto ? '/uploads/photos/' + nombreFoto : '');
        const fotoId = up.data && (up.data.id || up.data.photoId || up.data.photo && up.data.photo.id) || '';
        if (up.status < 300 && fotoId) creados.foto = fotoId;
        check(up.status < 300 && !!fotoUrl, '14. una foto de 4000×3000 se sube al álbum del evento', 'HTTP ' + up.status + ' · ' + (fotoUrl || JSON.stringify(up.data).slice(0, 100)));
        if (fotoUrl) {
            // se pide SIN token: es una dirección pública, exactamente la que devuelve la API
            const foto = await req('GET', fotoUrl.replace(/^https?:\/\/[^/]+/, ''), { raw: true });
            let meta = {}; try { meta = await sharp(foto.buffer).metadata(); } catch (err) { meta = { error: err.message }; }
            const lado = Math.max(meta.width || 0, meta.height || 0);
            check(foto.status === 200 && lado > 0 && lado <= 1920, '15. la foto guardada mide como máximo 1920 px de lado (antes: 4000 tal cual)', 'HTTP ' + foto.status + ' · ' + meta.width + '×' + meta.height + ' px');
            check(!meta.exif || meta.exif.length === 0, '16. a la foto guardada se le retiraron los metadatos (ubicación, cámara)', meta.exif ? 'EXIF con ' + meta.exif.length + ' bytes' : 'sin EXIF');
            check(foto.buffer.length < original.length, '17. y pesa menos que el original', Math.round(original.length / 1024) + ' KB → ' + Math.round(foto.buffer.length / 1024) + ' KB');
        }
        const texto = Buffer.from('esto no es una imagen');
        const formMalo = new FormData();
        formMalo.append('event_id', E);
        formMalo.append('photo', new Blob([texto], { type: 'image/jpeg' }), 'disfrazada.jpg');
        const malo = await req('POST', '/api/album/upload', { token: A, form: formMalo });
        check(malo.status === 400, '18. un archivo que no es imagen se rechaza con 400 (antes se guardaba)', 'HTTP ' + malo.status + ' ' + String(malo.data.error || '').slice(0, 60));

        // ── 5. exportaciones (M8): Excel de invitados y CSV de estadísticas
        const xls = await req('GET', '/api/guests/export-excel/' + E, { token: A, raw: true });
        let celdasMalas = []; let totalCeldas = 0;
        if (xls.status === 200) {
            const ExcelJS = require('exceljs');
            const wb = new ExcelJS.Workbook(); await wb.xlsx.load(xls.buffer);
            wb.eachSheet(ws => ws.eachRow(row => row.eachCell(cell => {
                const val = cell.value; const s = typeof val === 'object' && val ? (val.text || val.result || val.richText && val.richText.map(t => t.text).join('') || '') : String(val == null ? '' : val);
                totalCeldas++;
                if (/HYPERLINK/.test(s)) celdasMalas.push(s);
            })));
        }
        check(xls.status === 200 && celdasMalas.length === 1 && celdasMalas[0].startsWith("'="), '19. el Excel de invitados neutraliza la celda-fórmula (apóstrofo delante; antes se abría como fórmula)', celdasMalas.length ? JSON.stringify(celdasMalas[0]).slice(0, 50) : 'HTTP ' + xls.status + ' · ' + totalCeldas + ' celdas');
        // el CSV de métricas: se nombra el evento como una fórmula, se exporta y se restaura el nombre
        const nombrePrevio = ev.data.name || (ev.data.event && ev.data.event.name);
        const csvStats = (async () => {
            await req('PUT', '/api/events/' + E, { token: A, body: { name: '=HYPERLINK("http://mal")' } });
            try { return await req('GET', '/api/bi/export/csv', { token: A }); }
            finally { if (nombrePrevio) await req('PUT', '/api/events/' + E, { token: A, body: { name: nombrePrevio } }); }
        })();
        const cs = await csvStats;
        check(cs.status === 200 && /'=HYPERLINK/.test(String(cs.text)), '20. el CSV de estadísticas neutraliza la celda-fórmula del nombre del evento', 'HTTP ' + cs.status);
        // v12.44.859: «Invitado» a secas también aparece en la etiqueta de la métrica («Invitados,4»); lo que
        // delata una fila de asistente es la cabecera vieja «Nombre,Evento» o los nombres de esta prueba.
        // v12.44.860: el desglose «Evento,Invitados» lista nombres de eventos que tienen asistentes, y el evento
        // de la semilla se llama «QA F4 produccion (borrar)»: si conserva asistentes de otras validaciones, su
        // nombre aparece ahí y hacía fallar esta comprobación (un falso positivo: es un evento, no un asistente).
        // Los datos de asistentes aparecerían bajo la cabecera vieja «Nombre,Evento» o como filas ANTES del
        // ranking; ahí es donde se mira.
        const csvTexto = String(cs.text);
        const antesDelRanking = csvTexto.split('\nEvento,Invitados\n')[0];
        const csvSospechosas = antesDelRanking.split('\n').filter(function(l) { return /QA F4/.test(l); })
            .concat(csvTexto.match(/Nombre,Evento/g) || []).slice(0, 5);
        check(cs.status === 200 && csvSospechosas.length === 0, '21. el CSV de estadísticas solo lleva cifras: ningún nombre de asistente', cs.status === 200 ? (csvSospechosas.length ? 'líneas que casan: ' + csvSospechosas.join(' | ').slice(0, 200) : 'sin datos personales') : 'HTTP ' + cs.status);

        // ── 6. estadísticas (BI): cuentan la base del evento
        const tr = await req('GET', '/api/bi/trends?period=1', { token: A });
        const actuales = tr.data && tr.data.current ? tr.data.current.guests : -1;
        check(tr.status === 200 && actuales >= 4, '22. las tendencias cuentan los asistentes que viven en la base del evento (antes solo miraban la base general)', 'invitados hoy ' + actuales + ' (mínimo esperado 4)');
        const an = await req('GET', '/api/analytics', { token: A });
        const totalAn = an.data && (an.data.totalGuests != null ? an.data.totalGuests : an.data.totals && an.data.totals.guests);
        check(an.status === 200 && (totalAn == null || totalAn >= 4), '23. el panel de estadísticas global da cifras coherentes', 'HTTP ' + an.status + ' · totalGuests ' + totalAn);

        // ── 7. textos legales: guardar y leer usan la misma clave
        const legales0 = await req('GET', '/api/settings/legal');
        creados.legales = legales0.status === 200 ? { legal_policy: legales0.data.legal_policy, legal_terms: legales0.data.legal_terms } : null;
        const textoQA = '<p>QA Fase 4 <strong>' + ts + '</strong></p>';
        const gp = await req('PUT', '/api/settings/legal', { token: A, body: { type: 'policy', content: textoQA } });
        const gl = await req('GET', '/api/settings/legal');
        check(gp.status === 200 && gl.status === 200 && gl.data.legal_policy === textoQA, '24. un texto legal guardado se lee de vuelta idéntico (la pantalla escribía una clave y leía otra)', 'HTTP ' + gp.status + '/' + gl.status);

        // ── 8. marca del evento (se guarda desde la pestaña Marca; el registro público la pinta)
        const bm = await req('PUT', '/api/events/' + E + '/branding', { token: A, body: {
            brand_primary_color: '#A1B2C3', brand_logo_url: 'https://otro-servidor.example/logo.png',
            custom_css: 'body { background: #ffffff; } @import url(https://mal.example/x.css);',
            brand_header_html: '<p>Hola <script>window.__x = 1</script></p>', brand_footer_html: '<p>Pie QA</p>'
        } });
        const m1 = await req('GET', '/api/brand/' + E);
        check(bm.status === 200 && m1.status === 200 && m1.data.primary_color === '#A1B2C3' && m1.data.logo_url === null && m1.data.has_custom_css === true && /Pie QA/.test(String(m1.data.footer_html)),
            '24b. la marca del evento se sirve saneada: el color válido pasa, el logo de otro servidor se queda fuera (antes ninguna página la pintaba)', 'HTTP ' + bm.status + '/' + m1.status + ' · color ' + m1.data.primary_color + ' · logo ' + JSON.stringify(m1.data.logo_url));
        const m2 = await req('GET', '/api/brand/' + E + '/custom.css');
        check(m2.status === 200 && /text\/css/.test(String(m2.headers.get('content-type'))) && /hoja retirada por seguridad/.test(String(m2.text)) && !/@import/.test(String(m2.text)),
            '24c. la hoja de estilos propia que intenta cargar un recurso ajeno se retira entera', 'HTTP ' + m2.status + ' · ' + String(m2.text).slice(0, 50));
        const bm2 = await req('PUT', '/api/events/' + E + '/branding', { token: A, body: { brand_primary_color: 'red; background:url(x)', brand_logo_url: '/uploads/logo-qa.png' } });
        const m3 = await req('GET', '/api/brand/' + E);
        check(bm2.status === 200 && m3.data.primary_color === null && m3.data.logo_url === '/uploads/logo-qa.png',
            '24d. un color que no es un color se descarta (la página usa el suyo) y un logo del propio servidor se respeta', 'color ' + JSON.stringify(m3.data.primary_color) + ' · logo ' + m3.data.logo_url);
        const m404 = await req('GET', '/api/brand/' + crypto.randomUUID());
        check(m404.status === 404, '24e. un evento que no existe → 404', 'HTTP ' + m404.status);
        // y la marca se puede QUITAR: una cadena vacía vacía el campo (antes no había manera)
        const bv = await req('PUT', '/api/events/' + E + '/branding', { token: A, body: { brand_footer_html: '', brand_primary_color: '' } });
        const m4 = await req('GET', '/api/brand/' + E);
        check(bv.status === 200 && m4.data.footer_html === null && m4.data.primary_color === null, '24f. la marca se puede quitar: un campo vacío se vacía de verdad (antes «vacío» no se guardaba)', 'pie ' + JSON.stringify(m4.data.footer_html) + ' · color ' + JSON.stringify(m4.data.primary_color));

        // ── 9. webhook de despliegue desactivado
        const wh = await req('POST', '/api/deploy/webhook', { body: { ref: 'refs/heads/main' }, headers: { 'X-GitHub-Event': 'push' } });
        check(wh.status === 503 && /desactivado/i.test(String(wh.data.error)), '25. el webhook de despliegue, sin configurar, responde 503 «desactivado» (antes 401: parecía un secreto mal puesto)', 'HTTP ' + wh.status);

        // ── 11. tope del acceso por dirección (AL FINAL: gasta el minuto de esta dirección)
        // El tope cuenta TODAS las llamadas al acceso desde esta dirección en el último minuto, también
        // las hechas a mano para sacar tokens justo antes de lanzar el guion (pasó en el ensayo de la
        // Fase 4: parecía un tope de 5). Se espera un minuto entero para medir sobre una ventana limpia.
        console.log('⏳ esperando 61 s para medir el tope del acceso sobre una ventana limpia…');
        await new Promise(resolve => setTimeout(resolve, 61000));
        const estados = [];
        for (let i = 0; i < 12; i++) {
            const r = await req('POST', '/api/login', { body: { username: 'qa-f4-inexistente-' + i + '-' + ts, password: 'Clave-erronea-' + ts } });
            estados.push({ s: r.status, ra: r.headers.get('retry-after') || r.headers.get('ratelimit-reset') || '' });
        }
        const codigos = estados.map(x => x.s);
        // una cuenta distinta por intento: no interviene el bloqueo por cuenta (8 fallos sobre la MISMA)
        const primeros10 = codigos.slice(0, 10).every(s => s === 401);
        const once = codigos[10] === 429, doce = codigos[11] === 429;
        check(primeros10 && once && doce, '26. el acceso admite 10 intentos por minuto y dirección; el 11.º y el 12.º reciben 429 (antes se bloqueaba al 6.º)', codigos.join(','));
        check(!!estados[10].ra, '27. el 429 del tope viene con el tiempo de espera', 'retry-after/ratelimit-reset: ' + (estados[10].ra || 'ausente'));

        // ── 12. filas del evento en la base general, tras borrar
        const limp = await limpiar();
        if (creados.evento) ok('28. limpieza pedida', limp);
        creados.evento = null; creados.evento2 = null; creados.foto = null;
        // ── 29. conteo de filas del evento en la maestra (se pregunta con el identificador guardado antes de borrar)
        if (IDEVENTO) {
            const o = (() => { try { return huérfanos(IDEVENTO); } catch (err) { return { error: err.message }; } })();
            if (o.error) ko('29. no se pudo contar las filas del evento en la maestra', o.error);
            else {
                const conFilas = Object.entries(o).filter(([k, n]) => k[0] !== '_' && typeof n === 'number' && n > 0);
                conFilas.length === 0 ? ok('29. sin filas del evento en ninguna de las tablas de la maestra', o._tablas + ' tablas revisadas') : ko('29. quedaron filas del evento en la maestra', JSON.stringify(conFilas).slice(0, 160));
            }
        }
    } catch (err) {
        ko('validación interrumpida', err.message);
    } finally {
        if (creados.evento || creados.evento2 || creados.legales) {
            try { console.log('   limpieza: ' + await limpiar()); } catch (e) { console.log('   (limpieza pendiente no posible: ' + e.message + ')'); }
        }
        const pass = results.filter(x => x.startsWith('PASS')).length, fail = results.filter(x => x.startsWith('FAIL')).length;
        console.log('\n━━ RESULTADO FASE 4 (API): ' + pass + ' PASS · ' + fail + ' FAIL ━━');
        fs.writeFileSync(path.join(QA_DIR, 'results-api-fase4-' + EXPECT + '-' + Date.now() + '.txt'), results.join('\n') + '\n');
        process.exit(fail ? 1 : 0);
    }
})();
