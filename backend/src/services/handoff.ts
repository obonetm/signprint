import { AppError } from '../errors';
import { isDocSignerRole, SIGNER_ROLE_LABEL, type DocSignerRole, type ResolvedSlot } from './signer-slots';

/**
 * Traspaso de la tablet a cada firmante (plan de evolución, tarea B3).
 *
 * El profesional entrega la tablet a cada firmante distinto de él (paciente, representante, testigo,
 * intérprete), que firma en un modo bloqueado (sin bandeja ni navegación) y la devuelve; el profesional la
 * recupera con su PIN. La tablet informa de cómo fue cada turno: páginas leídas, si usó la lectura en voz
 * alta o la ampliación y cuándo empezó y terminó. El servidor lo valida, exige la lectura completa si la
 * plantilla la pide (`Template.requireFullRead`) y lo deja en la hoja de evidencias.
 *
 * Son datos declarados por la tablet (como el resumen biométrico de A3): prueban el procedimiento seguido,
 * no lo que la persona entendió.
 */

export interface HandoffRecord {
  role: DocSignerRole;
  /** Páginas distintas que tuvo en pantalla durante su turno. */
  pagesRead: number;
  totalPages: number;
  /** pagesRead >= totalPages: lo calcula el servidor. */
  readAllPages: boolean;
  /** Usó la lectura en voz alta. */
  readAloud: boolean;
  /** Abrió la vista ampliada del texto. */
  magnified: boolean;
  startedAt: string;
  endedAt: string;
}

const MAX_PAGES = 10_000;
const MAX_TURN_MS = 24 * 60 * 60 * 1000;

const handoffError = (message: string) => new AppError(message, 422, 'HANDOFF_INVALID');

function parseDate(value: unknown, what: string): Date {
  if (typeof value !== 'string' || value.length > 40) throw handoffError(`Traspaso: ${what} no válida.`);
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw handoffError(`Traspaso: ${what} no válida.`);
  return d;
}

/** Valida el informe de traspasos que envía la tablet. Sin informe (tablet anterior a B3): lista vacía. */
export function parseHandoffs(raw: unknown): HandoffRecord[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 4) throw handoffError('El informe de traspasos no es válido.');
  const seen = new Set<DocSignerRole>();
  return raw.map((item): HandoffRecord => {
    if (!item || typeof item !== 'object') throw handoffError('El informe de traspasos no es válido.');
    const o = item as Record<string, unknown>;
    if (!isDocSignerRole(o.role) || o.role === 'PROFESSIONAL') throw handoffError('Traspaso: firmante no válido.');
    if (seen.has(o.role)) throw handoffError(`Traspaso repetido para ${SIGNER_ROLE_LABEL[o.role]}.`);
    seen.add(o.role);
    const pagesRead = o.pagesRead;
    const totalPages = o.totalPages;
    if (!Number.isInteger(totalPages) || (totalPages as number) < 1 || (totalPages as number) > MAX_PAGES
      || !Number.isInteger(pagesRead) || (pagesRead as number) < 0 || (pagesRead as number) > (totalPages as number)) {
      throw handoffError('Traspaso: número de páginas no válido.');
    }
    if (typeof o.readAloud !== 'boolean' || typeof o.magnified !== 'boolean') throw handoffError('Traspaso: datos de accesibilidad no válidos.');
    const startedAt = parseDate(o.startedAt, 'hora de inicio');
    const endedAt = parseDate(o.endedAt, 'hora de fin');
    if (endedAt < startedAt || endedAt.getTime() - startedAt.getTime() > MAX_TURN_MS) throw handoffError('Traspaso: horas no válidas.');
    return {
      role: o.role,
      pagesRead: pagesRead as number,
      totalPages: totalPages as number,
      readAllPages: (pagesRead as number) >= (totalPages as number),
      readAloud: o.readAloud,
      magnified: o.magnified,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
    };
  });
}

/**
 * Cruza los traspasos con los firmantes resueltos: solo de quien firmó y no es el profesional; y, si la
 * plantilla exige lectura completa, cada uno de ellos debe haber recorrido todas las páginas.
 * Devuelve el traspaso de cada rol (o null) para la hoja de evidencias.
 */
export function applyHandoffPolicy(
  handoffs: HandoffRecord[],
  slots: ResolvedSlot[],
  requireFullRead: boolean
): Map<DocSignerRole, HandoffRecord | null> {
  const signedOthers = slots.filter(s => s.status === 'SIGNED' && s.role !== 'PROFESSIONAL');
  for (const h of handoffs) {
    if (!signedOthers.some(s => s.role === h.role)) {
      throw handoffError(`Se informó del traspaso a ${SIGNER_ROLE_LABEL[h.role]}, que no ha firmado este documento.`);
    }
  }
  const result = new Map<DocSignerRole, HandoffRecord | null>();
  for (const slot of signedOthers) {
    const h = handoffs.find(x => x.role === slot.role) ?? null;
    if (requireFullRead && !h?.readAllPages) {
      throw new AppError(
        `La plantilla exige que ${SIGNER_ROLE_LABEL[slot.role].toLowerCase()} lea el documento completo antes de firmar. Entréguele la tablet de nuevo para que recorra todas las páginas.`,
        422,
        'FULL_READ_REQUIRED'
      );
    }
    result.set(slot.role, h);
  }
  return result;
}

/** Texto breve para la auditoría (sin datos personales). */
export function handoffAuditText(map: Map<DocSignerRole, HandoffRecord | null>): string {
  if (map.size === 0) return '';
  const parts = [...map.entries()].map(([role, h]) => h
    ? `${SIGNER_ROLE_LABEL[role]} (tablet entregada; ${h.pagesRead}/${h.totalPages} páginas${h.readAloud ? '; lectura en voz alta' : ''})`
    : `${SIGNER_ROLE_LABEL[role]} (sin traspaso registrado)`);
  return `Traspaso de la tablet: ${parts.join('; ')}.`;
}
