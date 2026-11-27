import fs from 'fs';
import path from 'path';
import { scopeArgs, TENANT_MODELS } from '../../lib/tenant-filter';

/**
 * AUDITORIA SPA-8: la red de seguridad por departamento cubre todos los modelos con tenantId y todas las acciones.
 * El comportamiento sobre la base de datos real lo prueba c4-tenant-isolation.test.ts.
 */
const T = 'tenant-a';

describe('SPA-8 · red de seguridad por departamento', () => {
  it('cubre todos los modelos del esquema que tienen tenantId (un modelo nuevo no se queda fuera)', () => {
    const schema = fs.readFileSync(path.resolve(__dirname, '../../../prisma/schema.prisma'), 'utf8');
    const withTenant = [...schema.matchAll(/model (\w+) \{([^}]*)\}/g)]
      .filter(([, , body]) => /^\s*tenantId\s/m.test(body))
      .map(([, name]) => name)
      .sort();
    expect([...TENANT_MODELS].sort()).toEqual(withTenant);
  });

  it.each(['findMany', 'findFirst', 'findUnique', 'count', 'aggregate', 'groupBy', 'update', 'updateMany', 'delete', 'deleteMany'])(
    '%s: acota el where al departamento', (op) => {
      expect(scopeArgs('Device', op, { where: { id: 'x' } }, T)).toEqual({ where: { id: 'x', tenantId: T } });
    });

  it('respeta el tenantId que ya trae la consulta', () => {
    expect(scopeArgs('ApiKey', 'findFirst', { where: { tenantId: 'otro' } }, T)).toEqual({ where: { tenantId: 'otro' } });
  });

  it('respeta el tenantId de una clave única compuesta (perfil global en el departamento por defecto, L9)', () => {
    const args = { where: { tenantId_key: { tenantId: 'por-defecto', key: 'global_center_name' } }, create: { tenantId: 'por-defecto' }, update: {} };
    expect(scopeArgs('Setting', 'upsert', args, T)).toEqual(args);
  });

  it('upsert: acota el where y crea en el departamento', () => {
    expect(scopeArgs('Webhook', 'upsert', { where: { id: 'w' }, create: { url: 'u' }, update: {} }, T))
      .toEqual({ where: { id: 'w', tenantId: T }, create: { url: 'u', tenantId: T }, update: {} });
  });

  it('create y createMany: el registro nace en el departamento', () => {
    expect(scopeArgs('WebhookDelivery', 'create', { data: { a: 1 } }, T)).toEqual({ data: { a: 1, tenantId: T } });
    expect(scopeArgs('Document', 'createMany', { data: [{ a: 1 }, { a: 2 }] }, T))
      .toEqual({ data: [{ a: 1, tenantId: T }, { a: 2, tenantId: T }] });
  });

  it('sin departamento en el contexto, o en un modelo sin tenantId, no toca la consulta', () => {
    const args = { where: { id: 'x' } };
    expect(scopeArgs('Device', 'findMany', args, null)).toBe(args);
    expect(scopeArgs('Tenant', 'findMany', args, T)).toBe(args);
    expect(scopeArgs('SuperAdmin', 'findFirst', args, T)).toBe(args);
  });
});
