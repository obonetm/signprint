// ============================================================================
// Traspaso de la tablet a cada firmante (plan de evolución, B3)
// ============================================================================
// El profesional prepara el documento y entrega la tablet a cada firmante distinto de él
// (paciente, representante, testigo, intérprete). Ese firmante trabaja en un modo bloqueado
// (sin bandeja, sin cerrar el documento, solo sus campos) y la devuelve; el profesional la
// recupera con su PIN. Espejo del informe que valida backend/src/services/handoff.ts.
// ============================================================================

import { isSignatureType } from './fields';
import type { DocSignerRole, SlotDef } from './signers';

/** Campo de la plantilla en lo que importa al traspaso. */
export interface OwnedField {
  id: string;
  type: string;
  signerRole?: DocSignerRole;
  filledBy?: DocSignerRole;
}

/** Campos que rellena una persona (admiten `filledBy`). */
export const VALUE_FIELD_TYPES = ['texto', 'numero', 'checkbox', 'radio', 'desplegable'] as const;
export const isValueFieldType = (t: string): boolean => (VALUE_FIELD_TYPES as readonly string[]).includes(t);

export type EditorMode =
  | { kind: 'professional' }
  /** El profesional identifica a quien va a recibir la tablet. */
  | { kind: 'prepare'; role: DocSignerRole }
  /** «Entregue la tablet a…»: el profesional confirma que la persona y el documento coinciden. */
  | { kind: 'handover'; role: DocSignerRole }
  /** Tablet en manos del firmante: modo bloqueado. */
  | { kind: 'signer'; role: DocSignerRole }
  /** El firmante ha terminado: «Devuelva la tablet al profesional». */
  | { kind: 'return'; role: DocSignerRole }
  /** El profesional introduce su PIN para recuperar la tablet. */
  | { kind: 'unlock'; role: DocSignerRole };

/** Pantallas en las que la tablet no está en manos del profesional (no se puede salir del documento). */
export const isLockedMode = (mode: EditorMode): boolean => mode.kind === 'signer' || mode.kind === 'return' || mode.kind === 'unlock';

export interface Turn {
  role: DocSignerRole;
  /** Páginas que ha tenido en pantalla en sus turnos. */
  pagesSeen: number[];
  readAloud: boolean;
  magnified: boolean;
  startedAt: string;
  endedAt: string | null;
}

/** De quién es un campo: las firmas, de su firmante (paciente por defecto); los valores, de quien los rellena (profesional por defecto). */
export function fieldOwner(field: OwnedField): DocSignerRole | null {
  if (isSignatureType(field.type)) return field.signerRole ?? 'PATIENT';
  if (isValueFieldType(field.type)) return field.filledBy ?? 'PROFESSIONAL';
  return null; // fecha y nombre los pone el servidor
}

/** Firmantes a los que hay que entregar la tablet, en el orden de la plantilla. */
export const handoffSlots = (slots: SlotDef[]): SlotDef[] => slots.filter(s => s.role !== 'PROFESSIONAL');

/** ¿Ha recorrido todas las páginas en sus turnos? */
export const hasReadAll = (turn: Turn | undefined, numPages: number): boolean =>
  !!turn && numPages > 0 && new Set(turn.pagesSeen).size >= numPages;

/**
 * ¿Se puede tocar este campo ahora? Profesional: sus campos. Firmante: los suyos y, si la plantilla
 * exige lectura completa, solo después de haber visto todas las páginas. En el resto de pantallas, nada.
 */
export function canEditField(field: OwnedField, mode: EditorMode, readingDone: boolean): boolean {
  const owner = fieldOwner(field);
  if (!owner) return false;
  if (mode.kind === 'professional') return owner === 'PROFESSIONAL';
  if (mode.kind === 'signer') return owner === mode.role && readingDone;
  return false;
}

/** Abre (o reanuda) el turno de un firmante. */
export function startTurn(turns: Turn[], role: DocSignerRole, now: Date, currentPage: number): Turn[] {
  const existing = turns.find(t => t.role === role);
  if (existing) {
    return turns.map(t => (t.role === role ? { ...t, endedAt: null, pagesSeen: [...new Set([...t.pagesSeen, currentPage])] } : t));
  }
  return [...turns, { role, pagesSeen: [currentPage], readAloud: false, magnified: false, startedAt: now.toISOString(), endedAt: null }];
}

export function markPageSeen(turns: Turn[], role: DocSignerRole, page: number): Turn[] {
  return turns.map(t => (t.role === role && !t.pagesSeen.includes(page) ? { ...t, pagesSeen: [...t.pagesSeen, page] } : t));
}

export function markTurn(turns: Turn[], role: DocSignerRole, patch: Partial<Pick<Turn, 'readAloud' | 'magnified' | 'endedAt'>>): Turn[] {
  return turns.map(t => (t.role === role ? { ...t, ...patch, readAloud: t.readAloud || !!patch.readAloud, magnified: t.magnified || !!patch.magnified } : t));
}

/** Informe para el servidor (`handoff`): solo de quien ha firmado. */
export function toHandoffPayload(turns: Turn[], signedRoles: DocSignerRole[], numPages: number, now: Date = new Date()) {
  return turns
    .filter(t => signedRoles.includes(t.role) && t.role !== 'PROFESSIONAL')
    .map(t => ({
      role: t.role,
      pagesRead: Math.min(new Set(t.pagesSeen).size, numPages),
      totalPages: Math.max(numPages, 1),
      readAloud: t.readAloud,
      magnified: t.magnified,
      startedAt: t.startedAt,
      endedAt: t.endedAt ?? now.toISOString(),
    }));
}
