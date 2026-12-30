/**
 * manual-login-check.js — Chequeo MANUAL del endpoint de login contra un servidor vivo.
 *
 * Origen: tests/test_login.js (jubilado en v12.44.859, auditoría Fase 4 — B2: era un
 * chequeo manual excluido de Jest y se conserva aquí con el resto de chequeos de QA).
 *
 * Uso:
 *   E2E_USER=tu@correo.com E2E_PASS='TuClave123' node scripts/qa/manual-login-check.js
 *   (opcional) BASE_URL=http://192.168.2.17:3000 …
 *
 * Credenciales SIEMPRE por entorno — nunca en el repo (v12.44.802).
 * Código de salida: 0 = login correcto, 1 = sin credenciales o login rechazado.
 */
async function run() {
    const username = process.env.E2E_USER || process.env.ADMIN_EMAIL;
    const password = process.env.E2E_PASS || process.env.ADMIN_PASSWORD;
    const base = process.env.BASE_URL || process.env.APP_URL || 'http://localhost:3000';
    if (!username || !password) {
        console.error('✗ Faltan credenciales: define E2E_USER y E2E_PASS (o ADMIN_EMAIL y ADMIN_PASSWORD) en el entorno.');
        process.exit(1);
    }
    try {
        const res = await fetch(base + '/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        console.log('Status:', res.status);
        const body = await res.json().catch(() => ({}));
        if (res.ok && body.token) {
            console.log('✓ Login correcto para', username, '(token recibido, no se muestra por consola).');
            process.exit(0);
        }
        console.log('✗ Login rechazado. Respuesta:', JSON.stringify(body));
        process.exit(1);
    } catch (e) {
        console.error('✗ No se pudo conectar a', base, '— ¿está el servidor arrancado?', e.message);
        process.exit(1);
    }
}
run();
