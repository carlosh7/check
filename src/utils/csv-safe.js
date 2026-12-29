/**
 * Utilidad compartida para exportaciones CSV seguras.
 * v12.44.854 (auditoría 2026-12-28, F7/M8): inyección de fórmulas en CSV — un valor que empieza
 * por "=", "+", "-", "@" (o tabulador/salto de línea tras espacios) se ejecuta como fórmula al
 * abrir el archivo en Excel. csvCell() convierte a texto y antepone "'" a esos valores para
 * neutralizarlos. El resto de exportadores del proyecto lo irán adoptando.
 */

// v12.44.854 (auditoría 2026-12-28, F7): espacios iniciales permitidos y luego el primer carácter
// peligroso. El apóstrofo inicial hace que Excel trate la celda como texto, no como fórmula.
const CSV_FORMULA_PREFIX = /^\s*[=+\-@\t\r\n]/;

function csvCell(value) {
    const text = (value === null || value === undefined) ? '' : String(value);
    if (CSV_FORMULA_PREFIX.test(text)) {
        return "'" + text;
    }
    return text;
}

module.exports = { csvCell };
