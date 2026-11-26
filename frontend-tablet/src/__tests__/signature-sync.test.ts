import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
vi.mock('../lib/api', () => ({ default: { post: (...args: unknown[]) => post(...args) }, API_BASE: '' }));
vi.mock('../lib/db', () => ({ db: { pendingMutations: { add: vi.fn() } } }));

import { SignatureSyncService } from '../features/signatures/services/SignatureSyncService';

/** El envío reenvía al servidor TODOS los campos de la firma (B3: handoff, B4: consentDecision). */
describe('SignatureSyncService', () => {
  beforeEach(() => post.mockReset().mockResolvedValue({ data: {} }));

  it('incluye el traspaso y la negativa en el cuerpo', async () => {
    const handoff = [{ role: 'PATIENT' as const, pagesRead: 2, totalPages: 2, readAloud: false, magnified: false, startedAt: 'a', endedAt: 'b' }];
    const consentDecision = { decision: 'REJECTED' as const, role: 'PATIENT' as const, reason: 'prefiere esperar' };
    await SignatureSyncService.submitSignature('doc-1', {
      elements: [], version: 3, biometric: null, bindingContext: null,
      privacyNoticeSha256: 'f'.repeat(64), signers: [], handoff, consentDecision,
    });
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe('/api/documents/doc-1/sign');
    expect(body).toMatchObject({ version: 3, handoff, consentDecision, privacyNoticeSha256: 'f'.repeat(64) });
  });
});
