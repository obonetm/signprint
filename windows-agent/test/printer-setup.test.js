// T-05.4b: cola de impresión sobre bioPDF (ADR-0015). node:test: `npm test`
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { configurePrinter, buildGlobalIni, printerNameFor, validateSpoolDir, globalIniPath } = require('../printer-setup');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const SPOOL = 'C:\\ProgramData\\ClinicalPrintSign\\spool';

test('el global.ini usa las claves documentadas por bioPDF: guardado sin diálogos y nombre único', () => {
  const ini = buildGlobalIni(SPOOL + '\\');
  assert.match(ini, /^\[PDF Printer\]\r\n/);
  for (const line of ['Output=C:\\ProgramData\\ClinicalPrintSign\\spool\\<basedocname>_<guid>.pdf', 'ShowSettings=never', 'ShowSaveAs=never', 'ShowProgress=no', 'ShowPDF=no', 'ConfirmOverwrite=no', 'ConfirmNewFolder=no', 'DisableOptionDialog=yes']) {
    assert.ok(ini.split('\r\n').includes(line), `falta ${line}`);
  }
});

test('con bioPDF instalado crea la cola con su controlador y puerto y escribe el global.ini de ESA impresora', () => {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, script: args[args.length - 1], env: opts.env });
    return calls.length === 1 ? JSON.stringify({ name: 'PDF Writer - bioPDF', driver: 'PDF Writer - bioPDF', port: 'BIOPDF:' }) : '';
  };
  // Sistema de archivos simulado: la prueba no toca el disco (la ruta real es de Windows)
  const dirs = [];
  const files = new Map();
  const fsImpl = { mkdirSync: (p) => dirs.push(p), writeFileSync: (p, data) => files.set(p, Buffer.from(data)) };
  const r = configurePrinter({ department: 'Urgencias', spoolDir: SPOOL, env: { ProgramData: 'C:\\ProgramData' }, run, fsImpl });
  assert.equal(r.status, 'ok');
  assert.equal(r.printer, 'Firma en tablet - Urgencias');
  assert.equal(calls.length, 2);
  // los valores viajan por el entorno, no dentro del texto del comando
  assert.equal(calls[1].env.CS_NAME, 'Firma en tablet - Urgencias');
  assert.equal(calls[1].env.CS_DRIVER, 'PDF Writer - bioPDF');
  assert.equal(calls[1].env.CS_PORT, 'BIOPDF:');
  assert.ok(!calls[1].script.includes('Urgencias'));
  assert.ok(dirs.includes(SPOOL));
  const iniBytes = files.get('C:\\ProgramData\\PDF Writer\\Firma en tablet - Urgencias\\global.ini');
  assert.ok(iniBytes, 'se escribe el global.ini de la cola nueva');
  assert.deepEqual([...iniBytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]); // UTF-8 con BOM
  assert.match(iniBytes.toString('utf8'), /ShowSaveAs=never/);
});
test('sin bioPDF no falla: devuelve biopdf-missing y no crea ni escribe nada', (t) => {
  const programData = tmp(t);
  const calls = [];
  const r = configurePrinter({ department: 'Urgencias', spoolDir: SPOOL, env: { ...process.env, ProgramData: programData }, run: (...a) => { calls.push(a); return ''; } });
  assert.deepEqual(r, { status: 'biopdf-missing' });
  assert.equal(calls.length, 1);
  assert.deepEqual(fs.readdirSync(programData), []);
});

test('rechaza departamentos y rutas con caracteres peligrosos (carpeta, nombre de impresora y macros del .ini)', () => {
  for (const bad of ['', '..', 'a/b', 'a\\b', 'x"; calc', 'a<b>', 'x'.repeat(61), 'línea\nnueva']) assert.throws(() => printerNameFor(bad), /departamento/, bad);
  assert.equal(printerNameFor('Cardiología - 2.ª planta'), 'Firma en tablet - Cardiología - 2.ª planta');
  for (const bad of ['spool', 'C:\\a\\..\\b', 'C:\\a<guid>', 'C:\\a"b', 'C:\\a%b', '\\\\srv\\share', 'C:\\a\nOutput=x', '']) assert.throws(() => validateSpoolDir(bad), /SPOOL_DIR/, bad);
});

test('el global.ini de cada cola va en {ProgramData}\\PDF Writer\\<nombre de la impresora>\\', () => {
  assert.equal(globalIniPath('Firma en tablet - UCI', { ProgramData: 'C:\\ProgramData' }), 'C:\\ProgramData\\PDF Writer\\Firma en tablet - UCI\\global.ini');
});