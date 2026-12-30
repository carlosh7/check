// validate-proxy.js — validación EN VIVO de la dirección del cliente (v12.44.860 — auditoría 2026-12-28, A34).
// Comprueba, contra el servidor real y a través del proxy (y de Cloudflare, si lo hay), que la bitácora de
// auditoría apunta la dirección REAL del visitante aunque éste finja la cabecera X-Forwarded-For, y que no
// apunta la de un nodo intermedio (antes: la de Cloudflare).
// Uso: node scripts/qa/validate-proxy.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, prodEmail, prodPass } — hace fallar 3 accesos del usuario «prod» a propósito
//   (el bloqueo por cuenta empieza a los 8 fallos) y lee la bitácora con el administrador.
// Repetirlo si cambia el proxy inverso, la red de distribución o `src/middleware/trust-proxy.js`.
const fs = require('fs');
const path = require('path');
const BASE = process.argv[2] || 'https://chek.smarteventos.co';
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(__dirname, '.seed.json'), 'utf8'));
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
// Nodos de Cloudflare (rangos publicados; basta una parte para saber si la bitácora apunta uno)
const CF = /^(172\.(6[4-9]|7[01])|108\.162|141\.101|162\.158|173\.245|188\.114|190\.93|197\.234|198\.41|103\.21|103\.22|103\.31|104\.(1[6-9]|2[0-9]|3[01])|131\.0)\./;

(async () => {
    let yo = null;
    try { yo = (await (await fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(10000) })).text()).match(/^ip=(.+)$/m)[1].trim(); } catch (e) { /* sin acceso al eco */ }
    if (yo) ok('0. mi dirección pública real (para comparar): ' + yo); else ko('0. no se pudo averiguar mi dirección pública (eco de Cloudflare)');
    const lj = await (await fetch(BASE + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: seed.adminEmail, password: seed.adminPass }) })).json();
    const token = lj.token || (lj.data && lj.data.token);
    if (!token) { ko('acceso del administrador de prueba', JSON.stringify(lj).slice(0, 120)); throw new Error('sin token'); }

    const casos = [
        ['sin cabecera', undefined],
        ['cabecera fingida «1.2.3.4»', '1.2.3.4'],
        ['cabecera fingida «1.2.3.4, 203.0.113.9»', '1.2.3.4, 203.0.113.9'],
    ];
    const t0 = new Date(Date.now() - 5000).toISOString();
    for (const [nombre, xff] of casos) {
        const h = { 'Content-Type': 'application/json' };
        if (xff) h['X-Forwarded-For'] = xff;
        const r = await fetch(BASE + '/api/login', { method: 'POST', headers: h, body: JSON.stringify({ username: seed.prodEmail, password: 'clave-erronea-proxy' }) });
        await r.text();
        check(r.status === 401, '1. acceso fallido ' + nombre + ' → 401', 'HTTP ' + r.status);
    }
    await new Promise(r => setTimeout(r, 1500));
    const a = await (await fetch(BASE + '/api/audit-logs?action=LOGIN_FAILED&limit=8', { headers: { Authorization: 'Bearer ' + token } })).json();
    const lista = a.logs || (a.data && (a.data.logs || a.data)) || a;
    const filas = (Array.isArray(lista) ? lista : []).filter(f => f.created_at >= t0 && /wrong_password/.test(String(f.details)));
    check(filas.length === 3, '2. la bitácora anotó los 3 intentos', filas.length + ' filas');
    for (const f of filas.reverse()) {
        const esCf = CF.test(String(f.ip_address));
        check(!esCf && (!yo || f.ip_address === yo) && !/^1\.2\.3\.4$|^203\.0\.113\.9$/.test(String(f.ip_address)),
            '3. dirección anotada: ' + f.ip_address + (esCf ? ' (¡es un nodo de Cloudflare!)' : ''), 'a las ' + String(f.created_at).slice(11, 19));
    }
})().catch(e => { ko('el guion no terminó', String(e.message).split('\n')[0]); }).finally(() => {
    const fallos = results.filter(r => r.startsWith('FAIL')).length;
    console.log('\n' + (fallos ? '❌' : '✅') + ' proxy: ' + (results.length - fallos) + '/' + results.length);
    fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, 'shots', 'proxy.log'), results.join('\n') + '\n');
    process.exit(fallos ? 1 : 0);
});
