import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Crea UNA vez una BD SQLite con todas las migraciones; cada archivo de test trabaja con una copia.
export default async function globalSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clinicsign-test-'));
  const template = path.join(dir, 'template.db');
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_URL: `file:${template}` },
    stdio: 'pipe',
  });
  process.env.TEST_TEMPLATE_DB = template;
  process.env.TEST_TMP_DIR = dir;
}
