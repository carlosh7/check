/**
 * Guardia de los routers montados bajo /api/events — auditoría 2026-12-28, hallazgo A22 (v12.44.857).
 *
 * Varias rutas que nacieron PÚBLICAS cuelgan de /api/events: el formulario de registro previo, las
 * encuestas y sus respuestas, las sugerencias, el cupón del registro público y el inicio de la compra
 * con tarjeta. Los routers de eventos (v12.44.848) y de pre-inscripciones (v12.44.856) se montan antes
 * y pedían sesión para TODO lo que pasa por ese prefijo, así que en producción la página pública
 * respondía «Token requerido» a los visitantes en todas ellas.
 *
 * authSalvoRutasPublicas(roles) pide sesión (y rol, si se indica) como hacía authMiddleware, salvo en
 * las rutas de RUTAS_PUBLICAS_EVENTOS, que siguen hacia su router con sus propios validadores y topes.
 * Cualquier router que se monte bajo /api/events DEBE usar este guardia en lugar de authMiddleware.
 */
const { authMiddleware } = require('./auth');

const RUTAS_PUBLICAS_EVENTOS = [
    ['GET', /^\/[^/]+\/surveys$/],                   // encuestas publicadas de un evento (surveys.routes)
    ['POST', /^\/[^/]+\/surveys\/responses$/],        // responder una encuesta (ruta compatible)
    ['GET', /^\/public\/[^/]+$/],                     // ver una encuesta por su id
    ['POST', /^\/public\/[^/]+\/response$/],          // responderla
    ['POST', /^\/[^/]+\/suggestions$/],               // sugerencias del público
    ['GET', /^\/[^/]+\/public\/registration-form$/],  // formulario de registro previo (f4.routes)
    ['POST', /^\/[^/]+\/coupons\/validate$/],         // cupón desde el registro público (payments.routes)
    ['POST', /^\/[^/]+\/checkout$/],                  // iniciar una compra con tarjeta (público por diseño)
    ['POST', /^\/[^/]+\/checkout-session$/]
];

function esRutaPublicaDeEvento(req) {
    return RUTAS_PUBLICAS_EVENTOS.some(([metodo, patron]) => req.method === metodo && patron.test(req.path));
}

function authSalvoRutasPublicas(roles) {
    const auth = authMiddleware(roles);
    return (req, res, next) => (esRutaPublicaDeEvento(req) ? next() : auth(req, res, next));
}

module.exports = { RUTAS_PUBLICAS_EVENTOS, esRutaPublicaDeEvento, authSalvoRutasPublicas };
