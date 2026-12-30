/**
 * DelegatedEvents — Delegación global de eventos + aplicador de estilos (v12.44.811)
 *
 * Sustituye TODOS los atributos on*= y style= inline (estáticos y generados),
 * lo que permite cerrar script-src-attr y style-src-attr en la CSP.
 *
 * Convención:
 *   data-act="call"  data-call="método"  data-a1..a3="arg"
 *        → llama App[método](a1, a2, a3) (o window[método] en páginas públicas).
 *   Acciones integradas:
 *     hide / show          data-target="id"
 *     sidebarToggle        (abre/cierra el drawer + overlay)
 *     sidebarClose         (cierra drawer + overlay)
 *     clickTarget          data-target="id" (inputs file programáticos)
 *     clearCall            data-target="id1,id2" data-call="m1,m2" (limpia y llama)
 *     submitForm           data-call="saveX" (preventDefault + llamada)
 *     onEnter              data-call="m" (solo tecla Enter)
 *     block                (preventDefault puro — antes onsubmit="return false")
 *     lang                 data-a1="es|en"
 *     openLanding          (landing del evento actual)
 *     thenCall             data-call="m1" data-then="m2:arg" (m1(); App.m2(arg))
 *
 * v12.44.859 (auditoría 2026-12-28, F4-06a): un gesto del usuario ejecuta la acción UNA sola vez.
 * Antes cualquier data-act se disparaba para click+submit+input+change+focus+blur, y un solo gesto
 * llega como varios de esos eventos nativos (casilla: click→input→change) → 2-3 ejecuciones por clic.
 * El evento que dispara cada elemento lo fija DISPARO_POR_ELEMENTO; si un data-act concreto necesita
 * otro evento se declara EN el atributo con el modificador "call:onchange" (también oninput, onclick,
 * onsubmit, onkeydown, onkeyup, onfocus, onblur, onbeforeinput). Nada queda a deducción implícita.
 *
 * Estilos: data-style="css" se aplica vía CSSOM (el.style.cssText), que no está
 * sujeto a style-src. Un MutationObserver procesa los nodos que se añadan.
 */

const HANDLED = ['click', 'change', 'input', 'submit', 'keydown', 'focus', 'blur'];

function resolve(method) {
    const app = window.App;
    if (app && typeof app[method] === 'function') return app[method].bind(app);
    if (typeof window[method] === 'function') return window[method];
    console.warn('[DELEG] Método no encontrado:', method);
    return null;
}

// Tokens de args (evaluados contra el elemento o App — sin eval):
//   @this / @this.value / @this.checked   propiedad del elemento
//   @app:clave        → App.clave (referencias a objetos, p.ej. selecciones)
//   @float:def        → parseFloat(el.value) || def
//   @int:def          → parseInt(el.value) || def
//   @check:T:F        → el.checked ? T : F
// literales 'true'/'false'/números se re-convierten a su tipo
function expandArg(a, node) {
    if (typeof a !== 'string') return a;
    if (a === 'true') return true;
    if (a === 'false') return false;
    if (/^-\d+$/.test(a)) return parseInt(a, 10);
    if (/^-?\d+\.\d+$/.test(a)) return parseFloat(a);
    if (a.startsWith('@this')) {
        const rest = a.slice(5);
        return rest ? node[rest.slice(1)] : node;
    }
    if (a.startsWith('@app:')) return window.App ? window.App[a.slice(5)] : undefined;
    if (a === '@groupIds') {
        const sel = window.App?.state?.selectedGroups;
        return (sel && sel.length > 0) ? sel : Array.from(document.querySelectorAll('.group-checkbox:checked')).map(cb => cb.dataset.groupId);
    }
    if (a.startsWith('@fn:')) return typeof window[a.slice(4)] === 'function' ? window[a.slice(4)]() : undefined;
    if (a.startsWith('@float:')) return parseFloat(node.value) || parseFloat(a.slice(7));
    if (a.startsWith('@int:')) return parseInt(node.value, 10) || parseInt(a.slice(5), 10);
    if (a.startsWith('@check:')) {
        const [t, f] = a.slice(7).split(':');
        return node.checked ? (isNaN(t) ? t : Number(t)) : (isNaN(f) ? f : Number(f));
    }
    return a;
}

function act(node, event) {
    // v12.44.859: kind sin el modificador ":on<evento>" (data-act="call:onchange" ejecuta la rama "call")
    const kind = String(node.dataset.act || '').split(':')[0];
    if (!kind) return;
    const d = node.dataset;
    const target = (id) => document.getElementById(id);
    const targets = (d.target || '').split(',').map(s => s.trim()).filter(Boolean);

    switch (kind) {
        case 'call': {
            if (d.stop && event) event.stopPropagation();
            const fn = resolve(d.call);
            if (fn) fn(...[d.a1, d.a2, d.a3, d.a4].filter(a => a !== undefined).map(a => expandArg(a, node)));
            break;
        }
        case 'goto': {
            event?.preventDefault();
            window.location.href = '/' + (d.a1 ? '?event=' + d.a1 : '');
            break;
        }
        case 'badgeOpacityInput': {
            const lbl = target(d.target);
            const opacityVal = parseFloat(expandArg(d.a2, node)); // v12.44.848 (auditoría 2026-11-25, F9): @this.value llegaba como texto literal
            if (lbl) lbl.textContent = Math.round(opacityVal * 100) + '%';
            const fn = resolve('updateBadgeElementProperty');
            if (fn) fn(d.a1, 'opacity', opacityVal);
            break;
        }
        case 'parentRemoveShow':
            node.parentElement?.classList.remove('show');
            break;
        case 'reload':
            window.location.reload();
            break;
        case 'removeEl':
            targets.forEach(id => target(id)?.remove());
            break;
        case 'removeClosest':
            node.closest('#' + d.target)?.remove();
            break;
        case 'removeParent':
            node.parentElement?.remove();
            break;
        case 'callEl': {
            // App.método(getElementById(target)[prop || 'value'])
            const el = target(d.target);
            const fn = resolve(d.call);
            if (el && fn) fn(el[d.prop || 'value']);
            break;
        }
        case 'callAttr': {
            // App.método(getElementById(target).getAttribute(attr))
            const el = target(d.target);
            const fn = resolve(d.call);
            if (el && fn) fn(el.getAttribute(d.attr));
            break;
        }
        case 'hide':
            targets.forEach(id => target(id)?.classList.add('hidden'));
            break;
        case 'show':
            targets.forEach(id => target(id)?.classList.remove('hidden'));
            break;
        case 'sidebarToggle': {
            target('global-sidebar')?.classList.toggle('open');
            target('sidebar-overlay')?.classList.toggle('active');
            break;
        }
        case 'sidebarClose': {
            target('global-sidebar')?.classList.remove('open');
            target('sidebar-overlay')?.classList.remove('active');
            break;
        }
        case 'clickTarget':
            targets.forEach(id => target(id)?.click());
            break;
        case 'clearCall': {
            targets.forEach(id => { const el = target(id); if (el) el.value = ''; });
            (d.call || '').split('|').map(s => s.trim()).filter(Boolean).forEach(spec => {
                const [m, ...args] = spec.split(',');
                const fn = resolve(m.trim());
                if (fn) fn(...args.map(a => expandArg(a.trim(), node)));
            });
            break;
        }
        case 'submitForm':
            if (event) event.preventDefault();
            { const fn = resolve(d.call); if (fn) fn(...[d.a1, d.a2].filter(a => a !== undefined).map(a => expandArg(a, node))); }
            break;
        case 'onEnter':
            if (event && event.key === 'Enter') { const fn = resolve(d.call); if (fn) fn(); }
            break;
        case 'block':
            // v12.44.823: bloquear SOLO submit/click (su propósito original). Antes
            // cancelaba también los keydown que burbujeaban desde los inputs del form
            // → no se podía escribir a mano en formularios con data-act="block" (login).
            // v12.44.857 (auditoría 2026-12-28, hallazgo al validar en navegador): cancelar el clic anulaba
            // también las casillas, los selectores y los enlaces de dentro del formulario (el clic en una
            // casilla cancelado no la marca). La casilla de términos de «Solicitar cuenta» nunca se podía
            // marcar, así que la solicitud no se enviaba desde la pantalla. Controles, etiquetas, enlaces y
            // botones se dejan pasar; el envío sigue cancelándose aquí y lo maneja sf(...).
            if (event && event.target && event.target.closest && event.target.closest('input, select, textarea, label, option, a, button')) break;
            if (event && !['keydown', 'keyup', 'keypress', 'input', 'beforeinput'].includes(event.type)) event.preventDefault();
            break;
        case 'lang':
            if (window.i18n?.setLang) window.i18n.setLang(d.a1);
            break;
        case 'openLanding': {
            const ev = window.App?.state?.event;
            if (ev) window.open('/' + (ev.slug || ev.id) + '/landing', '_blank');
            break;
        }
        case 'thenCall': {
            const fn = resolve(d.call);
            // v12.44.848 (auditoría 2026-11-25, F8): no se pasaban data-a1…a4 → «openEvent(undefined)» desde el autocompletado
            if (fn) fn(...[d.a1, d.a2, d.a3, d.a4].filter(a => a !== undefined).map(a => expandArg(a, node)));
            if (d.then) {
                const [m, arg] = d.then.split(':');
                const fn2 = resolve(m);
                if (fn2) fn2(arg);
            }
            break;
        }
        default:
            console.warn('[DELEG] Acción desconocida:', kind);
    }
}

// v12.44.848 (auditoría 2026-11-25, F6): solo eventos de usuario disparan acciones. Antes cualquier tecla (Tab, Escape, Enter…)
// sobre un elemento enfocado con data-act ejecutaba su acción: Tab sobre «Eliminar asistencia»
// abría la confirmación de borrado. El teclado solo cuenta para data-act="onEnter".
const ACT_KEY_EVENTS = { onEnter: ['keydown'] };
// BLOQUE RETIRADO (v12.44.859, delegación ×3): USER_EVENT_TYPES ejecutaba CUALQUIER data-act para
// click+submit+input+change+focus+blur; un gesto único del usuario llega como varios de esos eventos
// nativos (casilla: click→input→change; selector: click→input→change; texto: input por tecla + change
// al salir) y la acción se disparaba 2-3 veces por clic. Lo sustituye DISPARO_POR_ELEMENTO.
// const USER_EVENT_TYPES = ['click', 'submit', 'input', 'change', 'focus', 'blur'];

// v12.44.859 (auditoría 2026-12-28, F4-06a): tabla «qué evento nativo dispara cada elemento».
// Un gesto del usuario ejecuta la acción UNA sola vez:
//   casilla y radio → change · selector → change · archivo → change
//   texto/número/fecha/color/rango y textarea → input (respuesta en vivo; SIN disparo al enfocar
//   ni al salir del campo) · botones, enlaces, th, div, span y el resto → click.
// Caso especial EXPLÍCITO por elemento: si algún data-act concreto necesita otro evento se declara
// EN el propio atributo con el modificador data-act="call:onchange" (válido: oninput, onclick,
// onchange, onsubmit, onkeydown, onkeyup, onfocus, onblur, onbeforeinput). Ejemplo: guardar al SALIR
// de un campo de texto → data-act="call:onchange". Sin modificador manda la tabla; nada implícito.
const DISPARO_POR_ELEMENTO = [
    { sel: 'input[type="checkbox"], input[type="radio"]', ev: 'change' },
    { sel: 'input[type="file"]', ev: 'change' },
    { sel: 'select', ev: 'change' },
    { sel: 'textarea, input:not([type]), input[type="text"], input[type="number"], input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"], input[type="email"], input[type="password"], input[type="search"], input[type="tel"], input[type="url"], input[type="color"], input[type="range"]', ev: 'input' },
];
const DISPARO_POR_MODIFICADOR = {
    onbeforeinput: 'beforeinput', oninput: 'input', onchange: 'change', onclick: 'click',
    onsubmit: 'submit', onkeydown: 'keydown', onkeyup: 'keyup', onfocus: 'focus', onblur: 'blur',
};
function disparoDe(actValor, node) {
    const dosPuntos = actValor.indexOf(':');
    if (dosPuntos > 0) {
        const sufijo = actValor.slice(dosPuntos + 1);
        if (DISPARO_POR_MODIFICADOR[sufijo]) return DISPARO_POR_MODIFICADOR[sufijo];
        console.warn('[DELEG] Modificador de evento desconocido en data-act:', actValor);
    }
    if (node && node.tagName === 'FORM') return 'submit'; // los formularios reaccionan a su envío
    for (const r of DISPARO_POR_ELEMENTO) if (node.matches && node.matches(r.sel)) return r.ev;
    return 'click';
}
function eventTriggersAct(kind, type, node) {
    if (kind === 'block') return true; // debe poder cancelar el evento que sea
    if (ACT_KEY_EVENTS[kind]) return ACT_KEY_EVENTS[kind].includes(type);
    return disparoDe(node.dataset.act, node) === type;
}

function handle(event) {
    let node = event.target;
    while (node && node !== document) {
        if (node.dataset && node.dataset.act) {
            // en submit el interés es el form; en el resto, el elemento con data-act
            if (event.type === 'submit' && node.tagName !== 'FORM') { node = node.parentElement; continue; }
            if (!eventTriggersAct(node.dataset.act.split(':')[0], event.type, node)) return; // v12.44.859: kind sin modificador
            act(node, event);
            return;
        }
        node = node.parentElement;
    }
}

function applyStyle(el) {
    if (!el || !el.dataset || el.dataset.style === undefined) return;
    if (el.dataset.styleApplied) return;
    try {
        el.style.cssText = el.dataset.style;
        el.dataset.styleApplied = '1';
    } catch (e) { console.warn('[DELEG] data-style inválido:', el.dataset.style); }
}

function applyStylesIn(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.dataset && root.dataset.style !== undefined) applyStyle(root);
    root.querySelectorAll('[data-style]').forEach(applyStyle);
}

let observer = null;

function initDelegatedEvents() {
    // v12.44.859: focus y blur en captura (no burbujean) para que el modificador data-act="call:onfocus|onblur" llegue
    HANDLED.forEach(ev => document.addEventListener(ev, handle, ['submit', 'keydown', 'focus', 'blur'].includes(ev)));

    // estilos existentes al arrancar + los que lleguen por mutación
    applyStylesIn(document);
    observer = new MutationObserver((muts) => {
        for (const m of muts) {
            if (m.type === 'attributes' && m.attributeName === 'data-style') {
                m.target.dataset.styleApplied = '';
                applyStyle(m.target);
            }
            m.addedNodes?.forEach(n => {
                if (n.nodeType === 1) applyStylesIn(n);
            });
        }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-style'] });
}

// idempotente: se puede llamar desde app.js y desde páginas standalone
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDelegatedEvents, { once: true });
} else {
    initDelegatedEvents();
}

export { initDelegatedEvents };
