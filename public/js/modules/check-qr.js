/**
 * CheckQR — generador de códigos QR AUTO-ALOJADO, con la misma firma que la librería «qrcode»
 * (v12.44.858, auditoría 2026-12-28, A27).
 *
 * Qué pasaba: el billete (ticket.html) pedía `qrcode@1.5.3/build/qrcode.min.js` a jsDelivr, y ese
 * archivo NO existe en el paquete (el servidor del CDN responde 404). Al faltar la librería, el
 * billete caía a un plan B: pedía la imagen del código a api.qrserver.com —un servicio de
 * terceros— enviándole el identificador del asistente. El panel no cargaba ningún generador, así
 * que «Mostrar QR» hacía lo mismo y los códigos de las credenciales quedaban en blanco.
 *
 * Qué hace: sobre qrcode-generator (que sí viene completo en su paquete) ofrece
 *   toDataURL(texto, opciones) → Promesa con la imagen PNG (así la usa el código existente)
 *   toCanvas(canvas, texto, opciones) → dibuja en ese canvas
 * con las opciones que el código ya venía pasando: { width, margin, color: { dark, light },
 * errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H' }. Todo se dibuja en el navegador; nada sale del equipo.
 *
 * Cómo se usa: <script src="/vendor/qrcode-generator/1.4.4/qrcode.js?v=…"></script> y, después, este
 * archivo. Quedan definidos `window.qrcode` (objeto con toDataURL/toCanvas —lo que espera el código—)
 * y, si nadie lo definió antes, `window.QRCode` con lo mismo (el editor de credenciales llama a
 * `QRCode.toDataURL`). La librería de generación queda además en `window.CheckQR`.
 */
(function () {
    'use strict';

    const generar = typeof window.qrcode === 'function' ? window.qrcode : null;
    if (!generar) return; // el generador no llegó a cargar: no se define nada (el código sigue viendo «undefined»)

    // Por defecto la librería solo sabe convertir texto Latin-1: tildes, «ñ» y otros alfabetos
    // saldrían convertidos en otra cosa. Se le pone la conversión UTF-8 que ella misma trae.
    generar.stringToBytes = generar.stringToBytesFuncs['UTF-8'];

    const NIVELES = { L: 'L', M: 'M', Q: 'Q', H: 'H' };

    function opcionesDe(opciones) {
        const op = opciones || {};
        const color = op.color || {};
        const nivel = String(op.errorCorrectionLevel || 'M').toUpperCase();
        return {
            nivel: NIVELES[nivel] || 'M',
            // La librería original deja 4 módulos de margen; los usos de Check pasan 1 o 2.
            margen: Math.max(0, Math.floor(Number(op.margin == null ? 4 : op.margin)) || 0),
            // 0 = sin ancho pedido
            ancho: Math.max(0, Math.floor(Number(op.width) || 0)),
            oscuro: color.dark || '#000000ff',
            claro: color.light || '#ffffffff'
        };
    }

    /** Matriz del código: módulos que hay y cuáles van oscuros. Es lo único «de código»; lo demás es pintar. */
    function matriz(texto, opciones) {
        const op = opcionesDe(opciones);
        const qr = generar(0, op.nivel); // 0 = la versión más pequeña que admita el texto
        qr.addData(texto == null ? '' : String(texto));
        qr.make();
        return {
            modulos: qr.getModuleCount(),
            margen: op.margen,
            ancho: op.ancho,
            oscuro: op.oscuro,
            claro: op.claro,
            esOscuro: (fila, columna) => qr.isDark(fila, columna)
        };
    }

    /** Pinta la matriz en un canvas nuevo y lo devuelve. */
    function aCanvas(texto, opciones) {
        const m = matriz(texto, opciones);
        // Tamaño de cada módulo en píxeles: el mayor que deje el código entero (con su margen) dentro del
        // ancho pedido; sin ancho, 4 píxeles por módulo (lo mismo que hace la librería original por omisión).
        const pixel = m.ancho > 0 ? Math.max(1, Math.floor(m.ancho / (m.modulos + m.margen * 2))) : 4;
        const total = (m.modulos + m.margen * 2) * pixel;
        const canvas = document.createElement('canvas');
        canvas.width = total;
        canvas.height = total;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = m.claro;
        ctx.fillRect(0, 0, total, total);
        ctx.fillStyle = m.oscuro;
        for (let fila = 0; fila < m.modulos; fila++) {
            for (let columna = 0; columna < m.modulos; columna++) {
                if (m.esOscuro(fila, columna)) {
                    ctx.fillRect((columna + m.margen) * pixel, (fila + m.margen) * pixel, pixel, pixel);
                }
            }
        }
        return canvas;
    }

    function toDataURL(texto, opciones) {
        return new Promise((resolver, rechazar) => {
            try { resolver(aCanvas(texto, opciones).toDataURL('image/png')); }
            catch (e) { rechazar(e); }
        });
    }

    function toCanvas(canvasDestino, texto, opciones) {
        return new Promise((resolver, rechazar) => {
            try {
                const origen = aCanvas(texto, opciones);
                canvasDestino.width = origen.width;
                canvasDestino.height = origen.height;
                canvasDestino.getContext('2d').drawImage(origen, 0, 0);
                resolver(canvasDestino);
            } catch (e) { rechazar(e); }
        });
    }

    const api = { toDataURL, toCanvas, matriz };
    window.CheckQR = api;
    window.qrcode = api; // lo que el código existente comprueba: typeof qrcode !== 'undefined' → qrcode.toDataURL(…)
    if (typeof window.QRCode === 'undefined') window.QRCode = api; // el editor de credenciales llama a QRCode.toDataURL(…)
})();
