/**
 * Fase 4 — optimizador real de imágenes del álbum (auditoría 2026-12-28, v12.44.859, B6).
 *
 * El «optimizador» de src/routes/index.js solo volvía a llamar al middleware de subida: no
 * optimizaba nada. Ahora la subida del álbum (POST /api/album/upload) pasa la foto por sharp:
 *   - rota según la orientación EXIF y RETIRA los metadatos (el EXIF guarda la ubicación GPS
 *     donde se tomó la foto: es un dato personal),
 *   - lado mayor máximo 1920 px (constante MAX_SIDE en src/routes/index.js), nunca agranda,
 *   - recomprime JPEG/WebP (calidad 82) y PNG manteniendo formato y extensión,
 *   - rechaza con 400 imágenes de más de 50 megapíxeles (MAX_PIXELS) y archivos que no son
 *     imágenes, sin dejar nunca un archivo a medias en disco.
 *
 * Se sube a la ruta REAL del álbum con supertest, como tests/hardening-album-2026-12-28.test.js.
 * SIEMPRE con DATA_PATH apuntando a una carpeta temporal (nunca a data/ del repo).
 */
require('dotenv').config();
// DATA_PATH antes de requerir album.routes: es quien lee la carpeta de fotos al cargarse.
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-imagenes-0123456789';
// v12.44.859 (integración): carpeta de datos propia (siempre) — y el valor anterior de la variable se
// restaura al terminar, para no cambiarle la carpeta a las pruebas que corren después en la misma pasada.
const prevDataPath = process.env.DATA_PATH;
process.env.DATA_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f4-img-'));

const request = require('supertest');
const express = require('express');
const sharp = require('sharp');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const albumRoutes = require('../src/routes/album.routes');
const { optimizeUploadedImage, MAX_ALBUM_PHOTO_SIDE, MAX_ALBUM_PHOTO_PIXELS } = require('../src/routes/index');

const app = express().use('/api/album', albumRoutes);
const UPLOAD_DIR = path.join(process.env.DATA_PATH, 'photos');

const tag = Date.now();
const owner = { id: uuidv4(), username: 'qa-img-owner-' + tag + '@test.local' };
const myEvent = { id: uuidv4(), name: 'QA Imagenes ' + tag };
let ownerToken = null;
const subidas = []; // { filename } para limpiar

// EXIF mínimo en crudo: TIFF con IFD0 de una sola entrada (p. ej. Orientation=6), insertado
// como segmento APP1 del JPEG. sharp no permite fijar la orientación por su API, así que se
// cose el segmento a mano: es lo que hace cualquier cámara real al guardar la foto.
function inyectarExif(jpegBuffer, orientacion) {
    const tiff = Buffer.alloc(8 + 2 + 12 + 4);
    tiff.write('II', 0);
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);          // 1 entrada en IFD0
    tiff.writeUInt16LE(0x0112, 10);    // tag Orientation
    tiff.writeUInt16LE(3, 12);         // tipo SHORT
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(orientacion, 18);
    const exifPayload = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
    const marcador = Buffer.alloc(4);
    marcador[0] = 0xFF; marcador[1] = 0xE1;
    marcador.writeUInt16BE(exifPayload.length + 2, 2);
    let insertarEn = 2; // tras el SOI (FFD8); si sharp dejó APP0 JFIF, se inserta detrás de él
    if (jpegBuffer[2] === 0xFF && jpegBuffer[3] === 0xE0) insertarEn = 2 + 2 + jpegBuffer.readUInt16BE(4);
    return Buffer.concat([jpegBuffer.subarray(0, insertarEn), marcador, exifPayload, jpegBuffer.subarray(insertarEn)]);
}

async function jpegRuido(ancho, alto, conExif) {
    const b = await sharp({ create: { width: ancho, height: alto, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 30 } } })
        .withExif(conExif ? { IFD0: { Make: 'QA-Make', ImageDescription: 'qa-foto-con-ubicacion' } } : {})
        .jpeg({ quality: 90 })
        .toBuffer();
    return conExif ? inyectarExif(b, 6) : b;
}

function archivosEnFotos() {
    try { return fs.readdirSync(UPLOAD_DIR); } catch (e) { return []; }
}

beforeAll(function() {
    const ahora = new Date().toISOString();
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Imagenes', 'APPROVED', ?)").run(owner.id, owner.username, bcrypt.hashSync('QaPass12345', 10), ahora);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(myEvent.id, owner.id, myEvent.name, ahora);
    ownerToken = generateToken({ userId: owner.id, username: owner.username, role: 'PRODUCTOR' });
});

afterAll(function() {
    for (const s of subidas) { try { fs.unlinkSync(path.join(UPLOAD_DIR, s.filename)); } catch (e) {} }
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM event_photos WHERE event_id = ?", myEvent.id);
    clean("DELETE FROM events WHERE id = ?", myEvent.id);
    clean("DELETE FROM users WHERE id = ?", owner.id);
    try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {}
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
    if (prevDataPath === undefined) delete process.env.DATA_PATH; else process.env.DATA_PATH = prevDataPath;
});

describe('B6 — el álbum optimiza de verdad las fotos subidas (v12.44.859)', () => {

    test('1. JPEG 4000x3000 con ruido y EXIF: queda ≤1920 (girado), sin metadatos y más ligero', async () => {
        const original = await jpegRuido(4000, 3000, true);
        const antes = await sharp(original).metadata();
        expect(antes.width).toBe(4000);
        expect(antes.height).toBe(3000);
        expect(antes.exif).toBeTruthy(); // la foto de prueba SÍ trae EXIF (con orientación 6)

        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', original, { filename: 'ruido.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        subidas.push({ filename: res.body.filename });

        const archivo = path.join(UPLOAD_DIR, res.body.filename);
        expect(fs.existsSync(archivo)).toBe(true);
        expect(res.body.filename.endsWith('.jpg')).toBe(true); // misma extensión: sigue siendo JPEG

        const despues = await sharp(archivo).metadata();
        // orientación 6: el resultado queda físico en vertical, con el lado mayor ≤ 1920
        expect(despues.width).toBe(1440);   // 3000 -> 1440
        expect(despues.height).toBe(1920);  // 4000 -> 1920
        expect(despues.format).toBe('jpeg');
        expect(despues.orientation).toBeUndefined(); // el giro quedó horneado en los píxeles
        // los metadatos (EXIF, con ellos la ubicación) se retiraron por completo
        expect(despues.exif).toBeFalsy();
        expect(fs.statSync(archivo).size).toBeLessThan(original.length);
    });

    test('2. PNG con transparencia: sigue siendo PNG con su canal alfa, sin metadatos y ≤1920', async () => {
        const original = await sharp({ create: { width: 3000, height: 2000, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.4 } } })
            .png().toBuffer();
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', original, { filename: 'logo.png', contentType: 'image/png' });
        expect(res.status).toBe(200);
        subidas.push({ filename: res.body.filename });

        const archivo = path.join(UPLOAD_DIR, res.body.filename);
        expect(res.body.filename.endsWith('.png')).toBe(true); // formato y extensión conservados
        const md = await sharp(archivo).metadata();
        expect(md.format).toBe('png');
        expect(md.hasAlpha).toBe(true);
        expect(md.width).toBeLessThanOrEqual(1920);
        expect(md.width).toBe(1920); // 3000 -> 1920 (sin agrandar, proporción intacta)
        expect(md.height).toBe(1280);
        expect(md.exif).toBeFalsy();
        // la transparencia real sobrevive: el primer píxel conserva alfa parcial (< 255)
        const pixel = await sharp(archivo).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
        expect(pixel.length).toBe(4);
        expect(pixel[3]).toBeLessThan(250);
    });

    test('3. un archivo de texto disfrazado de imagen → 400 y nada guardado en disco', async () => {
        const antes = archivosEnFotos();
        const texto = Buffer.from('esto no es una imagen, es un archivo de texto con JWT_SECRET=falso');
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', texto, { filename: 'disfrazada.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(400);
        expect(typeof res.body.error).toBe('string');
        // no quedó el archivo (ni originales huérfanos ni trozos a medias)
        expect(archivosEnFotos()).toEqual(antes);
    });

    test('4. una imagen de 8000x8000 (64 megapíxeles > 50) → 400 y nada guardado en disco', async () => {
        const antes = archivosEnFotos();
        const enorme = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: { r: 9, g: 9, b: 9 } } })
            .jpeg({ quality: 80 }).toBuffer();
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', enorme, { filename: 'enorme.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(400);
        expect(String(res.body.error)).toMatch(/megap|píxel|pixel/i);
        expect(archivosEnFotos()).toEqual(antes);
        expect(MAX_ALBUM_PHOTO_PIXELS).toBe(50 * 1000 * 1000);
        expect(MAX_ALBUM_PHOTO_SIDE).toBe(1920);
    });

    test('5. el middleware exportado existe y la imagen pequeña pasa intacta de dimensiones (sin agrandar)', async () => {
        expect(typeof optimizeUploadedImage).toBe('function');
        const original = await jpegRuido(600, 400, false);
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', original, { filename: 'pequena.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(200);
        subidas.push({ filename: res.body.filename });
        const md = await sharp(path.join(UPLOAD_DIR, res.body.filename)).metadata();
        expect(md.width).toBe(600); // nunca agranda
        expect(md.height).toBe(400);
        expect(md.exif).toBeFalsy();
    });
});

describe('El permiso se comprueba ANTES de procesar la foto (v12.44.859)', () => {
    // El optimizador corre entre la subida y el manejador: sin esta puerta, la imagen de quien NO tiene
    // acceso al evento se decodificaba, giraba y reescalaba antes de echarlo (gasto de procesador
    // ajeno) y la respuesta era 400 «no es una imagen» en vez del 403 de siempre.
    const ajeno = { id: uuidv4(), username: 'qa-img-ajeno-' + tag + '@test.local' };
    let tokenAjeno = null;
    const texto = Buffer.from('esto no es una imagen');

    beforeAll(function () {
        db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Imagenes ajeno', 'APPROVED', ?)")
            .run(ajeno.id, ajeno.username, bcrypt.hashSync('QaPass12345', 10), new Date().toISOString());
        tokenAjeno = generateToken({ userId: ajeno.id, username: ajeno.username, role: 'PRODUCTOR' });
    });
    afterAll(function () {
        try { db.prepare("DELETE FROM users WHERE id = ?").run(ajeno.id); } catch (e) {}
    });

    test('6. quien no tiene acceso recibe 403 aunque el archivo no sea una imagen; el dueño recibe el 400', async () => {
        const antes = archivosEnFotos();
        const sinAcceso = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + tokenAjeno)
            .field('event_id', myEvent.id)
            .attach('photo', texto, { filename: 'ajena.jpg', contentType: 'image/jpeg' });
        expect(sinAcceso.status).toBe(403); // antes del arreglo: 400 (la había intentado procesar)
        expect(String(sinAcceso.body.error)).toMatch(/acceso/);
        const dueno = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .field('event_id', myEvent.id)
            .attach('photo', texto, { filename: 'mia.jpg', contentType: 'image/jpeg' });
        expect(dueno.status).toBe(400); // con permiso sí se procesa, y ahí se rechaza
        expect(archivosEnFotos()).toEqual(antes); // ninguno de los dos dejó archivo
    });

    test('7. sin credencial → 401 antes de mirar el archivo, y nada queda en disco', async () => {
        const antes = archivosEnFotos();
        const res = await request(app).post('/api/album/upload')
            .field('event_id', myEvent.id)
            .attach('photo', texto, { filename: 'anonima.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(401);
        expect(archivosEnFotos()).toEqual(antes);
    });

    test('8. sin event_id → 400 «event_id requerido» y el archivo se retira', async () => {
        const antes = archivosEnFotos();
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + ownerToken)
            .attach('photo', texto, { filename: 'sin-evento.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(400);
        expect(String(res.body.error)).toMatch(/event_id/);
        expect(archivosEnFotos()).toEqual(antes);
    });
});
