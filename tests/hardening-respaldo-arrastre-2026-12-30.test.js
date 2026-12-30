'use strict';

/**
 * Pruebas de la COPIA EXTERNA POR ARRASTRE de respaldos cifrados
 * (hallazgo A10 — auditoría 2026-12-28, fase 5).
 *
 * Qué se prueba:
 *  - scripts/backup/check-backup-pull.sh: arrastre rsync, filtros, huellas del
 *    manifiesto, corruptos/, retención local por juego (antigüedad, cantidad,
 *    tamaño, MIN_SETS, nunca el más nuevo), estado del servidor, vejez y dry-run.
 *    Siempre en modo local (CHECK_BACKUP_SRC_DIR), sin red y sin Telegram.
 *  - scripts/backup/setup-export-user.sh: modo --dry-run sin root (uso, línea
 *    restrict exacta, rechazo de claves malformadas).
 *  - Unidades systemd de usuario y ausencia de secretos/IP reales en scripts/backup/.
 *
 * Nota de diseño (test 3): la corrupción del archivo en el DESTINO se hace con
 * un byte volteado y conservando el mtime, porque rsync decide por tamaño+mtime:
 * así la corrida siguiente no re-baja el archivo bueno antes de la verificación
 * de huellas, y el archivo acaba en corruptos/ para que el arrastre posterior
 * lo restituya desde el servidor.
 */

const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR_SCRIPTS = path.join(__dirname, '..', 'scripts', 'backup');
const PULL = path.join(DIR_SCRIPTS, 'check-backup-pull.sh');
const SETUP = path.join(DIR_SCRIPTS, 'setup-export-user.sh');
const INSTALL = path.join(DIR_SCRIPTS, 'install-pull.sh');
const SERVICE = path.join(DIR_SCRIPTS, 'check-backup-pull.service');
const TIMER = path.join(DIR_SCRIPTS, 'check-backup-pull.timer');
const ENV_EXAMPLE = path.join(DIR_SCRIPTS, 'check-backup.env.example');

const HORA_MS = 3600 * 1000;
const DIA_MS = 24 * HORA_MS;

// ¿Existen las herramientas de sistema que el guion necesita? Si faltan, se
// salta la suite con un mensaje claro en lugar de fallar por el entorno.
function tieneComando(cmd) {
  const r = spawnSync('bash', ['-c', `command -v ${cmd} >/dev/null 2>&1`], { encoding: 'utf8' });
  return r.status === 0;
}
const HAY_RSYNC = tieneComando('rsync');
const HAY_SHA = tieneComando('sha256sum');
const ES_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;

// Carpeta raíz temporal para toda la suite; cada prueba crea su escenario.
let RAIZ_TMP = '';
beforeAll(() => {
  RAIZ_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'check-pull-test-'));
});
afterAll(() => {
  if (RAIZ_TMP) fs.rmSync(RAIZ_TMP, { recursive: true, force: true });
});

// Convierte una fecha al formato de marca de los respaldos: YYYY-MM-DDTHH-MM-SS-mmmZ
function tsDeFecha(d) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return (
    `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}-${p(d.getUTCMinutes())}-${p(d.getUTCSeconds())}` +
    `-${p(d.getUTCMilliseconds(), 3)}Z`
  );
}
function tsConOffset(msAtras) {
  return tsDeFecha(new Date(Date.now() - msAtras));
}

// Crea en `dir` un juego de respaldos con su manifiesto sha256 correcto
// (formato sha256sum: "<hex en minúsculas>  <nombre>" con DOS espacios).
// tipos: subconjunto de ['app', 'event', 'uploads'].
function crearJuego(dir, ts, tipos = ['app'], tamano = 2048) {
  const nombres = [];
  if (tipos.includes('app')) nombres.push(`check_app_backup_${ts}.db.enc`);
  if (tipos.includes('event')) nombres.push(`check_event_backup_${ts}_ev123.db.enc`);
  if (tipos.includes('uploads')) nombres.push(`check_uploads_backup_${ts}.tar.gz.enc`);
  const lineas = [];
  for (const nombre of nombres) {
    const contenido = crypto.randomBytes(tamano); // contenido aleatorio real
    fs.writeFileSync(path.join(dir, nombre), contenido);
    const hex = crypto.createHash('sha256').update(contenido).digest('hex');
    lineas.push(`${hex}  ${nombre}`);
  }
  fs.writeFileSync(path.join(dir, `check_manifest_${ts}.sha256`), `${lineas.join('\n')}\n`);
  return nombres;
}

function quitarJuego(dir, ts) {
  for (const f of fs.readdirSync(dir)) {
    if ((f.startsWith('check_') && f.includes(`_backup_${ts}`)) || f === `check_manifest_${ts}.sha256`) {
      fs.rmSync(path.join(dir, f), { force: true });
    }
  }
}

// Corrompe un archivo del DESTINO volcando un byte y CONSERVANDO el mtime,
// para que rsync (que decide por tamaño+mtime) no lo considere distinto.
function corromperSinMtime(ruta) {
  const stat = fs.statSync(ruta);
  const buf = fs.readFileSync(ruta);
  buf[10] ^= 0xff;
  fs.writeFileSync(ruta, buf);
  fs.utimesSync(ruta, stat.atime, stat.mtime);
}

function nuevoEscenario(nombre) {
  const base = path.join(RAIZ_TMP, `${nombre}-${crypto.randomBytes(4).toString('hex')}`);
  const servidor = path.join(base, 'servidor');
  const destino = path.join(base, 'destino');
  const home = path.join(base, 'home');
  fs.mkdirSync(servidor, { recursive: true });
  fs.mkdirSync(destino, { recursive: true });
  fs.mkdirSync(path.join(home, '.config'), { recursive: true });
  return { base, servidor, destino, home };
}

// Ejecuta el guion como proceso real, en modo local (sin red) y sin avisos.
function correrPull(esc, extraEnv = {}) {
  return spawnSync('bash', [PULL], {
    env: {
      ...process.env,
      HOME: esc.home, // sin check-backup.env ni telegram.env reales
      CHECK_BACKUP_SRC_DIR: esc.servidor,
      CHECK_BACKUP_DEST: esc.destino,
      CHECK_BACKUP_NO_ALERT: '1',
      CHECK_BACKUP_NO_LOGGER: '1',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 120000,
  });
}

function correrSetup(args, esc) {
  return spawnSync('bash', [SETUP, ...args], {
    env: { ...process.env, HOME: esc ? esc.home : RAIZ_TMP },
    encoding: 'utf8',
    timeout: 30000,
  });
}

function salidaDe(r) {
  return `${r.stdout || ''}\n${r.stderr || ''}`;
}

function contarManifiestos(destino) {
  return fs
    .readdirSync(destino)
    .filter((f) => /^check_manifest_.+\.sha256$/.test(f))
    .sort();
}

const suitePull = HAY_RSYNC && HAY_SHA ? describe : describe.skip;

suitePull('check-backup-pull.sh (modo local)', () => {
  if (!HAY_RSYNC || !HAY_SHA) {
    // Mensaje claro si el entorno no tiene lo necesario.
    test('entorno sin rsync/sha256sum: suite saltada', () => {
      console.warn(`faltan herramientas: rsync=${HAY_RSYNC} sha256sum=${HAY_SHA}`);
    });
    return;
  }

  test('1) arrastre: trae los respaldos y el manifiesto; deja fuera predeploy y archivos ajenos', () => {
    const esc = nuevoEscenario('arrastre');
    const tsA = tsConOffset(0);
    const tsB = tsConOffset(HORA_MS);
    const nombresA = crearJuego(esc.servidor, tsA, ['app', 'event', 'uploads'], 512);
    crearJuego(esc.servidor, tsB, ['app'], 512);
    fs.writeFileSync(path.join(esc.servidor, 'notas.txt'), 'privado del servidor');
    fs.mkdirSync(path.join(esc.servidor, 'predeploy-v12.44.900-2026-12-30'));
    fs.writeFileSync(
      path.join(esc.servidor, 'predeploy-v12.44.900-2026-12-30', 'interior.txt'),
      'instantanea en claro: NO debe viajar'
    );

    const r = correrPull(esc);
    expect(r.status).toBe(0);
    // llegó todo el juego A (los tres archivos) y su contenido es idéntico
    for (const n of nombresA) {
      expect(fs.existsSync(path.join(esc.destino, n))).toBe(true);
      expect(fs.readFileSync(path.join(esc.destino, n)).equals(fs.readFileSync(path.join(esc.servidor, n)))).toBe(true);
    }
    expect(fs.existsSync(path.join(esc.destino, `check_app_backup_${tsB}.db.enc`))).toBe(true);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${tsA}.sha256`))).toBe(true);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${tsB}.sha256`))).toBe(true);
    // NO llegó lo ajeno ni el predeploy
    expect(fs.existsSync(path.join(esc.destino, 'notas.txt'))).toBe(false);
    expect(fs.existsSync(path.join(esc.destino, 'predeploy-v12.44.900-2026-12-30'))).toBe(false);
    // línea final con la cuenta de juegos nuevos
    expect(r.stdout).toContain('nuevos: 2');
  });

  test('2) check_verify_status.json llega y la línea final refleja ok/fallo del servidor', () => {
    const esc = nuevoEscenario('verificacion');
    const ts = tsConOffset(0);
    crearJuego(esc.servidor, ts, ['app'], 256);
    const vfServ = path.join(esc.servidor, 'check_verify_status.json');
    fs.writeFileSync(
      vfServ,
      JSON.stringify({ version: 1, ran_at: new Date().toISOString(), set: ts, ok: true, files: [], error: null, duration_ms: 7 })
    );

    let r = correrPull(esc);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(esc.destino, 'check_verify_status.json'))).toBe(true);
    expect(r.stdout).toContain('verificación del servidor: ok');

    // ok=false es alerta del lado del servidor; el arrastre en sí sigue exit 0.
    // En producción la app reescribe este archivo cada 6 h (mtime distinto);
    // simulamos ese paso de tiempo para que rsync vea el archivo como cambiado.
    fs.writeFileSync(vfServ, JSON.stringify({ version: 1, ran_at: new Date().toISOString(), set: ts, ok: false, files: [], error: 'x', duration_ms: 7 }));
    const statVf = fs.statSync(vfServ);
    fs.utimesSync(vfServ, statVf.atime, new Date(statVf.mtimeMs + 3600 * 1000));
    r = correrPull(esc);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('la verificación del servidor falló');
    expect(r.stdout).toContain('verificación del servidor: fallo');
  });

  test('3) huellas: corromper en destino -> alerta, corruptos/ y exit 1; luego se restituye y verde', () => {
    const esc = nuevoEscenario('huellas');
    const tsA = tsConOffset(0);
    const tsB = tsConOffset(HORA_MS);
    const nombreB = `check_app_backup_${tsB}.db.enc`;
    crearJuego(esc.servidor, tsA, ['app'], 512);
    crearJuego(esc.servidor, tsB, ['app'], 512);

    let r = correrPull(esc);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(esc.destino, 'corruptos'))).toBe(false);

    // corrompemos en el DESTINO (byte volteado, mismo mtime para que rsync no lo re-baje aún)
    corromperSinMtime(path.join(esc.destino, nombreB));

    r = correrPull(esc);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('huella no coincide');
    // el archivo corrupto ya no está en la raíz del destino...
    expect(fs.existsSync(path.join(esc.destino, nombreB))).toBe(false);
    // ...y acaba en corruptos/ con sufijo de fecha
    const enCorruptos = fs
      .readdirSync(path.join(esc.destino, 'corruptos'))
      .filter((f) => f.startsWith(`${nombreB}.`));
    expect(enCorruptos.length).toBe(1);

    // la copia buena del servidor lo restituye y todo queda en verde
    r = correrPull(esc);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(esc.destino, nombreB))).toBe(true);
    expect(fs.readFileSync(path.join(esc.destino, nombreB)).equals(fs.readFileSync(path.join(esc.servidor, nombreB)))).toBe(true);
    // la copia rota se conserva en corruptos/ (no se borra)
    expect(fs.readdirSync(path.join(esc.destino, 'corruptos')).length).toBe(1);
  });

  test('4) sin --delete: lo que se borra del servidor se conserva en el destino', () => {
    const esc = nuevoEscenario('sin-delete');
    const ts = tsConOffset(HORA_MS);
    const nombres = crearJuego(esc.servidor, ts, ['app'], 256);

    let r = correrPull(esc);
    expect(r.status).toBe(0);

    quitarJuego(esc.servidor, ts); // el servidor borra el juego
    r = correrPull(esc);
    expect(r.status).toBe(0);
    // el destino lo conserva (retención local independiente)
    for (const n of nombres) expect(fs.existsSync(path.join(esc.destino, n))).toBe(true);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${ts}.sha256`))).toBe(true);
    expect(r.stdout).toContain('nuevos: 0');
  });

  test('5a) retención por antigüedad según el ts del nombre', () => {
    const esc = nuevoEscenario('ret-antiguedad');
    const tsHoy = tsConOffset(0);
    const tsReciente = tsConOffset(HORA_MS);
    const tsViejo = tsConOffset(20 * DIA_MS);
    crearJuego(esc.servidor, tsHoy, ['app'], 256);
    crearJuego(esc.servidor, tsReciente, ['app'], 256);
    crearJuego(esc.servidor, tsViejo, ['app'], 256);

    const r = correrPull(esc, { CHECK_BACKUP_KEEP_DAYS: '14' });
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${tsViejo}.sha256`))).toBe(false);
    expect(fs.existsSync(path.join(esc.destino, `check_app_backup_${tsViejo}.db.enc`))).toBe(false);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${tsHoy}.sha256`))).toBe(true);
    expect(fs.existsSync(path.join(esc.destino, `check_manifest_${tsReciente}.sha256`))).toBe(true);
  });

  test('5b) retención por cantidad (MAX_SETS) respeta MIN_SETS y deja los más nuevos', () => {
    const esc = nuevoEscenario('ret-cantidad');
    const tss = [tsConOffset(1 * HORA_MS), tsConOffset(2 * HORA_MS), tsConOffset(25 * HORA_MS), tsConOffset(26 * HORA_MS)];
    for (const ts of tss) crearJuego(esc.servidor, ts, ['app'], 256);

    const r = correrPull(esc, { CHECK_BACKUP_MAX_SETS: '2', CHECK_BACKUP_MIN_SETS: '1' });
    expect(r.status).toBe(0);
    const restantes = contarManifiestos(esc.destino);
    // contarManifiestos devuelve ordenado alfabético; comparamos como conjunto ordenado
    expect(restantes).toEqual([`check_manifest_${tss[0]}.sha256`, `check_manifest_${tss[1]}.sha256`].sort());
  });

  test('5c) retención por tamaño (MAX_BYTES) sin bajar de MIN_SETS', () => {
    const esc = nuevoEscenario('ret-tamano');
    const tss = [tsConOffset(1 * HORA_MS), tsConOffset(2 * HORA_MS), tsConOffset(3 * HORA_MS), tsConOffset(4 * HORA_MS)];
    for (const ts of tss) crearJuego(esc.servidor, ts, ['app'], 2048); // ~2 KiB por juego

    const r = correrPull(esc, { CHECK_BACKUP_MAX_BYTES: '6000', CHECK_BACKUP_MIN_SETS: '2' });
    expect(r.status).toBe(0);
    // 4 juegos ~8.6 KiB > 6000 bytes: elimina los viejos hasta quedar en 2 (= MIN_SETS)
    const restantes = contarManifiestos(esc.destino);
    expect(restantes).toEqual([`check_manifest_${tss[0]}.sha256`, `check_manifest_${tss[1]}.sha256`].sort());
  });

  test('5d) nunca borra el juego más nuevo aunque el límite de bytes sea mínimo', () => {
    const esc = nuevoEscenario('ret-nunca-nuevo');
    const tss = [tsConOffset(1 * HORA_MS), tsConOffset(2 * HORA_MS), tsConOffset(3 * HORA_MS)];
    for (const ts of tss) crearJuego(esc.servidor, ts, ['app'], 2048);

    const r = correrPull(esc, { CHECK_BACKUP_MAX_BYTES: '10', CHECK_BACKUP_MIN_SETS: '1' });
    expect(r.status).toBe(0);
    expect(contarManifiestos(esc.destino)).toEqual([`check_manifest_${tss[0]}.sha256`]);
    expect(fs.existsSync(path.join(esc.destino, `check_app_backup_${tss[0]}.db.enc`))).toBe(true);
  });

  test('6) vejez: juego más nuevo más viejo que STALE_HOURS -> alerta y exit 1', () => {
    const esc = nuevoEscenario('vejez');
    const ts = tsConOffset(2 * DIA_MS);
    crearJuego(esc.servidor, ts, ['app'], 256);

    const r = correrPull(esc, { CHECK_BACKUP_STALE_HOURS: '12', CHECK_BACKUP_KEEP_DAYS: '0' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('horas de antigüedad');
  });

  test('7) sin ningún juego completo -> alerta y exit 1', () => {
    const esc = nuevoEscenario('sin-juegos');
    fs.writeFileSync(path.join(esc.servidor, 'notas.txt'), 'solo un archivo ajeno');

    const r = correrPull(esc);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('ningún juego completo');
  });

  test('8) DRY_RUN: no borra nada, no mueve a corruptos/ y sale 0', () => {
    const esc = nuevoEscenario('dry-run');
    const tss = [tsConOffset(1 * HORA_MS), tsConOffset(2 * HORA_MS), tsConOffset(3 * HORA_MS), tsConOffset(4 * HORA_MS)];
    for (const ts of tss) crearJuego(esc.servidor, ts, ['app'], 1024);

    // corrida 1 normal para poblar el destino (sin límites)
    let r = correrPull(esc, { CHECK_BACKUP_MAX_SETS: '0', CHECK_BACKUP_KEEP_DAYS: '0' });
    expect(r.status).toBe(0);

    // corrompemos en destino el juego más viejo (mismo tamaño y mtime)
    const nombreViejo = `check_app_backup_${tss[3]}.db.enc`;
    corromperSinMtime(path.join(esc.destino, nombreViejo));

    // corrida 2 en dry-run: querría borrar 2 viejos (MAX_SETS=2) y mover el corrupto, pero no hace nada
    r = correrPull(esc, { CHECK_BACKUP_DRY_RUN: '1', CHECK_BACKUP_MAX_SETS: '2', CHECK_BACKUP_MIN_SETS: '1', CHECK_BACKUP_KEEP_DAYS: '0' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('(simulación)');
    // los 4 juegos siguen intactos en el destino
    expect(contarManifiestos(esc.destino).length).toBe(4);
    expect(fs.existsSync(path.join(esc.destino, nombreViejo))).toBe(true);
    expect(fs.existsSync(path.join(esc.destino, 'corruptos'))).toBe(false);
  });
});

describe('setup-export-user.sh (modo --dry-run, sin root)', () => {
  const CLAVE_BASE64 = 'AAAATestClaveInventadaNoRealAAAAAAAAAA';
  const CLAVE_PUBLICA = `ssh-ed25519 ${CLAVE_BASE64} dueno@macbook-casasmart`;
  const LINEA_ESPERADA =
    `restrict,from="100.64.0.10/32",` +
    `command="/usr/bin/rrsync -ro /opt/check/data/system/backups" ${CLAVE_PUBLICA}`;

  test('9a) --dry-run imprime la línea restrict exacta, marca simulación y no crea nada', () => {
    const esc = nuevoEscenario('setup-ok');
    const pub = path.join(esc.base, 'pubkey.pub');
    fs.writeFileSync(pub, `${CLAVE_PUBLICA}\n`);

    const r = correrSetup(
      ['--dry-run', '--pubkey-file', pub, '--from', '100.64.0.10/32', '--rrsync', '/usr/bin/rrsync'],
      esc
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('(simulación)');
    expect(r.stdout).toContain(LINEA_ESPERADA);
    // sin root (y sin ejecutar nada) no debe existir el usuario del sistema
    if (!ES_ROOT) expect(fs.existsSync('/var/lib/checkbak')).toBe(false);
  });

  test('9b) rechaza una clave pública malformada con exit distinto de 0', () => {
    const esc = nuevoEscenario('setup-mala');
    const pub = path.join(esc.base, 'pubkey-mala.pub');
    fs.writeFileSync(pub, 'no-es-una-clave\n');

    const r = correrSetup(['--dry-run', '--pubkey-file', pub], esc);
    expect(r.status).not.toBe(0);
    expect(salidaDe(r)).toContain('ERROR');
  });

  test('9c) sin --pubkey-file explica el uso y sale con código 2', () => {
    const r = correrSetup(['--dry-run'], null);
    expect(r.status).toBe(2);
    expect(salidaDe(r)).toContain('uso:');
  });
});

describe('piezas del paquete y ausencia de secretos', () => {
  test('10a) las unidades de systemd de usuario tienen lo acordado', () => {
    const service = fs.readFileSync(SERVICE, 'utf8');
    expect(service).toContain('ExecStart=%h/bin/check-backup-pull.sh');
    expect(service).toContain('Type=oneshot');
    expect(service).toContain('TimeoutStartSec=30min');
    expect(service).toContain('network-online.target');

    const timer = fs.readFileSync(TIMER, 'utf8');
    expect(timer).toContain('OnCalendar=*-*-* 00/3:20:00 America/Bogota');
    expect(timer).toContain('Persistent=true');
    expect(timer).toContain('RandomizedDelaySec=5min');
    expect(timer).toContain('WantedBy=timers.target');
  });

  test('10b) el ejemplo de entorno trae el marcador de host y sin IP real', () => {
    const env = fs.readFileSync(ENV_EXAMPLE, 'utf8');
    expect(env).toContain('CHECK_BACKUP_HOST=<ip-tailscale-del-vps>');
  });

  test('10c) los tres guiones bash compilan (bash -n)', () => {
    for (const script of [PULL, SETUP, INSTALL]) {
      expect(fs.existsSync(script)).toBe(true);
      const r = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
      expect(r.status).toBe(0);
    }
  });

  test('10d) ningún archivo de scripts/backup/ contiene IP pública real ni clave ssh real', () => {
    const archivos = [];
    const recorrer = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const ruta = path.join(dir, f.name);
        if (f.isDirectory()) recorrer(ruta);
        else archivos.push(ruta);
      }
    };
    recorrer(DIR_SCRIPTS);
    expect(archivos.length).toBeGreaterThan(0);

    const RE_IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
    const RE_CLAVE = /ssh-ed25519 AAAA[A-Za-z0-9+/=]{21,}/;
    const ilegales = [];
    for (const archivo of archivos) {
      const texto = fs.readFileSync(archivo, 'utf8');
      for (const m of texto.matchAll(RE_IP)) {
        // se permiten solo las formas inofensivas 0.0.0.0 y las de loopback 127.x
        if (!/^(?:0\.0\.0\.0|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.test(m[0])) {
          ilegales.push(`${path.relative(DIR_SCRIPTS, archivo)}: IP ${m[0]}`);
        }
      }
      const mc = texto.match(RE_CLAVE);
      if (mc) ilegales.push(`${path.relative(DIR_SCRIPTS, archivo)}: clave ssh embebida`);
    }
    expect(ilegales).toEqual([]);
  });
});

// ─── Ajustes de integración (v12.44.862): la comprobación de huellas en dos niveles, los volcados
// a medio escribir fuera de la copia, las copias rotas caducan y el archivo de Telegram con «export» ───
suitePull('check-backup-pull.sh — ajustes tras la integración', () => {
  if (!HAY_RSYNC || !HAY_SHA) {
    test('entorno sin rsync/sha256sum: suite saltada', () => {});
    return;
  }

  test('11a) la primera pasada comprueba TODOS los juegos y deja sello; la siguiente sólo los N más nuevos; con el sello viejo, todos', () => {
    const esc = nuevoEscenario('dos-niveles');
    for (let i = 0; i < 10; i++) crearJuego(esc.servidor, tsConOffset(i * HORA_MS), ['app'], 256);
    const sello = path.join(esc.destino, '.ultima-verificacion-completa');
    const r1 = correrPull(esc);
    expect(r1.status).toBe(0);
    expect(salidaDe(r1)).toContain('comprobación de huellas completa: 10 de 10');
    expect(fs.existsSync(sello)).toBe(true);
    const r2 = correrPull(esc, { CHECK_BACKUP_VERIFY_SETS: '4' });
    expect(r2.status).toBe(0);
    expect(salidaDe(r2)).toContain('comprobación de huellas parcial: 4 de 10');
    // en modo parcial los juegos viejos no se tocan: una huella rota de un juego viejo no alerta aún…
    const viejo = fs.readdirSync(esc.destino).filter((f) => f.startsWith('check_app_backup_')).sort()[0];
    corromperSinMtime(path.join(esc.destino, viejo));
    const r3 = correrPull(esc, { CHECK_BACKUP_VERIFY_SETS: '2' });
    expect(r3.status).toBe(0);
    // …y sí en cuanto toca la pasada completa (sello de hace 25 horas)
    const pasado = new Date(Date.now() - 25 * HORA_MS);
    fs.utimesSync(sello, pasado, pasado);
    const r4 = correrPull(esc, { CHECK_BACKUP_VERIFY_SETS: '2' });
    expect(r4.status).toBe(1);
    expect(salidaDe(r4)).toContain('huella no coincide');
    expect(salidaDe(r4)).toContain('comprobación de huellas completa: 10 de 10');
  });

  test('11b) los volcados a medio escribir del servidor (*.tmp*) no viajan', () => {
    const esc = nuevoEscenario('volcados');
    crearJuego(esc.servidor, tsConOffset(0), ['app'], 256);
    fs.writeFileSync(path.join(esc.servidor, 'check_app_backup_2026-12-30T00-00-00-000Z.db.tmp'), 'a medias');
    fs.writeFileSync(path.join(esc.servidor, 'check_manifest_2026-12-30T00-00-00-000Z.sha256.tmp-1-abc'), 'a medias');
    const r = correrPull(esc);
    expect(r.status).toBe(0);
    expect(fs.readdirSync(esc.destino).filter((f) => f.includes('.tmp'))).toHaveLength(0);
  });

  test('11c) las copias rotas se conservan unos días y luego caducan (corruptos/ no crece sin tope)', () => {
    const esc = nuevoEscenario('corruptos-caducan');
    const ts = tsConOffset(0);
    crearJuego(esc.servidor, ts, ['app'], 512);
    expect(correrPull(esc).status).toBe(0);
    corromperSinMtime(path.join(esc.destino, `check_app_backup_${ts}.db.enc`));
    expect(correrPull(esc).status).toBe(1); // alerta + a corruptos/
    const carpeta = path.join(esc.destino, 'corruptos');
    expect(fs.readdirSync(carpeta).length).toBe(1);
    expect(correrPull(esc).status).toBe(0); // el servidor repone la copia buena; la rota sigue ahí
    expect(fs.readdirSync(carpeta).length).toBe(1);
    const viejo = new Date(Date.now() - 20 * 24 * HORA_MS);
    for (const f of fs.readdirSync(carpeta)) fs.utimesSync(path.join(carpeta, f), viejo, viejo);
    expect(correrPull(esc).status).toBe(0);
    expect(fs.readdirSync(carpeta)).toHaveLength(0);
  });

  test('11d) el archivo de Telegram vale con «export TG_TOKEN=…»; se llama al bot con ese token y él jamás sale por pantalla', () => {
    const esc = nuevoEscenario('telegram');
    const bin = path.join(esc.base, 'bin');
    const registro = path.join(esc.base, 'curl.log');
    fs.mkdirSync(bin);
    // curl fingido: sólo apunta con qué lo llamaron (el token va en la dirección)
    fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(registro)}\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(esc.home, '.config', 'telegram.env'), 'export TG_TOKEN="123456:ABC-secreto-de-prueba"\nexport TG_CHAT_ID="987654321"\n');
    // sin ningún juego en el servidor: el guion alerta «no hay ningún juego completo»
    const r = correrPull(esc, { CHECK_BACKUP_NO_ALERT: '0', PATH: `${bin}:${process.env.PATH}` });
    expect(r.status).toBe(1);
    const llamadas = fs.readFileSync(registro, 'utf8');
    expect(llamadas).toContain('api.telegram.org/bot123456:ABC-secreto-de-prueba/sendMessage');
    expect(llamadas).toContain('chat_id=987654321');
    expect(llamadas).toContain('check-backup-pull');
    expect(llamadas).toContain('no hay ningún juego completo');
    expect(salidaDe(r)).not.toContain('123456:ABC');
  });
});
