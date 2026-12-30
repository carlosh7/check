/**
 * Utilidades de fecha y zona horaria del servidor
 * (v12.44.863 — auditoría 2026-12-28, hallazgos A39-servidor, A40 y A41, con ampliación de
 * 2026-12-30 por las fechas con hora guardadas SIN zona).
 *
 * El servidor de producción corre en UTC sin zona configurada (Intl resuelve "UTC" y no hay
 * TZ ni APP_TIMEZONE). Las fechas de los eventos se guardan de dos formas:
 *   - día sin hora:            "2027-02-14"
 *   - instante con zona:       "2027-03-01T19:00:00.000Z" (1 de marzo, 2 p.m. en Bogotá)
 *   - fecha y hora SIN zona:   "2026-09-11T18:00" (hora de reloj local de la aplicación:
 *                              6 de la tarde de Colombia; `new Date(...)` en un proceso UTC
 *                              la entiende como 18:00 UTC = 1 p.m. en Bogotá, 5 horas antes)
 *
 * Consecuencia: el .ics ponía el evento el día anterior en Colombia, los PDF, certificados,
 * chat y difusiones pintaban el día cambiado, y Google Calendar usaba una zona fija ajena
 * (America/Mexico_City). Este módulo centraliza el formateo y la construcción de rangos para
 * que TODO dependa de la zona de la aplicación y no de la zona del proceso.
 *
 * Sin base de datos, sin logger, sin efectos: funciones puras.
 *
 * @module utils/fecha
 */

'use strict';

// ═══════════════════════════ Zona de la aplicación ═══════════════════════════

/**
 * Zona horaria de la aplicación (nombre IANA): la zona en la que la aplicación entiende las
 * fechas de los eventos en todo lo que arma el servidor (calendario .ics, Google Calendar,
 * PDF, certificados, asistente de chat, difusiones). Se configura con la variable de entorno
 * `APP_TIMEZONE`; si no está, está vacía o no es una zona IANA válida, se usa 'America/Bogota'.
 * @returns {string}
 */
function zonaHorariaApp() {
    const zona = (process.env.APP_TIMEZONE || '').trim();
    if (zona) {
        try {
            // Validación: Intl lanza RangeError si la zona no es IANA válida
            new Intl.DateTimeFormat('es', { timeZone: zona });
            return zona;
        } catch (_) { /* zona inválida: cae al defecto */ }
    }
    return 'America/Bogota';
}

// ═══════════════════════════ Clasificación de valores ═══════════════════════════

/**
 * true SOLO si el valor es un string con forma de día sin hora («AAAA-MM-DD»).
 * @param {*} valor
 * @returns {boolean}
 */
function esFechaSoloDia(valor) {
    return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor);
}

/**
 * true SOLO si el valor es un string con fecha y hora SIN zona («AAAA-MM-DDTHH:mm» con
 * segundos y milisegundos opcionales, sin Z ni desfase). Es una hora de reloj de la zona
 * de la aplicación (p. ej. "2026-09-11T18:00" = 6 de la tarde de Colombia).
 * @param {*} valor
 * @returns {boolean}
 */
function esFechaHoraSinZona(valor) {
    return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(valor);
}

/**
 * Partes numéricas de un día sin hora: { anio, mes, dia }, o null si el valor no es un día sin hora.
 * @param {*} valor
 * @returns {{anio:number, mes:number, dia:number}|null}
 */
function partesDeDia(valor) {
    if (!esFechaSoloDia(valor)) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
    return { anio: Number(m[1]), mes: Number(m[2]), dia: Number(m[3]) };
}

// ════════════════════ Reloj ↔ instante (independiente del proceso) ════════════════════

/**
 * Lee el reloj de un instante DENTRO de una zona dada, sin depender de la zona del proceso.
 * @param {number} instanteMs Milisegundos desde época.
 * @param {string} zona Nombre IANA.
 * @returns {{anio:number, mes:number, dia:number, hora:number, minuto:number, segundo:number}}
 */
function relojEnZona(instanteMs, zona) {
    const partes = new Intl.DateTimeFormat('en-US', {
        timeZone: zona, hour12: false,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(instanteMs));
    const toma = tipo => Number(partes.find(p => p.type === tipo).value);
    return {
        anio: toma('year'), mes: toma('month'), dia: toma('day'),
        hora: toma('hour') % 24, // algún entorno escribe "24" a medianoche
        minuto: toma('minute'), segundo: toma('second')
    };
}

/**
 * Inverso: dado un reloj de pared (año, mes, día, hora...) y una zona, devuelve el INSTANTE
 * real. Se busca el instante cuyo reloj en la zona sea el pedido iterando la corrección de
 * desfase con Intl (2–3 vueltas), NUNCA con new Date(anio, mes-1, dia), que dependería de la
 * zona del proceso.
 * @returns {Date}
 */
function instanteDeReloj(anio, mes, dia, hora, minuto, segundo, zona) {
    const objetivoUTC = Date.UTC(anio, mes - 1, dia, hora, minuto, segundo);
    let instante = new Date(objetivoUTC);
    for (let i = 0; i < 3; i++) {
        const reloj = relojEnZona(instante.getTime(), zona);
        const relojComoUTC = Date.UTC(reloj.anio, reloj.mes - 1, reloj.dia, reloj.hora, reloj.minuto, reloj.segundo);
        const siguiente = new Date(objetivoUTC - (relojComoUTC - instante.getTime()));
        if (siguiente.getTime() === instante.getTime()) break;
        instante = siguiente;
    }
    return instante;
}

/**
 * Instante correcto de CUALQUIER valor de fecha guardado, interpretado en la zona de la
 * aplicación (no en la del proceso):
 *   - día sin hora ("2027-02-14")        → medianoche de ese día en `zona`
 *   - fecha y hora sin zona ("2026-09-11T18:00") → esa hora de reloj en `zona`
 *   - con Z o desfase ("...T19:00:00Z")  → new Date(valor) tal cual
 *   - cualquier otra cosa                → new Date(valor) (inválido si era basura)
 * @param {*} valor
 * @param {string} [zona]
 * @returns {Date}
 */
function instante(valor, zona = zonaHorariaApp()) {
    const z = zona || zonaHorariaApp();
    const p = partesDeDia(valor);
    if (p) return instanteDeReloj(p.anio, p.mes, p.dia, 0, 0, 0, z);
    if (esFechaHoraSinZona(valor)) {
        const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?$/.exec(valor);
        return instanteDeReloj(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0), z);
    }
    return new Date(valor);
}

// ═══════════════════════════ Formateo ═══════════════════════════

/**
 * Fecha de calendario lista para pintarse con timeZone: 'UTC' sin cambiar de día, sea cual
 * sea la zona del proceso: los días sin hora se toman a MEDIODÍA UTC de ese día; cualquier
 * otro valor se pasa tal cual a new Date().
 * @param {*} valor
 * @returns {Date}
 */
function diaDeCalendario(valor) {
    const p = partesDeDia(valor);
    if (p) return new Date(Date.UTC(p.anio, p.mes - 1, p.dia, 12));
    return new Date(valor);
}

/**
 * Formatea la fecha de un evento (día sin hora o con hora, con o sin zona) en el idioma y la
 * zona de la aplicación. Devuelve '' para valor vacío o fecha inválida.
 * @param {*} valor
 * @param {Intl.DateTimeFormatOptions} [opciones]
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @param {string} [locale] Defecto: 'es-ES' (para AAAA-MM-DD puro se puede pasar 'en-CA' y obtener AAAA-MM-DD).
 * @returns {string}
 */
function formatearFecha(valor, opciones = {}, zona = zonaHorariaApp(), locale = 'es-ES') {
    if (valor === '' || valor === null || valor === undefined) return '';
    const z = zona || zonaHorariaApp();
    if (esFechaSoloDia(valor)) {
        // Día sin hora: mediodía UTC + timeZone 'UTC' ⇒ nunca cambia de día
        return diaDeCalendario(valor).toLocaleDateString(locale, { ...opciones, timeZone: 'UTC' });
    }
    // Con hora (con o sin zona): interpretar el reloj en la zona de la aplicación
    const d = instante(valor, z);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(locale, { ...opciones, timeZone: z });
}

/**
 * Formatea un instante con fecha y hora (p. ej. «Generado: …» de los PDF) en la zona de la
 * aplicación. Devuelve '' para fecha inválida. Antes los sellos iban 5 horas atrasados porque
 * usaban new Date().toLocaleString() con la zona del proceso (UTC).
 * @param {Date|string|number} [valor] Defecto: ahora.
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @returns {string}
 */
function formatearFechaHora(valor = new Date(), zona = zonaHorariaApp()) {
    if (valor === null || valor === undefined || valor === '') return '';
    const d = new Date(valor);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('es-CO', { timeZone: zona || zonaHorariaApp() });
}

// ═══════════════════════════ Cálculos sobre días ═══════════════════════════

/**
 * Instante relevante de un valor para lógica del servidor: medianoche del día (sin hora) o
 * la hora de reloj sin zona, ambas en la zona de la aplicación; instantes con zona, tal cual.
 * @param {*} valor
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @returns {Date}
 */
function inicioEnZona(valor, zona = zonaHorariaApp()) {
    return instante(valor, zona);
}

/**
 * Recibe un día sin hora («2027-02-14») y devuelve el día siguiente en el mismo formato
 * («2027-02-15»). Otro valor se devuelve sin tocar.
 * @param {string} valor
 * @returns {string}
 */
function sumarUnDia(valor) {
    const p = partesDeDia(valor);
    if (!p) return valor;
    const base = new Date(Date.UTC(p.anio, p.mes - 1, p.dia, 12));
    base.setUTCDate(base.getUTCDate() + 1);
    const dos = n => String(n).padStart(2, '0');
    return base.getUTCFullYear() + '-' + dos(base.getUTCMonth() + 1) + '-' + dos(base.getUTCDate());
}

// ═══════════════════════════ Google Calendar / RFC 3339 ═══════════════════════════

/**
 * Valor para el campo `dateTime` de la API de Google Calendar:
 *   - si ya trae zona (termina en Z o ±hh:mm) se devuelve tal cual;
 *   - fecha y hora sin zona («2027-03-01T14:00» o con segundos) se interpreta en `zona` y se
 *     devuelve con desfase numérico («2027-03-01T14:00:00-05:00»);
 *   - día sin hora o valor inválido → null (para esos casos el evento va con el campo `date`).
 * @param {*} valor
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @returns {string|null}
 */
function aRfc3339(valor, zona = zonaHorariaApp()) {
    if (typeof valor !== 'string' || !valor.trim()) return null;
    const limpio = valor.trim();
    if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(limpio)) return limpio;
    if (esFechaSoloDia(limpio)) return null;
    const z = zona || zonaHorariaApp();
    const d = instante(limpio, z);
    if (isNaN(d.getTime())) return null;
    const reloj = relojEnZona(d.getTime(), z);
    const relojComoUTC = Date.UTC(reloj.anio, reloj.mes - 1, reloj.dia, reloj.hora, reloj.minuto, reloj.segundo);
    const desfase = relojComoUTC - d.getTime();
    const dos = n => String(n).padStart(2, '0');
    const signo = desfase < 0 ? '-' : '+';
    const absoluto = Math.abs(desfase);
    return dos(reloj.anio) + '-' + dos(reloj.mes) + '-' + dos(reloj.dia) +
        'T' + dos(reloj.hora) + ':' + dos(reloj.minuto) + ':' + dos(reloj.segundo) +
        signo + dos(Math.floor(absoluto / 3600000)) + ':' + dos(Math.floor((absoluto % 3600000) / 60000));
}

/**
 * Día de calendario (AAAA-MM-DD) en la zona de la aplicación del fin de un evento de todo el
 * día. Reglas del fin EXCLUSIVO de Google Calendar y del .ics:
 *   - sin end_date → día siguiente al inicio;
 *   - end_date día sin hora → ese día + 1;
 *   - end_date con hora → ese día + 1 (el evento cubre ese día entero), salvo que la hora sea
 *     justo 00:00 en la zona de la aplicación (termina al empezar el día → ese mismo día).
 * @param {string} inicioDia Día sin hora del inicio («AAAA-MM-DD»).
 * @param {*} endDate
 * @param {string} zona
 * @returns {string}
 */
function diaFinExclusivo(inicioDia, endDate, zona) {
    if (endDate) {
        if (esFechaSoloDia(endDate)) return sumarUnDia(endDate);
        const fin = instante(endDate, zona || zonaHorariaApp());
        if (!isNaN(fin.getTime())) {
            const reloj = relojEnZona(fin.getTime(), zona || zonaHorariaApp());
            const dia = diaDe(endDate, zona);
            // con hora, el evento cubre ese día entero → fin exclusivo = día + 1; si termina justo a
            // las 00:00 de la zona, acaba al empezar el día → ese mismo día
            if (dia) return (reloj.hora === 0 && reloj.minuto === 0 && reloj.segundo === 0) ? dia : sumarUnDia(dia);
        }
    }
    return sumarUnDia(inicioDia);
}

/**
 * Día de calendario («AAAA-MM-DD») de un valor DENTRO de la zona de la aplicación (o de la que se
 * indique), sin depender de la zona del proceso. Sirve para «hoy»: diaDe(new Date()). Hasta la
 * v12.44.863 el servidor calculaba «hoy» con el día UTC, que cambia a las 7 p.m. en Colombia.
 *   - día sin hora → el mismo día
 *   - hora sin zona → su día de reloj en la zona
 *   - instante con zona (o Date) → el día que es en la zona
 * Valor vacío o inválido → ''.
 * @param {*} valor
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @returns {string}
 */
function diaDe(valor, zona = zonaHorariaApp()) {
    if (valor === null || valor === undefined || valor === '') return '';
    const z = zona || zonaHorariaApp();
    const d = valor instanceof Date ? valor : instante(valor, z);
    if (isNaN(d.getTime())) return '';
    const r = relojEnZona(d.getTime(), z);
    const dos = n => String(n).padStart(2, '0');
    return r.anio + '-' + dos(r.mes) + '-' + dos(r.dia);
}

/**
 * Rango { start, end } listo para el cuerpo de la API de Google Calendar:
 *   - inicio sin hora → start = { date }, end = { date } con las reglas de fin exclusivo de
 *     diaFinExclusivo (un evento de un día usa el día siguiente como fin);
 *   - inicio con hora → start/end = { dateTime: aRfc3339(...), timeZone: zona }.
 * @param {{date?:*, end_date?:*}} event
 * @param {string} [zona] Defecto: zona de la aplicación.
 * @returns {{start:object, end:object}}
 */
function fechasDeCalendario(event, zona = zonaHorariaApp()) {
    const ev = event || {};
    const z = zona || zonaHorariaApp();
    if (esFechaSoloDia(ev.date)) {
        return {
            start: { date: ev.date },
            end: { date: diaFinExclusivo(ev.date, ev.end_date, z) }
        };
    }
    // Inicio con hora (o sin fecha: igual que antes, cae a «ahora» como instante con zona)
    const inicio = ev.date || new Date().toISOString();
    const fin = ev.end_date || inicio;
    return {
        start: { dateTime: aRfc3339(inicio, z), timeZone: z },
        end: { dateTime: aRfc3339(fin, z), timeZone: z }
    };
}

// ═══════════════════════════ Archivo .ics ═══════════════════════════

/**
 * Construye el texto completo del archivo .ics del evento (mismo contenido y codificación que
 * la ruta /event/:id/ics de siempre: líneas unidas con \r\n y esc de comas/saltos).
 *   - Inicio sin hora → DTSTART;VALUE=DATE:AAAAMMDD y DTEND;VALUE=DATE:AAAAMMDD con las mismas
 *     reglas de fin exclusivo de diaFinExclusivo (así el calendario del invitado lo pone de
 *     día COMPLETO y el día correcto, no la tarde del anterior).
 *   - Inicio con hora (con o sin zona) → DTSTART/DTEND en UTC terminados en Z, interpretando
 *     la hora sin zona en la zona de la aplicación («2026-09-11T18:00» → 20260911T230000Z).
 *     Sin end_date el fin es inicio + 2 horas; sin fecha, ahora y ahora + 2 horas (como hoy).
 * @param {{id?:*, name?:*, date?:*, end_date?:*, location?:*, description?:*}} event
 * @returns {string}
 */
function construirIcs(event) {
    const ev = event || {};
    const esc = function(t) { return (t || '').replace(/,/g, '\\,').replace(/\n/g, '\\n'); };
    const fmt = function(d) {
        return d.toISOString().replace(/-/g, '').replace(/:/g, '').split('.')[0] + 'Z';
    };

    let dtstart;
    let dtend;
    if (esFechaSoloDia(ev.date)) {
        // Evento de día completo: DATE sin hora (el día es el mismo en cualquier zona)
        dtstart = 'DTSTART;VALUE=DATE:' + ev.date.replace(/-/g, '');
        dtend = 'DTEND;VALUE=DATE:' + diaFinExclusivo(ev.date, ev.end_date, zonaHorariaApp()).replace(/-/g, '');
    } else {
        // Con hora (con o sin zona) o sin fecha: instante real → UTC con Z
        let startDate = ev.date ? instante(ev.date, zonaHorariaApp()) : new Date();
        if (isNaN(startDate.getTime())) startDate = new Date();
        let endDate = ev.end_date ? instante(ev.end_date, zonaHorariaApp()) : new Date(startDate.getTime() + 2 * 60 * 60 * 1000);
        if (isNaN(endDate.getTime())) endDate = new Date(startDate.getTime() + 2 * 60 * 60 * 1000);
        dtstart = 'DTSTART:' + fmt(startDate);
        dtend = 'DTEND:' + fmt(endDate);
    }

    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Check Pro//ES',
        'BEGIN:VEVENT',
        'UID:' + ev.id + '@checkpro',
        dtstart,
        dtend,
        'SUMMARY:' + esc(ev.name),
        'LOCATION:' + esc(ev.location),
        'DESCRIPTION:' + esc(ev.description),
        'END:VEVENT',
        'END:VCALENDAR'
    ].join('\r\n');
}

module.exports = {
    zonaHorariaApp,
    esFechaSoloDia,
    esFechaHoraSinZona,
    partesDeDia,
    diaDeCalendario,
    formatearFecha,
    formatearFechaHora,
    inicioEnZona,
    aRfc3339,
    sumarUnDia,
    diaDe,
    fechasDeCalendario,
    construirIcs
};
