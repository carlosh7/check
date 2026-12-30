/**
 * trust-proxy.js — a quién se le cree cuando se calcula la dirección del cliente (`req.ip`) — v12.44.860
 * (auditoría 2026-12-28, hallazgo A34, visto en la validación en vivo de la Fase 4).
 *
 * Qué pasaba: el servidor confiaba en UN salto (`app.set('trust proxy', 1)`, el nginx del propio servidor).
 * Pero por delante de ese nginx está Cloudflare: lo que el nginx ve es el NODO de Cloudflare, y ése era
 * el «cliente» para la aplicación. Como Cloudflare reparte las peticiones entre varios nodos, en producción:
 *   - los topes POR DIRECCIÓN se repartían entre 4–5 cubos (el del acceso, de 10 por minuto, casi no
 *     protegía: doce intentos seguidos pasaron todos);
 *   - la auditoría guardaba direcciones de Cloudflare en lugar de la del visitante.
 *
 * A quién se le cree ahora (Express recorre la cadena de derecha a izquierda y se detiene en la primera
 * dirección NO fiable):
 *   1. el primer salto —la conexión que entra— sólo si es la red propia: el proxy inverso del servidor
 *      (su puerto se publica sólo en 127.0.0.1) o la puerta de enlace de Docker (redes privadas y local);
 *   2. los saltos siguientes sólo si son nodos de Cloudflare (sus rangos publicados).
 *   Todo lo demás es el visitante. Una cabecera X-Forwarded-For falsificada queda a la izquierda del
 *   visitante y nunca se llega a consultar; alguien de la red local que la falsifique tampoco sale ganando,
 *   porque las redes privadas sólo valen para el primer salto.
 *
 * Configuración (entorno):
 *   TRUSTED_PROXY_CIDRS  — sustituye la lista de Cloudflare por otros rangos (separados por coma), si algún
 *                          día se cambia de red de distribución.
 *   TRUST_PROXY_REFRESH — «0» desactiva la renovación de la lista de Cloudflare al arrancar.
 * Si Cloudflare cambia sus rangos y no hay salida a Internet, queda la lista incluida aquí (2026-12-30).
 */
const net = require('net');

// Redes propias: sólo para la conexión que entra (índice 0 de la cadena).
const REDES_PROPIAS = [
    '127.0.0.0/8', '::1/128',
    '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16',
    'fc00::/7', 'fe80::/10'
];

// https://www.cloudflare.com/ips/ — tal como estaban el 2026-12-30.
const CLOUDFLARE_INCLUIDOS = [
    '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
    '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
    '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
    '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
    '2a06:98c0::/29', '2c0f:f248::/32'
];

function cargarRangos(rangos) {
    const lista = new net.BlockList();
    const invalidos = [];
    const validos = [];
    for (const entrada of rangos) {
        const partes = String(entrada).trim().split('/');
        const ip = partes[0];
        const familia = net.isIP(ip);
        const maxBits = familia === 6 ? 128 : 32;
        const bits = partes.length === 2 ? Number(partes[1]) : maxBits;
        if ((familia === 4 || familia === 6) && partes.length <= 2 && Number.isInteger(bits) && bits >= 0 && bits <= maxBits) {
            try {
                lista.addSubnet(ip, bits, familia === 6 ? 'ipv6' : 'ipv4');
                validos.push(ip + '/' + bits);
                continue;
            } catch (e) { /* cae abajo como inválido */ }
        }
        invalidos.push(entrada);
    }
    return { lista, validos, invalidos };
}

function enLista(objeto, direccion) {
    // ::ffff:a.b.c.d (IPv4 mapeada, lo habitual en un listener dual) se prueba como IPv4
    const ip = String(direccion || '').replace(/^::ffff:/i, '');
    const familia = net.isIP(ip);
    if (!familia) return false;
    try {
        return objeto.lista.check(ip, familia === 6 ? 'ipv6' : 'ipv4');
    } catch (e) {
        return false;
    }
}

const PROPIO = cargarRangos(REDES_PROPIAS);
// La red de distribución: la fijada con TRUSTED_PROXY_CIDRS o, si no, la de Cloudflare incluida aquí.
const FIJADA = String(process.env.TRUSTED_PROXY_CIDRS || '').split(',').map(s => s.trim()).filter(Boolean);
let distribucion = cargarRangos(FIJADA.length ? FIJADA : CLOUDFLARE_INCLUIDOS);

function rangosDeDistribucion() {
    return distribucion.validos.slice();
}

// La función de confianza de Express: (dirección, índice). El índice 0 es la conexión que entra.
function trustProxy(direccion, indice) {
    if (indice === 0) return enLista(PROPIO, direccion);
    return enLista(distribucion, direccion);
}

// Renueva la lista de distribución desde las direcciones publicadas por Cloudflare. No bloquea el arranque:
// si falla (sin salida a Internet, timeout, lista rara) se queda la incluida.
async function renovarRangosCloudflare() {
    if (process.env.TRUSTED_PROXY_CIDRS) return { renovado: false, motivo: 'lista fijada por TRUSTED_PROXY_CIDRS' };
    if (process.env.TRUST_PROXY_REFRESH === '0') return { renovado: false, motivo: 'desactivado' };
    const descargar = async (url) => {
        const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { Accept: 'text/plain' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return (await r.text()).split('\n').map(s => s.trim()).filter(Boolean);
    };
    try {
        const [v4, v6] = await Promise.all([descargar('https://www.cloudflare.com/ips-v4'), descargar('https://www.cloudflare.com/ips-v6')]);
        if (v4.length < 5 || v6.length < 2) throw new Error('lista demasiado corta (' + v4.length + ' IPv4, ' + v6.length + ' IPv6)');
        const candidatos = cargarRangos(v4.concat(v6));
        if (candidatos.invalidos.length) throw new Error('entradas que no son rangos: ' + candidatos.invalidos.slice(0, 3).join(', '));
        distribucion = candidatos;
        return { renovado: true, ipv4: v4.length, ipv6: v6.length };
    } catch (e) {
        return { renovado: false, motivo: e.message };
    }
}

module.exports = { trustProxy, renovarRangosCloudflare, rangosDeDistribucion, CLOUDFLARE_INCLUIDOS, REDES_PROPIAS, _interna: { enLista, cargarRangos } };
