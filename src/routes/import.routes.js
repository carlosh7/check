/**
 * Rutas de Importación y Exportación de Datos
 * V12.44.38 - Sistema de importación/exportación Excel y PDF
 */

const express = require('express');
const { db, createEventDatabase } = require('../../database'); // // v12.44.849 (auditoría 2026-11-25, I5): importación sin uso
const { getValidId, castId, getProducerGroups, hasEventAccess } = require('../utils/helpers');
const { authMiddleware } = require('../middleware/auth');
const ExcelJS = require('exceljs');
// v12.44.854 (auditoría 2026-12-28, I2): getEventDb para leer los invitados del evento en su BD
// (antes /validate usaba getEventConnection directo, que devuelve null sin BD propia) y parseCsv
// conforme a RFC 4180 para los archivos CSV que /validate admitía pero /execute rechazaba con 500.
const { getEventDb } = require('../utils/event-db');
const { parseCsv } = require('../utils/csv');
// v12.44.859 (auditoría 2026-12-28, M8): csvCell neutraliza fórmulas en celdas de la exportación
const { csvCell } = require('../utils/csv-safe');
// v12.44.863 (auditoría 2026-12-28, A40): sellos «Generado» con la zona de la aplicación
const { formatearFechaHora } = require('../utils/fecha');

// v12.44.854 (auditoría 2026-12-28, I4): bloque muerto retirado — el try/catch "de importación
// condicional de jspdf" estaba VACÍO (no importaba nada) y su catch además usaba `logger` antes de
// que este se definiera más abajo (habría reventado de entrar). El PDF real importa jspdf y
// jspdf-autotable dentro del manejador de exportación (require en la rama PDF de GET /:type).
// No había función que conservar: solo las declaraciones let jsPDF/autoTable sin ningún uso.

const logger = require("../utils/logger");
const router = express.Router();

// ══════════════════════════════════════════════════════════════
// DESCARGAR PLANTILLA DE IMPORTACIÓN
// ══════════════════════════════════════════════════════════════
router.get('/template', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    try {
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Check Pro';
        workbook.created = new Date();

        // ─── HOJA 1: EMPRESAS ───
        const groupsSheet = workbook.addWorksheet('Empresas');
        groupsSheet.columns = [
            { header: 'Nombre', key: 'name', width: 30 },
            { header: 'Email', key: 'email', width: 30 },
            { header: 'Teléfono', key: 'phone', width: 20 },
            { header: 'Estado', key: 'status', width: 15 },
            { header: 'Descripción', key: 'description', width: 40 }
        ];
        
        // Fila de ejemplo
        groupsSheet.addRow({
            name: 'Mi Empresa S.A.S',
            email: 'contacto@miempresa.com',
            phone: '+57 300 123 4567',
            status: 'ACTIVE',
            description: 'Empresa de example'
        });

        // Estilo header
        groupsSheet.getRow(1).font = { bold: true };
        groupsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7c3aed' } };
        groupsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // ─── HOJA 2: EVENTOS ───
        const eventsSheet = workbook.addWorksheet('Eventos');
        eventsSheet.columns = [
            { header: 'Nombre', key: 'name', width: 30 },
            { header: 'Fecha', key: 'date', width: 20 },
            { header: 'Ubicación', key: 'location', width: 30 },
            { header: 'Descripción', key: 'description', width: 40 },
            { header: 'Empresa', key: 'company_name', width: 25 }
        ];
        
        eventsSheet.addRow({
            name: 'Mi Evento 2024',
            date: '2024-12-31',
            location: 'Bogotá, Colombia',
            description: 'Evento de example',
            company_name: 'Mi Empresa S.A.S'
        });

        eventsSheet.getRow(1).font = { bold: true };
        eventsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3b82f6' } };
        eventsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // ─── HOJA 3: STAFF ───
        const staffSheet = workbook.addWorksheet('Staff');
        staffSheet.columns = [
            { header: 'Nombre', key: 'display_name', width: 25 },
            { header: 'Email', key: 'username', width: 30 },
            { header: 'Contraseña', key: 'password', width: 20 },
            { header: 'Rol', key: 'role', width: 15 },
            { header: 'Teléfono', key: 'phone', width: 20 },
            { header: 'Empresa', key: 'company_name', width: 25 },
            { header: 'Evento', key: 'event_name', width: 25 }
        ];
        
        staffSheet.addRow({
            display_name: 'Juan Pérez',
            username: 'juan@empresa.com',
            password: 'clave123',
            role: 'STAFF',
            phone: '+57 300 987 6543',
            company_name: 'Mi Empresa S.A.S',
            event_name: 'Mi Evento 2024'
        });

        staffSheet.getRow(1).font = { bold: true };
        staffSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8b5cf6' } };
        staffSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // ─── HOJA 4: CLIENTES ───
        const clientsSheet = workbook.addWorksheet('Clientes');
        clientsSheet.columns = [
            { header: 'Nombre', key: 'name', width: 25 },
            { header: 'Email', key: 'email', width: 30 },
            { header: 'Teléfono', key: 'phone', width: 20 },
            { header: 'Empresa', key: 'company_name', width: 25 },
            { header: 'Evento', key: 'event_name', width: 25 }
        ];
        
        clientsSheet.addRow({
            name: 'Cliente Ejemplo',
            email: 'cliente@ejemplo.com',
            phone: '+57 300 111 2222',
            company_name: 'Mi Empresa S.A.S',
            event_name: 'Mi Evento 2024'
        });

        clientsSheet.getRow(1).font = { bold: true };
        clientsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10b981' } };
        clientsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // Generar buffer
        const buffer = await workbook.xlsx.writeBuffer();
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=plantilla_importacion_check.xlsx');
        res.send(buffer);
    } catch(e) {
        logger.error('Error generando plantilla:', e);
        res.status(500).json({ success: false, message: 'Error generando plantilla' });
    }
});

// DESCARGAR PLANTILLA DE ASISTENTES
router.get('/template/attendance', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    try {
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Check Pro';
        workbook.created = new Date();

        const attendanceSheet = workbook.addWorksheet('Asistentes');
        attendanceSheet.columns = [
            { header: 'Nombre', key: 'name', width: 25 },
            { header: 'Email', key: 'email', width: 30 },
            { header: 'Teléfono', key: 'phone', width: 15 },
            { header: 'Organización', key: 'organization', width: 20 },
            { header: 'Cargo', key: 'cargo', width: 20 },
            { header: 'Vegano', key: 'vegano', width: 10 },
            { header: 'Restricciones', key: 'restricciones', width: 25 }
        ];
        
        // Fila de ejemplo
        attendanceSheet.addRow({
            name: 'Ejemplo Nombre',
            email: 'ejemplo@email.com',
            phone: '+52 123 456 7890',
            organization: 'Empresa S.A.',
            cargo: 'Gerente',
            vegano: 'NO',
            restricciones: ''
        });

        // Estilo header
        attendanceSheet.getRow(1).font = { bold: true };
        attendanceSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6366f1' } };
        attendanceSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };

        // Generar buffer
        const buffer = await workbook.xlsx.writeBuffer();
        
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=plantilla_asistentes.xlsx');
        res.send(buffer);
    } catch(e) {
        logger.error('Error generando plantilla de asistentes:', e);
        res.status(500).json({ success: false, message: 'Error generando plantilla' });
    }
});

// ══════════════════════════════════════════════════════════════
// VALIDAR ARCHIVO DE IMPORTACIÓN
// ══════════════════════════════════════════════════════════════
router.post('/validate', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // Manejar archivo como base64
    const { file, filename, type } = req.body;
    logger.info('[IMPORT] file received, length:', file?.length, 'filename:', filename);
    if (!file) {
        return res.status(400).json({ success: false, message: 'No se envió archivo' });
    }

    // v12.44.854 (auditoría 2026-12-28, I1): la validación de asistencia leía los invitados del
    // evento (para detectar duplicados) sin comprobar permiso sobre ESE evento: cualquier PRODUCTOR
    // sondeaba la lista de invitados de eventos ajenos enviando su archivo. El router solo traía el
    // rol vía authMiddleware (no hay requireEventAccess montado), así que se comprueba aquí, ANTES
    // de tocar el archivo, con el mismo criterio canUseEvent (hasEventAccess) que /execute.
    const attendanceEventId = type === 'attendance' ? castId('events', req.body.eventId) : null;
    if (type === 'attendance') {
        if (!attendanceEventId) return res.status(400).json({ success: false, message: 'Se requiere un eventId válido' });
        if (!hasEventAccess(req.userId, attendanceEventId, req.userRole)) {
            return res.status(403).json({ success: false, message: 'No tienes acceso a este evento' });
        }
    }

    try {
        const workbook = new ExcelJS.Workbook();
        // Decodificar base64 a buffer
        const buffer = Buffer.from(file, 'base64');
        logger.info('[IMPORT] buffer created, size:', buffer.length);
        await workbook.xlsx.load(buffer);
        
        // Debug: Listar todas las hojas del workbook
        const sheetNames = workbook.worksheets.map(ws => ws.name);
        logger.info('[IMPORT] Hojas encontradas:', sheetNames);

        const stats = { new: 0, update: 0, errors: 0 };
        const errors = [];
        const data = { groups: [], events: [], users: [], clients: [] };
        
        // Headers that indicate a header row (case insensitive)
        const headerValues = ['id', 'nombre', 'nombre completo', 'name', 'email', 'correo', 'telefono', 'phone', 'teléfono', 'estado', 'status', 'descripcion', 'description', 'ubicacion', 'location', 'fecha', 'date', 'display', 'username', 'rol', 'role', 'empresa', 'company', 'organización', 'organizacion', 'restricciones', 'vegano', 'cargo', 'grupo', 'grupo de clientes', 'localidad', 'código postal', 'codigo postal', 'fecha de nacimiento', 'fecha de alta'];

        // ─── PROCESAR EMPRESAS ───
        const empresasSheet = workbook.getWorksheet('Empresas') || workbook.getWorksheet('empresas');
        if (empresasSheet) {
            logger.info('[IMPORT] Hoja Empresas encontrada');
            const sheet = empresasSheet;
            const existingGroups = db.prepare("SELECT name, email FROM groups").all();
            
            sheet.eachRow({ skip: 1 }, (row, rowNumber) => {
                try {
                    const name = row.getCell(1).text?.trim();
                    if (!name) return;

                    // Skip header rows
                    const nameLower = (name || '').toLowerCase();
                    if (headerValues.includes(nameLower)) return;

                    const email = row.getCell(2).text?.trim() || '';
                    const phone = row.getCell(3).text?.trim() || '';
                    const status = row.getCell(4).text?.trim() || 'ACTIVE';
                    const description = row.getCell(5).text?.trim() || '';

                    // Verificar si existe
                    const exists = existingGroups.find(g => 
                        g.name.toLowerCase() === name.toLowerCase() || 
                        (g.email && g.email.toLowerCase() === email.toLowerCase())
                    );

                    if (exists) {
                        stats.update++;
                        data.groups.push({ name, email, phone, status, description, action: 'update', existing: exists });
                    } else {
                        stats.new++;
                        data.groups.push({ name, email, phone, status, description, action: 'create' });
                    }
                } catch(e) {
                    stats.errors++;
                    errors.push(`Fila ${rowNumber}: Error procesando empresa`);
                }
            });
        }

        // ─── PROCESAR EVENTOS ───
        logger.info('[IMPORT] Buscando hoja Eventos/eventos...');
        const eventosSheet = workbook.getWorksheet('Eventos') || workbook.getWorksheet('eventos');
        if (eventosSheet) {
            logger.info('[IMPORT] Hoja Eventos encontrada, procesando...');
            const sheet = eventosSheet;
            const existingEvents = db.prepare("SELECT name, date FROM events").all();
            
            sheet.eachRow({ skip: 1 }, (row, rowNumber) => {
                try {
                    const name = row.getCell(1).text?.trim();
                    if (!name) return;

                    // Skip header rows
                    const nameLower = (name || '').toLowerCase();
                    if (headerValues.includes(nameLower)) return;

                    const date = row.getCell(2).text?.trim() || '';
                    const location = row.getCell(3).text?.trim() || '';
                    const description = row.getCell(4).text?.trim() || '';
                    const group_name = row.getCell(5).text?.trim() || '';

                    const exists = existingEvents.find(e => 
                        e.name.toLowerCase() === name.toLowerCase() && e.date === date
                    );

                    if (exists) {
                        stats.update++;
                        data.events.push({ name, date, location, description, group_name, action: 'update', existing: exists });
                    } else {
                        stats.new++;
                        data.events.push({ name, date, location, description, group_name, action: 'create' });
                    }
                } catch(e) {
                    stats.errors++;
                    errors.push(`Fila ${rowNumber}: Error procesando evento`);
                }
            });
        }

        // ─── PROCESAR STAFF ───
        const staffSheet = workbook.getWorksheet('Staff') || workbook.getWorksheet('staff');
        if (staffSheet) {
            const sheet = workbook.getWorksheet('Staff');
            const existingUsers = db.prepare("SELECT username FROM users").all();
            
            sheet.eachRow({ skip: 1 }, (row, rowNumber) => {
                try {
                    const display_name = row.getCell(1).text?.trim();
                    const username = row.getCell(2).text?.trim();
                    const password = row.getCell(3).text?.trim() || '';
                    const role = row.getCell(4).text?.trim() || 'STAFF';
                    const phone = row.getCell(5).text?.trim() || '';
                    const company_name = row.getCell(6).text?.trim() || '';
                    const event_name = row.getCell(7).text?.trim() || '';

                    if (!username) return;
                    
                    // Skip header rows
                    const firstCell = (display_name || '').toLowerCase();
                    const secondCell = (username || '').toLowerCase();
                    if (headerValues.includes(firstCell) || headerValues.includes(secondCell)) {
                        return;
                    }

                    // No resolver nombres aquí - el execute lo hará con los mapas
                    const exists = existingUsers.find(u => u.username.toLowerCase() === username.toLowerCase());

                    if (exists) {
                        stats.update++;
                        data.users.push({ display_name, username, password, role, phone, company_name, event_name, action: 'update', existing: exists });
                    } else {
                        stats.new++;
                        data.users.push({ display_name, username, password, role, phone, company_name, event_name, action: 'create' });
                    }
                } catch(e) {
                    stats.errors++;
                    errors.push(`Fila ${rowNumber}: Error procesando staff`);
                }
            });
        }

        // ─── PROCESAR CLIENTES (con detección inteligente de columnas) ───
        // Aceptar cualquier hoja que tenga datos (no solo "Clientes")
        const clientesSheet = workbook.getWorksheet('Clientes') || workbook.getWorksheet('clientes') || workbook.worksheets[0];
        if (clientesSheet) {
            const sheet = clientesSheet;
            
            // Smart field detection keywords (igual que attendance)
            const clientFieldKeywords = {
                name: ['nombre', 'name', 'apellido', 'names', 'nombres', 'invitado', 'guest', 'attendee', 'nombre completo', 'full name', 'fullname'],
                email: ['email', 'correo', 'mail', 'e-mail', 'e_mail', 'correo electrónico', 'correo electronico'],
                phone: ['telefono', 'phone', 'teléfono', 'tel', 'celular', 'cel', 'movil', 'whatsapp', 'móvil'],
                organization: ['organizacion', 'organization', 'empresa', 'company', 'compañia', 'compania', 'entidad', 'organización', 'grupo', 'grupo de clientes'],
                position: ['cargo', 'position', 'puesto', 'rol', 'role', 'titulo', 'title', 'cargo'],
                dietary: ['dietary', 'dieta', 'restricciones', 'restriccion', 'alergia', 'alergias', 'notas', 'notes', 'restricciones alimenticias'],
                vegan: ['vegano', 'vegan', 'vegetariano', 'vegetarian'],
                address: ['direccion', 'address', 'dirección', 'ubicacion', 'location', 'domicilio'],
                city: ['ciudad', 'city', 'localidad', 'municipio', 'poblacion']
            };

            function detectClientCol(headerName, sampleValues) {
                const h = (headerName || '').toLowerCase().trim();
                // Excluir columnas de fecha explícitamente
                if (h.includes('fecha') || h.includes('date') || h.includes('nacimiento') || h.includes('alta')) {
                    return null;
                }
                // Keyword match
                for (const field in clientFieldKeywords) {
                    if (clientFieldKeywords[field].some(function(kw) { return h.includes(kw); })) {
                        return field;
                    }
                }
                // Content sampling
                if (sampleValues && sampleValues.length > 0) {
                    let atCount = 0, phoneCount = 0;
                    sampleValues.forEach(function(v) {
                        const s = (v || '').toString().trim();
                        if (s.includes('@') && s.includes('.')) atCount++;
                        if (s.replace(/[^0-9]/g,'').length >= 7) phoneCount++;
                    });
                    if (atCount >= sampleValues.length * 0.3) return 'email';
                    if (phoneCount >= sampleValues.length * 0.3) return 'phone';
                }
                return null;
            }

            // Leer encabezados y detectar columnas
            var headerRow = sheet.getRow(1);
            const colMap = {};  // { fieldName: columnIndex }
            const colHeaders = [];  // [{ index, name, detectedField }]
            
            headerRow.eachCell(function(cell, colNumber) {
                const headerName = cell.text?.trim() || 'Columna ' + colNumber;
                const sampleValues = [];
                
                // Recoger muestras de las primeras 5 filas
                for (let r = 2; r <= Math.min(6, sheet.rowCount); r++) {
                    const val = sheet.getRow(r).getCell(colNumber).text?.trim() || '';
                    if (val) sampleValues.push(val);
                }
                
                const detectedField = detectClientCol(headerName, sampleValues);
                colHeaders.push({ index: colNumber - 1, name: headerName, detectedField: detectedField });
                
                if (detectedField) {
                    colMap[detectedField] = colNumber - 1;  // 0-indexed
                }
            });
            
            logger.info('[IMPORT] Column detection:', colMap);
            logger.info('[IMPORT] Headers:', colHeaders.map(function(h) { return h.name + ' -> ' + (h.detectedField || '?'); }));
            
            const existingClients = db.prepare("SELECT id, name, email, phone, organization, position, dietary_notes, vegano FROM clients").all();
            
            // Procesar filas de datos
            sheet.eachRow({ skip: 1 }, (row, rowNumber) => {
                try {
                    // Obtener valores usando el mapeo de columnas detectado
                    const vals = {};
                    for (const field in colMap) {
                        vals[field] = row.getCell(colMap[field] + 1).text?.trim() || '';
                    }
                    
                    // Saltar si no hay nombre ni email
                    const name = vals.name || '';
                    const email = vals.email || '';
                    if (!name && !email) return;
                    
                    // Saltar filas de encabezado
                    const nameLower = (name || '').toLowerCase();
                    const emailLower = (email || '').toLowerCase();
                    if (headerValues.includes(nameLower) || headerValues.includes(emailLower)) {
                        return;
                    }
                    
                    // Buscar cliente existente por nombre o email
                    const exists = existingClients.find(function(c) { 
                        return (c.name && c.name.toLowerCase() === nameLower) ||
                               (c.email && c.email.toLowerCase() === emailLower);
                    });
                    
                    if (exists) {
                        // Actualizar solo campos vacíos/existentes
                        stats.update++;
                        data.clients.push({
                            id: exists.id,
                            name: name || exists.name,
                            email: email || exists.email,
                            phone: vals.phone || exists.phone || '',
                            company_name: vals.organization || exists.organization || '',
                            position: vals.position || exists.position || '',
                            dietary: vals.dietary || exists.dietary_notes || '',
                            vegan: vals.vegan || exists.vegano || '',
                            address: vals.address || '',
                            city: vals.city || '',
                            action: 'update',
                            existing: exists
                        });
                    } else {
                        stats.new++;
                        data.clients.push({
                            name: name,
                            email: email,
                            phone: vals.phone || '',
                            company_name: vals.organization || '',
                            position: vals.position || '',
                            dietary: vals.dietary || '',
                            vegan: vals.vegan || '',
                            address: vals.address || '',
                            city: vals.city || '',
                            action: 'create'
                        });
                    }
                } catch(e) {
                    stats.errors++;
                    errors.push('Fila ' + rowNumber + ': ' + e.message);
                }
            });
        }

        stats.message = `${stats.new} nuevos, ${stats.update} para actualizar, ${stats.errors} errores`;

        // ─── PROCESAR ASISTENTES (type: attendance) — BL-27 ───
        if (type === 'attendance') {
            let availableColumns = [];
            let allRows = [];
            let totalRows = 0;
            const detectedFields = {};
            // v12.44.854 (auditoría 2026-12-28, I1): el eventId y su permiso ya se validaron al
            // inicio del manejador (antes del parseo del archivo)
            const eventId = attendanceEventId;

            // Smart field detection keywords
            const fieldKeywords = {
                name: ['nombre', 'name', 'apellido', 'names', 'nombres', 'asistente', 'invitado', 'guest', 'attendee'],
                email: ['email', 'correo', 'mail', 'e-mail', 'e_mail'],
                phone: ['telefono', 'phone', 'teléfono', 'tel', 'celular', 'cel', 'movil', 'whatsapp'],
                organization: ['organizacion', 'organization', 'empresa', 'company', 'compañia', 'compania', 'entidad'],
                position: ['cargo', 'position', 'puesto', 'rol', 'role', 'titulo', 'title'],
                dietary: ['dietary', 'dieta', 'restricciones', 'restriccion', 'alergia', 'alergias', 'notas', 'notes'],
                vegan: ['vegano', 'vegan', 'vegetariano', 'vegetarian']
            };

            function smartDetectCol(headerName, sampleValues) {
                const h = headerName.toLowerCase().trim();
                // Try keyword match first
                for (const field in fieldKeywords) {
                    if (fieldKeywords[field].some(function(kw) { return h.includes(kw); })) {
                        return field;
                    }
                }
                // Try content sampling
                if (sampleValues && sampleValues.length > 0) {
                    let atCount = 0, digCount = 0;
                    sampleValues.forEach(function(v) {
                        const s = (v || '').toString().trim();
                        if (s.includes('@') && s.includes('.')) atCount++;
                        if (s.replace(/[^0-9]/g,'').length >= 7) digCount++;
                    });
                    if (atCount >= sampleValues.length * 0.3) return 'email';
                    if (digCount >= sampleValues.length * 0.3) return 'phone';
                }
                return null;
            }

            if (filename.toLowerCase().endsWith('.pdf')) {
                try {
                    const pdfParse = require('pdf-parse');
                    const pdfData = await pdfParse(buffer);
                    const text = pdfData.text;
                    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 5);
                    availableColumns = [{ index: 0, name: 'Dato Detectado' }];
                    allRows = lines.map(function(l) { return [l]; });
                    totalRows = lines.length;
                    stats.message = 'PDF: ' + lines.length + ' líneas';
                } catch (pdfErr) {
                    throw new Error('No se pudo procesar el PDF', { cause: pdfErr });
                }
            } else {
                // Try Excel first, fallback to CSV
                let sheet = null;
                try {
                    await workbook.xlsx.load(buffer);
                    sheet = workbook.getWorksheet('Asistentes') || workbook.getWorksheet(1) || workbook.getWorksheet('asistentes');
                } catch (e) {
                    // CSV fallback: try loading as CSV
                    // v12.44.854 (auditoría 2026-12-28, I3): el troceo manual `l.split(',')` rompía
                    // campos con comas/saltos entre comillas (RFC 4180); ahora usa parseCsv de
                    // src/utils/csv.js, que también autodetecta el delimitador ',' vs ';'.
                    try {
                        const csvBuffer = buffer.toString('utf-8');
                        const csvRows = parseCsv(csvBuffer);
                        if (csvRows.length > 0) {
                            // Create a temp worksheet manually
                            const wb2 = new ExcelJS.Workbook();
                            sheet = wb2.addWorksheet('Asistentes');
                            csvRows.forEach(function(cells, i) {
                                sheet.getRow(i+1).values = cells;
                            });
                        }
                    } catch (csvErr) {
                        throw new Error('No se pudo leer el archivo como Excel ni como CSV', { cause: csvErr });
                    }
                }
                if (!sheet) throw new Error('No se encontró una hoja válida en el archivo');

                // Headers
                headerRow = sheet.getRow(1);
                const colSample = {};
                headerRow.eachCell(function(cell, colNumber) {
                    const idx = colNumber - 1;
                    availableColumns.push({ index: idx, name: cell.text?.trim() || 'Columna ' + colNumber });
                    colSample[idx] = [];
                });

                // Collect all rows + sample values for smart detection
                sheet.eachRow({ skip: 1 }, function(row) {
                    const vals = [];
                    row.eachCell({ includeEmpty: true }, function(cell, colNumber) {
                        const v = cell.text?.trim() || '';
                        vals[colNumber - 1] = v;
                        if (colSample[colNumber - 1] && colSample[colNumber - 1].length < 5) {
                            colSample[colNumber - 1].push(v);
                        }
                    });
                    allRows.push(vals);
                });
                totalRows = allRows.length;

                // Smart detect fields
                availableColumns.forEach(function(col) {
                    const field = smartDetectCol(col.name, colSample[col.index]);
                    if (field) detectedFields[col.index] = field;
                });

                // Load existing guests for fuzzy matching
                let existingGuests = [];
                if (eventId) {
                    try {
                        // v12.44.854 (auditoría 2026-12-28, I2): getEventConnection directo devolvía
                        // null si la BD del evento aún no existía (los duplicados nunca se detectaban
                        // en la primera importación); getEventDb cae a la maestra, donde también
                        // viven los invitados de eventos sin BD propia.
                        const tdb2 = getEventDb(eventId);
                        if (tdb2) existingGuests = tdb2.prepare("SELECT id, name, email, phone FROM guests WHERE event_id = ?").all(eventId);
                    } catch (_) {}
                }

                // Fuzzy duplicate detection
                let fuzzyNew = 0, fuzzyUpdate = 0;
                allRows.forEach(function(vals) {
                    let isDuplicate = false;
                    for (let g = 0; g < existingGuests.length; g++) {
                        const eg = existingGuests[g];
                        // Email match
                        for (const ei in detectedFields) {
                            if (detectedFields[ei] === 'email') {
                                const ve = (vals[ei] || '').toString().toLowerCase().trim();
                                if (ve && eg.email && ve === eg.email.toLowerCase().trim()) { isDuplicate = true; break; }
                            }
                        }
                        if (isDuplicate) break;
                        // Phone match (normalized)
                        for (const pi in detectedFields) {
                            if (detectedFields[pi] === 'phone') {
                                const vp = (vals[pi] || '').toString().replace(/[^0-9]/g,'');
                                const ep = (eg.phone || '').replace(/[^0-9]/g,'');
                                if (vp && ep && vp === ep) { isDuplicate = true; break; }
                            }
                        }
                        if (isDuplicate) break;
                        // Name fuzzy match
                        for (const ni in detectedFields) {
                            if (detectedFields[ni] === 'name') {
                                const vn = (vals[ni] || '').toString().toLowerCase().trim();
                                const en = (eg.name || '').toLowerCase().trim();
                                if (vn && en && (vn === en || vn.includes(en) || en.includes(vn))) { isDuplicate = true; break; }
                            }
                        }
                        if (isDuplicate) break;
                    }
                    if (isDuplicate) fuzzyUpdate++;
                    else fuzzyNew++;
                });

                stats.new = fuzzyNew;
                stats.update = fuzzyUpdate;
                stats.message = (filename.toLowerCase().endsWith('.csv') ? 'CSV' : 'Excel') + ': ' + totalRows + ' filas. (' + fuzzyNew + ' nuevos, ' + fuzzyUpdate + ' existentes)';
            }

            return res.json({
                success: true,
                data: data,
                stats: { new: stats.new, update: stats.update, errors: stats.errors, totalRows: totalRows, message: stats.message },
                availableColumns: availableColumns,
                previewRows: allRows.slice(0, 10),
                allRows: allRows,
                detectedFields: detectedFields || {},
                isMappingRequired: true
            });
        }

        res.json({ success: true, data, stats, errors });
    } catch(e) {
        logger.error('Error validando archivo:', e);
        res.status(500).json({ success: false, message: 'Error validando archivo: ' + e.message });
    }
});

// ══════════════════════════════════════════════════════════════
// EJECUTAR IMPORTACIÓN
// ══════════════════════════════════════════════════════════════
router.post('/execute', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    try {
        const { type } = req.body;
        const data = req.body.data || {}; // Protección contra undefined

        // v12.44.846 (auditoría 2026-11-25, S1/S11): la importación escribía en tablas globales (grupos,
        // eventos, usuarios, clientes) usando nombres que vienen del archivo: un PRODUCTOR podía
        // actualizarse a ADMIN, crear/editar grupos y eventos ajenos o colar asistentes en cualquier
        // evento. Quien no es ADMIN solo toca sus propios grupos, eventos y usuarios.
        const importerIsAdmin = req.userRole === 'ADMIN';
        const importerGroups = importerIsAdmin ? [] : getProducerGroups(req.userId);
        const IMPORT_ROLES = ['ADMIN', 'PRODUCTOR', 'STAFF', 'CLIENTE', 'LOGISTICO', 'ORGANIZER'];
        const canUseGroup = (groupId) => importerIsAdmin || importerGroups.includes(groupId);
        const canUseEvent = (eventId) => importerIsAdmin || hasEventAccess(req.userId, eventId, req.userRole);
        const rejected = { groups: [], events: [], roles: [], groups_users: [], events_users: [], clients: [] };
        for (const key of ['groups', 'events', 'users', 'clients']) {
            if (data[key] !== undefined && !Array.isArray(data[key])) {
                return res.status(400).json({ success: false, message: 'Datos de "' + key + '" inválidos' });
            }
        }

        // L-1B.1 (v12.44.818): declaración obligatoria de autorización de tratamiento
        // (Ley 1581 arts. 8-9 y 18). Cada importación queda como acto documentado de
        // debida diligencia: quién, cuándo, qué tipo y cuántos registros.
        const attestationGiven = req.body.attestation === true || req.body.attestation === 'true';
        if (!attestationGiven) {
            return res.status(400).json({
                success: false,
                message: 'Declaración requerida: confirma que cuentas con la autorización previa de los titulares de estos datos personales (Ley 1581 de 2012)'
            });
        }
        const attestationFileName = String(req.body.file_name || '').slice(0, 200);

        logger.info('[IMPORT EXECUTE] Type:', type);
        logger.info('[IMPORT EXECUTE] Groups:', data.groups?.length || 0);
        logger.info('[IMPORT EXECUTE] Events:', data.events?.length || 0);
        logger.info('[IMPORT EXECUTE] Users:', data.users?.length || 0);
        
        let imported = 0;
        let updated = 0;
        let duplicates = 0;
        
        // Mapas para resolver nombres a IDs durante esta importación
        const createdGroupsMap = {};  // nombre_lowercase -> id
        const createdEventsMap = {};  // nombre_lowercase -> id

        // ════════════════════════════════════════════════════════════
        // PASO 1: Importar/Crear GRUPOS/EMPRESAS primero
        // ════════════════════════════════════════════════════════════
        if (data.groups && data.groups.length > 0) {
            logger.info('[IMPORT] Step 1 - Processing groups:', data.groups.length);
            
            const groupsTx = db.transaction((groups) => {
                for (const g of groups) {
                    logger.info('[IMPORT] Group:', g.name, 'email:', g.email);
                    
                    // Buscar por nombre O email
                    let existing = null;
                    if (g.name) {
                        existing = db.prepare("SELECT id, name FROM groups WHERE LOWER(name) = LOWER(?)").get(g.name);
                    }
                    if (!existing && g.email) {
                        existing = db.prepare("SELECT id, name FROM groups WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)").get(g.email);
                    }
                    
                    if (existing) {
                        // v12.44.846 (S1/S11): quien no es ADMIN solo actualiza empresas a las que pertenece
                        if (!canUseGroup(existing.id)) { rejected.groups.push(g.name); continue; }
                        logger.info('[IMPORT] Updating group:', existing.name, 'id:', existing.id);
                        db.prepare("UPDATE groups SET email = ?, phone = ?, status = ?, description = ? WHERE id = ?")
                            .run(g.email, g.phone, g.status, g.description, existing.id);
                        updated++;
                        // Registrar en mapa para siguientes pasos
                        createdGroupsMap[g.name.trim().toLowerCase()] = existing.id;
                    } else {
                        // v12.44.846 (S1/S11): crear empresas (tenants) es exclusivo del ADMIN
                        if (!importerIsAdmin) { rejected.groups.push(g.name); continue; }
                        logger.info('[IMPORT] Creating new group:', g.name);
                        const newId = getValidId('groups');
                        db.prepare("INSERT INTO groups (id, name, email, phone, status, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                            .run(newId, g.name, g.email, g.phone, g.status, g.description, new Date().toISOString());
                        imported++;
                        // Registrar en mapa para siguientes pasos
                        createdGroupsMap[g.name.trim().toLowerCase()] = newId;
                    }
                }
            });
            groupsTx(data.groups);
        }

        // ════════════════════════════════════════════════════════════
        // PASO 2: Importar/Crear EVENTOS (usando mapa de empresas)
        // ════════════════════════════════════════════════════════════
        if (data.events && data.events.length > 0) {
            logger.info('[IMPORT] Step 2 - Processing events:', data.events.length);
            
            // Obtener empresas existentes de BD para complementar el mapa
            const allGroups = db.prepare("SELECT id, name FROM groups").all();
            for (const g of allGroups) {
                if (!createdGroupsMap[g.name.toLowerCase()]) {
                    createdGroupsMap[g.name.toLowerCase()] = g.id;
                }
            }
            
            const eventsTx = db.transaction((events) => {
                for (const e of events) {
                    logger.info('[IMPORT] Event:', e.name, 'date:', e.date, 'group:', e.group_name);
                    
                    // Resolver nombre de empresa a ID (primero mapa local, luego BD)
                    let resolvedGroupId = null;
                    if (e.group_name) {
                        const groupNameLower = e.group_name.trim().toLowerCase();
                        if (createdGroupsMap[groupNameLower]) {
                            resolvedGroupId = createdGroupsMap[groupNameLower];
                            logger.info('[IMPORT] Resolved group from created:', e.group_name, '->', resolvedGroupId);
                        } else {
                            // Buscar en BD
                            const foundGroup = db.prepare("SELECT id FROM groups WHERE LOWER(name) = LOWER(?)").get(e.group_name);
                            if (foundGroup) {
                                resolvedGroupId = foundGroup.id;
                                logger.info('[IMPORT] Resolved group from DB:', e.group_name, '->', resolvedGroupId);
                            }
                        }
                    }
                    
                    // Buscar evento existente
                    let existing = null;
                    if (e.name && e.date) {
                        existing = db.prepare("SELECT id, name FROM events WHERE LOWER(name) = LOWER(?) AND date = ?").get(e.name, e.date);
                    }
                    
                    if (existing) {
                        // v12.44.846 (S1/S11): quien no es ADMIN solo actualiza eventos a los que ya tiene acceso
                        if (!canUseEvent(existing.id)) { rejected.events.push(e.name); continue; }
                        if (!importerIsAdmin && resolvedGroupId && !canUseGroup(resolvedGroupId)) { rejected.events.push(e.name); continue; }
                        logger.info('[IMPORT] Updating event:', existing.name);
                        let newGroupId = resolvedGroupId || null;
                        if (!importerIsAdmin) {
                            const cur = db.prepare("SELECT group_id FROM events WHERE id = ?").get(existing.id);
                            newGroupId = (cur && cur.group_id) || resolvedGroupId || null;
                        }
                        db.prepare("UPDATE events SET location = ?, description = ?, group_id = ?, has_own_db = 1 WHERE id = ?")
                            .run(e.location, e.description, newGroupId, existing.id);
                        // Crear DB del evento si no existe
                        createEventDatabase(existing.id);
                        updated++;
                        // Registrar en mapa
                        createdEventsMap[e.name.toLowerCase()] = existing.id;
                    } else {
                        // v12.44.846 (S1/S11): el evento nuevo solo cae en una empresa del importador
                        if (!canUseGroup(resolvedGroupId)) { rejected.events.push(e.name); continue; }
                        logger.info('[IMPORT] Creating new event:', e.name);
                        const newId = getValidId('events');
                        db.prepare("INSERT INTO events (id, user_id, name, date, location, description, group_id, status, created_at, has_own_db) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 1)")
                            .run(newId, req.userId, e.name, e.date, e.location, e.description, resolvedGroupId || null, new Date().toISOString());
                        // Crear DB del evento
                        createEventDatabase(newId);
                        imported++;
                        // Registrar en mapa
                        createdEventsMap[e.name.toLowerCase()] = newId;
                    }
                }
            });
            eventsTx(data.events);
        }

        // ════════════════════════════════════════════════════════════
        // PASO 3: Importar/Crear STAFF (usando mapas de empresas y eventos)
        // ════════════════════════════════════════════════════════════
        if (data.users && data.users.length > 0) {
            logger.info('[IMPORT] Step 3 - Processing users:', data.users.length);
            const bcrypt = require('bcryptjs');
            
            // Complementar mapas con datos de BD
            const allGroups = db.prepare("SELECT id, name FROM groups").all();
            for (const g of allGroups) {
                if (!createdGroupsMap[g.name.toLowerCase()]) {
                    createdGroupsMap[g.name.toLowerCase()] = g.id;
                }
            }
            
            const allEvents = db.prepare("SELECT id, name FROM events").all();
            for (const ev of allEvents) {
                if (!createdEventsMap[ev.name.toLowerCase()]) {
                    createdEventsMap[ev.name.toLowerCase()] = ev.id;
                }
            }
            
            const usersTx = db.transaction((users) => {
                for (const u of users) {
                    logger.info('[IMPORT] User:', u.username, 'display_name:', u.display_name, 'company:', u.company_name, 'event:', u.event_name);
                    
                    // Resolver company_name a group_id (usar mapa local primero, luego BD)
                    let resolvedGroupId = null;
                    if (u.company_name) {
                        const companyLower = u.company_name.toLowerCase();
                        if (createdGroupsMap[companyLower]) {
                            resolvedGroupId = createdGroupsMap[companyLower];
                            logger.info('[IMPORT] Resolved company from map:', u.company_name, '->', resolvedGroupId);
                        }
                    }
                    
                    // Buscar por username (email)
                    let existingUser = null;
                    if (u.username) {
                        existingUser = db.prepare("SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)").get(u.username);
                    }
                    
                    let userId;
                    
                    if (existingUser) {
                        logger.info('[IMPORT] Updating user:', existingUser.username);
                        // v12.44.846 (S1): en una actualización el rol NUNCA cambia (antes venía del archivo y
                        // un PRODUCTOR podía escribir role=ADMIN sobre su propia fila). El usuario existente
                        // solo se toca si ya es de una empresa del importador.
                        const cur = db.prepare("SELECT role, group_id FROM users WHERE id = ?").get(existingUser.id);
                        if (!cur || !canUseGroup(cur.group_id)) { rejected.groups_users.push(u.username); continue; }
                        db.prepare("UPDATE users SET display_name = ?, phone = ?, group_id = ? WHERE id = ?")
                            .run(u.display_name, u.phone, (resolvedGroupId && canUseGroup(resolvedGroupId)) ? resolvedGroupId : (cur.group_id || null), existingUser.id);
                        userId = existingUser.id;
                        updated++;
                    } else {
                        // v12.44.846 (S1): usuario nuevo solo dentro de una empresa del importador
                        if (!canUseGroup(resolvedGroupId)) { rejected.groups_users.push(u.username); continue; }
                        logger.info('[IMPORT] Creating new user (APPROVED):', u.username);
                        try {
                            const hashedPassword = passwordHashes[u.username]; // v12.44.852 (P8): pre-hasheado
                            userId = getValidId('users');
                            db.prepare("INSERT INTO users (id, username, password, role, display_name, phone, group_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?)")
                                .run(userId, u.username, hashedPassword, u.role, u.display_name, u.phone, resolvedGroupId || null, new Date().toISOString());
                            imported++;
                        } catch(createErr) {
                            if (createErr.message.includes('UNIQUE constraint failed')) {
                                logger.info('[IMPORT] User already exists (skipping):', u.username);
                                // Buscar el usuario existente y usarlo
                                const existing = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(u.username);
                                if (existing) {
                                    userId = existing.id;
                                    logger.info('[IMPORT] Using existing user ID:', userId);
                                } else {
                                    continue; // Saltar este usuario
                                }
                            } else {
                                throw createErr; // Re-lanzar otros errores
                            }
                        }
                    }
                    
                    // Vincular a eventos (soporta múltiples eventos separados por coma)
                    if (u.event_name && userId) {
                        const eventNames = u.event_name.split(',').map(e => e.trim()).filter(e => e);
                        let linkedCount = 0;
                        for (const eventName of eventNames) {
                            const eventLower = eventName.toLowerCase();
                            const eventId = createdEventsMap[eventLower];
                            
                            if (eventId) {
                                // v12.44.846 (S1/S11): quien no es ADMIN solo vincula usuarios a eventos propios
                                if (!canUseEvent(eventId)) { rejected.events_users.push(eventName); continue; }
                                logger.info('[IMPORT] Linking user to event:', u.username, '->', eventName, '(', eventId, ')');
                                try {
                                    db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
                                        .run(getValidId('user_events'), userId, eventId, new Date().toISOString());
                                    linkedCount++;
                                } catch(linkErr) {
                                    logger.info('[IMPORT] Warning: Could not link user to event:', linkErr.message);
                                }
                            } else {
                                logger.info('[IMPORT] Warning: Event not found:', eventName);
                            }
                        }
                        if (linkedCount > 0) {
                            logger.info('[IMPORT] User', u.username, 'linked to', linkedCount, 'events');
                        }
                    }
                }
            });
            // v12.44.846 (S1): el rol ya no llega crudo del archivo: lista cerrada de roles y ADMIN solo si
            // quien importa es ADMIN (antes un PRODUCTOR se creaba como ADMIN con status APPROVED).
            const safeUsers = [];
            for (const u of data.users) {
                const role = String(u.role || 'STAFF').trim().toUpperCase();
                if (!IMPORT_ROLES.includes(role) || (role === 'ADMIN' && !importerIsAdmin)) {
                    rejected.roles.push(u.username);
                    continue;
                }
                safeUsers.push(Object.assign({}, u, { role }));
            }
            // v12.44.852 (P8): bcrypt ANTES de la transacción (hashSync de ~100 ms por usuario dentro
            // de la transacción bloqueaba el event loop y mantenía el lock de escritura de la BD)
            const passwordHashes = {};
            const bcryptPre = require('bcryptjs');
            for (const u of safeUsers) {
                passwordHashes[u.username] = u.password
                    ? bcryptPre.hashSync(u.password, 10)
                    : bcryptPre.hashSync(require('crypto').randomBytes(12).toString('base64url'), 10);
            }
            usersTx(safeUsers);
        }

        logger.info('[IMPORT] Result - imported:', imported, 'updated:', updated);

        // ════════════════════════════════════════════════════════════
        // PASO 4: Importar/Crear CLIENTES (con detección inteligente de columnas)
        // ════════════════════════════════════════════════════════════
        if (data.clients && data.clients.length > 0) {
            logger.info('[IMPORT] Step 4 - Processing clients:', data.clients.length);
            
            // Complementar mapas con datos de BD
            const allGroups = db.prepare("SELECT id, name FROM groups").all();
            for (const g of allGroups) {
                if (!createdGroupsMap[g.name.toLowerCase()]) {
                    createdGroupsMap[g.name.toLowerCase()] = g.id;
                }
            }
            
            const allEvents = db.prepare("SELECT id, name FROM events").all();
            for (const ev of allEvents) {
                if (!createdEventsMap[ev.name.toLowerCase()]) {
                    createdEventsMap[ev.name.toLowerCase()] = ev.id;
                }
            }
            
            // Verificar si las columnas de extended fields existen en la BD
            const clientCols = db.prepare("PRAGMA table_info(clients)").all().map(function(c) { return c.name; });
            const hasExtendedFields = clientCols.includes('position') || clientCols.includes('dietary_notes') || clientCols.includes('vegano');
            
            const clientsTx = db.transaction((clients) => {
                for (const c of clients) {
                    logger.info('[IMPORT] Client:', c.name, 'email:', c.email, 'org:', c.company_name, 'phone:', c.phone);
                    
                    // Resolver company_name a group_id
                    let resolvedGroupId = null;
                    if (c.company_name) {
                        const companyLower = c.company_name.toLowerCase();
                        if (createdGroupsMap[companyLower]) {
                            resolvedGroupId = createdGroupsMap[companyLower];
                        }
                    }
                    
                    // Buscar por name o email
                    let existingClient = null;
                    if (c.name) {
                        existingClient = db.prepare("SELECT id, email, phone, organization, position, dietary_notes, vegano, group_id FROM clients WHERE LOWER(name) = LOWER(?)").get(c.name);
                    }
                    if (!existingClient && c.email) {
                        existingClient = db.prepare("SELECT id, email, phone, organization, position, dietary_notes, vegano, group_id FROM clients WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)").get(c.email);
                    }
                    
                    let clientId;
                    
                    if (existingClient) {
                        // v12.44.846 (S1/S11): quien no es ADMIN solo toca clientes de sus grupos
                        if (!canUseGroup(existingClient.group_id)) { rejected.clients.push(c.name); continue; }
                        // Actualización inteligente: solo actualizar campos que están vacíos o son diferentes
                        const updates = [];
                        const params = [];
                        
                        if (c.email && (!existingClient.email || existingClient.email === '')) {
                            updates.push('email = ?'); params.push(c.email);
                        }
                        if (c.phone && (!existingClient.phone || existingClient.phone === '')) {
                            updates.push('phone = ?'); params.push(c.phone);
                        }
                        if (c.company_name && (!existingClient.organization || existingClient.organization === '')) {
                            updates.push('organization = ?'); params.push(c.company_name);
                        }
                        if (resolvedGroupId && !existingClient.group_id && canUseGroup(resolvedGroupId)) {
                            updates.push('group_id = ?'); params.push(resolvedGroupId);
                        }
                        
                        // Extended fields (si existen en la BD)
                        if (hasExtendedFields) {
                            if (c.position && (!existingClient.position || existingClient.position === '')) {
                                updates.push('position = ?'); params.push(c.position);
                            }
                            if (c.dietary && (!existingClient.dietary_notes || existingClient.dietary_notes === '')) {
                                updates.push('dietary_notes = ?'); params.push(c.dietary);
                            }
                            if (c.vegan && (!existingClient.vegano || existingClient.vegano === '')) {
                                updates.push('vegano = ?'); params.push(c.vegan);
                            }
                        }
                        
                        if (updates.length > 0) {
                            params.push(existingClient.id);
                            db.prepare("UPDATE clients SET " + updates.join(', ') + " WHERE id = ?").run(...params);
                            logger.info('[IMPORT] Updated client:', c.name, '- fields:', updates.join(', '));
                        }
                        
                        clientId = existingClient.id;
                        updated++;
                    } else {
                        // v12.44.846 (S1/S11): cliente nuevo solo dentro de una empresa del importador
                        if (!canUseGroup(resolvedGroupId)) { rejected.clients.push(c.name); continue; }
                        // Crear nuevo cliente con todos los campos disponibles
                        clientId = getValidId('clients');
                        if (hasExtendedFields) {
                            db.prepare("INSERT INTO clients (id, name, email, phone, group_id, organization, position, dietary_notes, vegano, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)")
                                .run(clientId, c.name, c.email, c.phone, resolvedGroupId || null, c.company_name || null, c.position || null, c.dietary || null, c.vegan || null, new Date().toISOString());
                        } else {
                            db.prepare("INSERT INTO clients (id, name, email, phone, group_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)")
                                .run(clientId, c.name, c.email, c.phone, resolvedGroupId || null, new Date().toISOString());
                        }
                        logger.info('[IMPORT] Created client:', c.name);
                        // v12.44.857 (hallazgo al integrar la auditoría 2026-12-28, R2-clientes): el importador
                        // que no es ADMIN queda asignado al cliente que acaba de crear. La lista de clientes
                        // solo muestra los asignados en client_users, así que sin esta fila importaba
                        // clientes que después no veía.
                        if (!importerIsAdmin) {
                            db.prepare("INSERT OR IGNORE INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)")
                                .run(getValidId('client_users'), clientId, req.userId, new Date().toISOString());
                        }
                        imported++;
                    }
                }
            });
            clientsTx(data.clients);
        }

        // ════════════════════════════════════════════════════════════
        // PASO 5: Importar/Actualizar ASISTENTES (Attendance)
        // ════════════════════════════════════════════════════════════
        if (type === 'attendance') {
            const eventId = castId('events', req.body.eventId);
            if (!eventId) throw new Error('Se requiere un Event ID válido para importar asistentes');
            // v12.44.846 (auditoría 2026-11-25, S11): los asistentes solo se importan a eventos propios
            if (!canUseEvent(eventId)) {
                return res.status(403).json({ success: false, message: 'No tienes acceso a este evento' });
            }

            let attendeesToProcess = [];

            // Opción A: Se envía el mapeo y el archivo para procesar en el servidor (RECOMENDADO)
            if (req.body.mapping && req.body.file) {
                const buffer = Buffer.from(req.body.file, 'base64');
                const workbook = new ExcelJS.Workbook();
                // v12.44.854 (auditoría 2026-12-28, I3): /execute de asistencia solo aceptaba .xlsx
                // (workbook.xlsx.load revienta con un CSV y caía al catch global → 500) mientras
                // /validate sí admitía CSV. Ahora: si el nombre termina en .csv se parsea directo;
                // si el Excel falla, se intenta como CSV con parseCsv (RFC 4180).
                let looksCsv = String(req.body.filename || req.body.file_name || '').toLowerCase().endsWith('.csv');
                let sheet = null;
                if (!looksCsv) {
                    try {
                        await workbook.xlsx.load(buffer);
                        sheet = workbook.getWorksheet('Asistentes') || workbook.getWorksheet(1) || workbook.getWorksheet('asistentes');
                    } catch (xlsxErr) {
                        looksCsv = true;
                    }
                }
                if (!sheet && looksCsv) {
                    const csvRows = parseCsv(buffer.toString('utf-8'));
                    if (csvRows.length > 0) {
                        const wb2 = new ExcelJS.Workbook();
                        sheet = wb2.addWorksheet('Asistentes');
                        csvRows.forEach(function(cells, i) { sheet.getRow(i + 1).values = cells; });
                    }
                }
                if (!sheet) throw new Error('No se pudo leer el archivo como Excel ni como CSV');

                const m = req.body.mapping;
                
                sheet.eachRow({ skip: 1 }, (row) => {
                    const getVal = (idx) => {
                        if (idx === undefined || idx === null || idx === "") return null;
                        const cell = row.getCell(parseInt(idx) + 1);
                        const val = cell.text?.trim() || (cell.value?.toString() || "").trim();
                        // Importante: devolver null si está vacío para que el COALESCE de SQL funcione
                        return val || null;
                    };

                    const a = {
                        name: getVal(m.name),
                        email: getVal(m.email),
                        phone: getVal(m.phone),
                        organization: getVal(m.organization),
                        cargo: getVal(m.cargo),
                        vegano: getVal(m.vegano),
                        restricciones: getVal(m.restricciones)
                    };

                    // Guardar si tiene al menos email
                    if (a.email) {
                        // Fallback de nombre solo si es NUEVO registro
                        attendeesToProcess.push(a);
                    }
                });
            } else if (data.attendance && data.attendance.length > 0) {
                // Opción B: Datos ya procesados (Legacy o Simple)
                attendeesToProcess = data.attendance;
            }

            if (attendeesToProcess.length === 0) {
                throw new Error('No se encontraron asistentes válidos para procesar');
            }

            logger.info(`[IMPORT] Step 5 - Processing ${attendeesToProcess.length} attendees for event:`, eventId);
            
            // Obtener la base de datos correcta
            const targetDb = createEventDatabase(eventId);
            if (!targetDb) throw new Error('Error de persistencia en evento');
        
        // --- Migración de Emergencia para Eventos Independientes (V12.44.305) ---
        try {
            const columns = targetDb.prepare("PRAGMA table_info(guests)").all().map(c => c.name);
            const requiredColumns = ['created_at', 'cargo', 'vegano', 'restricciones', 'validated', 'qr_token', 'organization', 'phone', 'position', 'dietary_notes'];
            requiredColumns.forEach(col => {
                if (!columns.includes(col)) {
                    let def = "TEXT";
                    if (col === 'vegano') def = "TEXT DEFAULT 'NO'";
                    if (col === 'validated') def = "INTEGER DEFAULT 0";
                    if (col === 'created_at') def = "TEXT DEFAULT CURRENT_TIMESTAMP";
                    targetDb.exec(`ALTER TABLE guests ADD COLUMN ${col} ${def}`);
                    logger.info(`[MIGRATION-EVENT] Columna ${col} añadida a guests del evento ${eventId}`);
                }
            });
        } catch (migErr) {
            logger.error('[MIGRATION-EVENT] Error migrando DB del evento:', migErr.message);
        }
            
            // Contadores ya inicializados al inicio del manejador
             
            
            const attendanceTx = targetDb.transaction((attendees) => {
                for (const a of attendees) {
                    if (!a.email) continue;
                    const emailLower = a.email.toLowerCase().trim();

                    // Normalización de Vegano (V12.44.311)
                    const vRaw = (a.vegano || "").toString().trim().toUpperCase();
                    const vNorm = (!vRaw || vRaw === 'NO' || vRaw === 'N' || vRaw === 'FALSE' || vRaw === '0') ? 'NO' :
                                 (vRaw === 'SI' || vRaw === 'SÍ' || vRaw === 'YES' || vRaw === 'TRUE' || vRaw === '1') ? 'SI' : 'NO';

                    // Fallback de nombre: usar email si no hay nombre
                    const cleanName = (a.name || "").trim();
                    const provisionalName = cleanName || emailLower.split('@')[0];

                    // 1. Gestionar tabla 'guests'
                    const guest = targetDb.prepare("SELECT id, name FROM guests WHERE event_id = ? AND LOWER(email) = ?").get(eventId, emailLower);
                    
                    if (guest) {
                        duplicates++; // Marcado como existente/duplicado
                        // Solo actualizar el nombre si el nuevo nombre no está vacío
                        const nameToUpdate = cleanName || guest.name || provisionalName;

                        targetDb.prepare(`
                            UPDATE guests SET 
                                name = ?, 
                                phone = COALESCE(?, phone), 
                                organization = COALESCE(?, organization), 
                                position = COALESCE(?, position),
                                cargo = COALESCE(?, cargo),
                                dietary_notes = COALESCE(?, dietary_notes),
                                restricciones = COALESCE(?, restricciones),
                                vegano = COALESCE(?, vegano)
                            WHERE id = ?
                        `).run(
                            nameToUpdate, 
                            a.phone, a.organization, 
                            a.cargo || a.position, a.cargo || a.position,
                            a.restricciones || a.dietary_notes, a.restricciones || a.dietary_notes,
                            vNorm,
                            guest.id
                        );
                        updated++;
                    } else {
                        logger.info('[IMPORT] Creating new guest:', emailLower);
                        const guestId = getValidId('guests');
                        const qrToken = require('uuid').v4();
                        
                        targetDb.prepare(`
                            INSERT INTO guests (
                                id, event_id, name, email, phone, organization, position, cargo, 
                                dietary_notes, restricciones, vegano, qr_token, created_at
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        `).run(
                            guestId, eventId, provisionalName, emailLower, a.phone, a.organization, 
                            a.cargo || (a.position || null), a.cargo || (a.position || null),
                            a.restricciones || (a.dietary_notes || null), a.restricciones || (a.dietary_notes || null),
                            vNorm, qrToken, new Date().toISOString()
                        );
                    imported++;
                    }
                }
            });
            attendanceTx(attendeesToProcess);
        }

        // L-1B.1 (v12.44.818): registro auditable de la declaración de autorización
        try {
            const { logAction, AUDIT_ACTIONS } = require('../security/audit');
            logAction(req, AUDIT_ACTIONS.GUEST_IMPORTED, {
                import_type: type || 'unknown',
                imported, updated, duplicates,
                total: imported + updated,
                file_name: attestationFileName || null,
                attestation: 'Titular declara y garantiza que cuenta con autorización previa, expresa e informada de los titulares para el tratamiento de sus datos (Ley 1581/2012)'
            });
        } catch (_) {}

        res.json({ success: true, imported, updated, duplicates, total: imported + updated, attestation_recorded: true,
            // v12.44.846 (S1/S11): filas que el control de acceso dejó fuera (sin tocar datos ajenos)
            rejected_access: { groups: rejected.groups.length, events: rejected.events.length, roles: rejected.roles.length, groups_users: rejected.groups_users.length, events_users: rejected.events_users.length, clients: rejected.clients.length } });
    } catch(e) {
        logger.error('Error ejecutando importacion:', e);
        res.status(500).json({ success: false, message: 'Error en importacion: ' + e.message });
    }
});

// ══════════════════════════════════════════════════════════════
// EXPORTAR DATOS
// ══════════════════════════════════════════════════════════════
router.get('/:type', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    const { type } = req.params;
    const format = req.query.format || 'excel';

    // v12.44.854 (auditoría 2026-12-28, I1): hasta hoy cualquier PRODUCTOR exportaba TODAS las
    // empresas, eventos, usuarios y clientes del sistema. Quien no es ADMIN solo ve los de sus
    // grupos (getProducerGroups), con el mismo criterio que /execute: canUseGroup para empresas/
    // usuarios/clientes y canUseEvent (hasEventAccess) para eventos.
    const exporterIsAdmin = req.userRole === 'ADMIN';
    const exporterGroups = exporterIsAdmin ? [] : getProducerGroups(req.userId);
    const canUseGroup = (groupId) => exporterIsAdmin || (groupId != null && exporterGroups.includes(groupId));
    const canUseEvent = (eventId) => exporterIsAdmin || hasEventAccess(req.userId, eventId, req.userRole);

    try {
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Check Pro';
        workbook.created = new Date();

        if (type === 'groups' || type === 'all') {
            // ─── EXPORTAR GRUPOS/EMPRESAS (matching import template) ───
            const groupsSheet = workbook.addWorksheet('Empresas');
            groupsSheet.columns = [
                { header: 'Nombre', key: 'name', width: 30 },
                { header: 'Email', key: 'email', width: 30 },
                { header: 'Teléfono', key: 'phone', width: 20 },
                { header: 'Estado', key: 'status', width: 15 },
                { header: 'Descripción', key: 'description', width: 40 }
            ];

            // v12.44.854 (auditoría 2026-12-28, I1): solo las empresas del propio PRODUCTOR
            const groups = db.prepare("SELECT id, name, email, phone, status, description FROM groups ORDER BY created_at DESC").all()
                .filter(function(g) { return canUseGroup(g.id); });
            // v12.44.859 (auditoría 2026-12-28, M8): cada celda de texto pasa por csvCell (neutraliza
            // "= + - @" iniciales). ExcelJS no convierte texto en fórmula, pero el dato queda blindado.
            groupsSheet.addRows(groups.map(function(g) { return { name: csvCell(g.name), email: csvCell(g.email), phone: csvCell(g.phone), status: csvCell(g.status), description: csvCell(g.description) }; }));

            groupsSheet.getRow(1).font = { bold: true };
            groupsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7c3aed' } };
            groupsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        }
        
        if (type === 'events' || type === 'all') {
            // ─── EXPORTAR EVENTOS (matching import template) ───
            const eventsSheet = workbook.addWorksheet('Eventos');
            eventsSheet.columns = [
                { header: 'Nombre', key: 'name', width: 30 },
                { header: 'Fecha', key: 'date', width: 20 },
                { header: 'Ubicación', key: 'location', width: 30 },
                { header: 'Descripción', key: 'description', width: 40 },
                { header: 'Empresa', key: 'company_name', width: 25 }
            ];

            // Obtener eventos con nombre de empresa
            // v12.44.854 (auditoría 2026-12-28, I1): solo los eventos propios o de sus grupos
            // (canUseEvent = hasEventAccess, igual que /execute)
            const events = db.prepare(`
                SELECT e.id, e.name, e.date, e.location, e.description, g.name as company_name
                FROM events e
                LEFT JOIN groups g ON e.group_id = g.id
                ORDER BY e.created_at DESC
            `).all().filter(function(ev) { return canUseEvent(ev.id); });
            // v12.44.859 (auditoría 2026-12-28, M8): celdas neutralizadas con csvCell (ver Empresas)
            eventsSheet.addRows(events.map(function(ev) { return { name: csvCell(ev.name), date: csvCell(ev.date), location: csvCell(ev.location), description: csvCell(ev.description), company_name: csvCell(ev.company_name) }; }));

            eventsSheet.getRow(1).font = { bold: true };
            eventsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3b82f6' } };
            eventsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        }
        
        if (type === 'staff' || type === 'users' || type === 'all') {
            // ─── EXPORTAR USUARIOS (matching import template) ───
            const usersSheet = workbook.addWorksheet('Staff');
            usersSheet.columns = [
                { header: 'Nombre', key: 'display_name', width: 25 },
                { header: 'Email', key: 'username', width: 35 },
                { header: 'Password', key: 'password', width: 15 },
                { header: 'Rol', key: 'role', width: 15 },
                { header: 'Telefono', key: 'phone', width: 20 },
                { header: 'Empresa', key: 'company_name', width: 25 },
                { header: 'Evento', key: 'event_name', width: 25 }
            ];

            // Obtener usuarios con nombre de empresa y eventos asociados
            // v12.44.854 (auditoría 2026-12-28, I1): solo los usuarios pertenecientes a grupos del
            // PRODUCTOR (mismo criterio canUseGroup que usa /execute al tocar usuarios)
            const users = db.prepare(`
                SELECT u.id, u.group_id, u.display_name, u.username, u.role, u.phone,
                       g.name as company_name,
                       GROUP_CONCAT(e.name, ', ') as event_name
                FROM users u
                LEFT JOIN groups g ON u.group_id = g.id
                LEFT JOIN user_events ue ON u.id = ue.user_id
                LEFT JOIN events e ON ue.event_id = e.id
                GROUP BY u.id
                ORDER BY u.created_at DESC
            `).all().filter(function(u) { return canUseGroup(u.group_id); });
            // Add password column as empty (security - don't export passwords)
            // v12.44.859 (auditoría 2026-12-28, M8): celdas neutralizadas con csvCell (ver Empresas)
            usersSheet.addRows(users.map(u => ({ display_name: csvCell(u.display_name), username: csvCell(u.username), role: csvCell(u.role), phone: csvCell(u.phone), company_name: csvCell(u.company_name), event_name: csvCell(u.event_name), password: '' })));

            usersSheet.getRow(1).font = { bold: true };
            usersSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8b5cf6' } };
            usersSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        }
        
        if (type === 'clients' || type === 'all') {
            // ─── EXPORTAR CLIENTES (matching import template) ───
            const clientsSheet = workbook.addWorksheet('Clientes');
            clientsSheet.columns = [
                { header: 'Nombre', key: 'name', width: 25 },
                { header: 'Email', key: 'email', width: 30 },
                { header: 'Teléfono', key: 'phone', width: 20 },
                { header: 'Empresa', key: 'company_name', width: 25 },
                { header: 'Estado', key: 'status', width: 15 }
            ];

            // Obtener clientes con nombre de empresa
            // v12.44.854 (auditoría 2026-12-28, I1): solo los clientes de grupos del PRODUCTOR
            const clients = db.prepare(`
                SELECT c.id, c.group_id, c.name, c.email, c.phone, c.status, g.name as company_name
                FROM clients c
                LEFT JOIN groups g ON c.group_id = g.id
                ORDER BY c.created_at DESC
            `).all().filter(function(c) { return canUseGroup(c.group_id); });
            // v12.44.859 (auditoría 2026-12-28, M8): celdas neutralizadas con csvCell (ver Empresas)
            clientsSheet.addRows(clients.map(function(c) { return { name: csvCell(c.name), email: csvCell(c.email), phone: csvCell(c.phone), status: csvCell(c.status), company_name: csvCell(c.company_name) }; }));

            clientsSheet.getRow(1).font = { bold: true };
            clientsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10b981' } };
            clientsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        }
        
        if (workbook.worksheets.length === 0) {
            return res.status(400).json({ error: 'Tipo de exportación no válido. Use: groups, events, staff, users, o all' });
        }

        // Generar archivo según formato
        if (format === 'excel') {
            const buffer = await workbook.xlsx.writeBuffer();
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename=export_${type}_${new Date().toISOString().split('T')[0]}.xlsx`);
            res.send(buffer);
        } else {
            // PDF - Crear manualmente con jsPDF v4
            try {
                const { jsPDF } = require('jspdf');
                const autoTable = require('jspdf-autotable').default;
                
                const doc = new jsPDF();
                // v12.44.854 (auditoría 2026-12-28, I1): el PDF ignoraba el parámetro :type y volcaba
                // SIEMPRE empresas + eventos + staff + clientes (además sin filtros de grupo). Ahora
                // respeta type igual que la rama de Excel y aplica los mismos filtros
                // canUseGroup/canUseEvent definidos al inicio del manejador.
                const wantGroups = (type === 'groups' || type === 'all');
                const wantEvents = (type === 'events' || type === 'all');
                const wantUsers = (type === 'staff' || type === 'users' || type === 'all');
                const wantClients = (type === 'clients' || type === 'all');
                const groups = wantGroups ? db.prepare("SELECT id, name, email, phone, status FROM groups ORDER BY created_at DESC").all().filter(function(g) { return canUseGroup(g.id); }) : [];
                const events = wantEvents ? db.prepare("SELECT id, name, date, location, status FROM events ORDER BY created_at DESC").all().filter(function(ev) { return canUseEvent(ev.id); }) : [];
                const users = wantUsers ? db.prepare("SELECT id, username, display_name, role, group_id, status, created_at FROM users ORDER BY created_at DESC").all().filter(function(u) { return canUseGroup(u.group_id); }) : [];

                // Título
                doc.setFontSize(20);
                doc.setTextColor(124, 58, 237);
                doc.text('Reporte de Exportacion', 14, 20);
                doc.setFontSize(10);
                doc.setTextColor(100);
                // BLOQUE RETIRADO (v12.44.863, A40): new Date().toLocaleString() iba 5 horas atrasado
                // (zona del proceso UTC en producción). Ahora, con la zona de la aplicación.
                // doc.text(`Generado: ${new Date().toLocaleString()}`, 14, 28);
                doc.text(`Generado: ${formatearFechaHora()}`, 14, 28);

                // Empresas
                let currentY = 40;
                if (wantGroups) {
                    doc.setFontSize(14);
                    doc.setTextColor(0);
                    doc.text('Empresas', 14, currentY);
                    currentY += 10;

                    if (groups.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Telefono', 'Estado']],
                            body: groups.map(g => [g.name || '-', g.email || '-', g.phone || '-', g.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [124, 58, 237] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay empresas registradas', 14, currentY);
                        currentY += 15;
                    }
                }

                // Eventos - nueva pagina si es necesario
                if (wantEvents) {
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Eventos', 14, currentY);
                    currentY += 10;

                    if (events.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Fecha', 'Ubicacion', 'Estado']],
                            body: events.map(e => [e.name || '-', e.date || '-', e.location || '-', e.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [59, 130, 246] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay eventos registrados', 14, currentY);
                        currentY += 15;
                    }
                }

                // Staff - nueva pagina si es necesario
                if (wantUsers) {
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Staff', 14, currentY);
                    currentY += 10;

                    if (users.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Rol', 'Estado']],
                            body: users.map(u => [u.display_name || '-', u.username || '-', u.role || '-', u.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [139, 92, 246] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay staff registrado', 14, currentY);
                        currentY += 15;
                    }
                }

                // Clientes - nueva pagina si es necesario
                if (wantClients) {
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Clientes', 14, currentY);
                    currentY += 10;

                    const clients = db.prepare("SELECT c.id, c.group_id, c.name, c.email, c.phone, c.status, g.name as company_name FROM clients c LEFT JOIN groups g ON c.group_id = g.id ORDER BY c.created_at DESC").all()
                        .filter(function(c) { return canUseGroup(c.group_id); });

                    if (clients.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Teléfono', 'Empresa', 'Estado']],
                            body: clients.map(c => [c.name || '-', c.email || '-', c.phone || '-', c.company_name || '-', c.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [16, 185, 129] }
                        });
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay clientes registrados', 14, currentY);
                    }
                }

                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `attachment; filename=export_${type}_${new Date().toISOString().split('T')[0]}.pdf`);
                res.send(Buffer.from(doc.output('arraybuffer')));
            } catch(pdfError) {
                logger.error('Error generando PDF:', pdfError);
                res.status(500).json({ success: false, message: 'Error generando PDF: ' + pdfError.message });
            }
        }
    } catch(e) {
        logger.error('Error exportando:', e);
        res.status(500).json({ success: false, message: 'Error generando exportación' });
    }
});

// v12.44.854 (auditoría 2026-12-28, I1): versión ANTERIOR de la exportación por tipo, conservada SIN
// MONTAR (regla del proyecto: no borrar funciones hasta que la nueva esté verificada en producción).
// Exportaba TODAS las empresas, eventos, usuarios y clientes a cualquier PRODUCTOR y el PDF ignoraba
// el tipo pedido; la ruta usa ahora el handler de arriba, con filtro por grupos. Para restaurarla haría
// falta redeclarar arriba jsPDF/autoTable (requieres con try/catch) que esta versión daba por hechos.
// eslint-disable-next-line no-unused-vars
async function exportTypeLegacyHandler(req, res) {
    router.get('/:type', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
        const { type } = req.params;
        const format = req.query.format || 'excel';
    
        try {
            const workbook = new ExcelJS.Workbook();
            workbook.creator = 'Check Pro';
            workbook.created = new Date();
    
            if (type === 'groups' || type === 'all') {
                // ─── EXPORTAR GRUPOS/EMPRESAS (matching import template) ───
                const groupsSheet = workbook.addWorksheet('Empresas');
                groupsSheet.columns = [
                    { header: 'Nombre', key: 'name', width: 30 },
                    { header: 'Email', key: 'email', width: 30 },
                    { header: 'Teléfono', key: 'phone', width: 20 },
                    { header: 'Estado', key: 'status', width: 15 },
                    { header: 'Descripción', key: 'description', width: 40 }
                ];
    
                const groups = db.prepare("SELECT name, email, phone, status, description FROM groups ORDER BY created_at DESC").all();
                groupsSheet.addRows(groups);
    
                groupsSheet.getRow(1).font = { bold: true };
                groupsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7c3aed' } };
                groupsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }
            
            if (type === 'events' || type === 'all') {
                // ─── EXPORTAR EVENTOS (matching import template) ───
                const eventsSheet = workbook.addWorksheet('Eventos');
                eventsSheet.columns = [
                    { header: 'Nombre', key: 'name', width: 30 },
                    { header: 'Fecha', key: 'date', width: 20 },
                    { header: 'Ubicación', key: 'location', width: 30 },
                    { header: 'Descripción', key: 'description', width: 40 },
                    { header: 'Empresa', key: 'company_name', width: 25 }
                ];
    
                // Obtener eventos con nombre de empresa
                const events = db.prepare(`
                    SELECT e.name, e.date, e.location, e.description, g.name as company_name 
                    FROM events e 
                    LEFT JOIN groups g ON e.group_id = g.id 
                    ORDER BY e.created_at DESC
                `).all();
                eventsSheet.addRows(events);
    
                eventsSheet.getRow(1).font = { bold: true };
                eventsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF3b82f6' } };
                eventsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }
            
            if (type === 'staff' || type === 'users' || type === 'all') {
                // ─── EXPORTAR USUARIOS (matching import template) ───
                const usersSheet = workbook.addWorksheet('Staff');
                usersSheet.columns = [
                    { header: 'Nombre', key: 'display_name', width: 25 },
                    { header: 'Email', key: 'username', width: 35 },
                    { header: 'Password', key: 'password', width: 15 },
                    { header: 'Rol', key: 'role', width: 15 },
                    { header: 'Telefono', key: 'phone', width: 20 },
                    { header: 'Empresa', key: 'company_name', width: 25 },
                    { header: 'Evento', key: 'event_name', width: 25 }
                ];
    
                // Obtener usuarios con nombre de empresa y eventos asociados
                const users = db.prepare(`
                    SELECT u.display_name, u.username, u.role, u.phone, 
                           g.name as company_name,
                           GROUP_CONCAT(e.name, ', ') as event_name
                    FROM users u 
                    LEFT JOIN groups g ON u.group_id = g.id 
                    LEFT JOIN user_events ue ON u.id = ue.user_id
                    LEFT JOIN events e ON ue.event_id = e.id
                    GROUP BY u.id
                    ORDER BY u.created_at DESC
                `).all();
                // Add password column as empty (security - don't export passwords)
                usersSheet.addRows(users.map(u => ({ ...u, password: '' })));
    
                usersSheet.getRow(1).font = { bold: true };
                usersSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8b5cf6' } };
                usersSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }
            
            if (type === 'clients' || type === 'all') {
                // ─── EXPORTAR CLIENTES (matching import template) ───
                const clientsSheet = workbook.addWorksheet('Clientes');
                clientsSheet.columns = [
                    { header: 'Nombre', key: 'name', width: 25 },
                    { header: 'Email', key: 'email', width: 30 },
                    { header: 'Teléfono', key: 'phone', width: 20 },
                    { header: 'Empresa', key: 'company_name', width: 25 },
                    { header: 'Estado', key: 'status', width: 15 }
                ];
    
                // Obtener clientes con nombre de empresa
                const clients = db.prepare(`
                    SELECT c.name, c.email, c.phone, c.status, g.name as company_name 
                    FROM clients c 
                    LEFT JOIN groups g ON c.group_id = g.id 
                    ORDER BY c.created_at DESC
                `).all();
                clientsSheet.addRows(clients);
    
                clientsSheet.getRow(1).font = { bold: true };
                clientsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF10b981' } };
                clientsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
            }
            
            if (workbook.worksheets.length === 0) {
                return res.status(400).json({ error: 'Tipo de exportación no válido. Use: groups, events, staff, users, o all' });
            }
    
            // Generar archivo según formato
            if (format === 'excel') {
                const buffer = await workbook.xlsx.writeBuffer();
                res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
                res.setHeader('Content-Disposition', `attachment; filename=export_${type}_${new Date().toISOString().split('T')[0]}.xlsx`);
                res.send(buffer);
            } else {
                // PDF - Crear manualmente con jsPDF v4
                try {
                    const { jsPDF } = require('jspdf');
                    const autoTable = require('jspdf-autotable').default;
                    
                    const doc = new jsPDF();
                    const groups = db.prepare("SELECT * FROM groups ORDER BY created_at DESC").all();
                    const events = db.prepare("SELECT * FROM events ORDER BY created_at DESC").all();
                    const users = db.prepare("SELECT id, username, display_name, role, group_id, status, created_at FROM users ORDER BY created_at DESC").all();
    
                    // Título
                    doc.setFontSize(20);
                    doc.setTextColor(124, 58, 237);
                    doc.text('Reporte de Exportacion', 14, 20);
                    doc.setFontSize(10);
                    doc.setTextColor(100);
                    // BLOQUE RETIRADO (v12.44.863, A40): ídem (segundo PDF de exportación).
                    // doc.text(`Generado: ${new Date().toLocaleString()}`, 14, 28);
                    doc.text(`Generado: ${formatearFechaHora()}`, 14, 28);
    
                    // Empresas
                    let currentY = 40;
                    doc.setFontSize(14);
                    doc.setTextColor(0);
                    doc.text('Empresas', 14, currentY);
                    currentY += 10;
                    
                    if (groups.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Telefono', 'Estado']],
                            body: groups.map(g => [g.name || '-', g.email || '-', g.phone || '-', g.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [124, 58, 237] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay empresas registradas', 14, currentY);
                        currentY += 15;
                    }
    
                    // Eventos - nueva pagina si es necesario
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Eventos', 14, currentY);
                    currentY += 10;
                    
                    if (events.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Fecha', 'Ubicacion', 'Estado']],
                            body: events.map(e => [e.name || '-', e.date || '-', e.location || '-', e.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [59, 130, 246] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay eventos registrados', 14, currentY);
                        currentY += 15;
                    }
    
                    // Staff - nueva pagina si es necesario
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Staff', 14, currentY);
                    currentY += 10;
                    
                    if (users.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Rol', 'Estado']],
                            body: users.map(u => [u.display_name || '-', u.username || '-', u.role || '-', u.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [139, 92, 246] }
                        });
                        currentY = doc.lastAutoTable.finalY + 15;
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay staff registrado', 14, currentY);
                        currentY += 15;
                    }
                    
                    // Clientes - nueva pagina si es necesario
                    if (currentY > 200) { doc.addPage(); currentY = 20; }
                    doc.setFontSize(14);
                    doc.text('Clientes', 14, currentY);
                    currentY += 10;
                    
                    const clients = db.prepare("SELECT c.name, c.email, c.phone, c.status, g.name as company_name FROM clients c LEFT JOIN groups g ON c.group_id = g.id ORDER BY c.created_at DESC").all();
                    
                    if (clients.length > 0) {
                        autoTable(doc, {
                            startY: currentY,
                            head: [['Nombre', 'Email', 'Teléfono', 'Empresa', 'Estado']],
                            body: clients.map(c => [c.name || '-', c.email || '-', c.phone || '-', c.company_name || '-', c.status || '-']),
                            theme: 'grid',
                            headStyles: { fillColor: [16, 185, 129] }
                        });
                    } else {
                        doc.setFontSize(10);
                        doc.text('No hay clientes registrados', 14, currentY);
                    }
    
                    res.setHeader('Content-Type', 'application/pdf');
                    res.setHeader('Content-Disposition', `attachment; filename=export_${type}_${new Date().toISOString().split('T')[0]}.pdf`);
                    res.send(Buffer.from(doc.output('arraybuffer')));
                } catch(pdfError) {
                    logger.error('Error generando PDF:', pdfError);
                    res.status(500).json({ success: false, message: 'Error generando PDF: ' + pdfError.message });
                }
            }
        } catch(e) {
            logger.error('Error exportando:', e);
            res.status(500).json({ success: false, message: 'Error generando exportación' });
        }
    });
}

module.exports = router;
