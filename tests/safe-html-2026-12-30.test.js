/**
 * @jest-environment jsdom
 */
/**
 * v12.44.859 (auditoría 2026-12-28, Fase 4 / ítem 4) — SafeHtml: saneador de HTML con lista
 * blanca para el navegador. La cabecera y el pie de marca los escribe el organizador y los
 * ve un visitante público: aquí se fija que nada ejecutable ni ningún atributo peligroso
 * sobrevive a SafeHtml.limpiar(), y que los estilos en línea solo pasan con propiedades
 * inofensivas vía CSSOM. Estilo CommonJS con require (como delegated-events-2026-12-30.test.js).
 */
const path = require('path');

const SafeHtml = require(path.resolve(__dirname, '../public/js/modules/safe-html.js'));

function htmlDe(fragmento) {
    const contenedor = document.createElement('div');
    contenedor.appendChild(fragmento);
    return contenedor.innerHTML;
}

describe('SafeHtml.limpiar — lo peligroso desaparece', () => {
    test('exporta la API esperada', () => {
        expect(typeof SafeHtml.limpiar).toBe('function');
        expect(typeof SafeHtml.colorValido).toBe('function');
    });

    test('<script> desaparece y el texto alrededor sobrevive', () => {
        const frag = SafeHtml.limpiar('<p>antes</p><script>window.__xss=1</script><p>después</p>');
        const html = htmlDe(frag);
        expect(html).not.toMatch(/<script/i);
        expect(html).not.toMatch(/__xss/);
        expect(html).toContain('antes');
        expect(html).toContain('después');
    });

    test('<img onerror> con src ajeno desaparece ENTERO (ni nodo ni petición fantasma)', () => {
        const frag = SafeHtml.limpiar('<img src="x" onerror="window.__xss=1">');
        const html = htmlDe(frag);
        expect(html).not.toMatch(/onerror/i);
        expect(html).not.toMatch(/__xss/);
        expect(html).not.toContain('<img'); // sin ruta propia el img no se crea: tampoco el src pide nada
    });

    test('<img src="/uploads/foto.png"> del propio servidor conserva el src', () => {
        const frag = SafeHtml.limpiar('<img src="/uploads/foto.png" alt="Foto">');
        const img = frag.querySelector('img');
        expect(img).toBeTruthy();
        expect(img.getAttribute('src')).toBe('/uploads/foto.png');
        expect(img.getAttribute('alt')).toBe('Foto');
    });

    test('<a href="javascript:…"> pierde el href (queda como texto) y lleva rel seguro', () => {
        const frag = SafeHtml.limpiar('<a href="javascript:alert(1)">pulsa</a>');
        const a = frag.querySelector('a');
        expect(a).toBeTruthy();
        expect(a.getAttribute('href')).toBeNull();
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    });

    test('<iframe>, <object>, <embed>, <form>, <button> desaparecen enteros', () => {
        const html = htmlDe(SafeHtml.limpiar(
            '<iframe src="https://mal.example"></iframe><object data="x"></object>' +
            '<embed src="x"><form action="x"><input type="text"></form><button onclick="x()">b</button>'
        ));
        expect(html).toBe('');
    });

    test('<svg onload> y <math> desaparecen (incluido todo su contenido)', () => {
        const html = htmlDe(SafeHtml.limpiar('<svg onload="window.__xss=1"><circle r="1"></circle></svg><p>ok</p>'));
        expect(html).not.toMatch(/svg|circle|__xss/i);
        expect(html).toContain('ok');
    });

    test('los comentarios no sobreviven', () => {
        const html = htmlDe(SafeHtml.limpiar('<p>a</p><!-- trampa --><p>b</p>'));
        expect(html).not.toMatch(/<!--/);
        expect(html).not.toMatch(/trampa/);
    });

    test('etiqueta desconocida (font) se desenrolla conservando su texto', () => {
        const html = htmlDe(SafeHtml.limpiar('<font size="5">texto</font>'));
        expect(html).not.toMatch(/<font/i);
        expect(html).toContain('texto');
    });
});

describe('SafeHtml.limpiar — estilos solo con lista blanca de propiedades (CSSOM)', () => {
    test('style="color:red;position:fixed;top:0" conserva solo color', () => {
        const frag = SafeHtml.limpiar('<p style="color:red;position:fixed;top:0">hola</p>');
        const p = frag.querySelector('p');
        expect(p).toBeTruthy();
        expect(p.style.color).toBe('red');
        expect(p.style.position).toBe('');
        expect(p.style.top).toBe('');
        const cssText = p.style.cssText || '';
        expect(cssText).not.toMatch(/position|top/i);
    });

    test('propiedades inofensivas de la lista blanca pasan (font-weight, text-align)', () => {
        const frag = SafeHtml.limpiar('<div style="font-weight:bold;text-align:center;background-color:#101010">x</div>');
        const div = frag.querySelector('div');
        expect(div.style.fontWeight).toBe('bold');
        expect(div.style.textAlign).toBe('center');
        expect(div.style.backgroundColor).toContain('16'); // #101010 normalizado por el CSSOM
    });

    test('valores con url( o expression( se descartan aunque la propiedad sea blanca', () => {
        const frag = SafeHtml.limpiar('<p style="background-color:url(https://mal.example/x.png);color:red">x</p>');
        const p = frag.querySelector('p');
        expect(p.style.backgroundColor).toBe('');
        expect(p.style.color).toBe('red');
    });
});

describe('SafeHtml.limpiar — enlaces', () => {
    test('<a href="https://x"> sale con rel="noopener noreferrer"', () => {
        const frag = SafeHtml.limpiar('<a href="https://x.example" target="_blank">sitio</a>');
        const a = frag.querySelector('a');
        expect(a.getAttribute('href')).toBe('https://x.example');
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    });

    test('href mailto: se acepta', () => {
        const frag = SafeHtml.limpiar('<a href="mailto:info@evento.local">correo</a>');
        expect(frag.querySelector('a').getAttribute('href')).toBe('mailto:info@evento.local');
    });

    test('los atributos on* no sobreviven en ninguna etiqueta', () => {
        const html = htmlDe(SafeHtml.limpiar('<p onmouseover="window.__xss=1" onclick="x()">t</p>'));
        expect(html).not.toMatch(/on(mouseover|click)/i);
        expect(html).not.toMatch(/__xss/);
    });
});

describe('SafeHtml.colorValido', () => {
    test('#A1B2C3 → el color', () => {
        expect(SafeHtml.colorValido('#A1B2C3')).toBe('#A1B2C3');
    });
    test('#abc (corta) → el color', () => {
        expect(SafeHtml.colorValido('#abc')).toBe('#abc');
    });
    test("'red; background:url(x)' → null", () => {
        expect(SafeHtml.colorValido('red; background:url(x)')).toBeNull();
    });
    test('sin # o vacío → null', () => {
        expect(SafeHtml.colorValido('7c3aed')).toBeNull();
        expect(SafeHtml.colorValido('')).toBeNull();
        expect(SafeHtml.colorValido(null)).toBeNull();
    });
});
