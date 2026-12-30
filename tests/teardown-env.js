// v12.44.859 (auditoría 2026-12-28, Fase 4): corre UNA vez, al terminar toda la suite
// (globalTeardown de package.json). Borra la carpeta de datos temporal que tests/setup-env.js puso
// por defecto —solo si lleva su marca: si quien lanza la suite fijó su propia DATA_PATH, o si la
// pasada anterior se interrumpió y quedó la carpeta, aquí no se toca más que esa carpeta temporal.
// Nota: los workers de jest son procesos aparte, así que la ruta no se puede pasar por una variable
// de entorno; se vuelve a calcular con la misma función.
module.exports = function () {
    const fs = require('fs');
    const path = require('path');
    const { carpetaDatosPorDefecto } = require('./setup-env.js');
    const carpeta = carpetaDatosPorDefecto();
    if (!fs.existsSync(path.join(carpeta, '.carpeta-de-pruebas'))) return;
    try {
        fs.rmSync(carpeta, { recursive: true, force: true });
    } catch (e) {
        console.warn('⚠ No se pudo borrar la carpeta temporal de la suite:', carpeta, e.message);
    }
};
