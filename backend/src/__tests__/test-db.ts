// IMPORTAR EL PRIMERO en cada test: deja DATABASE_URL apuntando a una copia propia de la BD migrada.
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const template = process.env.TEST_TEMPLATE_DB;
if (!template) throw new Error('TEST_TEMPLATE_DB no definido: ¿falta globalSetup en jest.config.js?');

export const testDbPath = path.join(os.tmpdir(), `clinicsign-test-${process.pid}-${crypto.randomBytes(4).toString('hex')}.db`);
fs.copyFileSync(template, testDbPath);
process.env.DATABASE_URL = `file:${testDbPath}`;

export function removeTestDb() {
  for (const suffix of ['', '-journal']) fs.rmSync(testDbPath + suffix, { force: true });
}
