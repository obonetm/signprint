import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.fn();
const add = vi.fn();
vi.mock('../lib/api', () => ({ default: { post: (...args: unknown[]) => post(...args) }, API_BASE: '' }));
const count = vi.fn();
vi.mock('../lib/db', () => ({ db: { pendingMutations: { add: (...args: unknown[]) => add(...args), count: () => count() } } }));
// ADR-0016: el sellado real se prueba en offline-queue.test.ts; aquí se comprueba que la cola solo recibe el sobre
const seal = vi.fn();
const blockReason = vi.fn();
vi.mock('../lib/offline-queue', () => ({
  sealForServer: (...args: unknown[]) => seal(...args),
  offlineSignBlockReason: (...args: unknown[]) => blockReason(...args),
  offlineQueueLimits: () => ({ maxSignatures: 20, maxHours: 12, maxClockSkewMs: 300_000 }),
}));

import { isRetryableSubmitError, SignatureSyncService } from '../features/signatures/services/SignatureSyncService';

const PAYLOAD = { elements: [], version: 3, biometric: null, bindingContext: null };
const httpError = (status?: number) => {
  const config = { headers: {} } as InternalAxiosRequestConfig;
  const response = status === undefined ? undefined : ({ status, data: {}, statusText: '', headers: {}, config } as AxiosResponse);
  return new AxiosError(status === undefined ? 'Network Error' : `HTTP ${status}`, status === undefined ? 'ERR_NETWORK' : 'ERR_BAD_RESPONSE', config, null, response);
};

/** El envío reenvía al servidor TODOS los campos de la firma (B3: handoff, B4: consentDecision). */
describe('SignatureSyncService', () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: {} });
    add.mockReset().mockResolvedValue(1);
    seal.mockReset().mockResolvedValue({ v: 1, signatureId: 'sid', ciphertext: 'CIFRADO' });
    count.mockReset().mockResolvedValue(0);
    blockReason.mockReset().mockReturnValue(null);
    localStorage.setItem('server_clock', JSON.stringify({ skewMs: -1500, lastContactAt: Date.now() }));
    localStorage.setItem('current_tenant_id', 'tenant-1');
    localStorage.setItem('auth_token', 'jwt-del-profesional');
    localStorage.setItem('device_token', 'token-tablet');
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  it('incluye el traspaso y la negativa en el cuerpo', async () => {
    const handoff = [{ role: 'PATIENT' as const, pagesRead: 2, totalPages: 2, readAloud: false, magnified: false, startedAt: 'a', endedAt: 'b' }];
    const consentDecision = { decision: 'REJECTED' as const, role: 'PATIENT' as const, reason: 'prefiere esperar' };
    const outcome = await SignatureSyncService.submitSignature('doc-1', {
      ...PAYLOAD, privacyNoticeSha256: 'f'.repeat(64), signers: [], handoff, consentDecision,
    });
    expect(outcome).toBe('sent');
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe('/api/documents/doc-1/sign');
    expect(body).toMatchObject({ version: 3, handoff, consentDecision, privacyNoticeSha256: 'f'.repeat(64) });
    expect(add).not.toHaveBeenCalled();
  });

  it('T-03.2c: si el servidor recibe la firma pero el sello queda pendiente (202), no se guarda en la tablet', async () => {
    post.mockResolvedValue({ status: 202, data: { pending: true } });
    expect(await SignatureSyncService.submitSignature('doc-p', PAYLOAD)).toBe('sealPending');
    expect(add).not.toHaveBeenCalled();
  });

  // ── AUDITORIA ROB-7 ──
  it('con wifi pero sin servidor (sin respuesta) la firma se guarda en la tablet en vez de perderse', async () => {
    post.mockRejectedValue(httpError());
    expect(await SignatureSyncService.submitSignature('doc-2', PAYLOAD)).toBe('queued');
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ documentId: 'doc-2', type: 'SIGN', tenantId: 'tenant-1', deviceToken: 'token-tablet' }));
    // ADR-0016: se sella con la sesión del profesional y en la cola no queda nada en claro
    expect(seal).toHaveBeenCalledWith('tenant-1', 'doc-2', 'jwt-del-profesional', expect.objectContaining({ version: 3 }));
    const stored = add.mock.calls[0][0];
    expect(stored.payload).toBe('');
    expect(JSON.parse(stored.sealed)).toMatchObject({ signatureId: 'sid' });
    expect(stored.authToken).toBeUndefined();
    expect(stored.operatorId).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('jwt-del-profesional');
  });

  it('un 503 (motor o TSA no disponibles) también se guarda para reenviarla', async () => {
    post.mockRejectedValue(httpError(503));
    expect(await SignatureSyncService.submitSignature('doc-3', PAYLOAD)).toBe('queued');
  });

  it('un rechazo del servidor (4xx) no se guarda: el profesional debe verlo ahora', async () => {
    post.mockRejectedValue(httpError(409));
    await expect(SignatureSyncService.submitSignature('doc-4', PAYLOAD)).rejects.toBeInstanceOf(AxiosError);
    expect(add).not.toHaveBeenCalled();
  });

  it('sin red según el navegador, se guarda sin intentar el envío', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    expect(await SignatureSyncService.submitSignature('doc-5', PAYLOAD)).toBe('queued');
    expect(post).not.toHaveBeenCalled();
  });

  it('ADR-0016: si la tablet no tiene la clave de la cola, la firma no se guarda en claro: se avisa', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    seal.mockRejectedValue(new Error('La firma sin conexión no está preparada'));
    await expect(SignatureSyncService.submitSignature('doc-6', PAYLOAD)).rejects.toThrow(/no está preparada/);
    expect(add).not.toHaveBeenCalled();
  });

it('T-07.3: el cuerpo lleva el hash del PDF mostrado, la hora declarada y el desfase medido', async () => {
    await SignatureSyncService.submitSignature('doc-7', { ...PAYLOAD, bindingContext: { nonce: 'n', documentSha256: 'a'.repeat(64) } });
    const body = post.mock.calls[0][1];
    expect(body).toMatchObject({ documentSha256: 'a'.repeat(64), clockSkewMs: -1500 });
    expect(Number.isFinite(Date.parse(body.deviceTime))).toBe(true);
  });

  it('T-07.2/T-07.4: con la cola llena, el reloj desajustado o sin contacto reciente, la firma no se guarda: se avisa', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    count.mockResolvedValue(20);
    blockReason.mockReturnValue('Ya hay 20 firmas guardadas sin conexión');
    await expect(SignatureSyncService.submitSignature('doc-8', PAYLOAD)).rejects.toThrow(/20 firmas/);
    expect(blockReason).toHaveBeenCalledWith(20, { skewMs: -1500, lastContactAt: expect.any(Number) });
    expect(seal).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it('isRetryableSubmitError: solo sin respuesta o 502/503/504', () => {
    expect(isRetryableSubmitError(httpError())).toBe(true);
    for (const s of [502, 503, 504]) expect(isRetryableSubmitError(httpError(s))).toBe(true);
    for (const s of [400, 401, 403, 409, 422, 500]) expect(isRetryableSubmitError(httpError(s))).toBe(false);
    expect(isRetryableSubmitError(new Error('cifrado'))).toBe(false);
  });
});
