import { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors';
import { auditGlobal } from '../services/audit.service';
import {
  addTrustRoot, getTsaConfigView, parseTsaConfigInput, parseTsaInput, removeTrustRoot, saveTsaList, testTsa,
} from '../services/installation-tsa.service';
import { scheduleLateTimestamps } from '../services/archive-renewal.service';

/**
 * T-03.7b/c (ADR-0017): pantalla «Sello de tiempo» de SuperAdmin. Cada cambio queda en la auditoría global
 * (TSA_CONFIG_CHANGED, sin ningún secreto) y cada prueba también (TSA_CONNECTION_TESTED).
 */

const operator = (req: Request) => `SUPERADMIN:${req.currentUser?.name ?? req.currentUser?.id ?? ''}`;

function versionFrom(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new AppError('Falta la versión de la configuración.', 400, 'VALIDATION_ERROR');
  return n;
}

export async function getTsaConfig(_req: Request, res: Response, next: NextFunction) {
  try {
    res.json(await getTsaConfigView());
  } catch (e) { next(e); }
}

export async function putTsaConfig(req: Request, res: Response, next: NextFunction) {
  try {
    const input = parseTsaConfigInput(req.body);
    const { view, change } = await saveTsaList(input.tsas, input.version);
    await auditGlobal({
      eventType: 'TSA_CONFIG_CHANGED', operatorId: operator(req),
      // Sin URL ni credenciales: la descripción no lleva valores de ajustes (docs/contracts/audit-event.schema.json)
      description: change.tsasAfter
        ? `TSA de la instalación actualizadas (${change.tsasBefore} → ${change.tsasAfter}); autenticación, en orden: ${change.auths.join(', ')}.`
        : `TSA de la instalación eliminadas de la pantalla (${change.tsasBefore} → 0): se usa la configuración del motor (ENABLE_TSA/TSA_URLS), si la hay.`,
    });
    // ADR-0017: con TSA configurada, los documentos sellados sin sello de tiempo reciben el suyo cuanto antes
    if (change.tsasAfter > 0) scheduleLateTimestamps();
    res.json(view);
  } catch (e) { next(e); }
}

export async function postTsaTest(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await testTsa(parseTsaInput(req.body));
    await auditGlobal({
      eventType: 'TSA_CONNECTION_TESTED', operatorId: operator(req),
      description: result.ok
        ? `Prueba de una TSA: sello recibido; cadena ${result.trusted ? `de confianza (raíz ${String(result.root?.sha256 ?? '').slice(0, 16)}…)` : 'sin raíz de confianza'}.`
        : `Prueba de una TSA fallida: ${result.error ?? 'sin detalle'}`,
    });
    res.json(result);
  } catch (e) { next(e); }
}

export async function postTrustRoot(req: Request, res: Response, next: NextFunction) {
  try {
    const { view, root } = await addTrustRoot(req.body?.pem, versionFrom(req.body?.version));
    await auditGlobal({
      eventType: 'TSA_CONFIG_CHANGED', operatorId: operator(req),
      description: `Raíz de confianza de la TSA confirmada: ${root.subject} (SHA-256 ${root.sha256}, caduca ${root.notAfter.slice(0, 10)}).`,
    });
    res.json(view);
  } catch (e) { next(e); }
}

export async function deleteTrustRoot(req: Request, res: Response, next: NextFunction) {
  try {
    const sha256 = String(req.params.sha256 ?? '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new AppError('Huella SHA-256 no válida.', 400, 'VALIDATION_ERROR');
    const { view, removed } = await removeTrustRoot(sha256, versionFrom(req.query.version));
    if (removed) {
      await auditGlobal({
        eventType: 'TSA_CONFIG_CHANGED', operatorId: operator(req),
        description: `Raíz de confianza de la TSA retirada: ${removed.subject} (SHA-256 ${removed.sha256}).`,
      });
    }
    res.json(view);
  } catch (e) { next(e); }
}
