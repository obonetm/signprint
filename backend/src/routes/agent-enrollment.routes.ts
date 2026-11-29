import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { documentPdfUpload } from '../lib/uploads';
import { uploadDocument } from '../modules/documents/document.controller';
import { readSignedManifest } from '../services/agent-manifest.service';
import { requireAgentCertificate } from '../middlewares/agent-cert-auth';
import { checkRole } from '../middlewares/check-role';
import { resolveTenant } from '../middlewares/resolve-tenant';
import { ROLES } from '../constants';
import { createEnrollmentCode, enrollAgent } from '../services/agent.service';
import { sendError } from '../errors';

/**
 * Agentes Windows (PD-05, T-05.1), montado en /api/v1/agents ANTES de la API v1 (que exige clave de API):
 *  - POST /enroll: sin sesión; lo autoriza el código de un solo uso (el departamento sale del código);
 *  - GET /manifest: igual que /upload (certificado de agente); sirve el manifiesto de actualización firmado;
 *  - POST /upload: certificado de cliente del agente (mTLS), sin X-Tenant-Id;
 *  - POST /enrollment-codes: IT del departamento (X-Tenant-Id + JWT). La lista y la revocación (API interna del panel,
 *    fuera del contrato público) están en /api/settings/agents.
 */
const router = Router();

// Fuerza bruta sobre el código: 20 intentos por IP y 15 min (el código tiene 80 bits y dura 15 min)
const enrollLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Demasiados intentos de registro desde esta IP, inténtelo más tarde.' },
});

router.post('/enroll', enrollLimiter, async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await enrollAgent({ code: body.code, csr: body.csr, hostname: body.hostname, agentVersion: body.agentVersion });
    res.status(201).json(result);
  } catch (error) {
    sendError(res, error, 'No se pudo registrar el agente.');
  }
});

// T-05.2b: subida del agente con su certificado de cliente (mTLS). Departamento y agente salen del certificado;
// nginx solo pasa el certificado en esta ruta. Límite por agente (no por IP: muchos PC comparten NAT).
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  keyGenerator: req => req.agentId ?? 'sin-agente',
  message: { error: 'Demasiadas peticiones de este agente, intente de nuevo en 15 minutos.' },
});
router.post('/upload', requireAgentCertificate, uploadLimiter, documentPdfUpload.single('pdf'), uploadDocument);

// T-05.5a: manifiesto de actualización firmado (Ed25519, firmado en la publicación). Solo con certificado de agente.
router.get('/manifest', requireAgentCertificate, async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await readSignedManifest());
  } catch (error) {
    sendError(res, error, 'No se pudo obtener el manifiesto.');
  }
});

router.use(resolveTenant());
const it = checkRole([ROLES.IT]);

router.post('/enrollment-codes', it, async (req, res) => {
  try {
    const { code, expiresAt } = await createEnrollmentCode(req.tenantId!, req.operatorId!);
    res.status(201).json({ code, expiresAt });
  } catch (error) {
    sendError(res, error, 'No se pudo generar el código de registro.');
  }
});

export default router;
