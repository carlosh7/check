/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador */
// validate-browser-quiz.js — validación con navegador REAL (Chrome del equipo vía Playwright) del cuestionario
// EN VIVO (v12.44.860 — auditoría 2026-12-28, A34).
//   1. en la sala de espera, un jugador CON canal de tiempo real casi no sondea; uno SIN canal (bloqueado a
//      propósito) sondea cada 1,2 s, como siempre
//   2. al pulsar «Empezar», la pregunta aparece al instante en quien tiene canal (antes el aviso no salía:
//      el archivo del cuestionario buscaba el servidor de tiempo real en una carpeta que no existe)
//   3. partida completa: pregunta → respuestas → revelado → marcador → segunda pregunta → revelado → podio
//   4. en toda la partida, quien tiene canal hace muchas menos consultas de estado que quien no; nadie recibe 429
// Uso: node scripts/qa/validate-browser-quiz.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } de un usuario y un evento de PRUEBA.
// Crea un cuestionario («QA sondeo A34») en el evento del seed y lo BORRA al terminar (también si falla).
// Topes que respeta: 1 acceso por dirección. Con los demás guiones, deja un minuto entre uno y otro.
// Requiere: playwright y Google Chrome (channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'http://127.0.0.1:3998';
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(__dirname, '.seed.json'), 'utf8'));
const SHOTS = path.join(__dirname, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const SUF = (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE) ? 'local' : 'prod');
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const SALA_MS = 20000;   // cuánto se espera en la sala de espera para contar consultas

(async () => {
    const lr = await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: seed.adminEmail, password: seed.adminPass }) });
    const lj = await lr.json();
    const token = lj.token || (lj.data && lj.data.token);
    if (!token) throw new Error('acceso del usuario de prueba: HTTP ' + lr.status);
    const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const cq = await fetch(BASE + '/api/quizzes/events/' + seed.eventId + '/quizzes', { method: 'POST', headers: H, body: JSON.stringify({ name: 'QA sondeo A34' }) });
    const quiz = await cq.json();
    const quizId = quiz.id || (quiz.data && quiz.data.id);
    if (!quizId) throw new Error('no se pudo crear el cuestionario: HTTP ' + cq.status + ' ' + JSON.stringify(quiz).slice(0, 120));
    const pu = await fetch(BASE + '/api/quizzes/' + quizId, { method: 'PUT', headers: H, body: JSON.stringify({ status: 'published', questions: [
        { type: 'multiple', title: '¿Capital de Francia?', answers: [{ text: 'París', correct: true }, { text: 'Lima', correct: false }] },
        { type: 'multiple', title: '¿2+2?', answers: [{ text: '4', correct: true }, { text: '5', correct: false }] }] }) });
    if (pu.status !== 200) throw new Error('no se pudo publicar el cuestionario: HTTP ' + pu.status);

    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const errores = [];
    try {
        // ── presentador (con sesión)
        const ctxH = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await ctxH.addInitScript(t => { try { localStorage.setItem('token', t); } catch (e) {} }, token);
        const host = await ctxH.newPage();
        host.on('pageerror', e => errores.push('presentador: ' + e.message));
        await host.goto(BASE + '/' + seed.eventId + '/quiz/' + quizId, { waitUntil: 'domcontentloaded' });
        await host.waitForSelector('#btn-play', { timeout: 20000 });
        await host.click('#btn-play');
        await host.waitForSelector('#live:not(.hidden)', { timeout: 20000 });
        const pin = (await host.textContent('#lobby-pin')).trim();

        // ── jugadores: dos con canal de tiempo real, uno con el canal BLOQUEADO (queda en el sondeo de 1,2 s)
        async function jugador(nick, sinCanal) {
            const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
            const p = await ctx.newPage();
            const c = { estado: 0, r429: 0, ws: 0 };
            p.on('request', r => { if (/\/api\//.test(r.url()) && /\/state\?/.test(r.url())) c.estado++; });
            p.on('response', r => { if (r.status() === 429) c.r429++; });
            p.on('websocket', () => { c.ws++; });
            p.on('pageerror', e => errores.push(nick + ': ' + e.message));
            if (sinCanal) await p.route('**/socket.io/**', r => r.abort());
            await p.goto(BASE + '/' + seed.eventId + '/quiz/' + quizId + '/play?pin=' + pin, { waitUntil: 'domcontentloaded' });
            await p.waitForSelector('#pl-nick', { timeout: 20000 });
            await p.fill('#pl-nick', nick);
            await p.click('#pl-join-btn');
            await p.waitForSelector('#pl-wait:not(.hidden)', { timeout: 20000 });
            return { p, c, nick };
        }
        const ana = await jugador('Ana', false), beto = await jugador('Beto', false), cain = await jugador('Cain', true);
        ok('1. presentador abre la partida (pin ' + pin + ') y entran 3 jugadores: 2 con canal de tiempo real, 1 con el canal bloqueado');

        // ── 1. sondeo en la sala de espera
        const sala0 = [ana.c.estado, beto.c.estado, cain.c.estado];
        await host.waitForTimeout(SALA_MS);
        const sAna = ana.c.estado - sala0[0], sBeto = beto.c.estado - sala0[1], sCain = cain.c.estado - sala0[2];
        check(ana.c.ws > 0 && beto.c.ws > 0 && cain.c.ws === 0, '2. los dos primeros tienen canal de tiempo real abierto; el tercero no (' + ana.c.ws + ', ' + beto.c.ws + ', ' + cain.c.ws + ')');
        check(sAna <= 4 && sBeto <= 4, '3. con canal: pocas consultas de estado en ' + (SALA_MS / 1000) + ' s de sala (Ana +' + sAna + ', Beto +' + sBeto + '; antes ~' + Math.round(SALA_MS / 1200) + ')');
        check(sCain >= Math.floor(SALA_MS / 1200) - 1, '4. sin canal: sigue sondeando cada 1,2 s (+' + sCain + ' en ' + (SALA_MS / 1000) + ' s)');

        // ── 2. al pulsar «Empezar», la pregunta al instante
        const t0 = Date.now();
        await host.click('[data-call="hostShowQuestion"]');
        const tPregunta = {};
        for (const j of [ana, beto, cain]) {
            try { await j.p.waitForSelector('#pl-game:not(.hidden)', { timeout: 8000 }); tPregunta[j.nick] = Date.now() - t0; } catch (e) { tPregunta[j.nick] = null; }
        }
        const txt = Object.entries(tPregunta).map(([k, v]) => k + ' ' + (v === null ? 'NO' : v + ' ms')).join(', ');
        check(tPregunta.Ana !== null && tPregunta.Ana < 1000 && tPregunta.Beto !== null && tPregunta.Beto < 1000, '5. con canal: la pregunta aparece en menos de 1 s (' + txt + ')');
        check(tPregunta.Cain !== null && tPregunta.Cain < 2500, '6. sin canal: la pregunta llega por el sondeo en ≤ 2,5 s (' + tPregunta.Cain + ' ms)');

        // ── 3. partida completa
        async function turno() {
            for (const j of [ana, beto, cain]) await j.p.locator('#pl-answers .qz-pl-answer').first().click();
            await host.waitForTimeout(1200);
            const t1 = Date.now();
            await host.click('#ctl-reveal');
            const rev = {};
            for (const j of [ana, beto, cain]) {
                try { await j.p.waitForSelector('#pl-between:not(.hidden)', { timeout: 8000 }); rev[j.nick] = Date.now() - t1; } catch (e) { rev[j.nick] = null; }
            }
            await host.click('[data-call="hostScoreboard"]');
            await host.waitForSelector('#btn-next', { state: 'visible', timeout: 8000 });
            return rev;
        }
        const r1 = await turno();
        check(Object.values(r1).every(v => v !== null), '7. los 3 jugadores ven el revelado (' + Object.entries(r1).map(([k, v]) => k + ' ' + v + ' ms').join(', ') + ')');
        for (const j of [ana, beto, cain]) await j.p.screenshot({ path: path.join(SHOTS, 'quiz-' + SUF + '-revelado.png') });
        await host.click('#btn-next');
        for (const j of [ana, beto, cain]) await j.p.waitForSelector('#pl-game:not(.hidden)', { timeout: 8000 });
        ok('8. el marcador lleva a la segunda pregunta');
        await turno();
        await host.click('#btn-next');
        for (const j of [ana, beto, cain]) await j.p.waitForSelector('#pl-podio:not(.hidden)', { timeout: 8000 });
        ok('9. partida completa: los 3 jugadores ven el podio');
        for (const j of [ana, beto]) await j.p.screenshot({ path: path.join(SHOTS, 'quiz-' + SUF + '-podio.png') });

        // ── 4. cuentas de toda la partida
        check(ana.c.estado * 2 <= cain.c.estado && beto.c.estado * 2 <= cain.c.estado,
            '10. en toda la partida, con canal se hace menos de la mitad de consultas de estado (Ana ' + ana.c.estado + ', Beto ' + beto.c.estado + ', sin canal ' + cain.c.estado + ')');
        check([ana, beto, cain].every(j => j.c.r429 === 0), '11. ningún jugador recibió un 429 (topes)');
        check(errores.length === 0, '12. sin errores de página', errores.length ? errores.join(' | ') : '');
    } catch (e) {
        ko('el guion no terminó: ' + String(e.message).split('\n')[0]);
    } finally {
        try { await browser.close(); } catch (e) {}
        const del = await fetch(BASE + '/api/quizzes/' + quizId, { method: 'DELETE', headers: H });
        check(del.status === 200, '13. el cuestionario de prueba se borró (HTTP ' + del.status + ')');
    }
    const fallos = results.filter(r => r.startsWith('FAIL')).length;
    console.log('\n' + (fallos ? '❌' : '✅') + ' quiz ' + SUF + ': ' + (results.length - fallos) + '/' + results.length);
    fs.writeFileSync(path.join(__dirname, 'shots', 'quiz-' + SUF + '.log'), results.join('\n') + '\n');
    process.exit(fallos ? 1 : 0);
})().catch(e => { console.log('❌ el guion falló antes de empezar: ' + e.message); process.exit(1); });
