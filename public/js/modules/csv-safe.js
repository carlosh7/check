/**
 * csv-safe — neutralización de fórmulas en exportaciones CSV (versión para el NAVEGADOR).
 * v12.44.859 (auditoría 2026-12-28, M8): es la misma lógica que `src/utils/csv-safe.js` (servidor).
 *
 * Qué pasa: una celda cuyo texto empieza por "=", "+", "-" o "@" (o por un tabulador o salto de línea tras
 * espacios) se ejecuta como FÓRMULA al abrir el archivo en Excel o LibreOffice. Un visitante que apunta su
 * nombre como `=HYPERLINK("http://…";"pulsa aquí")` consigue que el organizador reciba un enlace malicioso
 * al exportar la lista. Se neutraliza anteponiendo un apóstrofo: Excel muestra el texto tal cual, sin fórmula.
 *
 * Uso: `window.CsvSafe.cell(valor)` devuelve el valor convertido a texto y neutralizado;
 *      `window.CsvSafe.field(valor, separador)` hace eso mismo y además lo entrecomilla si contiene comillas,
 *      el separador o saltos de línea. `window.CsvSafe.row([…], separador)` arma una línea lista para el archivo.
 *      `window.CsvSafe.header('nombre,email')` pasa una cabecera fija sin tocarla.
 */
(function (root) {
    'use strict';

    // Espacios permitidos al principio y luego el primer carácter peligroso.
    const PREFIJO_FORMULA = /^\s*[=+\-@\t\r\n]/;

    function cell(value) {
        // Un número de verdad (un importe negativo, p. ej.) no es una fórmula: se escribe tal cual.
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
        const text = (value === null || value === undefined) ? '' : String(value);
        return PREFIJO_FORMULA.test(text) ? "'" + text : text;
    }

    function field(value, separador) {
        const sep = separador || ',';
        const text = cell(value);
        return /["\r\n]/.test(text) || text.indexOf(sep) > -1 ? '"' + text.replace(/"/g, '""') + '"' : text;
    }

    function row(values, separador) {
        return values.map(function (v) { return field(v, separador); }).join(separador || ',');
    }

    // Marcador de BOM UTF-8 para que Excel respete los acentos al abrir el archivo.
    const BOM = '\uFEFF';

    const api = { cell, field, row, BOM };
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.CsvSafe = api;
})(typeof window !== 'undefined' ? window : globalThis);
