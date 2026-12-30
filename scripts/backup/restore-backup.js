#!/usr/bin/env node
/**
 * scripts/backup/restore-backup.js — herramienta de recuperación de UN respaldo
 * (v12.44.862, auditoría 2026-12-28, A10/Fase 5).
 *
 * Descifra y descomprime un único respaldo (la base maestra, una base de evento o el
 * paquete de subidas) y lo escribe en la ruta de salida indicada. Deliberadamente NO
 * requiere src/utils/backup.js: cargar ese módulo crea carpetas dentro de la carpeta
 * de datos de la aplicación (data/), que una herramienta de recuperación no debe tocar.
 *
 * Uso:
 *   node scripts/backup/restore-backup.js <archivo.respaldo> <archivo.salida>
 *
 * La clave se toma del entorno o del .env del proyecto (BACKUP_ENCRYPTION_KEY, con
 * fallback a ENCRYPTION_KEY). Los respaldos legados en claro se copian tal cual, avisando.
 *
 * Exit codes: 0 = restaurado; 1 = fallo (no existe, clave incorrecta, salida ocupada…);
 * 2 = uso incorrecto (argumentos).
 */
const fs = require('fs');
const path = require('path');

// Carga el .env del proyecto si existe (sin pisar variables ya presentes en el entorno)
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const { isBackupEncrypted, decryptBuffer } = require('../../src/security/encryption');

function fallo(mensaje, codigo) {
    console.error(mensaje);
    process.exit(codigo);
}

const args = process.argv.slice(2);
if (args.length !== 2) {
    fallo('Uso: node scripts/backup/restore-backup.js <archivo.respaldo> <archivo.salida>\n' +
        '  <archivo.respaldo>  p. ej. data/system/backups/check_app_backup_....db.enc\n' +
        '  <archivo.salida>    ruta donde escribir el respaldo restaurado (no debe existir)', 2);
}

const origen = args[0];
const destino = args[1];

if (!fs.existsSync(origen)) fallo('✗ El respaldo de origen no existe: ' + origen, 1);
if (fs.existsSync(destino)) fallo('✗ Rehuso sobrescribir un archivo existente: ' + destino + '. Elige otra ruta de salida.', 1);

let datos;
if (isBackupEncrypted(origen)) {
    const descifrado = decryptBuffer(fs.readFileSync(origen));
    if (!descifrado) {
        fallo('✗ No se pudo descifrar el respaldo: clave BACKUP_ENCRYPTION_KEY/ENCRYPTION_KEY incorrecta o archivo alterado.', 1);
    }
    datos = descifrado;
    console.log('→ Respaldo cifrado descifrado y descomprimido (' + datos.length + ' bytes).');
} else {
    // Respaldos de la época sin cifrar: se copian tal cual, avisando
    datos = fs.readFileSync(origen);
    console.log('⚠️ El respaldo NO está cifrado (legado en claro): se copia tal cual.');
}

try {
    fs.writeFileSync(destino, datos, { mode: 0o600 });
} catch (e) {
    fallo('✗ No se pudo escribir la salida: ' + e.message, 1);
}
console.log('✓ Restaurado → ' + destino);
