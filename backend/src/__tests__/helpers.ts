import bcrypt from 'bcryptjs';
import request from 'supertest';
import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Cliente ADMINISTRADOR de la BD de este archivo de test (superusuario, sin RLS): prepara datos y comprueba
 * resultados sin depender del contexto de departamento. La aplicación usa su propio cliente (lib/prisma), conectado
 * como clinicsign_app y sujeto a RLS, como en producción (ADR-0011).
 */
const prisma = new PrismaClient({ datasourceUrl: process.env.TEST_ADMIN_DATABASE_URL });
import { app } from '../app';

export const api = () => request(app);

/**
 * Columnas jsonb (T-02.1d). `jsonOf` convierte un valor (o lo que iba en `JSON.stringify`) en el valor que se escribe;
 * `jsonRead` lo lee como objeto sin tipar. Pasar el TEXTO JSON a una columna jsonb guardaría una cadena JSON, no el objeto.
 */
export const jsonOf = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const jsonRead = (value: unknown): any => JSON.parse(JSON.stringify(value));

let counter = 0;
const unique = (p: string) => `${p}-${Date.now().toString(36)}-${counter++}`;

export async function makeTenant(opts: { slug?: string; password?: string } = {}) {
  const password = opts.password ?? 'clave-departamento-93';
  const tenant = await prisma.tenant.create({
    data: { name: `Dept ${opts.slug ?? 'x'}`, slug: opts.slug ?? unique('dept'), password: await bcrypt.hash(password, 4) },
  });
  return { tenant, password };
}

export async function makeUser(tenantId: string, role: string, opts: { operatorId?: string; pin?: string } = {}) {
  const pin = opts.pin ?? '4821';
  const user = await prisma.user.create({
    data: { tenantId, operatorId: opts.operatorId ?? unique(role), name: `U ${role}`, role, pin: await bcrypt.hash(pin, 4) },
  });
  return { user, pin };
}

/** Login de departamento → token de dispositivo */
export async function deviceTokenFor(slug: string, password: string): Promise<string> {
  const res = await api().post('/api/tenants/login').send({ slug, password });
  if (res.status !== 200) throw new Error(`login de departamento falló: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.deviceToken;
}

// Token de dispositivo (tablet) con el que se inició cada sesión: la firma lo exige (H-2)
const tabletOfSession = new Map<string, string>();

/** X-Device-Token de la tablet en la que se abrió la sesión `token` (creada con sessionFor). */
export function deviceTokenOf(token: string): string {
  const device = tabletOfSession.get(token);
  if (!device) throw new Error('sesión sin token de dispositivo: créala con sessionFor');
  return device;
}

/** Login de profesional completo (departamento + PIN) → JWT */
export async function sessionFor(tenant: { id: string; slug: string }, tenantPassword: string, operatorId: string, pin: string): Promise<string> {
  const deviceToken = await deviceTokenFor(tenant.slug, tenantPassword);
  const res = await api().post('/api/users/login').set('X-Tenant-Id', tenant.id).set('X-Device-Token', deviceToken).send({ operatorId, pin });
  if (res.status !== 200) throw new Error(`login de profesional falló: ${res.status} ${JSON.stringify(res.body)}`);
  tabletOfSession.set(res.body.token, deviceToken);
  return res.body.token;
}

export const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R/Size 4>>\n%%EOF\n'
);

export { prisma };

/** Texto de todo lo que recibió un espía del logger (objetos en JSON; errores con mensaje y traza). */
export function logged(spy: jest.SpyInstance): string {
  const show = (v: unknown): string => {
    if (typeof v === 'string') return v;
    return JSON.stringify(v, (_k, x) => (x instanceof Error ? { message: x.message, stack: x.stack } : x));
  };
  return spy.mock.calls.map(call => call.map(show).join(' ')).join('\n');
}
