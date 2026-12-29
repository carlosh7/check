/**
 * Utilidad única para obtener la IP del cliente (v12.44.854, auditoría 2026-12-28, A7)
 *
 * Antes cada módulo leía a mano la cabecera X-Forwarded-For, que la escribe el
 * CLIENTE y puede falsearse a placer ("IP falseable en la evidencia"): la
 * bitácora de auditoría y el consentimiento (Ley 1581) podían quedar apuntando
 * a una IP inventada. Express ya resuelve req.ip correctamente cuando la app
 * declara 'trust proxy' (server.js): por eso NUNCA se vuelve a leer la cabecera
 * a mano y toda evidencia de IP pasa por esta función.
 */

// v12.44.854 (auditoría 2026-12-28, A7): IP real de la conexión. req.ip la calcula
// Express (con 'trust proxy' declarado usa la cabecera que añade el proxy de confianza,
// no la del cliente); si no existiera, se cae a la dirección del socket TCP.
function clientIp(req) {
    return req.ip || (req.socket && req.socket.remoteAddress) || '';
}

module.exports = { clientIp };
