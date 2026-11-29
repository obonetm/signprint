import crypto from 'crypto';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { config } from '../config-schema';
import { runAsSystem } from '../lib/tenant-context';
import { audit } from './audit.service';
import { getAgentCaCertificatePem, issueAgentCertificate, parseAndValidateCsr, verifyAgentCertificate } from './agent-ca.service';

/**
 * Agentes Windows (PD-05, T-05.1): códigos de registro de un solo uso, registro con CSR y revocación.
 * En BD solo se guarda el hash del código (se muestra una única vez, como la clave del agente).
 */

export const ENROLLMENT_CODE_TTL_MS = 15 * 60 * 1000;
// Alfabeto de Crockford (sin I, L, O, U): 16 caracteres = 80 bits, que IT teclea en grupos de 4
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const hashCode = (normalized: string): string => crypto.createHash('sha256').update(normalized).digest('hex');
/** Mayúsculas, sin guiones ni espacios; 0/O → 0, 1/I/L → 1 (confusiones habituales al teclear). */
const normalizeCode = (code: string): string => code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

function generateCode(): string {
  const bytes = crypto.randomBytes(16);
  const chars = Array.from(bytes, b => ALPHABET[b % 32]).join(''); // 256 es múltiplo de 32: sin sesgo
  return chars.match(/.{4}/g)!.join('-');
}

/** IT genera un código de registro para su departamento: válido 15 min y de un solo uso. */
export async function createEnrollmentCode(tenantId: string, operatorId: string): Promise<{ code: string; expiresAt: Date }> {
  const code = generateCode();
  const expiresAt = new Date(Date.now() + ENROLLMENT_CODE_TTL_MS);
  await prisma.agentEnrollmentCode.create({
    data: { tenantId, codeHash: hashCode(normalizeCode(code)), createdBy: operatorId, expiresAt },
  });
  await audit({ tenantId, eventType: 'AGENT_ENROLLMENT_CODE_CREATED', operatorId, description: 'Código de registro de agente generado (15 min, un solo uso).' });
  return { code, expiresAt };
}

const INVALID_CODE = () => new AppError('Código de registro no válido, usado o caducado.', 401, 'INVALID_ENROLLMENT_CODE');

/** Nombre de equipo legible y sin caracteres de control ni marcado. */
function cleanHostname(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 63) : '';
  if (!text) throw new AppError('Falta el hostname del equipo.', 400, 'INVALID_HOSTNAME');
  return text;
}

function cleanVersion(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(value) ? value : null;
}

export interface EnrollmentResult {
  agentId: string;
  tenantId: string;
  certificate: string;
  caCertificate: string;
  notAfter: string;
}

/**
 * Registro de un agente: código + CSR → certificado de cliente. El departamento sale del código, nunca de la petición.
 * La CSR se valida ANTES de consumir el código (un error del agente no lo quema); el consumo es atómico
 * (updateMany con `usedAt: null` y vigencia), así que dos registros simultáneos con el mismo código no pasan los dos.
 */
export async function enrollAgent(input: { code: unknown; csr: unknown; hostname: unknown; agentVersion?: unknown }): Promise<EnrollmentResult> {
  if (typeof input.code !== 'string' || input.code.length === 0 || input.code.length > 64) throw INVALID_CODE();
  const csr = await parseAndValidateCsr(input.csr);
  const hostname = cleanHostname(input.hostname);
  const codeHash = hashCode(normalizeCode(input.code));
  const agentId = crypto.randomUUID();

  const result = await runAsSystem('registro de agente con código de un solo uso', async () => {
    const row = await prisma.agentEnrollmentCode.findUnique({ where: { codeHash } });
    if (!row) throw INVALID_CODE();
    const claimed = await prisma.agentEnrollmentCode.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) throw INVALID_CODE();

    const issued = await issueAgentCertificate(csr, row.tenantId, agentId);
    await prisma.agent.create({
      data: {
        id: agentId, tenantId: row.tenantId, hostname, certSerial: issued.serialHex, certNotAfter: issued.notAfter,
        agentVersion: cleanVersion(input.agentVersion),
      },
    });
    await prisma.agentEnrollmentCode.update({ where: { id: row.id }, data: { agentId } });
    return { tenantId: row.tenantId, issued };
  });

  await audit({ tenantId: result.tenantId, eventType: 'AGENT_ENROLLED', operatorId: 'AGENTE', description: `Agente ${agentId} registrado desde el equipo ${hostname}.` });
  return {
    agentId,
    tenantId: result.tenantId,
    certificate: result.issued.certificatePem,
    caCertificate: await getAgentCaCertificatePem(),
    notAfter: result.issued.notAfter.toISOString(),
  };
}

/** Horas sin conectar a partir de las cuales un agente activo se considera desconectado (T-05.6). */
export const AGENT_OFFLINE_HOURS = 24;

/** Horario laboral para la alerta: de lunes a viernes, de 07:00 a 20:00 en la zona horaria configurada. */
export function isWorkingHours(now: Date, timeZone: string): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const weekday = parts.find(p => p.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find(p => p.type === 'hour')?.value);
  return weekday !== 'Sat' && weekday !== 'Sun' && hour >= 7 && hour < 20;
}

/** Agente activo que lleva más de 24 h sin conectar (si nunca conectó, desde su registro). */
export function isAgentOffline(agent: { status: string; lastSeenAt: Date | null; createdAt: Date }, now: Date): boolean {
  if (agent.status !== 'ACTIVE') return false;
  const reference = (agent.lastSeenAt ?? agent.createdAt).getTime();
  return now.getTime() - reference > AGENT_OFFLINE_HOURS * 3600 * 1000;
}

/** Lista de agentes del departamento; offline marca los de más de 24 h sin conectar y lert solo en horario laboral. */
export async function listAgents(tenantId: string) {
  const agents = await prisma.agent.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, hostname: true, status: true, agentVersion: true, lastSeenAt: true, createdAt: true, certNotAfter: true, revokedAt: true },
  });
  const now = new Date();
  const working = isWorkingHours(now, config.displayTimezone);
  return agents.map(a => {
    const offline = isAgentOffline(a, now);
    return { ...a, offline, alert: offline && working };
  });
}

/** IT revoca un agente: su certificado deja de valer en la siguiente subida. Idempotente. */
export async function revokeAgent(tenantId: string, operatorId: string, agentId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(agentId)) throw new AppError('Agente no encontrado.', 404);
  const agent = await prisma.agent.findFirst({ where: { id: agentId, tenantId } });
  if (!agent) throw new AppError('Agente no encontrado.', 404);
  if (agent.status === 'REVOKED') return { id: agent.id, status: agent.status, revokedAt: agent.revokedAt };
  const updated = await prisma.agent.update({ where: { id: agent.id }, data: { status: 'REVOKED', revokedAt: new Date(), revokedBy: operatorId } });
  await audit({ tenantId, eventType: 'AGENT_REVOKED', operatorId, description: `Agente ${agent.id} (${agent.hostname}) revocado.` });
  return { id: updated.id, status: updated.status, revokedAt: updated.revokedAt };
}

/**
 * Identidad de un agente a partir de su certificado (PEM): firmado por la CA de agentes, vigente, con SAN válido y
 * con el agente ACTIVO en la BD y el mismo número de serie. Devuelve null en cualquier otro caso (T-05.2b lo usará
 * con el certificado que pase nginx).
 */
export async function authenticateAgentCertificate(certPem: string): Promise<{ tenantId: string; agentId: string } | null> {
  const identity = await verifyAgentCertificate(certPem);
  if (!identity) return null;
  const agent = await runAsSystem('autenticación de agente por certificado', () =>
    prisma.agent.findFirst({ where: { id: identity.agentId, tenantId: identity.tenantId } }));
  if (!agent || agent.status !== 'ACTIVE' || agent.certSerial !== identity.serialHex) return null;
  return { tenantId: identity.tenantId, agentId: identity.agentId };
}
