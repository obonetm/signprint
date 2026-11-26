import crypto from 'crypto';
import prisma from '../lib/prisma';

/**
 * Clave del agente de ingesta (windows-agent), una por departamento.
 * Se genera desde el panel de IT, se muestra una sola vez y en BD solo se guarda su hash SHA-256
 * (la clave tiene 256 bits de entropía, por lo que un hash rápido es suficiente).
 */

export const AGENT_KEY_SETTING = 'agent_key_hash';

function hash(key: string): Buffer {
  return crypto.createHash('sha256').update(key).digest();
}

/** Genera (o rota) la clave del agente del departamento y la devuelve en claro por única vez. */
export async function generateAgentKey(tenantId: string): Promise<string> {
  const key = crypto.randomBytes(32).toString('hex');
  const value = hash(key).toString('hex');

  await prisma.setting.upsert({
    where: { tenantId_key: { tenantId, key: AGENT_KEY_SETTING } },
    update: { value, version: { increment: 1 } },
    create: { tenantId, key: AGENT_KEY_SETTING, value },
  });
  return key;
}

export async function hasAgentKey(tenantId: string): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key: AGENT_KEY_SETTING } } });
  return !!row?.value;
}

/** Comprueba la clave presentada contra la del departamento, en tiempo constante. */
export async function verifyAgentKey(tenantId: string, presented: unknown): Promise<boolean> {
  if (typeof presented !== 'string' || presented.length === 0 || presented.length > 256) return false;

  const row = await prisma.setting.findUnique({ where: { tenantId_key: { tenantId, key: AGENT_KEY_SETTING } } });
  if (!row?.value) return false;

  const expected = Buffer.from(row.value, 'hex');
  const actual = hash(presented);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
