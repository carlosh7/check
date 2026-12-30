/**
 * SafeHtml — saneador de HTML con lista blanca para el NAVEGADOR
 * v12.44.859 (auditoría 2026-12-28, Fase 4 / ítem 4)
 *
 * La cabecera y el pie de marca los escribe el organizador y los ve un visitante público:
 * nada llega al documento sin pasar por aquí. Se analiza el HTML con DOMParser (que no
 * ejecuta nada) y se construyen nodos NUEVOS solo con etiquetas y atributos de las listas
 * blancas; los estilos en línea del organizador no pasan como atributo style (la política
 * de contenido lo prohíbe) sino por la API de estilos del navegador (CSSOM:
 * nodo.style.cssText), aceptando solo propiedades inofensivas. La política de contenido del
 * servidor es estricta (script-src/style-src 'self', sin unsafe-inline); este saneador es
 * la segunda barrera tras las rutas /api/brand del servidor.
 *
 * Script clásico, sin dependencias. Expone window.SafeHtml:
 *   - SafeHtml.limpiar(html)            → DocumentFragment con lo permitido
 *   - SafeHtml.colorValido(texto)       → el color #RGB/#RRGGBB o null
 *   - SafeHtml.rutaPropia(texto)        → la ruta si apunta al propio servidor, o null
 */
(function () {
    'use strict';

    // ─── Listas blancas ─────────────────────────────────────────────────────────
    // Etiquetas que se pueden reconstruir. Cualquier otra se desenrolla (conserva su texto);
    // las PELIGROSAS se descartan ENTERAS (con todo su contenido).
    const ETIQUETAS = {
        p: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1, span: 1, div: 1,
        strong: 1, em: 1, b: 1, i: 1, u: 1, s: 1, small: 1,
        ul: 1, ol: 1, li: 1, br: 1, hr: 1, blockquote: 1, a: 1, img: 1
    };
    const PELIGROSAS = {
        script: 1, style: 1, iframe: 1, frame: 1, frameset: 1, object: 1, embed: 1,
        form: 1, input: 1, button: 1, select: 1, textarea: 1, option: 1,
        svg: 1, math: 1, link: 1, meta: 1, base: 1, template: 1, applet: 1,
        audio: 1, video: 1, source: 1, track: 1, noscript: 1
    };
    // href: solo esquemas web/correo legítimos (javascript:, data:, vbscript:… quedan fuera)
    const RE_HREF = /^(https?:|mailto:)/i;
    // target de enlace: solo los valores estándar; rel="noopener noreferrer" se añade SIEMPRE
    const RE_TARGET = /^(_blank|_self|_parent|_top)$/;
    // Propiedades CSS inofensivas (no posicionan, no tapan la página, no cargan recursos)
    const PROPIEDADES_EXACTAS = {
        'color': 1, 'background-color': 1, 'font-size': 1, 'font-weight': 1, 'font-style': 1,
        'font-family': 1, 'text-align': 1, 'text-decoration': 1, 'border-radius': 1,
        'max-width': 1, 'width': 1, 'height': 1, 'line-height': 1, 'letter-spacing': 1
    };
    // Valores que jamás se aceptan (cualquier propiedad): recursos, funciones legacy y scripts
    const RE_VALOR_PROHIBIDO = /url\s*\(|expression\s*\(|javascript:|-moz-binding|behavior:|@import|</i;

    function propiedadPermitida(nombre) {
        const p = String(nombre || '').toLowerCase();
        if (PROPIEDADES_EXACTAS[p]) return true;
        // margin y padding con sus cuatro lados
        return /^(margin|padding)(-(top|bottom|left|right))?$/.test(p);
    }

    function colorValido(texto) {
        const t = String(texto == null ? '' : texto).trim();
        if (!/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(t)) return null;
        return t;
    }

    /**
     * Ruta propia del servidor: relativa que empieza por '/' (sin '//', sin '..') o absoluta
     * http(s) cuyo host es el de ESTA página. Las relativas simples (x.png) NO pasan: solo
     * rutas ancladas a la raíz o URL absolutas — cualquier otro origen → null.
     */
    function rutaPropia(valor) {
        const v = String(valor == null ? '' : valor).trim();
        if (!v) return null;
        if (v.charAt(0) === '/') {
            if (v.charAt(1) === '/') return null;        // //host → origen disimulado
            if (v.indexOf('..') !== -1) return null;     // recorrido
            if (v.indexOf('\\') !== -1) return null;     // separador de Windows
            return v;
        }
        // Solo absolutas con esquema y host propio; sin base en el URL para que una
        // relativa simple ('x.png') no se disfraze de ruta del propio servidor
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) return null;
        try {
            const u = new URL(v);
            if ((u.protocol === 'http:' || u.protocol === 'https:') &&
                u.hostname === window.location.hostname) {
                return v;
            }
        } catch (e) { /* no era una URL absoluta válida */ }
        return null;
    }

    /**
     * Copia los estilos en línea del nodo original al nodo nuevo por CSSOM: se dejan pasar
     * SOLO las propiedades de la lista blanca (con su valor y su !important si lo traía).
     * El propio CSSOM del navegador descarta de paso los valores sintácticamente inválidos.
     */
    function aplicarEstilos(origen, nuevo) {
        const crudo = origen.getAttribute('style');
        if (!crudo) return;
        const sonda = document.createElement('span');
        try { sonda.style.cssText = crudo; } catch (e) { return; }
        const trozos = [];
        for (let i = 0; i < sonda.style.length; i++) {
            const prop = sonda.style.item(i);
            const valor = sonda.style.getPropertyValue(prop);
            if (!prop || !valor) continue;
            if (!propiedadPermitida(prop)) continue;        // position, z-index, transform… fuera
            if (RE_VALOR_PROHIBIDO.test(valor)) continue;   // url(, expression(… fuera
            const prioridad = sonda.style.getPropertyPriority(prop);
            trozos.push(prop + ': ' + valor + (prioridad ? ' !' + prioridad : '') + ';');
        }
        if (trozos.length) {
            try { nuevo.style.cssText = trozos.join(' '); } catch (e) { /* sin estilos */ }
        }
    }

    function copiarAtributos(origen, nuevo, etiqueta) {
        // href solo con esquema legítimo; src solo del propio servidor
        if (etiqueta === 'a') {
            const href = String(origen.getAttribute('href') || '').trim();
            if (href && RE_HREF.test(href)) nuevo.setAttribute('href', href);
            nuevo.setAttribute('rel', 'noopener noreferrer'); // SIEMPRE en los enlaces
            const target = String(origen.getAttribute('target') || '').trim();
            if (target && RE_TARGET.test(target)) nuevo.setAttribute('target', target);
        }
        if (etiqueta === 'img') {
            const src = rutaPropia(origen.getAttribute('src'));
            if (src) nuevo.setAttribute('src', src);
            const alt = origen.getAttribute('alt');
            if (alt) nuevo.setAttribute('alt', alt);
        }
        // title descriptivo: texto inofensivo en cualquier etiqueta
        const title = origen.getAttribute('title');
        if (title) nuevo.setAttribute('title', title);
        aplicarEstilos(origen, nuevo);
    }

    function procesarHijos(origen, destino) {
        for (let i = 0; i < origen.childNodes.length; i++) {
            const hijo = origen.childNodes[i];
            if (hijo.nodeType === 3) {
                // texto: se copia tal cual (createTextNode nunca interpreta etiquetas)
                destino.appendChild(document.createTextNode(hijo.nodeValue));
            } else if (hijo.nodeType === 1) {
                procesarElemento(hijo, destino);
            }
            // comentarios y demás tipos de nodo: fuera
        }
    }

    function procesarElemento(origen, destino) {
        // svg/math y companyía viven en otro espacio de nombres: fuera sin mirar nada más
        if (origen.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
        const etiqueta = String(origen.tagName || '').toLowerCase();
        if (PELIGROSAS[etiqueta]) return;                 // entera fuera, contenido incluido
        if (!ETIQUETAS[etiqueta]) {                       // desconocida: se desenrolla
            procesarHijos(origen, destino);
            return;
        }
        // Un img cuya ruta no es del propio servidor se descarga ENTERO: ni se crea el nodo,
        // así el navegador tampoco dispara la petición fantasma del src rechazado (v12.44.859).
        if (etiqueta === 'img' && !rutaPropia(origen.getAttribute('src'))) return;
        const nuevo = document.createElement(etiqueta);
        copiarAtributos(origen, nuevo, etiqueta);
        procesarHijos(origen, nuevo);
        destino.appendChild(nuevo);
    }

    /**
     * Sanea html y devuelve un DocumentFragment listo para insertar en el documento actual.
     * DOMParser no ejecuta scripts ni carga recursos: solo se analiza el árbol; los nodos
     * que se insertan se construyen NUEVOS, nunca se adoptan del documento analizado.
     */
    function limpiar(html) {
        const frag = document.createDocumentFragment();
        if (html == null) return frag;
        const texto = String(html);
        if (!texto.trim()) return frag;
        let doc;
        try {
            // window.DOMParser: por la ventana global (el análisis no ejecuta nada)
            doc = new window.DOMParser().parseFromString(texto, 'text/html');
        } catch (e) {
            return frag;
        }
        const raiz = doc.body || doc.documentElement;
        if (!raiz) return frag;
        procesarHijos(raiz, frag);
        return frag;
    }

    window.SafeHtml = {
        limpiar: limpiar,
        colorValido: colorValido,
        rutaPropia: rutaPropia
    };

    // Compatibilidad de pruebas (v12.44.859): en Jest el archivo llega como módulo CommonJS
    // y se consume con require(); en el navegador `module` no existe y el guard no hace nada
    // (la página usa window.SafeHtml, como DelegatedEvents con window.App).
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = window.SafeHtml;
    }
})();
