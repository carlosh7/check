// Entorno de pruebas del limitador de peticiones.
// En producción NADIE queda exento por defecto: el contenedor recibe todas las peticiones desde la
// puerta de enlace de Docker (una IP privada), así que una exención "automática" de redes privadas
// apagaría el limitador para todo el mundo. En la suite de tests las peticiones salen de 127.0.0.1
// (supertest), así que aquí se exime explícitamente esa dirección.
process.env.RATE_LIMIT_EXEMPT_CIDRS = process.env.RATE_LIMIT_EXEMPT_CIDRS || '127.0.0.1/32,::1/128';

// v12.44.859 (auditoría 2026-12-28, Fase 4): la suite tiene que bastarse sola. Este archivo corre
// antes de CADA prueba (setupFiles de package.json), así que ningún test necesita acordarse.
//   1. En un clon limpio no hay .env: sin JWT_SECRET, src/security/jwt.js mata el proceso al
//      cargarse (process.exit(1)) y la suite entera muere en el arranque. Valores de PRUEBA por
//      defecto, solo si la variable no viene puesta. No son el secreto de nadie.
//   2. Si nadie fija DATA_PATH, las pruebas corrían sobre data/ del repositorio: la base de
//      desarrollo del dueño (sus eventos, sus registros). La carpeta por defecto pasa a ser
//      temporal; tests/teardown-env.js la borra al terminar toda la suite.
//      Para lanzar varias suites a la vez, fija una DATA_PATH distinta para cada una.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-suite-de-pruebas-f4a1c9e7b3d58602c1de94a7f0b63528';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'f4a1c9e7b3d58602c1de94a7f0b63528f4a1c9e7b3d58602c1de94a7f0b63528';

// Misma ruta para todos los procesos de una pasada (los workers de jest corren en paralelo) y para
// el borrado final: depende de la carpeta del repositorio, no del momento del arranque.
function carpetaDatosPorDefecto() {
    const raiz = path.resolve(__dirname, '..');
    return path.join(os.tmpdir(), 'check-suite-' + crypto.createHash('sha1').update(raiz).digest('hex').slice(0, 12));
}

if (!process.env.DATA_PATH) {
    const carpeta = carpetaDatosPorDefecto();
    fs.mkdirSync(carpeta, { recursive: true });
    // La marca dice "esta carpeta la puso la suite": el borrado final no toca ninguna sin ella.
    fs.writeFileSync(path.join(carpeta, '.carpeta-de-pruebas'), 'Carpeta temporal de la suite de pruebas de Check Pro. Se puede borrar.\n');
    process.env.DATA_PATH = carpeta;
}

module.exports = { carpetaDatosPorDefecto };
