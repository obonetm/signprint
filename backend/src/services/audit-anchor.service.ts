// ============================================================================
// ADR-0020 (PD-08 · T-08.2 y T-08.3a): anclas de la cadena de auditoría
// ============================================================================
// Cada hora, por departamento con eventos nuevos: raíz Merkle (RFC 6962) de los `hash` de esos eventos, en orden de
// chainSeq, encadenada con el ancla anterior y sellada por la TSA. El ancla se anota en la propia auditoría
// (AUDIT_CHAIN_SEALED, con su anchorHash y su raíz) y esa línea sale al SIEM: así hay una copia fuera del servidor.
//
// Por qué sirve: quien controle la base de datos puede rehacer toda la cadena de hash (recadenado), pero no puede
// rehacer un sello de tiempo de la TSA ni las anclas que ya salieron. tools/audit-verify lo comprueba.
// ============================================================================

import { createHash } from 'crypto';
import prisma from '../lib/prisma';
import { runAsSystem } from '../lib/tenant-context';
import { logger } from '../lib/logger';
import { engineFetch } from '../lib/engine-client';
import { appendAuditEntry, GENESIS_HASH, withAuditTransaction } from './audit.service';
import { engineTsaConfig } from './installation-tsa.service';

export const ANCHOR_FORMAT = 'CLINICSIGN-ANCHOR-v1';
const HEX64 = /^[0-9a-f]{64}$/;
const sha256 = (...parts: Buffer[]) => createHash('sha256').update(Buffer.concat(parts)).digest();

/**
 * Merkle Tree Hash de RFC 6962 (§2.1): hoja = SHA-256(0x00 ‖ dato), nodo = SHA-256(0x01 ‖ izquierda ‖ derecha), y el
 * árbol de n hojas se parte por la mayor potencia de 2 menor que n. Lanza con una lista vacía (no hay ancla sin eventos).
 */
export function merkleTreeHash(leaves: Buffer[]): Buffer {
  if (leaves.length === 0) throw new Error('Merkle: hace falta al menos una hoja.');
  if (leaves.length === 1) return sha256(Buffer.from([0x00]), leaves[0]);
  let k = 1;
  while (k * 2 < leaves.length) k *= 2;
  return sha256(Buffer.from([0x01]), merkleTreeHash(leaves.slice(0, k)), merkleTreeHash(leaves.slice(k)));
}

/** Raíz de un tramo de la cadena: las hojas son los `hash` de los eventos (32 bytes cada uno), en orden de chainSeq. */
export function merkleRootOfHashes(hashes: string[]): string {
  for (const h of hashes) if (!HEX64.test(h)) throw new Error('Merkle: hash de evento no válido.');
  return merkleTreeHash(hashes.map(h => Buffer.from(h, 'hex'))).toString('hex');
}

export interface AnchorFields {
  tenantId: string;
  fromSeq: number;
  toSeq: number;
  merkleRoot: string;
  prevAnchorHash: string;
  createdAt: Date;
}

/** SHA-256 de la forma canónica del ancla (no es JSON: líneas fijas). Es lo que sella la TSA. */
export function computeAnchorHash(a: AnchorFields): string {
  const canonical = [ANCHOR_FORMAT, a.tenantId, a.fromSeq, a.toSeq, a.merkleRoot, a.prevAnchorHash, a.createdAt.toISOString()].join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Crea el ancla de los eventos nuevos de un departamento (null si no hay ninguno). Dentro de la transacción con el
 * cerrojo de la auditoría del departamento: nadie escribe en la cadena mientras se calcula. Si el tramo tiene huecos
 * (falta un chainSeq: alguien borró un evento saltándose la base de datos) no se ancla y queda en el log.
 */
export async function createAnchorForTenant(tenantId: string, now: Date = new Date()) {
  return withAuditTransaction(tenantId, async (tx) => {
    const last = await tx.auditAnchor.findFirst({ where: { tenantId }, orderBy: { toSeq: 'desc' }, select: { toSeq: true, anchorHash: true } });
    const events = await tx.auditLog.findMany({
      where: { tenantId, chainSeq: { gt: last?.toSeq ?? 0 }, hash: { not: null } },
      orderBy: { chainSeq: 'asc' },
      select: { chainSeq: true, hash: true, eventType: true },
    });
    // Sin actividad desde la última ancla (solo su propio AUDIT_CHAIN_SEALED) no se ancla: si no, cada pasada crearía
    // un ancla nueva para anclar la anterior, aunque el departamento no se use
    if (events.every(e => e.eventType === 'AUDIT_CHAIN_SEALED')) return null;

    const fromSeq = events[0].chainSeq!;
    const toSeq = events[events.length - 1].chainSeq!;
    if (fromSeq !== (last?.toSeq ?? 0) + 1 || toSeq - fromSeq + 1 !== events.length) {
      logger.error({ tenantId, fromSeq, toSeq, events: events.length }, '[Anclas] La cadena de auditoría tiene huecos: no se ancla (revise /api/audit/verify)');
      return null;
    }

    const fields: AnchorFields = {
      tenantId, fromSeq, toSeq,
      merkleRoot: merkleRootOfHashes(events.map(e => e.hash!)),
      prevAnchorHash: last?.anchorHash ?? GENESIS_HASH,
      createdAt: now,
    };
    const anchorHash = computeAnchorHash(fields);
    const anchor = await tx.auditAnchor.create({ data: { ...fields, eventCount: events.length, anchorHash } });
    // La línea de la auditoría (y del SIEM) lleva lo necesario para comprobar el ancla desde fuera
    await appendAuditEntry(tx, {
      tenantId,
      eventType: 'AUDIT_CHAIN_SEALED',
      operatorId: 'SYSTEM_CRON',
      description: `Ancla de la auditoría: eventos ${fromSeq}-${toSeq} (${events.length}), raíz Merkle ${fields.merkleRoot}, ancla ${anchorHash}.`,
    });
    return anchor;
  });
}

/** Una pasada por todos los departamentos (cron horario). Nunca lanza por un departamento: sigue con el resto. */
export async function anchorAllTenants(now: Date = new Date()): Promise<{ anchored: number; failed: number }> {
  const tenants = await runAsSystem('anclas de auditoría: departamentos', () => prisma.tenant.findMany({ select: { id: true } }));
  let anchored = 0;
  let failed = 0;
  for (const { id } of tenants) {
    try {
      if (await createAnchorForTenant(id, now)) anchored++;
    } catch (err) {
      failed++;
      logger.error({ err, tenantId: id }, '[Anclas] No se pudo anclar la auditoría del departamento');
    }
  }
  return { anchored, failed };
}

type StampOutcome = { status: 'STAMPED'; token: string; genTime: Date } | { status: 'NO_TSA' } | { status: 'PENDING'; error: string };

/** Pide al motor un sello RFC 3161 sobre el hash (POST /api/pdf/timestamp) con la TSA de la pantalla (ADR-0017). */
async function requestTimestamp(hashHex: string): Promise<StampOutcome> {
  let res: Response;
  try {
    const tsaConfig = await engineTsaConfig();
    res = await engineFetch('/api/pdf/timestamp', {
      body: JSON.stringify({ sha256: hashHex, ...(tsaConfig ? { tsa_config: tsaConfig } : {}) }),
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 30_000,
    });
  } catch {
    return { status: 'PENDING', error: 'El motor no responde.' };
  }
  const body: unknown = await res.json().catch(() => null);
  const field = (k: string) => (body && typeof body === 'object' ? (body as Record<string, unknown>)[k] : undefined);
  if (res.ok && typeof field('token') === 'string' && typeof field('genTime') === 'string') {
    return { status: 'STAMPED', token: field('token') as string, genTime: new Date(field('genTime') as string) };
  }
  if (res.status === 409) return { status: 'NO_TSA' };
  return { status: 'PENDING', error: `El motor respondió ${res.status}.` };
}

/**
 * Sella las anclas que aún no lo están (las pendientes y las creadas sin TSA, por si ya hay una configurada). Una
 * TSA caída deja el ancla pendiente y se reintenta en la siguiente pasada (como los documentos, ADR-0010).
 */
export async function stampPendingAnchors(limit = 200): Promise<{ stamped: number; pending: number; noTsa: number }> {
  return runAsSystem('anclas de auditoría: sello de tiempo', async () => {
    const anchors = await prisma.auditAnchor.findMany({
      where: { timestampStatus: { in: ['PENDING', 'NO_TSA'] } },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: { id: true, anchorHash: true },
    });
    const counts = { stamped: 0, pending: 0, noTsa: 0 };
    for (const a of anchors) {
      const outcome = await requestTimestamp(a.anchorHash);
      if (outcome.status === 'STAMPED') {
        await prisma.auditAnchor.update({ where: { id: a.id }, data: { timestampStatus: 'STAMPED', timestampToken: outcome.token, timestampedAt: outcome.genTime, timestampError: null, timestampAttempts: { increment: 1 } } });
        counts.stamped++;
      } else if (outcome.status === 'NO_TSA') {
        await prisma.auditAnchor.update({ where: { id: a.id }, data: { timestampStatus: 'NO_TSA', timestampError: 'Sin TSA configurada.' } });
        counts.noTsa++;
        break; // sin TSA, las demás tampoco se sellan en esta pasada
      } else {
        await prisma.auditAnchor.update({ where: { id: a.id }, data: { timestampStatus: 'PENDING', timestampError: outcome.error.slice(0, 300), timestampAttempts: { increment: 1 } } });
        counts.pending++;
        break; // TSA o motor caídos: se reintenta en la siguiente pasada
      }
    }
    return counts;
  });
}
