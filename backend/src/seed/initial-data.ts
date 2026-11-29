import { runAsSystem } from '../lib/tenant-context';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import type { DbClient } from '../lib/prisma';
import { DEFAULT_TENANT_SLUG, isValidPin, PIN_RULE_MESSAGE, ROLES } from '../constants';
import { config, configFrom } from '../config-schema';

/**
 * Datos iniciales de la instalación (departamento por defecto, perfil IT y SuperAdmin).
 *
 * Sin credenciales por defecto: en el primer arranque se generan secretos aleatorios y se
 * devuelven UNA sola vez para mostrarlos. Se pueden fijar con variables de entorno
 * (DEFAULT_TENANT_PASSWORD, INITIAL_IT_PIN, SUPERADMIN_USERNAME, SUPERADMIN_INITIAL_PASSWORD).
 * Solo con SEED_DEMO=true se usan los valores fijos de demostración y los usuarios de prueba
 * (E2E y demos locales). El seed se ejecuta en cada arranque: nunca modifica lo que ya existe.
 * Salvo en demo, las tres cuentas nacen con `mustChangeSecret` (H-1): el secreto inicial aparece en el log
 * o en el .env, así que hay que cambiarlo en el primer acceso.
 */

export const DEMO_TENANT_PASSWORD = 'admin1234';
export const DEMO_PIN = '1234';
export const DEMO_SUPERADMIN_PASSWORD = 'admin1234';

export interface GeneratedCredential {
  label: string;
  username?: string;
  secret: string;
}

export interface SeedOptions {
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
}

const randomPin = () => String(crypto.randomInt(0, 10000)).padStart(4, '0');
const randomPassword = (bytes: number) => crypto.randomBytes(bytes).toString('base64url');
const clean = (v: string | undefined) => (v && v.trim() !== '' ? v : undefined);

async function seedInitialDataUnscoped(prisma: DbClient, options: SeedOptions = {}): Promise<GeneratedCredential[]> {
  const cfg = options.env ? configFrom(options.env) : config;
  const log = options.log ?? (() => {});
  const demo = cfg.seedDemo;
  const generated: GeneratedCredential[] = [];

  // ── Departamento por defecto ──
  let tenant = await prisma.tenant.findUnique({ where: { slug: DEFAULT_TENANT_SLUG } });
  if (!tenant) {
    const fixed = clean(cfg.defaultTenantPassword);
    const password = fixed ?? (demo ? DEMO_TENANT_PASSWORD : randomPassword(12));
    tenant = await prisma.tenant.create({
      data: {
        name: 'Departamento de IT',
        slug: DEFAULT_TENANT_SLUG,
        password: await bcrypt.hash(password, 10),
        plan: 'pro',
        isActive: true,
        mustChangeSecret: !demo,
      },
    });
    if (!fixed && !demo) generated.push({ label: `Contraseña del departamento '${DEFAULT_TENANT_SLUG}'`, username: DEFAULT_TENANT_SLUG, secret: password });
    log(`Departamento creado: ${DEFAULT_TENANT_SLUG}`);
  }

  // ── Perfil IT inicial: solo si el departamento no tiene ninguno (no se "resucita" una cuenta borrada) ──
  const itCount = await prisma.user.count({ where: { tenantId: tenant.id, role: ROLES.IT } });
  if (itCount === 0) {
    const fixedPin = clean(cfg.initialItPin);
    if (fixedPin && !isValidPin(fixedPin)) {
      throw new Error(`INITIAL_IT_PIN no es válido. ${PIN_RULE_MESSAGE}`);
    }
    const pin = fixedPin ?? (demo ? DEMO_PIN : randomPin());
    await prisma.user.create({
      data: {
        tenantId: tenant.id,
        operatorId: 'IT-ADMIN',
        name: 'Administrador de Sistemas',
        role: ROLES.IT,
        pin: await bcrypt.hash(pin, 10),
        mustChangeSecret: !demo,
      },
    });
    if (!fixedPin && !demo) generated.push({ label: 'PIN del perfil IT', username: 'IT-ADMIN', secret: pin });
    log('Perfil IT creado: IT-ADMIN');
  }

  await prisma.setting.upsert({
    where: { tenantId_key: { tenantId: tenant.id, key: 'center_name' } },
    update: {},
    create: { tenantId: tenant.id, key: 'center_name', value: 'Departamento de IT' },
  });

  // ── Datos de demostración (solo SEED_DEMO=true) ──
  if (demo) {
    const demoPin = await bcrypt.hash(DEMO_PIN, 10);
    await prisma.user.upsert({
      where: { tenantId_operatorId: { tenantId: tenant.id, operatorId: 'ENFERMERO-001' } },
      update: {},
      create: { tenantId: tenant.id, operatorId: 'ENFERMERO-001', name: 'Enfermero de Prueba', role: ROLES.NURSE, pin: demoPin },
    });

    const template = await prisma.template.upsert({
      where: { id: '00000000-0000-0000-0000-000000000001' },
      update: {},
      create: { id: '00000000-0000-0000-0000-000000000001', tenantId: tenant.id, name: 'E2E Template', schemaJson: '[]' },
    });
    // Las reglas no tienen clave única: solo se crean si la plantilla no tiene ninguna
    if ((await prisma.templateRule.count({ where: { templateId: template.id } })) === 0) {
      await prisma.templateRule.createMany({
        data: [
          { templateId: template.id, keyword: 'Consentimiento-E2E' },
          { templateId: template.id, keyword: 'Consentimiento-Firma' },
        ],
      });
    }
  }

  // ── SuperAdmin inicial: solo si no existe ninguno ──
  if ((await prisma.superAdmin.count()) === 0) {
    const username = clean(cfg.superadminUsername) ?? 'admin';
    const fixed = clean(cfg.superadminInitialPassword);
    const password = fixed ?? (demo ? DEMO_SUPERADMIN_PASSWORD : randomPassword(15));
    await prisma.superAdmin.create({
      data: { username, name: 'Global IT Administrator', password: await bcrypt.hash(password, 10), mustChangeSecret: !demo },
    });
    if (!fixed && !demo) generated.push({ label: 'SuperAdmin', username, secret: password });
    log(`SuperAdmin creado: ${username}`);
  }

  return generated;
}

/**
 * Detecta instalaciones antiguas que siguen con las credenciales por defecto conocidas
 * (admin1234 / PIN 1234). No las cambia: avisa para que IT las rote.
 */
async function detectDefaultCredentialsUnscoped(prisma: DbClient): Promise<string[]> {
  const warnings: string[] = [];

  for (const admin of await prisma.superAdmin.findMany({ select: { username: true, password: true } })) {
    if (await bcrypt.compare(DEMO_SUPERADMIN_PASSWORD, admin.password)) {
      warnings.push(`El SuperAdmin '${admin.username}' tiene la contraseña por defecto conocida.`);
    }
  }
  for (const t of await prisma.tenant.findMany({ select: { slug: true, password: true } })) {
    if (await bcrypt.compare(DEMO_TENANT_PASSWORD, t.password)) {
      warnings.push(`El departamento '${t.slug}' tiene la contraseña por defecto conocida.`);
    }
  }
  for (const u of await prisma.user.findMany({ select: { operatorId: true, role: true, pin: true, tenant: { select: { slug: true } } } })) {
    if (await bcrypt.compare(DEMO_PIN, u.pin)) {
      warnings.push(`El usuario '${u.operatorId}' (${u.role}) de '${u.tenant.slug}' tiene el PIN por defecto 1234.`);
    }
  }
  return warnings;
}

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const seedInitialData: typeof seedInitialDataUnscoped = (...args) => runAsSystem('arranque: datos iniciales', () => seedInitialDataUnscoped(...args));

/** Trabajo global (ADR-0011): se ejecuta con el rol app_superadmin. */
export const detectDefaultCredentials: typeof detectDefaultCredentialsUnscoped = (...args) => runAsSystem('arranque: detectar credenciales por defecto', () => detectDefaultCredentialsUnscoped(...args));
