// validate-respaldos.js — validación EN VIVO de lo cerrado en la Fase 5 de la auditoría 2026-12-28 (A10: respaldos
// con tope de espacio, verificación periódica y copia cifrada fuera del servidor). Todo son LECTURAS: no crea ni
// borra nada en el servidor ni en el MacBook; la única escritura es una copia temporal dentro del contenedor que el
// propio guion de inspección borra al momento.
//   1  /api/health/full con sesión ADMIN: el último respaldo está cifrado
//   2  … y trae el resultado de la verificación automática (backup_verification) en verde, de las últimas 48 h,
//      del juego más nuevo y con todos sus archivos restaurables
//   3  el bloque de cifrado del estado queda en «ok»
//   4  sin sesión no se filtra ese detalle (sólo lo ve un administrador)
//   5  dentro del contenedor (scripts/qa/qa-backup.js): todo juego tiene manifiesto
//   6  … y todas las huellas de todos los manifiestos coinciden (se recalculan una a una)
//   7  la retención se cumple: juegos dentro del tope, ninguno más viejo que el plazo (salvo el más nuevo),
//      bytes por debajo del tope y carpetas predeploy dentro de lo fijado
//   8  los archivos que lee la copia externa (manifiestos y estado) son legibles por cualquier usuario
//   9  restauración REAL de los respaldos más nuevos con la herramienta del proyecto (descifra, abre, comprueba)
//  10  el juego que verificó la aplicación es el mismo que hay ahora como más nuevo
//  11–16  sólo con QA_MACBOOK=1: en el MacBook el temporizador está activo, la última pasada acabó bien, el
//      juego más nuevo de la copia es el mismo que el del servidor, sus huellas coinciden allí, el estado del
//      servidor llegó y la copia no trajo carpetas predeploy
// Uso: BASE=https://chek.smarteventos.co ADMIN_TOKEN=… node scripts/qa/validate-respaldos.js
//      QA_CONTAINER=check-app … (ensayo en el Docker local) · QA_MACBOOK=1 … (añade la copia externa)
//      QA_MACBOOK_HOST=casasmart QA_MACBOOK_DEST='$HOME/Check_Backups' (defectos)
// No imprime tokens. Espera 15 minutos desde el arranque del contenedor para el paso 2 (primera verificación).
const BASE = process.env.BASE || 'https://chek.smarteventos.co';
const A = process.env.ADMIN_TOKEN;
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));

if (!A) { console.error('Falta ADMIN_TOKEN (token de sesión de un administrador de prueba).'); process.exit(2); }

async function req(pathname, token) {
    const h = {};
    if (token) h['Authorization'] = 'Bearer ' + token;
    const res = await fetch(BASE + pathname, { headers: h, signal: AbortSignal.timeout(60000) });
    let data; try { data = JSON.parse(await res.text()); } catch (e) { data = null; }
    return { status: res.status, data };
}

function ultimaJson(texto) {
    // eslint-disable-next-line no-control-regex -- quita los colores de la bitácora del contenedor
    const lineas = String(texto).split('\n').map(l => l.replace(/\x1b\[[0-9;]*m/g, '').trim()).filter(Boolean).reverse();
    for (const l of lineas) { try { return JSON.parse(l); } catch (e) { /* sigue */ } }
    throw new Error('sin JSON en la salida: ' + String(texto).slice(-200));
}

// La inspección corre DENTRO del contenedor (la carpeta de datos es de su usuario)
function inspeccionar(conRestauracion) {
    const guion = fs.readFileSync(path.join(__dirname, 'qa-backup.js'));
    const contenedor = process.env.QA_CONTAINER || '';
    const env = ['RESTORE=' + (conRestauracion ? '1' : '0')];
    if (contenedor) {
        return ultimaJson(execFileSync('docker', ['exec', '-i'].concat(env.map(e => ['-e', e])).flat().concat([contenedor, 'node', '-']), { input: guion, encoding: 'utf8' }));
    }
    return ultimaJson(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e ' + env[0] + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}

function enMacBook(orden) {
    return execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', process.env.QA_MACBOOK_HOST || 'casasmart', orden], { encoding: 'utf8' });
}

(async () => {
    try {
        const token = A;
        const con = await req('/api/health/full', token);
        const enc = con.data && con.data.encryption;
        check(con.status === 200 && !!enc, '1. /api/health/full responde con el bloque de cifrado (sesión ADMIN)', 'HTTP ' + con.status);
        check(!!enc && enc.backup_encrypted === true && enc.last_backup && enc.last_backup.total >= 1 && enc.last_backup.encrypted === true,
            '2. el último respaldo existe y está cifrado', enc && enc.last_backup ? enc.last_backup.total + ' respaldos, último ' + String(enc.last_backup.file).slice(0, 44) + '…' : 'sin datos');

        const ver = enc && enc.backup_verification;
        const edadMin = ver && ver.ran_at ? Math.round((Date.now() - Date.parse(ver.ran_at)) / 60000) : null;
        check(!!ver && ver.ok === true && Array.isArray(ver.files) && ver.files.length >= 1 && ver.files.every(f => f.ok === true) && edadMin !== null && edadMin >= -5 && edadMin <= 48 * 60,
            '3. la verificación automática está en verde (últimas 48 h, todos los archivos restaurables)', ver ? 'juego ' + ver.set + ', ' + (ver.files || []).length + ' archivos, hace ' + edadMin + ' min' : 'backup_verification ausente: ¿menos de 15 min desde el arranque?');
        check(!!enc && enc.status === 'ok', '4. el bloque de cifrado del estado queda en «ok»', enc ? 'status=' + enc.status : '');
        const sin = await req('/api/health/full', null);
        const encSin = sin.data && sin.data.encryption;
        check(sin.status !== 200 || !encSin || encSin.backup_verification === undefined, '5. sin sesión no se filtra el detalle de la verificación', 'HTTP ' + sin.status);

        const resp = await inspeccionar(true);
        if (resp.error) ko('6. inspección dentro del contenedor', resp.error); else ok('6. inspección dentro del contenedor', resp.juegos.length + ' juegos, ' + resp.archivos + ' archivos, ' + Math.round(resp.bytes / 1024) + ' KB');
        check(resp.juegos.length > 0 && resp.sinManifiesto === 0, '7. todos los juegos tienen manifiesto', resp.juegos.length + ' juegos, ' + resp.sinManifiesto + ' sin manifiesto');
        check(resp.manifiestos.huellasMal === 0 && resp.manifiestos.huellasOk >= resp.archivos && resp.archivos > 0,
            '8. todas las huellas de todos los manifiestos coinciden', resp.manifiestos.huellasOk + ' bien, ' + resp.manifiestos.huellasMal + ' mal' + (resp.manifiestos.detalleMal.length ? ' (' + resp.manifiestos.detalleMal.slice(0, 3).join('; ') + ')' : ''));
        const c = resp.configuracion;
        check(resp.juegos.length <= (c.maxSets || Infinity) && resp.masViejoQueElPlazo === 0 && resp.bytes <= (c.maxBytes || Infinity) && resp.predeploy <= (c.keepPredeploy || Infinity),
            '9. retención en vigor: ' + resp.juegos.length + ' juegos (tope ' + c.maxSets + '), ' + resp.masViejoQueElPlazo + ' fuera de plazo, ' + Math.round(resp.bytes / 1048576 * 10) / 10 + ' MB (tope ' + Math.round(c.maxBytes / 1048576) + ' MB), ' + resp.predeploy + ' predeploy (tope ' + c.keepPredeploy + ')');
        check((resp.permisos.manifiesto & 0o004) === 0o004 && (resp.permisos.estado & 0o004) === 0o004,
            '10. manifiestos y estado son legibles por cualquier usuario (el de sólo lectura de la copia externa)',
            'manifiesto ' + (resp.permisos.manifiesto || 0).toString(8) + ', estado ' + (resp.permisos.estado || 0).toString(8));
        const r = resp.restauracion;
        check(!!r && !!r.maestra && r.maestra.ok && (!r.evento || r.evento.ok),
            '11. restauración REAL con restore-backup.js: descifra, abre, integridad ok y tablas presentes',
            r ? 'maestra ' + (r.maestra && r.maestra.ok ? 'ok (' + Object.entries(r.maestra.filas || {}).map(([k, v]) => k + ':' + v).join(', ') + ')' : 'FALLO ' + (r.maestra && r.maestra.error)) + ' · evento ' + (r.evento ? (r.evento.ok ? 'ok (' + JSON.stringify(r.evento.filas) + ')' : 'FALLO ' + r.evento.error) : 'sin base de evento') : 'sin restauración');
        const masNuevo = resp.juegos[0] && resp.juegos[0].ts;
        const verEstado = resp.estado;
        // v12.44.863: tras un arranque la aplicación hace un respaldo nuevo y lo verifica a los 15 minutos
        // (BACKUP_VERIFY_FIRST_MINUTES). Mientras ese juego sea más joven que el plazo, todavía no puede estar
        // verificado: es «pendiente del arranque», no un fallo (visto al validar 5 minutos después de un
        // despliegue). Pasado el plazo, con 5 minutos de margen, sí cuenta como fallo.
        const aEpoch = ts => { const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(ts || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : NaN; };
        const edadJuegoMin = Number.isFinite(aEpoch(masNuevo)) ? Math.round((Date.now() - aEpoch(masNuevo)) / 60000) : null;
        const verificadoAlDia = !!ver && !!verEstado && verEstado.set === masNuevo && verEstado.ok === true;
        const pendienteDelArranque = !verificadoAlDia && !!verEstado && verEstado.ok === true && edadJuegoMin !== null && edadJuegoMin >= 0 && edadJuegoMin < 20;
        // BLOQUE RETIRADO (v12.44.863): check(!!ver && !!verEstado && verEstado.set === masNuevo && verEstado.ok === true, '12. el juego verificado por la aplicación es el más nuevo que hay', … — exigía lo mismo a los pocos minutos de un arranque.
        check(verificadoAlDia || pendienteDelArranque,
            '12. el juego verificado por la aplicación es el más nuevo que hay (o llegó hace menos de 20 minutos y está pendiente de su primera verificación)',
            verEstado ? 'verificado ' + verEstado.set + ', más nuevo ' + masNuevo + (pendienteDelArranque ? ' (de hace ' + edadJuegoMin + ' min; se verifica a los 15)' : '') : 'sin estado en disco');

        if (process.env.QA_MACBOOK === '1') {
            const dest = (process.env.QA_MACBOOK_DEST || '$HOME/Check_Backups').replace(/^~/, '$HOME');
            let timer = '', servicio = '', copia = '';
            try { timer = enMacBook('systemctl --user is-enabled check-backup-pull.timer; systemctl --user is-active check-backup-pull.timer'); } catch (e) { timer = 'fallo: ' + (e.stderr || e.message); }
            check(/enabled/.test(timer) && /active/.test(timer), '13. MacBook: el temporizador de la copia está activo y habilitado', timer.trim().replace(/\n/g, ', '));
            try { servicio = enMacBook('systemctl --user show check-backup-pull.service -p Result -p ExecMainStatus -p ExecMainExitTimestamp'); } catch (e) { servicio = 'fallo: ' + (e.stderr || e.message); }
            check(/Result=success/.test(servicio) && /ExecMainStatus=0/.test(servicio), '14. MacBook: la última pasada de la copia acabó bien', servicio.trim().replace(/\n/g, ', '));
            try {
                // Dentro del MacBook: juego más nuevo de la copia, comprobación de SU manifiesto, estado del servidor y predeploy
                copia = enMacBook('cd ' + JSON.stringify(dest) + ' 2>/dev/null && m=$(ls -1 check_manifest_*.sha256 2>/dev/null | sort | tail -1) && echo "manifiesto=$m" && echo "huellas_ok=$(sha256sum -c "$m" 2>/dev/null | grep -c ": OK$")" && echo "huellas_mal=$(sha256sum -c "$m" 2>/dev/null | grep -vc ": OK$")" && echo "lineas=$(wc -l < "$m")" && echo "estado_ok=$(grep -o \'"ok": *[a-z]*\' check_verify_status.json 2>/dev/null | head -1 | grep -o \'[a-z]*$\')" && echo "predeploy=$(ls -d predeploy-* 2>/dev/null | wc -l)" && echo "juegos=$(ls -1 check_manifest_*.sha256 2>/dev/null | wc -l)"');
            } catch (e) { copia = 'fallo: ' + (e.stderr || e.message); }
            const dato = k => { const m = new RegExp('^' + k + '=(.*)$', 'm').exec(copia); return m ? m[1].trim() : null; };
            const tsMac = (dato('manifiesto') || '').replace(/^check_manifest_/, '').replace(/\.sha256$/, '');
            check(!!tsMac && tsMac === masNuevo, '15. MacBook: la copia está al día (su juego más nuevo es el del servidor)', 'MacBook ' + tsMac + ' · servidor ' + masNuevo);
            check(dato('huellas_mal') === '0' && parseInt(dato('huellas_ok') || '0', 10) === parseInt(dato('lineas') || '0', 10) && parseInt(dato('lineas') || '0', 10) > 0,
                '16. MacBook: las huellas del juego más nuevo coinciden ALLÍ', (dato('huellas_ok') || '?') + ' bien de ' + (dato('lineas') || '?') + ' líneas');
            check(dato('estado_ok') === 'true' && dato('predeploy') === '0', '17. MacBook: llegó el estado del servidor (en verde) y no hay carpetas predeploy en la copia',
                'estado ok=' + dato('estado_ok') + ', predeploy=' + dato('predeploy') + ', ' + (dato('juegos') || '?') + ' juegos');
        }
    } catch (e) {
        ko('inesperado', e.message);
    }
    const bien = results.filter(r => r.startsWith('PASS')).length;
    console.log('\n→ Respaldos en vivo: ' + bien + '/' + results.length + ' bien');
    console.log((bien === results.length ? '✅' : '❌') + ' Validación de respaldos: ' + bien + '/' + results.length);
    process.exit(bien === results.length ? 0 : 1);
})();
