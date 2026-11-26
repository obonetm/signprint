import { describe, expect, it } from 'vitest';
import {
  canEditField, fieldOwner, handoffSlots, hasReadAll, isLockedMode, markPageSeen, markTurn, startTurn, toHandoffPayload,
  type EditorMode, type Turn,
} from '../features/signatures/handoff';
import { speechChunks } from '../lib/speech';

/** B3: traspaso de la tablet a cada firmante. */
const patientSig = { id: 'f1', type: 'firma', signerRole: 'PATIENT' as const };
const proSig = { id: 'f2', type: 'firma', signerRole: 'PROFESSIONAL' as const };
const proCheck = { id: 'c1', type: 'checkbox' };
const patientCheck = { id: 'c2', type: 'checkbox', filledBy: 'PATIENT' as const };
const date = { id: 'd1', type: 'fecha' };

describe('de quién es cada campo', () => {
  it('firmas: de su firmante (paciente por defecto); valores: de quien los rellena (profesional por defecto)', () => {
    expect(fieldOwner({ id: 'x', type: 'firma' })).toBe('PATIENT');
    expect(fieldOwner(proSig)).toBe('PROFESSIONAL');
    expect(fieldOwner(proCheck)).toBe('PROFESSIONAL');
    expect(fieldOwner(patientCheck)).toBe('PATIENT');
    expect(fieldOwner(date)).toBeNull();
  });
});

describe('qué se puede tocar según quién tiene la tablet', () => {
  const professional: EditorMode = { kind: 'professional' };
  const patient: EditorMode = { kind: 'signer', role: 'PATIENT' };

  it('el profesional no puede firmar por el paciente', () => {
    expect(canEditField(proSig, professional, true)).toBe(true);
    expect(canEditField(proCheck, professional, true)).toBe(true);
    expect(canEditField(patientSig, professional, true)).toBe(false);
    expect(canEditField(patientCheck, professional, true)).toBe(false);
  });

  it('el paciente solo toca lo suyo, y no antes de leer todo si la plantilla lo exige', () => {
    expect(canEditField(patientSig, patient, true)).toBe(true);
    expect(canEditField(patientCheck, patient, true)).toBe(true);
    expect(canEditField(proSig, patient, true)).toBe(false);
    expect(canEditField(proCheck, patient, true)).toBe(false);
    expect(canEditField(patientSig, patient, false)).toBe(false);
  });

  it('en las pantallas de entrega y devolución no se toca nada; fecha y nombre nunca', () => {
    for (const mode of [{ kind: 'handover', role: 'PATIENT' }, { kind: 'return', role: 'PATIENT' }, { kind: 'unlock', role: 'PATIENT' }] as EditorMode[]) {
      expect(canEditField(patientSig, mode, true)).toBe(false);
    }
    expect(canEditField(date, professional, true)).toBe(false);
  });

  it('bloqueadas: firmante, devolución y PIN (no se puede salir del documento)', () => {
    expect(isLockedMode(patient)).toBe(true);
    expect(isLockedMode({ kind: 'return', role: 'PATIENT' })).toBe(true);
    expect(isLockedMode({ kind: 'unlock', role: 'PATIENT' })).toBe(true);
    expect(isLockedMode(professional)).toBe(false);
    expect(isLockedMode({ kind: 'handover', role: 'PATIENT' })).toBe(false);
  });
});

describe('turnos', () => {
  const now = new Date('2026-11-27T09:00:00.000Z');

  it('cuenta las páginas vistas y si las ha visto todas', () => {
    let turns: Turn[] = startTurn([], 'PATIENT', now, 1);
    expect(hasReadAll(turns[0], 3)).toBe(false);
    turns = markPageSeen(turns, 'PATIENT', 2);
    turns = markPageSeen(turns, 'PATIENT', 2);
    turns = markPageSeen(turns, 'PATIENT', 3);
    expect(turns[0].pagesSeen).toEqual([1, 2, 3]);
    expect(hasReadAll(turns[0], 3)).toBe(true);
    expect(hasReadAll(undefined, 3)).toBe(false);
  });

  it('reanudar un turno conserva lo leído y la hora de inicio', () => {
    let turns = startTurn([], 'PATIENT', now, 1);
    turns = markTurn(turns, 'PATIENT', { endedAt: '2026-11-27T09:02:00.000Z', readAloud: true });
    turns = startTurn(turns, 'PATIENT', new Date('2026-11-27T09:05:00.000Z'), 2);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ startedAt: now.toISOString(), endedAt: null, readAloud: true, pagesSeen: [1, 2] });
  });

  it('el informe solo incluye a quien firmó y nunca al profesional', () => {
    let turns = startTurn([], 'PATIENT', now, 1);
    turns = startTurn(turns, 'WITNESS', now, 1);
    turns = markTurn(turns, 'PATIENT', { endedAt: '2026-11-27T09:03:00.000Z', magnified: true });
    const payload = toHandoffPayload(turns, ['PATIENT', 'PROFESSIONAL'], 2);
    expect(payload).toEqual([{
      role: 'PATIENT', pagesRead: 1, totalPages: 2, readAloud: false, magnified: true,
      startedAt: now.toISOString(), endedAt: '2026-11-27T09:03:00.000Z',
    }]);
  });

  it('la tablet se entrega a todos menos al profesional', () => {
    const slots = [
      { order: 1, role: 'PATIENT' as const, fieldIds: ['f1'], required: true },
      { order: 2, role: 'PROFESSIONAL' as const, fieldIds: ['f2'], required: true },
    ];
    expect(handoffSlots(slots).map(s => s.role)).toEqual(['PATIENT']);
  });
});

describe('lectura en voz alta', () => {
  it('trocea el texto en frases sin pasar del máximo', () => {
    const text = 'Primera frase corta. ' + 'palabra '.repeat(80) + '. Última.';
    const chunks = speechChunks(text, 100);
    expect(chunks[0]).toBe('Primera frase corta.');
    expect(chunks.every(c => c.length <= 100)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, ' ')).toContain('Última.');
    expect(speechChunks('   ')).toEqual([]);
  });
});
