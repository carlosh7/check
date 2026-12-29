/**
 * Parser CSV conforme a RFC 4180 (v12.44.854 — auditoría 2026-12-28, I3).
 *
 * El fallback CSV de importación usaba `l.split(',')`, que rompe con campos entre comillas que
 * traen comas, saltos de línea o comillas dobles embebidas (nombres como "García, Ana" partían la
 * fila). Esta función implementa la máquina de estados del RFC: campos entre comillas pueden
 * contener comas y saltos; `""` dentro de un campo entrecomillado es una comilla literal.
 *
 * parseCsv(text) → array de filas; cada fila es un array de celdas (strings).
 *   - Delimitador autodetectado entre ',' y ';' (gana el que más veces aparezca FUERA de comillas
 *     en la primera línea no vacía; empate o ausencia → ',').
 *   - Los saltos CRLF y LF se aceptan como fin de fila; se descartan filas totalmente vacías
 *     (todas sus celdas vacías) para igualar el comportamiento previo de `.filter(Boolean)`.
 * Sin dependencias externas.
 */
function detectDelimiter(text) {
    const firstLine = String(text || '').split(/\r\n|\n|\r/).find(function(l) { return l.trim() !== ''; }) || '';
    let inQuotes = false;
    let commas = 0, semis = 0;
    for (let i = 0; i < firstLine.length; i++) {
        const ch = firstLine[i];
        if (ch === '"') { inQuotes = !inQuotes; continue; }
        if (!inQuotes) {
            if (ch === ',') commas++;
            else if (ch === ';') semis++;
        }
    }
    return semis > commas ? ';' : ',';
}

function parseCsv(text) {
    const src = String(text || '');
    if (src === '') return [];
    const delim = detectDelimiter(src);
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    let cellWasQuoted = false;

    function endCell() {
        // Un campo entrecomillado conserva tal cual su contenido (ya decodificado);
        // uno sin comillas se recorta como hacía el parser anterior.
        row.push(cellWasQuoted ? cell : cell.trim());
        cell = '';
        cellWasQuoted = false;
    }
    function endRow() {
        endCell();
        if (row.some(function(c) { return c !== ''; })) rows.push(row);
        row = [];
    }

    let i = 0;
    while (i < src.length) {
        const ch = src[i];
        if (inQuotes) {
            if (ch === '"') {
                if (src[i + 1] === '"') { cell += '"'; i += 2; continue; } // "" → comilla literal
                inQuotes = false; i++; continue;
            }
            cell += ch; i++; continue;
        }
        if (ch === '"' && cell === '') { inQuotes = true; cellWasQuoted = true; i++; continue; }
        if (ch === delim) { endCell(); i++; continue; }
        if (ch === '\r') { if (src[i + 1] === '\n') i++; endRow(); i++; continue; }
        if (ch === '\n') { endRow(); i++; continue; }
        cell += ch; i++;
    }
    if (cell !== '' || row.length > 0) endRow();
    return rows;
}

module.exports = { parseCsv, detectDelimiter };
