import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../lib/redis';
import { sendError } from '../errors';
import { logger } from '../lib/logger';
import { findPublicVerification, normalizeVerificationCode } from '../services/verification.service';
import { config } from '../config-schema';

/**
 * Verificación pública de documentos firmados por su CSV (funcionalidad A6).
 *
 * Sin sesión ni departamento: la usa la página /verificar, que puede publicarse sola por el proxy
 * (ver nginx-verify-public.conf.example). Devuelve solo datos no personales; el PDF nunca se envía:
 * el navegador calcula su SHA-256 y lo compara con `signedPdfSha256`.
 *
 * El CSV tiene 80 bits aleatorios, así que no se puede adivinar; aun así se limita el ritmo por IP y la
 * respuesta para un código inexistente es la misma que para uno no firmado.
 */
const router = Router();

const verifyLimiter = rateLimit({
  store: sharedRateLimitStore('verify'), passOnStoreError: true,
  windowMs: 60 * 1000,
  max: config.verifyRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas consultas de verificación desde esta dirección. Espere un minuto.' },
});

export const NOT_FOUND_MESSAGE = 'No hay ningún documento firmado con ese código. Revise que lo ha escrito igual que en el pie del documento.';

router.get('/:code', verifyLimiter, async (req: Request, res: Response) => {
  const code = normalizeVerificationCode(req.params.code);
  if (!code) {
    return res.status(400).json({ error: 'El código seguro de verificación tiene 16 caracteres (XXXX-XXXX-XXXX-XXXX).', code: 'INVALID_CSV' });
  }
  try {
    const result = await findPublicVerification(code);
    // Sin el código completo en el log: con él se podría consultar el documento
    logger.info({ csv: `${code.slice(0, 4)}-…`, found: !!result }, '[Verificación] Consulta de CSV');
    res.setHeader('Cache-Control', 'no-store');
    if (!result) return res.status(404).json({ error: NOT_FOUND_MESSAGE, code: 'CSV_NOT_FOUND' });
    return res.json(result);
  } catch (error) {
    return sendError(res, error, 'No se pudo verificar el documento. Inténtelo de nuevo.');
  }
});

export default router;
