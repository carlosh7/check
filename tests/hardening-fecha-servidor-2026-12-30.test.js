/**
 * El servidor no depende de su zona horaria para pintar ni interpretar las fechas de los eventos
 * (v12.44.863 — auditoría 2026-12-28, hallazgos A39-servidor, A40 y A41, con ampliación de
 * 2026-12-30 por las fechas con hora guardadas SIN zona).
 *
 * Producción corre en UTC sin TZ: un día sin hora («2027-02-14») se volvía
 * «DTSTART:20270214T000000Z» = 13 de febrero a las 7 p.m. en Colombia (el calendario del
 * invitado lo pone el día 13); un evento a las 8 p.m. de Bogotá se pintaba como 2/3/2027 en
 * chat, recibo de pago, certificados y difusión; Google Calendar iba con America/Mexico_City;
 * y una hora sin zona («2026-09-11T18:00») se entendía como 18:00 UTC = 1 p.m. de Colombia.
 * Todo pasa ahora por src/utils/fecha.js y la zona APP_TIMEZONE (defecto America/Bogota).
 *
 * Este test NO toca la base de datos: src/utils/fecha.js es un módulo puro.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fecha = require('../src/utils/fecha');

const FECHA_JS = path.join(__dirname, '..', 'src', 'utils', 'fecha.js');
const DIR_SRC = path.join(__dirname, '..', 'src');
const RUTA_ICS = path.join(DIR_SRC, 'routes', 'public.routes.js');

// Archivos cuyo contenido activo se barre en la prueba 9 (los que toca este paquete)
const ARCHIVOS_TOCADOS = [
    'routes/public.routes.js',
    'routes/google.routes.js',
    'routes/guests.routes.js',
    'routes/payments.routes.js',
    'routes/certificates.routes.js',
    'routes/intelligence.routes.js',
    'routes/import.routes.js',
    'routes/raffles.routes.js',
    'chatbot/engine.js',
    'utils/webhooks.js'
].map(r => path.join(DIR_SRC, r));

const DIA = '2027-02-14';                                  // domingo
const INSTANTE_8PM_BOGOTA = '2027-03-02T01:00:00.000Z';    // 1 de marzo, 8 p.m. de Bogotá
const OPCIONES_LARGAS = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
const HORA_SIN_ZONA = '2026-09-11T18:00';                  // Matrimonio de cami: 6 p.m. de Colombia

// Guion que corre un proceso hijo con otra TZ: devuelve lo que el módulo pinta allá
const REQUERIR = 'const f = require(' + JSON.stringify(FECHA_JS) + ');';
function enZonaHija(tz, expresion) {
    const r = spawnSync(process.execPath, ['-e', REQUERIR + ' console.log(' + expresion + ');'], {
        env: { ...process.env, TZ: tz, APP_TIMEZONE: 'America/Bogota' },
        encoding: 'utf8'
    });
    if (r.status !== 0) throw new Error('Proceso hijo falló en TZ=' + tz + ' → ' + r.stderr);
    return r.stdout.trim();
}

// Línea ACTIVA: no es comentario (los «BLOQUE RETIRADO» viejos quedan comentados y no cuentan)
const lineasActivas = texto => texto.split('\n').filter(l => !/^\s*\/\//.test(l));

// Una línea activa contiene un patrón?
function hayActivaCon(ruta, patron) {
    const activas = lineasActivas(fs.readFileSync(ruta, 'utf8'));
    return activas.some(l => l.includes(patron));
}

// Recorrido recursivo de src/ para el barrido de America/Mexico_City
function recorrer(dir, acc = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const ruta = path.join(dir, e.name);
        if (e.isDirectory()) recorrer(ruta, acc);
        else acc.push(ruta);
    }
    return acc;
}

describe('A39-servidor/A40/A41: la zona horaria de la aplicación', () => {
    const antes = { APP_TIMEZONE: process.env.APP_TIMEZONE, TZ: process.env.TZ };
    afterEach(() => {
        if (antes.APP_TIMEZONE === undefined) delete process.env.APP_TIMEZONE; else process.env.APP_TIMEZONE = antes.APP_TIMEZONE;
        if (antes.TZ === undefined) delete process.env.TZ; else process.env.TZ = antes.TZ;
    });

    test('1. por defecto es America/Bogota', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.zonaHorariaApp()).toBe('America/Bogota');
    });

    test('1b. con APP_TIMEZONE se respeta la que se configura', () => {
        process.env.APP_TIMEZONE = 'Europe/Madrid';
        expect(fecha.zonaHorariaApp()).toBe('Europe/Madrid');
    });

    test('1c. un valor inválido vuelve al defecto (y recorta espacios)', () => {
        process.env.APP_TIMEZONE = 'America/No_Existe';
        expect(fecha.zonaHorariaApp()).toBe('America/Bogota');
        process.env.APP_TIMEZONE = '  America/Bogota  ';
        expect(fecha.zonaHorariaApp()).toBe('America/Bogota');
    });

    test('2. un día sin hora se pinta IGUAL con el proceso en UTC, en UTC+14 o en Anchorage', () => {
        delete process.env.APP_TIMEZONE;
        const corta = fecha.formatearFecha(DIA);
        const larga = fecha.formatearFecha(DIA, OPCIONES_LARGAS);
        expect(corta).toBe('14/2/2027');
        expect(larga).toBe('domingo, 14 de febrero de 2027');
        const guion = "JSON.stringify([f.formatearFecha('2027-02-14'), f.formatearFecha('2027-02-14', {weekday:'long', day:'numeric', month:'long', year:'numeric'})])";
        for (const tz of ['UTC', 'Pacific/Kiritimati', 'America/Anchorage']) {
            expect(JSON.parse(enZonaHija(tz, guion))).toEqual([corta, larga]);
        }
    });

    test('3. las 8 p.m. de Bogotá del 1 de marzo se pinta «1/3/2027» (con UTC salía «2/3/2027», comportamiento viejo)', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.formatearFecha(INSTANTE_8PM_BOGOTA)).toBe('1/3/2027');
        expect(fecha.formatearFecha(INSTANTE_8PM_BOGOTA, {}, 'UTC')).toBe('2/3/2027');
    });

    test('4. valor vacío, null y basura devuelven cadena vacía (en formatearFechaHora undefined es «ahora» por su parámetro por defecto)', () => {
        for (const v of ['', null, 'basura']) {
            expect(fecha.formatearFecha(v)).toBe('');
            expect(fecha.formatearFechaHora(v)).toBe('');
        }
        expect(fecha.formatearFecha(undefined)).toBe('');
        // formatearFechaHora(undefined) activa el valor por defecto (ahora): igual que llamarla sin argumentos
        expect(fecha.formatearFechaHora(undefined)).toBe(fecha.formatearFechaHora());
    });

    test('5. la medianoche de Bogotá del 2027-02-14 es el instante 05:00Z, también desde TZ=UTC y UTC+14', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.inicioEnZona(DIA).toISOString()).toBe('2027-02-14T05:00:00.000Z');
        for (const tz of ['UTC', 'Pacific/Kiritimati']) {
            expect(enZonaHija(tz, "f.inicioEnZona('2027-02-14').toISOString()")).toBe('2027-02-14T05:00:00.000Z');
        }
    });

    test('6. aRfc3339 conserva lo que ya trae zona, convierte la hora sin zona y descarta el día sin hora', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.aRfc3339('2027-03-01T19:00:00.000Z')).toBe('2027-03-01T19:00:00.000Z');
        expect(fecha.aRfc3339('2027-03-01T12:00:00-03:00')).toBe('2027-03-01T12:00:00-03:00');
        expect(fecha.aRfc3339('2027-03-01T14:00')).toBe('2027-03-01T14:00:00-05:00');
        expect(fecha.aRfc3339('2027-03-01T14:00:30')).toBe('2027-03-01T14:00:30-05:00');
        expect(fecha.aRfc3339(DIA)).toBe(null);
        expect(fecha.aRfc3339('basura')).toBe(null);
        expect(fecha.aRfc3339('')).toBe(null);
    });

    test('7. fechasDeCalendario: día completo usa { date } con fin exclusivo; hora usa { dateTime } de la app', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.fechasDeCalendario({ date: DIA })).toEqual({ start: { date: '2027-02-14' }, end: { date: '2027-02-15' } });
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: '2027-02-16' }).end).toEqual({ date: '2027-02-17' });
        // «tal cual»: lo que trae Z se devuelve sin tocar
        expect(fecha.fechasDeCalendario({ date: INSTANTE_8PM_BOGOTA })).toEqual({
            start: { dateTime: INSTANTE_8PM_BOGOTA, timeZone: 'America/Bogota' },
            end: { dateTime: INSTANTE_8PM_BOGOTA, timeZone: 'America/Bogota' }
        });
        expect(fecha.fechasDeCalendario({ date: '2027-03-01T19:00:00.000Z', end_date: '2027-03-02T03:00:00.000Z' }).end)
            .toEqual({ dateTime: '2027-03-02T03:00:00.000Z', timeZone: 'America/Bogota' });
        for (const caso of [{ date: DIA }, { date: INSTANTE_8PM_BOGOTA }, { date: '2026-09-11T18:00', end_date: '2026-09-12' }]) {
            expect(JSON.stringify(fecha.fechasDeCalendario(caso))).not.toContain('America/Mexico_City');
        }
    });

    test('8. el .ics de un día sin hora es de día COMPLETO (VALUE=DATE), como debe ser', () => {
        delete process.env.APP_TIMEZONE;
        const ics = fecha.construirIcs({ id: 'e1', name: 'Feria', date: DIA });
        expect(ics).toContain('DTSTART;VALUE=DATE:20270214');
        expect(ics).toContain('DTEND;VALUE=DATE:20270215');
        expect(ics).not.toContain('T000000Z');
        expect(fecha.construirIcs({ id: 'e1', date: DIA, end_date: '2027-02-16' })).toContain('DTEND;VALUE=DATE:20270217');
    });

    test('8b. el .ics de un evento con hora sigue en UTC con Z (fin por defecto +2h, o el end_date)', () => {
        delete process.env.APP_TIMEZONE;
        const conHora = fecha.construirIcs({ id: 'e2', name: 'Gala', date: '2027-03-01T19:00:00.000Z' });
        expect(conHora).toContain('DTSTART:20270301T190000Z');
        expect(conHora).toContain('DTEND:20270301T210000Z');
        expect(fecha.construirIcs({ id: 'e2', date: '2027-03-01T19:00:00.000Z', end_date: '2027-03-01T23:00:00.000Z' }))
            .toContain('DTEND:20270301T230000Z');
        const sinFecha = fecha.construirIcs({ id: 'e3' });
        expect(sinFecha.startsWith('BEGIN:VCALENDAR')).toBe(true);
        expect(sinFecha.endsWith('END:VCALENDAR')).toBe(true);
        expect(sinFecha).toContain('DTSTART:2');
        expect(sinFecha).toContain('DTEND:2');
    });

    test('9. barrido estático: nadie vuelve a pintar la fecha del evento con la zona del proceso', () => {
        const patrones = [
            'new Date(event.date).toLocaleDateString',
            'new Date(event.end_date).toLocaleDateString',
            'new Date(cert.event_date).toLocaleDateString',
            'new Date(txn.event_date).toLocaleDateString'
        ];
        for (const ruta of ARCHIVOS_TOCADOS) {
            for (const p of patrones) {
                expect({ archivo: path.relative(DIR_SRC, ruta), activoCon: p, hay: hayActivaCon(ruta, p) })
                    .toEqual({ archivo: path.relative(DIR_SRC, ruta), activoCon: p, hay: false });
            }
        }
        // La ruta del .ics tampoco vuelve a convertir la fecha del evento con new Date(...)
        expect({ archivo: 'routes/public.routes.js', activoCon: 'new Date(event.date)', hay: hayActivaCon(RUTA_ICS, 'new Date(event.date)') })
            .toEqual({ archivo: 'routes/public.routes.js', activoCon: 'new Date(event.date)', hay: false });
        // Y America/Mexico_City no queda en NINGUNA línea activa de src/ (el módulo nuevo excluido;
        // las líneas viejas comentadas como «BLOQUE RETIRADO» se conservan a propósito)
        const conMexico = recorrer(DIR_SRC)
            .filter(r => path.relative(DIR_SRC, r).replace(/\\/g, '/') !== 'utils/fecha.js')
            .filter(r => hayActivaCon(r, 'America/Mexico_City'))
            .map(r => path.relative(DIR_SRC, r));
        expect(conMexico).toEqual([]);
    });

    test('10. las funciones no lanzan con inputs raros (número, objeto, booleano)', () => {
        for (const raro of [123, {}, true]) {
            expect(() => fecha.esFechaSoloDia(raro)).not.toThrow();
            expect(() => fecha.esFechaHoraSinZona(raro)).not.toThrow();
            expect(() => fecha.partesDeDia(raro)).not.toThrow();
            expect(() => fecha.diaDeCalendario(raro)).not.toThrow();
            expect(() => fecha.formatearFecha(raro)).not.toThrow();
            expect(() => fecha.formatearFechaHora(raro)).not.toThrow();
            expect(() => fecha.inicioEnZona(raro)).not.toThrow();
            expect(() => fecha.aRfc3339(raro)).not.toThrow();
            expect(() => fecha.sumarUnDia(raro)).not.toThrow();
            expect(() => fecha.fechasDeCalendario(raro)).not.toThrow();
            expect(() => fecha.construirIcs(raro)).not.toThrow();
        }
        expect(fecha.formatearFechaHora({})).toBe('');
        expect(fecha.formatearFecha('basura')).toBe('');
    });
});

describe('A39-servidor ampliación: la hora guardada SIN zona es hora de reloj de la aplicación', () => {
    const antes = { APP_TIMEZONE: process.env.APP_TIMEZONE, TZ: process.env.TZ };
    afterEach(() => {
        if (antes.APP_TIMEZONE === undefined) delete process.env.APP_TIMEZONE; else process.env.APP_TIMEZONE = antes.APP_TIMEZONE;
        if (antes.TZ === undefined) delete process.env.TZ; else process.env.TZ = antes.TZ;
    });

    test('11. esFechaHoraSinZona reconoce «AAAA-MM-DDTHH:mm» con segundos/milisegundos opcionales', () => {
        expect(fecha.esFechaHoraSinZona('2026-09-11T18:00')).toBe(true);
        expect(fecha.esFechaHoraSinZona('2026-09-11T18:00:30')).toBe(true);
        expect(fecha.esFechaHoraSinZona('2026-09-11T18:00:30.250')).toBe(true);
        expect(fecha.esFechaHoraSinZona('2027-03-01T19:00:00.000Z')).toBe(false);
        expect(fecha.esFechaHoraSinZona('2027-03-01T19:00:00-05:00')).toBe(false);
        expect(fecha.esFechaHoraSinZona('2027-02-14')).toBe(false);
        expect(fecha.esFechaHoraSinZona('basura')).toBe(false);
        expect(fecha.esFechaHoraSinZona(123)).toBe(false);
    });

    test('12. «2026-09-11T18:00» son las 6 p.m. de Colombia: instante 23:00Z, no las 18:00Z', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.inicioEnZona(HORA_SIN_ZONA).toISOString()).toBe('2026-09-11T23:00:00.000Z');
        expect(fecha.aRfc3339(HORA_SIN_ZONA)).toBe('2026-09-11T18:00:00-05:00');
        expect(fecha.fechasDeCalendario({ date: HORA_SIN_ZONA }).start)
            .toEqual({ dateTime: '2026-09-11T18:00:00-05:00', timeZone: 'America/Bogota' });
    });

    test('13. la medianoche sin zona «2026-09-12T00:30» se pinta 12/9/2026 (en UTC pintaba el 11), en cualquier TZ del proceso', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.formatearFecha('2026-09-12T00:30')).toBe('12/9/2026');
        for (const tz of ['UTC', 'Pacific/Kiritimati', 'America/Anchorage']) {
            expect(enZonaHija(tz, "f.formatearFecha('2026-09-12T00:30')")).toBe('12/9/2026');
            expect(enZonaHija(tz, "f.inicioEnZona('2026-09-11T18:00').toISOString()")).toBe('2026-09-11T23:00:00.000Z');
        }
    });

    test('14. el .ics del evento real «Matrimonio de cami» cae a las 6 p.m. de Colombia (23:00Z), no a la 1 p.m.', () => {
        delete process.env.APP_TIMEZONE;
        const ics = fecha.construirIcs({ id: 'e4', name: 'Matrimonio de cami', date: HORA_SIN_ZONA });
        expect(ics).toContain('DTSTART:20260911T230000Z');
        expect(ics).toContain('DTEND:20260912T010000Z'); // fin por defecto: inicio + 2 horas
    });

    test('15. sumarUnDia da el día siguiente en el mismo formato (mes corto y año nuevo incluidos)', () => {
        expect(fecha.sumarUnDia('2027-02-14')).toBe('2027-02-15');
        expect(fecha.sumarUnDia('2027-02-28')).toBe('2027-03-01');
        expect(fecha.sumarUnDia('2027-12-31')).toBe('2028-01-01');
        expect(fecha.sumarUnDia('2028-02-28')).toBe('2028-02-29'); // 2028 es bisiesto
    });

    test('16. evento de día completo con fecha de fin CON hora: cubre ese día entero (fin exclusivo = día + 1), salvo que acabe justo a medianoche', () => {
        delete process.env.APP_TIMEZONE;
        const icsDe = ev => fecha.construirIcs(Object.assign({ id: 'e' }, ev));
        // fin el 16 a las 6 de la tarde (sin zona): el evento cubre el 14, el 15 y el 16 → termina al empezar el 17
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: '2027-02-16T18:00' }).end).toEqual({ date: '2027-02-17' });
        expect(icsDe({ date: DIA, end_date: '2027-02-16T18:00' })).toContain('DTEND;VALUE=DATE:20270217');
        // fin justo a las 00:00 del 17: acaba al empezar el 17
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: '2027-02-17T00:00' }).end).toEqual({ date: '2027-02-17' });
        // con zona: el día se cuenta en la zona de la aplicación (04:00Z del 17 son las 23:00 del 16 en Bogotá → cubre el 16)
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: '2027-02-17T04:00:00.000Z' }).end).toEqual({ date: '2027-02-17' });
        // 05:00Z del 17 es justo la medianoche del 17 en Bogotá: acaba al empezar el 17
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: '2027-02-17T05:00:00.000Z' }).end).toEqual({ date: '2027-02-17' });
        // fecha de fin inservible: no rompe, cae al día siguiente del inicio
        expect(fecha.fechasDeCalendario({ date: DIA, end_date: 'basura' }).end).toEqual({ date: '2027-02-15' });
    });

    test('17. diaDe: «hoy» y el día de un instante se cuentan en la zona de la aplicación (el día UTC cambia a las 7 p.m. en Colombia)', () => {
        delete process.env.APP_TIMEZONE;
        expect(fecha.diaDe('2027-02-14')).toBe('2027-02-14');            // día sin hora: el mismo
        expect(fecha.diaDe('2026-09-11T18:00')).toBe('2026-09-11');      // hora sin zona: su día de reloj
        expect(fecha.diaDe(INSTANTE_8PM_BOGOTA)).toBe('2027-03-01');     // 8 p.m. del 1 de marzo: para UTC ya era el 2
        expect(fecha.diaDe(new Date('2027-03-02T01:00:00.000Z'))).toBe('2027-03-01');
        expect(fecha.diaDe('2026-12-31T00:01:00.000Z')).toBe('2026-12-30'); // 7:01 p.m. del 30 en Bogotá
        expect(fecha.diaDe(INSTANTE_8PM_BOGOTA, 'UTC')).toBe('2027-03-02'); // con la zona en UTC, el día viejo
        expect(fecha.diaDe('basura')).toBe('');
        expect(fecha.diaDe(null)).toBe('');
        expect(fecha.diaDe('')).toBe('');
        // «hoy» ahora mismo coincide con lo que dice Intl para Bogotá
        const porIntl = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        expect(fecha.diaDe(new Date())).toBe(porIntl);
    });

    test('18. barrido estático: «hoy» ya no se calcula con el día UTC ni con la hora del proceso en encuestas, correo, calendario y recibo', () => {
        const casos = [
            ['routes/surveys.routes.js', "new Date().toISOString().slice(0, 10)"],
            ['routes/email.routes.js', "new Date().toISOString().split('T')[0]"],
            ['utils/email-service.js', "new Date().toISOString().split('T')[0]"],
            ['routes/payments.routes.js', "toLocaleString('es-MX')"],
            ['routes/events.routes.js', 'new Date().getFullYear()'],
            ['routes/events.routes.js', 'new Date().getMonth()']
        ];
        for (const [rel, patron] of casos) {
            expect({ archivo: rel, activoCon: patron, hay: hayActivaCon(path.join(DIR_SRC, rel), patron) })
                .toEqual({ archivo: rel, activoCon: patron, hay: false });
        }
        // y las cuatro cuentas usan el día de la zona de la aplicación
        expect(hayActivaCon(path.join(DIR_SRC, 'routes/surveys.routes.js'), 'diaDe(new Date())')).toBe(true);
        expect(hayActivaCon(path.join(DIR_SRC, 'routes/surveys.routes.js'), 'diaDe(r.submitted_at)')).toBe(true);
        expect(hayActivaCon(path.join(DIR_SRC, 'routes/email.routes.js'), 'const today = diaDe(new Date());')).toBe(true);
        expect(hayActivaCon(path.join(DIR_SRC, 'utils/email-service.js'), 'const today = diaDe(new Date());')).toBe(true);
    });
});
