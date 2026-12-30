/**
 * La lista de eventos del panel: un evento borrado NO debe reaparecer (v12.44.859 — auditoría 2026-12-28,
 * hallado en el ensayo de la Fase 4, con navegador real).
 *
 * Qué pasaba: el panel (app.js, _loadEventsWithService) guarda la lista 30 s. Pasado ese tiempo volvía a
 * pedir la lista a EventService SIN forzar, y EventService devolvía SU propia copia, que no caducaba nunca
 * y de la que el borrado no quitaba nada. Resultado reproducido: se borra un evento (el servidor lo
 * elimina), se vuelve a «Mis eventos» y el evento borrado vuelve a estar en la lista hasta pulsar F5.
 * Lo mismo dejaba fuera lo cambiado desde otro equipo o usuario.
 *
 * Arreglo: (1) el panel, cuando su copia ya no vale, vuelve a pedir SIEMPRE al servidor;
 *          (2) la copia de EventService caduca a los 30 s, por si otro código la usa.
 *
 * EventService es un módulo ES de navegador (importa ApiService, State y Toast): aquí se quitan los
 * imports y se le entregan sustitutos como parámetros, que es lo que esos nombres significan dentro.
 */
const fs = require('fs');
const path = require('path');
const RAIZ = path.join(__dirname, '..');

function cargarEventService(servidor) {
    const llamadas = { lista: 0 };
    const ApiServiceInstance = { getEvents: async function () { llamadas.lista++; return servidor(); } };
    const AppStateManager = { _eventos: null, set: function (k, v) { if (k === 'events') this._eventos = v; }, get: function () { return this._eventos; } };
    const ToastManager = { success() {}, error() {} };
    let src = fs.readFileSync(path.join(RAIZ, 'public/js/modules/services/EventService.js'), 'utf8');
    src = src.replace(/^import .*$/gm, '').replace(/^export const EventServiceInstance = .*$/m, '').replace(/^export default .*$/m, '');
    const factory = new Function('ApiServiceInstance', 'AppStateManager', 'ToastManager', 'module', src + '\nmodule.exports = { EventService };');
    const mod = { exports: {} };
    factory(ApiServiceInstance, AppStateManager, ToastManager, mod);
    const { EventService } = mod.exports;
    return { servicio: new EventService(), llamadas, AppStateManager };
}

let reloj = 0;
beforeEach(() => { reloj = 1700000000000; jest.spyOn(Date, 'now').mockImplementation(() => reloj); });
afterEach(() => jest.restoreAllMocks());

describe('La copia de la lista de eventos en EventService caduca (v12.44.859)', () => {
    test('1. dentro de los 30 s no vuelve a pedir; a los 30 s sí, y devuelve lo que diga el servidor', async () => {
        let enServidor = [{ id: 'a', name: 'Uno' }, { id: 'b', name: 'Dos' }];
        const { servicio, llamadas } = cargarEventService(() => enServidor);
        const primera = await servicio.getAll();
        expect(primera.map(e => e.id)).toEqual(['a', 'b']);
        expect(llamadas.lista).toBe(1);

        reloj += 10000;
        enServidor = [{ id: 'a', name: 'Uno' }]; // «b» se borró en el servidor
        expect((await servicio.getAll()).map(e => e.id)).toEqual(['a', 'b']); // aún caliente: copia del panel
        expect(llamadas.lista).toBe(1);

        reloj += 21000; // ya pasaron 31 s
        const trasCaducar = await servicio.getAll();
        expect(llamadas.lista).toBe(2);           // volvió a preguntar…
        expect(trasCaducar.map(e => e.id)).toEqual(['a']); // …y el borrado ya no sale
    });

    test('2. con fuerza siempre pregunta al servidor', async () => {
        const { servicio, llamadas } = cargarEventService(() => [{ id: 'a' }]);
        await servicio.getAll(); await servicio.getAll(true); await servicio.getAll(true);
        expect(llamadas.lista).toBe(3);
    });

    test('3. una lista vacía del servidor se guarda como vacía: no resucita la anterior', async () => {
        let enServidor = [{ id: 'a' }];
        const { servicio, llamadas, AppStateManager } = cargarEventService(() => enServidor);
        await servicio.getAll();
        enServidor = []; // se borró el último evento
        expect(await servicio.getAll(true)).toEqual([]);
        expect(AppStateManager.get('events')).toEqual([]);
        reloj += 1000;
        expect(await servicio.getAll()).toEqual([]); // caliente y vacía
        expect(llamadas.lista).toBe(2);
    });

    test('4. clearCache también reinicia el reloj', async () => {
        const { servicio, llamadas } = cargarEventService(() => [{ id: 'a' }]);
        await servicio.getAll();
        reloj += 1000;
        servicio.clearCache();
        await servicio.getAll();
        expect(llamadas.lista).toBe(2);
    });
});

describe('El panel vuelve a pedir la lista al servidor cuando su copia ya no vale (v12.44.859)', () => {
    test('app.js llama a getAll con fuerza; la línea antigua queda sólo como comentario', () => {
        const app = fs.readFileSync(path.join(RAIZ, 'public/js/app.js'), 'utf8');
        const activas = app.split('\n').filter(l => /EventServiceInstance\.getAll\(/.test(l) && !/^\s*\/\//.test(l));
        expect(activas).toHaveLength(1);
        expect(activas[0]).toMatch(/EventServiceInstance\.getAll\(true\)/);
    });
});
