import { describe, expect, it, vi } from 'vitest';
import type { ConflictMutation, PendingMutation } from '../lib/db';

/** T-07.2: las firmas guardadas hace más de la ventana sin conexión pasan a conflictos sin enviarse. */

const pending: PendingMutation[] = [];
const conflicts: ConflictMutation[] = [];
vi.mock('../lib/db', () => ({
  db: {
    transaction: (_mode: string, _a: unknown, _b: unknown, fn: () => Promise<unknown>) => fn(),
    pendingMutations: {
      filter: (pred: (m: PendingMutation) => boolean) => ({ toArray: async () => pending.filter(pred) }),
      delete: async (localId: number) => { pending.splice(pending.findIndex(m => m.localId === localId), 1); },
    },
    conflictMutations: { add: async (c: ConflictMutation) => { conflicts.push(c); } },
  },
}));
vi.mock('../lib/api', () => ({ default: {}, API_BASE: '' }));
vi.mock('../lib/offline-queue', () => ({
  sealForServer: vi.fn(),
  offlineSignBlockReason: vi.fn(),
  offlineQueueLimits: () => ({ maxSignatures: 20, maxHours: 12, maxClockSkewMs: 300_000 }),
}));

import { expireStaleQueue } from '../features/signatures/services/SignatureSyncService';

describe('T-07.2 · caducidad de la cola', () => {
  it('aparta a conflictos las de más de 12 h (sin el sobre) y conserva las recientes', async () => {
    const now = Date.parse('2026-11-30T20:00:00Z');
    pending.push(
      { localId: 1, documentId: 'viejo', type: 'SIGN', payload: '', sealed: '{"ciphertext":"X"}', createdAt: '2026-11-30T07:00:00Z', retries: 3, tenantId: 't' },
      { localId: 2, documentId: 'reciente', type: 'SIGN', payload: '', sealed: '{"ciphertext":"Y"}', createdAt: '2026-11-30T10:00:00Z', retries: 0, tenantId: 't' },
    );

    expect(await expireStaleQueue(now)).toBe(1);
    expect(pending.map(m => m.documentId)).toEqual(['reciente']);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ documentId: 'viejo', payload: '', tenantId: 't' });
    expect(conflicts[0].sealed).toBeUndefined();
    expect(conflicts[0].error).toMatch(/más de 12 h/);
  });
});
