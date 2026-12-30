/**
 * Utilidad compartida para exportaciones CSV seguras.
 * v12.44.854 (auditoría 2026-12-28, F7/M8): inyección de fórmulas en CSV — un valor que empieza
 * por "=", "+", "-", "@" (o tabulador/salto de línea tras espacios) se ejecuta como fórmula al
 * abrir el archivo en Excel. csvCell() convierte a texto y antepone "'" a esos valores para
 * neutralizarlos. Desde v12.44.859 lo usan todos los exportadores del servidor (19 rutas).
 * v12.44.859 (auditoría 2026-12-28, M8): se añaden csvField() (neutraliza Y entrecomilla si el
 * valor contiene comillas, salto de línea o el separador) y csvRow() (arma una línea completa).
 * Misma lógica exacta que el módulo del navegador `public/js/modules/csv-safe.js` (fuente gemela).
 * Además csvCell() ya NO antepone apóstrofo a los números reales finitos: un importe negativo
 * (-5) es un dato legítimo, no una fórmula.
 */

// v12.44.854 (auditoría 2026-12-28, F7): espacios iniciales permitidos y luego el primer carácter
// peligroso. El apóstrofo inicial hace que Excel trate la celda como texto, no como fórmula.
const CSV_FORMULA_PREFIX = /^\s*[=+\-@\t\r\n]/;

function csvCell(value) {
    // v12.44.859 (M8): un número de verdad (un importe negativo, p. ej.) no es una fórmula:
    // se escribe tal cual, sin apóstrofo.
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    const text = (value === null || value === undefined) ? '' : String(value);
    if (CSV_FORMULA_PREFIX.test(text)) {
        return "'" + text;
    }
    return text;
}

// v12.44.859 (auditoría 2026-12-28, M8): csvField = csvCell + entrecomillado correcto.
// Entrecomilla si el texto ya neutralizado contiene comillas, salto de línea o el separador.
function csvField(value, delimiter) {
    const sep = delimiter || ',';
    const text = csvCell(value);
    return /["\r\n]/.test(text) || text.indexOf(sep) > -1 ? '"' + text.replace(/"/g, '""') + '"' : text;
}

// v12.44.859 (auditoría 2026-12-28, M8): arma una línea completa de CSV a partir de un array.
function csvRow(values, delimiter) {
    return values.map(function (v) { return csvField(v, delimiter); }).join(delimiter || ',');
}

module.exports = { csvCell, csvField, csvRow };
