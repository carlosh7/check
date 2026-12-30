/**
 * v12.44.859 (auditoría 2026-12-28, Fase 4 / ítem 4) — Rutas públicas de marca del evento.
 *
 * La pestaña Marca guarda cinco valores que ninguna página pintaba. Ahora el registro
 * público los consume vía GET /api/brand/:eventId (JSON saneado) y
 * GET /api/brand/:eventId/custom.css (hoja propia). Este archivo fija el contrato del
 * servidor: listas blancas, recortes de tamaño, retirada de hojas peligrosas y cabeceras.
 * Monta el router solo con express() (mismo patrón que security-audit-2026-11-25.test.js).
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../database');
const brandRoutes = require('../src/routes/brand.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/brand', brandRoutes);
    return app;
}

const app = createTestApp();
const tag = Date.now();

// Eventos de prueba
const evMarca = { id: uuidv4(), name: 'QA Marca ' + tag };
const evColorMalo = { id: uuidv4(), name: 'QA ColorMalo ' + tag };
const evLogoExterno = { id: uuidv4(), name: 'QA LogoExterno ' + tag };
const evCssMalo = { id: uuidv4(), name: 'QA CssMalo ' + tag };
const evCssUrlExterna = { id: uuidv4(), name: 'QA CssUrlExterna ' + tag };
const evCssGrande = { id: uuidv4(), name: 'QA CssGrande ' + tag };
const evSinMarca = { id: uuidv4(), name: 'QA SinMarca ' + tag };
const evHeaderLargo = { id: uuidv4(), name: 'QA HeaderLargo ' + tag };

// CSS de un organizador bien portado: solo rutas del propio servidor
const cssBuena = '.registro-card { background-color: #101010; }\n.registro-header { background-image: url(/uploads/logos/fondo.png); }';
// CSS con @import a un servidor ajeno (delataría la IP de cada visitante)
const cssMala = '@import url(https://mal.example/espia.css);\n.registro-card { color: #fff; }';
// CSS con url() externa dentro de una regla inocente
const cssUrlExterna = '.registro-header { background-image: url(https://mal.example/pixel.png); color: #fff; }';
// CSS que se pasa del tope de 50 KB
const cssGrande = '/* relleno */\n' + ('.a { color: #fff; }\n'.repeat(Math.ceil((52 * 1024) / 18)));
// Cabecera de 6 000 caracteres (se pasa del tope de 5 000)
const headerLargo = '<p>' + 'x'.repeat(5990) + '</p>';

beforeAll(function () {
    const now = new Date().toISOString();
    const ins = db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, has_own_db, created_at) VALUES (?, NULL, ?, '2026-12-31', 'ACTIVE', 0, 0, ?)");
    for (const ev of [evMarca, evColorMalo, evLogoExterno, evCssMalo, evCssUrlExterna, evCssGrande, evSinMarca, evHeaderLargo]) {
        ins.run(ev.id, ev.name, now);
    }
    // v12.44.859: el UPDATE directo evita depender de la ruta autenticada de branding
    const upd = db.prepare('UPDATE events SET brand_primary_color = ?, brand_logo_url = ?, custom_css = ?, brand_header_html = ?, brand_footer_html = ? WHERE id = ?');
    upd.run('#7C3AED', '/uploads/x.png', cssBuena, '<h1>Bienvenido</h1>', '<p>Gracias por asistir</p>', evMarca.id);
    upd.run('red; background:url(x)', null, null, null, null, evColorMalo.id);
    upd.run('#7C3AED', 'https://mal.example/logo.png', null, null, null, evLogoExterno.id);
    upd.run(null, null, cssMala, null, null, evCssMalo.id);
    upd.run(null, null, cssUrlExterna, null, null, evCssUrlExterna.id);
    upd.run(null, null, cssGrande, null, null, evCssGrande.id);
    upd.run(null, null, null, headerLargo, null, evHeaderLargo.id);
});

afterAll(function () {
    const ids = [evMarca, evColorMalo, evLogoExterno, evCssMalo, evCssUrlExterna, evCssGrande, evSinMarca, evHeaderLargo].map(function (e) { return e.id; });
    try { db.prepare('DELETE FROM events WHERE id IN (' + ids.map(function () { return '?'; }).join(',') + ')').run(...ids); } catch (e) { /* noop */ }
    try { db.close(); } catch (e) { /* noop */ }
});

describe('BRAND-1 — GET /api/brand/:eventId (JSON saneado)', () => {
    test('evento inexistente → 404', async () => {
        const res = await request(app).get('/api/brand/' + uuidv4());
        expect(res.status).toBe(404);
    });

    test('id basura → 404 (sin traceback)', async () => {
        const res = await request(app).get('/api/brand/no-es-un-id');
        expect(res.status).toBe(404);
    });

    test('devuelve el color válido y el logo propio /uploads/… se respeta', async () => {
        const res = await request(app).get('/api/brand/' + evMarca.id);
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/json/);
        expect(res.body.primary_color).toBe('#7C3AED');
        expect(res.body.logo_url).toBe('/uploads/x.png');
        expect(res.body.has_custom_css).toBe(true);
        expect(res.body.custom_css_url).toMatch(new RegExp('^/api/brand/' + evMarca.id + '/custom\\.css\\?v='));
        expect(res.body.header_html).toBe('<h1>Bienvenido</h1>');
        expect(res.body.footer_html).toBe('<p>Gracias por asistir</p>');
    });

    test('color inválido → null (la página usará su color por defecto)', async () => {
        const res = await request(app).get('/api/brand/' + evColorMalo.id);
        expect(res.status).toBe(200);
        expect(res.body.primary_color).toBeNull();
    });

    test('logo de otro servidor → null (no delata la IP de los visitantes)', async () => {
        const res = await request(app).get('/api/brand/' + evLogoExterno.id);
        expect(res.status).toBe(200);
        expect(res.body.logo_url).toBeNull();
    });

    test('logo absoluto del propio servidor (mismo host que la petición) → se respeta', async () => {
        // Se guarda la URL absoluta con el host con el que supertest hará la petición
        const res0 = await request(app).get('/api/brand/' + evMarca.id);
        const host = res0.req ? res0.req.host : null;
        expect(host).toBeTruthy();
        db.prepare('UPDATE events SET brand_logo_url = ? WHERE id = ?').run('http://' + host + '/uploads/x.png', evMarca.id);
        const res = await request(app).get('/api/brand/' + evMarca.id);
        expect(res.body.logo_url).toBe('http://' + host + '/uploads/x.png');
    });

    test('cabecera más larga que el tope → recortada (constante de tamaño, no texto libre)', async () => {
        const res = await request(app).get('/api/brand/' + evHeaderLargo.id);
        expect(res.status).toBe(200);
        expect(res.body.header_html.length).toBeLessThanOrEqual(5000);
    });

    test('evento sin nada de marca → logo/hoja/cabecera nulos; el color es el DEFAULT del esquema (#7c3aed), el mismo que la página usa por defecto', async () => {
        const res = await request(app).get('/api/brand/' + evSinMarca.id);
        expect(res.status).toBe(200);
        // brand_primary_color TEXT DEFAULT '#7c3aed' (src/utils/schema.js): sin marca explícita
        // se devuelve ese morado de siempre — visualmente idéntico a no aplicar nada.
        expect(res.body.primary_color).toBe('#7c3aed');
        expect(res.body.logo_url).toBeNull();
        expect(res.body.has_custom_css).toBe(false);
        expect(res.body.custom_css_url).toBeNull();
        expect(res.body.header_html).toBeNull();
        expect(res.body.footer_html).toBeNull();
    });
});

describe('BRAND-2 — GET /api/brand/:eventId/custom.css', () => {
    test('hoja legítima → 200, text/css; charset=utf-8 y caché pública corta', async () => {
        const res = await request(app).get('/api/brand/' + evMarca.id + '/custom.css');
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^text\/css;\s*charset=utf-8/i);
        expect(res.headers['cache-control']).toMatch(/public/);
        expect(res.headers['cache-control']).toMatch(/max-age=300/);
        expect(res.text).toContain('background-color: #101010');
        expect(res.text).toContain('/uploads/logos/fondo.png');
    });

    test('hoja con @import a otro servidor → retirada (no llega el @import)', async () => {
        const res = await request(app).get('/api/brand/' + evCssMalo.id + '/custom.css');
        expect(res.status).toBe(200);
        expect(res.text).not.toMatch(/@import/i);
        expect(res.text).not.toMatch(/mal\.example/);
    });

    test('hoja con url(https://mal) → retirada', async () => {
        const res = await request(app).get('/api/brand/' + evCssUrlExterna.id + '/custom.css');
        expect(res.status).toBe(200);
        expect(res.text).not.toMatch(/mal\.example/);
        expect(res.text).not.toMatch(/url\s*\(/i);
    });

    test('hoja que se pasa del tope de tamaño → retirada', async () => {
        const res = await request(app).get('/api/brand/' + evCssGrande.id + '/custom.css');
        expect(res.status).toBe(200);
        expect(res.text.length).toBeLessThan(200);
        expect(res.text).toMatch(/retirada/);
    });

    test('evento sin CSS propio → 404', async () => {
        const res = await request(app).get('/api/brand/' + evSinMarca.id + '/custom.css');
        expect(res.status).toBe(404);
    });

    test('evento inexistente → 404', async () => {
        const res = await request(app).get('/api/brand/' + uuidv4() + '/custom.css');
        expect(res.status).toBe(404);
    });
});

// v12.44.859 (integración): la página de registro es pública y también pinta otros textos del
// organizador que no son la marca: el logo del formulario, la política del registro, las categorías
// y los campos personalizados. Se fija que ninguno se pinte como marcado tal cual.
describe('registro público: los demás textos del organizador tampoco se pintan como marcado', () => {
    const fs = require('fs');
    const path = require('path');
    const sinComentarios = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    const src = sinComentarios(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'pages', 'registro.js'), 'utf8'));

    test('el logo del formulario se asigna por propiedad y solo como ruta del propio servidor', () => {
        expect(src).not.toMatch(/logoContainer\.innerHTML = `<img/);
        expect(src).toMatch(/_rutaPropia\(eventData\.reg_logo_url\)/);
        expect(src).toMatch(/img\.src = urlLogo/);
    });

    test('la política del registro pasa por el saneador con lista blanca', () => {
        expect(src).not.toMatch(/policy-text'\)\.innerHTML = eventData\.reg_policy/);
        expect(src).toMatch(/_pintarSaneado\(document\.getElementById\('policy-text'\), eventData\.reg_policy\)/);
    });

    test('categorías y campos personalizados se escapan (nombre, etiqueta, opciones, identificador)', () => {
        expect(src).not.toMatch(/'<span class="text-sm">' \+ c\.name \+/);
        expect(src).toMatch(/_escHtml\(c\.name\)/);
        expect(src).toMatch(/const label = _escHtml\(f\.label\)/);
        expect(src).toMatch(/value="\$\{_escHtml\(o\)\}">\$\{_escHtml\(o\)\}/);
        expect(src).toMatch(/data-field-id="\$\{_escHtml\(f\.id\)\}"/);
    });
});
