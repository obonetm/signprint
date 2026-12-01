import { auditGlobal } from '../services/audit.service';
import bcrypt from 'bcryptjs';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { checkSecondFactor, disableTwoFactor, enableTwoFactor, regenerateBackupCodes, setupTwoFactor, twoFactorStatus } from '../services/two-factor.service';
import type { Request } from 'express';
import { Router } from 'express';
import { createSuperAdmin, listSuperAdmins, updateSuperAdmin } from '../services/superadmin-accounts.service';
import { loginSuperAdmin, changeSuperAdminPassword, getTenants, createTenant, updateTenant, deleteTenant } from '../controllers/superadmin.controller';
import {
  createGlobalTemplate,
  getGlobalTemplate,
  getGlobalTemplatePdfPath,
  listGlobalTemplates,
  listTenantTemplates,
  publishTemplate,
  requireUuid,
  updateGlobalTemplate,
  withdrawGlobalTemplate,
} from '../services/global-template.service';
import { globalTemplatePdfUpload } from '../lib/uploads';
import { discardUpload } from '../services/template-payload';
import { requireSuperAdmin, requireSuperAdminAllowingPendingChange } from '../middlewares/require-superadmin';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { config } from '../config-schema';
import { deleteTrustRoot, getTsaConfig, postTrustRoot, postTsaTest, putTsaConfig } from '../controllers/tsa-config.controller';
import rateLimit from 'express-rate-limit';
import { getCertificate, uploadSealCertificate } from '../controllers/certificate.controller';
import { certificateLimiter, handleCertificateUpload } from './certificate.routes';
import { sharedRateLimitStore } from '../lib/redis';

const router = Router();

router.post('/login', createLoginLimiter({ max: config.superadminLoginRateLimitMax }), loginSuperAdmin);

// Cambio de contraseña: lo único que admite una cuenta con la contraseña inicial pendiente de cambio (H-1)
// E2: verificación en dos pasos de la propia cuenta de SuperAdmin (admitida también sin TOTP si es obligatoria)
const saLimiter = createLoginLimiter({ max: config.superadminLoginRateLimitMax });
router.get('/me/totp', requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try { res.json(await twoFactorStatus('superAdmin', req.currentUser!.id)); } catch (e) { next(e); }
});
router.post('/me/totp/setup', requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try { res.json(await setupTwoFactor('superAdmin', req.currentUser!.id, `superadmin:${req.currentUser!.name ?? req.currentUser!.id}`)); } catch (e) { next(e); }
});
router.post('/me/totp/enable', saLimiter, requireSuperAdminAllowingPendingChange, async (req, res, next) => {
  try {
    const result = await enableTwoFactor('superAdmin', req.currentUser!.id, req.body?.code);
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${req.currentUser!.name ?? ''}`, description: 'Verificación en dos pasos activada.' });
    res.json(result);
  } catch (e) { next(e); }
});
/** Baja de la 2FA y nuevos códigos de respaldo: se confirman con la contraseña y un código actual (TOTP o de respaldo). */
async function confirmPasswordAndCode(req: Request, { requireEnabled = false } = {}) {
  const admin = await prisma.superAdmin.findUnique({ where: { id: req.currentUser!.id } });
  if (!admin || !(await bcrypt.compare(String(req.body?.password ?? ''), admin.password))) throw new AppError('Contraseña incorrecta.', 400, 'INVALID_CURRENT_SECRET');
  const second = await checkSecondFactor('superAdmin', admin, req.body?.code);
  // Códigos de respaldo sin la verificación activada: no hay nada que regenerar (409, como el servicio)
  if (requireEnabled && second === 'not-enabled') throw new AppError('La verificación en dos pasos no está activada.', 409, 'TOTP_NOT_ENABLED');
  if (second !== 'ok' && second !== 'ok-backup') throw new AppError('El código de verificación no es correcto.', 400, 'TOTP_INVALID');
  return admin;
}
router.post('/me/totp/disable', saLimiter, requireSuperAdmin, async (req, res, next) => {
  try {
    const admin = await confirmPasswordAndCode(req);
    await disableTwoFactor('superAdmin', admin.id);
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${admin.username}`, description: 'Verificación en dos pasos desactivada.' });
    res.json(await twoFactorStatus('superAdmin', admin.id));
  } catch (e) { next(e); }
});
router.post('/me/totp/backup-codes', saLimiter, requireSuperAdmin, async (req, res, next) => {
  try {
    const admin = await confirmPasswordAndCode(req, { requireEnabled: true });
    const result = await regenerateBackupCodes('superAdmin', admin.id);
    // Los códigos solo van en la respuesta: nunca en la auditoría ni en el log
    await auditGlobal({ eventType: 'SECRET_CHANGED', operatorId: `SUPERADMIN:${admin.username}`, description: 'Códigos de respaldo de la verificación en dos pasos regenerados.' });
    res.json(result);
  } catch (e) { next(e); }
});
router.post('/change-password', createLoginLimiter({ max: config.superadminLoginRateLimitMax }), requireSuperAdminAllowingPendingChange, changeSuperAdminPassword);

// Rutas protegidas para SuperAdministrador
router.use(requireSuperAdmin);

// ADR-0018: cuentas SuperAdmin (una por técnico), todas iguales
const actorOf = (req: Request) => ({ id: req.currentUser!.id, operatorId: `SUPERADMIN:${req.currentUser!.name ?? req.currentUser!.id}` });
router.get('/admins', async (req, res, next) => { try { res.json(await listSuperAdmins(req.currentUser!.id)); } catch (e) { next(e); } });
router.post('/admins', async (req, res, next) => {
  try { res.status(201).json(await createSuperAdmin(req.body ?? {}, actorOf(req).operatorId)); } catch (e) { next(e); }
});
router.patch('/admins/:id', async (req, res, next) => {
  try { res.json(await updateSuperAdmin(req.params.id, req.body ?? {}, actorOf(req))); } catch (e) { next(e); }
});

router.get('/tenants', getTenants);
router.post('/tenants', createTenant);
router.put('/tenants/:id', updateTenant);
router.delete('/tenants/:id', deleteTenant);

// Plantillas globales: SuperAdmin puede crearlas/editarlas directamente o copiar la de un departamento; IT las importa
router.get('/templates', async (_req, res, next) => {
  try { res.json(await listGlobalTemplates()); } catch (e) { next(e); }
});
router.get('/templates/:id', async (req, res, next) => {
  try { res.json(await getGlobalTemplate(requireUuid(req.params.id, 'plantilla global'))); } catch (e) { next(e); }
});
router.get('/templates/:id/download', async (req, res, next) => {
  try {
    const filePath = await getGlobalTemplatePdfPath(requireUuid(req.params.id, 'plantilla global'));
    res.sendFile(filePath);
  } catch (e) { next(e); }
});
router.get('/tenants/:id/templates', async (req, res, next) => {
  try { res.json(await listTenantTemplates(requireUuid(req.params.id, 'departamento'))); } catch (e) { next(e); }
});
router.post('/templates', globalTemplatePdfUpload.single('pdf'), async (req, res, next) => {
  try {
    if (!req.file && (req.body?.tenantId !== undefined || req.body?.templateId !== undefined)) {
      const tenantId = requireUuid(req.body?.tenantId, 'departamento');
      const templateId = requireUuid(req.body?.templateId, 'plantilla');
      res.status(201).json(await publishTemplate(tenantId, templateId));
      return;
    }
    res.status(201).json(await createGlobalTemplate(req.body ?? {}, req.file));
  } catch (e) {
    await discardUpload(req);
    next(e);
  }
});
router.put('/templates/:id', globalTemplatePdfUpload.single('pdf'), async (req, res, next) => {
  try {
    const id = requireUuid(req.params.id, 'plantilla global');
    res.json(await updateGlobalTemplate(id, req.body ?? {}, req.file));
  } catch (e) {
    await discardUpload(req);
    next(e);
  }
});
router.delete('/templates/:id', async (req, res, next) => {
  try {
    await withdrawGlobalTemplate(requireUuid(req.params.id, 'plantilla global'));
    res.status(204).send();
  } catch (e) { next(e); }
});

// T-03.7 (ADR-0017): TSA de toda la instalación (pantalla «Sello de tiempo»)
router.get('/tsa', getTsaConfig);
router.put('/tsa', putTsaConfig);
// Cada prueba hace que el motor llame a la TSA: como mucho 10 por minuto
const tsaTestLimiter = rateLimit({
  store: sharedRateLimitStore('superadmin-tsa-test'), passOnStoreError: true, windowMs: 60_000, max: 10,
  standardHeaders: true, legacyHeaders: false, message: { error: 'Demasiadas pruebas de TSA seguidas. Espere un minuto.' },
});
router.post('/tsa/test', tsaTestLimiter, postTsaTest);
router.post('/tsa/roots', postTrustRoot);
router.delete('/tsa/roots/:sha256', deleteTrustRoot);

// ADR-0019: certificado de sello único del hospital
router.get('/seal-certificate', getCertificate);
router.post('/seal-certificate', certificateLimiter, handleCertificateUpload, uploadSealCertificate);

export default router;
