import fs from 'fs';
import path from 'path';
import { DOCUMENT_STATUS, ROLES, USER_ROLES } from '../../constants';
import { VALID_ROLES } from '../../services/user.service';

const ROOT = path.resolve(__dirname, '../../../..');
const frontendTypes = fs.readFileSync(path.join(ROOT, 'frontend-tablet/src/types/index.ts'), 'utf8');

/** Extrae `{ CLAVE: 'valor', … }` de un objeto `as const` del archivo de tipos del frontend. */
const mirror = (name: string): Record<string, string> => {
  const block = frontendTypes.match(new RegExp(`export const ${name} = \\{([^}]*)\\} as const`))?.[1] ?? '';
  return Object.fromEntries([...block.matchAll(/(\w+):\s*'([^']+)'/g)].map(m => [m[1], m[2]]));
};

/** Q2: estados y roles en un solo sitio por proyecto, y el frontend como espejo exacto del backend. */
describe('Q2 · constantes compartidas', () => {
  it('el frontend replica exactamente los estados de documento', () => {
    expect(mirror('DOCUMENT_STATUS')).toEqual(DOCUMENT_STATUS);
  });

  it('el frontend replica exactamente los roles', () => {
    expect(mirror('ROLES')).toEqual(ROLES);
  });

  it('los roles de profesional válidos no incluyen SUPERADMIN ni el antiguo "admin"', () => {
    expect(VALID_ROLES).toEqual(USER_ROLES);
    expect(VALID_ROLES).not.toContain('admin');
    expect(VALID_ROLES).not.toContain(ROLES.SUPERADMIN);
  });

  it('ninguna ruta acepta el rol "admin" (la administración es IT)', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(full); continue; }
        if (entry.name.endsWith('.ts') && /'admin'\s*[\],]/.test(fs.readFileSync(full, 'utf8'))) offenders.push(entry.name);
      }
    };
    walk(path.join(ROOT, 'backend/src'));
    expect(offenders).toEqual([]);
  });
});
