/**
 * A quién se le cree al calcular la dirección del cliente (v12.44.860 — auditoría 2026-12-28, hallazgo A34).
 *
 * Visto en la validación EN VIVO de la Fase 4: el servidor confiaba en un solo salto (su nginx) y, como por
 * delante está Cloudflare, la aplicación veía el NODO de Cloudflare como cliente. Doce intentos seguidos de
 * acceso pasaron todos (el tope de 10 por minuto y dirección se repartía entre 4–5 nodos) y la auditoría
 * guardaba direcciones de Cloudflare.
 *
 * Cada caso simula la conexión que entra (lo que ve el servidor) y la cabecera X-Forwarded-For que le llega,
 * y pregunta la dirección del cliente con la MISMA función que usa Express (proxy-addr).
 */
const proxyaddr = require('proxy-addr');

const MOD = '../src/middleware/trust-proxy';

function clienteSegun(trustProxy, conexion, xff) {
    const req = { connection: { remoteAddress: conexion }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } };
    return String(proxyaddr(req, trustProxy)).replace(/^::ffff:/i, '');
}

let modulo;
beforeEach(() => {
    delete process.env.TRUSTED_PROXY_CIDRS;
    delete process.env.TRUST_PROXY_REFRESH;
    jest.resetModules();
    modulo = require(MOD);
});

describe('A34: la dirección del cliente es la del visitante, no la de Cloudflare', () => {
    test('1. conexión directa (desarrollo): la dirección de la conexión', () => {
        expect(clienteSegun(modulo.trustProxy, '127.0.0.1')).toBe('127.0.0.1');
        expect(clienteSegun(modulo.trustProxy, '186.29.180.23')).toBe('186.29.180.23'); // una conexión que no es de confianza, tal cual
    });

    test('2. ensayo en Docker sin cabecera: la puerta de enlace del contenedor (como hasta ahora)', () => {
        expect(clienteSegun(modulo.trustProxy, '::ffff:172.21.0.1')).toBe('172.21.0.1');
    });

    test('3. PRODUCCIÓN: nginx del servidor → nodo de Cloudflare → visitante. Sale el visitante', () => {
        // antes del arreglo: 172.69.132.229 (el nodo de Cloudflare)
        expect(clienteSegun(modulo.trustProxy, '::ffff:172.21.0.1', '186.29.180.23, 172.69.132.229')).toBe('186.29.180.23');
    });

    test('4. producción con la cabecera falsificada por el visitante: lo fingado queda a la izquierda y no se consulta', () => {
        expect(clienteSegun(modulo.trustProxy, '172.21.0.1', '1.2.3.4, 186.29.180.23, 172.69.132.229')).toBe('186.29.180.23');
    });

    test('5. quien entra directo al nginx (sin pasar por Cloudflare) falsificando la cabecera: sale SU dirección real', () => {
        expect(clienteSegun(modulo.trustProxy, '172.21.0.1', '1.2.3.4, 203.0.113.9')).toBe('203.0.113.9');
    });

    test('6. alguien de la red local falsificando la cabecera: las redes privadas sólo valen para el primer salto', () => {
        expect(clienteSegun(modulo.trustProxy, '172.21.0.1', '8.8.8.8, 192.168.2.50')).toBe('192.168.2.50');
    });

    test('7. una dirección «de Cloudflare» puesta en la cabecera por quien no viene de Cloudflare no engaña', () => {
        // el último tramo es la conexión real del atacante; no es de Cloudflare → ahí se para
        expect(clienteSegun(modulo.trustProxy, '172.21.0.1', '186.29.180.23, 172.69.132.229, 203.0.113.9')).toBe('203.0.113.9');
    });

    test('8. visitante con IPv6 tras Cloudflare', () => {
        expect(clienteSegun(modulo.trustProxy, '::ffff:172.21.0.1', '2800:1234:5678::1, 2606:4700::6810:84e5')).toBe('2800:1234:5678::1');
    });

    test('9. con TRUSTED_PROXY_CIDRS se cambia la red de distribución (Cloudflare deja de ser de confianza)', () => {
        process.env.TRUSTED_PROXY_CIDRS = '203.0.113.0/24';
        jest.resetModules();
        const m = require(MOD);
        expect(m.rangosDeDistribucion()).toEqual(['203.0.113.0/24']);
        expect(clienteSegun(m.trustProxy, '172.21.0.1', '186.29.180.23, 172.69.132.229')).toBe('172.69.132.229'); // ya no es de confianza
        expect(clienteSegun(m.trustProxy, '172.21.0.1', '186.29.180.23, 203.0.113.5')).toBe('186.29.180.23'); // la nueva sí
    });

    test('10. la lista incluida es la publicada por Cloudflare (15 IPv4 y 7 IPv6) y las redes propias son privadas', () => {
        expect(modulo.CLOUDFLARE_INCLUIDOS.filter(r => !r.includes(':'))).toHaveLength(15);
        expect(modulo.CLOUDFLARE_INCLUIDOS.filter(r => r.includes(':'))).toHaveLength(7);
        for (const r of modulo.REDES_PROPIAS) {
            const ip = r.split('/')[0];
            const esPrivada = /^127\.|^10\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\.|^169\.254\.|^::1$|^f[cd]|^fe[89ab]/i.test(ip);
            expect([r, esPrivada]).toEqual([r, true]);
        }
    });

    test('11. el servidor usa esta función de confianza (la anterior, de un solo salto, sólo queda como comentario)', () => {
        const server = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
        const activas = server.split('\n').filter(l => /app\.set\('trust proxy'/.test(l) && !/^\s*\/\//.test(l));
        expect(activas).toHaveLength(1);
        expect(activas[0]).toMatch(/app\.set\('trust proxy', trustProxy\)/);
    });
});

describe('A34: renovación de la lista de Cloudflare al arrancar', () => {
    const LISTA_V4 = '173.245.48.0/20\n103.21.244.0/22\n103.22.200.0/22\n103.31.4.0/22\n141.101.64.0/18\n';
    const LISTA_V6 = '2400:cb00::/32\n2606:4700::/32\n';

    afterEach(() => { delete global.fetch; });

    test('12. desactivada con TRUST_PROXY_REFRESH=0: no toca nada', async () => {
        process.env.TRUST_PROXY_REFRESH = '0';
        global.fetch = jest.fn();
        expect(await modulo.renovarRangosCloudflare()).toEqual({ renovado: false, motivo: 'desactivado' });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('13. con lista fijada por TRUSTED_PROXY_CIDRS no se renueva', async () => {
        process.env.TRUSTED_PROXY_CIDRS = '203.0.113.0/24';
        jest.resetModules();
        const m = require(MOD);
        expect(await m.renovarRangosCloudflare()).toEqual({ renovado: false, motivo: 'lista fijada por TRUSTED_PROXY_CIDRS' });
    });

    test('14. renovación correcta: la lista pasa a ser la publicada', async () => {
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, text: async () => (String(url).endsWith('ips-v6') ? LISTA_V6 : LISTA_V4) }));
        const r = await modulo.renovarRangosCloudflare();
        expect(r).toEqual({ renovado: true, ipv4: 5, ipv6: 2 });
        expect(modulo.rangosDeDistribucion()).toHaveLength(7);
    });

    test('15. si la descarga falla o trae basura, se queda la incluida (nunca una lista vacía)', async () => {
        global.fetch = jest.fn(() => Promise.reject(new Error('sin red')));
        expect((await modulo.renovarRangosCloudflare()).renovado).toBe(false);
        expect(modulo.rangosDeDistribucion()).toHaveLength(22);
        global.fetch = jest.fn(url => Promise.resolve({ ok: true, text: async () => 'no es un rango' }));
        expect((await modulo.renovarRangosCloudflare()).renovado).toBe(false);
        expect(modulo.rangosDeDistribucion()).toHaveLength(22);
    });
});

describe('A34: topes por dirección calibrados para una multitud tras una misma dirección', () => {
    const LLAVES = ['RATE_LIMIT_GENERAL_MAX', 'RATE_LIMIT_PUBLIC_MAX', 'OTP_RATE_MAX'];
    afterEach(() => { LLAVES.forEach(k => { delete process.env[k]; }); });

    // Carga el módulo de topes con el entorno dado y devuelve sus valores efectivos por nombre
    function valores(env) {
        jest.resetModules();
        Object.assign(process.env, env);
        const m = require('../src/middleware/rate-limiter');
        const porNombre = m.getRateLimitStatus().limiters.reduce((acc, l) => { acc[l.name] = l; return acc; }, {});
        return { m, porNombre };
    }

    test('16. valores por defecto: holgados para la gente de un evento tras una misma dirección', () => {
        const { m, porNombre } = valores({});
        expect([porNombre.general.max, porNombre.general.windowMs]).toEqual([60000, 15 * 60 * 1000]);
        for (const nombre of ['guests', 'raffles', 'surveys', 'polls']) {
            expect([nombre, porNombre[nombre].max, porNombre[nombre].windowMs]).toEqual([nombre, 2500, 15 * 60 * 1000]);
        }
        expect(m.otpLimitMax()).toBe(200);
    });

    test('17. los topes de caminos que exigen sesión (cubo por usuario) no cambian', () => {
        const { porNombre } = valores({});
        expect(porNombre.auth.max).toBe(50);
        expect(porNombre.uploads.max).toBe(30);
        expect(porNombre.login.max).toBe(10);
        expect(porNombre.apiKeyLimit.max).toBe(1000);
        expect(porNombre.signupStatus.max).toBe(600);
    });

    test('18. se ajustan por entorno; un valor inservible deja el de por defecto (nunca cero)', () => {
        const a = valores({ RATE_LIMIT_GENERAL_MAX: '12345', RATE_LIMIT_PUBLIC_MAX: '700', OTP_RATE_MAX: '40' });
        expect([a.porNombre.general.max, a.porNombre.guests.max, a.porNombre.surveys.max, a.porNombre.raffles.max, a.porNombre.polls.max, a.m.otpLimitMax()])
            .toEqual([12345, 700, 700, 700, 700, 40]);
        const b = valores({ RATE_LIMIT_GENERAL_MAX: '0', RATE_LIMIT_PUBLIC_MAX: 'abc', OTP_RATE_MAX: '-3' });
        expect([b.porNombre.general.max, b.porNombre.guests.max, b.m.otpLimitMax()]).toEqual([60000, 2500, 200]);
    });

    test('19. la ruta de códigos de acreditación usa el tope nuevo (la vieja sólo queda como comentario)', () => {
        const rutas = require('fs').readFileSync(require('path').join(__dirname, '..', 'src/routes/guests.routes.js'), 'utf8');
        const activas = rutas.split('\n').filter(l => /^const otpLimiter = /.test(l));
        expect(activas).toHaveLength(1);
        expect(activas[0]).toMatch(/windowMs: 15 \* 60 \* 1000, max: otpLimitMax\(\)/);
    });
});

describe('A34: el jugador del cuestionario en vivo no sondea cada 1,2 s con el canal de tiempo real conectado', () => {
    const fs = require('fs');
    const FUENTE = fs.readFileSync(require('path').join(__dirname, '..', 'public/js/pages/quiz.js'), 'utf8');

    // Texto de una función declarada en la página (de `function nombre(` al cierre que empieza en columna 0)
    function trozo(nombre) {
        const i = FUENTE.indexOf('\nfunction ' + nombre + '(');
        if (i < 0) throw new Error('no se encontró la función ' + nombre);
        return FUENTE.slice(i + 1, FUENTE.indexOf('\n}\n', i + 1) + 2);
    }
    function constante(nombre) {
        const m = new RegExp('^const ' + nombre + ' = ([^;]+);', 'm').exec(FUENTE);
        if (!m) throw new Error('no se encontró la constante ' + nombre);
        return m[0];
    }

    // Carga las funciones REALES de la página con un reloj fingido, una API que cuenta consultas y un canal fingido
    function arnes(opciones) {
        const consultas = [];
        const canal = { connected: !!opciones.conectado, escuchas: {}, on(ev, fn) { this.escuchas[ev] = fn; }, emit() {}, disconnect() {} };
        const io = opciones.sinLibreria ? undefined : function () { return canal; };
        const api = url => { consultas.push(url); return Promise.resolve({ sessionId: 'sesion-1', version: 1, me: { points: 0 } }); };
        const cuerpo = [
            "const pl = { pin: '1234567', playerId: 'p1', nickname: 'x', st: null, pollId: null, answeredFor: null, avatar: '', lastPoll: 0 };",
            'let socket = null;',
            constante('SONDEO_JUGADOR_MS'),
            constante('SONDEO_SEGURIDAD_MS'),
            trozo('startPlayerPolling'),
            trozo('connectPlayerSocket'),
            trozo('canalJugadorConectado'),
            trozo('fetchPlayerStateOnce'),
            'module.exports = { startPlayerPolling, pl, canal: function () { return socket; }, parar: function () { clearInterval(pl.pollId); pl.pollId = null; } };'
        ].join('\n');
        const module = { exports: {} };
        const nada = () => {};
        new Function('module', 'api', 'io', 'renderPlayerState', 'plClear', 'stopTimers', 'showPlView', 'toast', 'getToken', cuerpo)(module, api, io, nada, nada, nada, nada, nada, () => '');
        return { pagina: module.exports, consultas, canal };
    }
    // Avanza el reloj fingido tic a tic (cada tic = un intervalo del sondeo, 1,2 s), dejando terminar las promesas
    async function tics(n) { for (let i = 0; i < n; i++) await jest.advanceTimersByTimeAsync(1200); }

    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test('20. SIN canal de tiempo real (o sin su librería): sondea en cada tic, como siempre', async () => {
        const sinLibro = arnes({ sinLibreria: true });
        sinLibro.pagina.startPlayerPolling();
        await tics(25);                                   // 30 s
        sinLibro.pagina.parar();
        const caido = arnes({ conectado: false });
        caido.pagina.startPlayerPolling();
        await tics(25);
        caido.pagina.parar();
        expect([sinLibro.consultas.length, caido.consultas.length]).toEqual([25, 25]);
    });

    test('21. CON el canal conectado: una consulta para enlazar y luego sólo la red de seguridad (cada 15 s)', async () => {
        const a = arnes({ conectado: true });
        a.pagina.startPlayerPolling();
        await tics(25);                                   // 30 s
        // tic 1 (enlaza el canal) + la de seguridad hacia el segundo 16,8 → 2 consultas en 30 s (antes: 25)
        expect(a.consultas.length).toBe(2);
        expect(!!a.pagina.canal()).toBe(true);
        await tics(25);                                   // 60 s en total
        expect(a.consultas.length).toBeLessThanOrEqual(5);
    });

    test('22. si el canal se cae, el sondeo vuelve a ser rápido en el siguiente tic', async () => {
        const a = arnes({ conectado: true });
        a.pagina.startPlayerPolling();
        await tics(4);
        expect(a.consultas.length).toBe(1);               // sólo el tic que enlazó
        a.canal.connected = false;
        a.canal.escuchas.disconnect();
        await tics(4);
        expect(a.consultas.length).toBe(5);               // 1 + un consulta por tic
    });

    test('23. cada aviso del canal hace UNA consulta y reinicia el reloj de la red de seguridad', async () => {
        const a = arnes({ conectado: true });
        a.pagina.startPlayerPolling();
        await tics(2);
        expect(a.consultas.length).toBe(1);
        a.canal.escuchas.quiz_state({ sessionId: 'sesion-1' });
        await Promise.resolve(); await Promise.resolve();
        expect(a.consultas.length).toBe(2);               // + la consulta del aviso
        await tics(12);                                   // 14,4 s después del aviso: aún no toca la de seguridad
        expect(a.consultas.length).toBe(2);
        await tics(1);                                    // 15,6 s: toca
        expect(a.consultas.length).toBe(3);
    });

    test('24. el intervalo ya no lleva el 1,2 s escrito a mano dentro del sondeo', () => {
        expect(trozo('startPlayerPolling')).toMatch(/\}, SONDEO_JUGADOR_MS\);\n\}$/);
        expect(trozo('startPlayerPolling')).not.toMatch(/\}, 1200\);/);
    });
});

describe('A34: los avisos en tiempo real del cuestionario salen de verdad (la ruta al servidor de sockets existía)', () => {
    const fs = require('fs');
    const path = require('path');
    const DIR_RUTAS = path.join(__dirname, '..', 'src', 'routes');

    test('25. ninguna ruta del servidor busca el módulo de sockets por una carpeta que no existe', () => {
        // El archivo del cuestionario decía require('../../socket') desde su nacimiento (v12.44.829): el aviso
        // fallaba en silencio («no bloquea») y la partida parecía en vivo sólo porque todos sondeaban cada 1,2 s.
        const rotas = [];
        for (const f of fs.readdirSync(DIR_RUTAS).filter(n => n.endsWith('.js'))) {
            const src = fs.readFileSync(path.join(DIR_RUTAS, f), 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'); // sin comentarios
            for (const m of src.matchAll(/require\((['"])([./]*socket)\1\)/g)) {
                try { require.resolve(m[2], { paths: [DIR_RUTAS] }); } catch (e) { rotas.push(f + ': ' + m[0]); }
            }
        }
        expect(rotas).toEqual([]);
    });

    test('26. el avisador del cuestionario, la expulsión, la entrada de jugador y las reacciones usan la ruta buena', () => {
        const src = fs.readFileSync(path.join(DIR_RUTAS, 'quizzes.routes.js'), 'utf8');
        const activas = src.split('\n').filter(l => !/^\s*\/\//.test(l));
        const rutas = activas.join('\n').match(/require\((['"])([./]*socket)\1\)/g) || [];
        expect(rutas).toHaveLength(4);
        for (const r of rutas) expect(r).toBe("require('../socket')");
    });
});
