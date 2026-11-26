import { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { encryptString } from '../utils/crypto';
import { settingContext } from '../services/settings-security';
import { TsaService } from '../services/tsa.service';
import { sendError } from '../errors';
import { audit } from '../services/audit.service';
import { getCertificateStatus, recordCertificateExpiry } from '../services/certificate-expiry.service';

const MAX_PASSWORD_LENGTH = 256;

/**
 * POST /api/certificate — el departamento configura su certificado de sellado (.p12/.pfx).
 *
 * Nada se guarda hasta que el motor confirma que el certificado sirve: contraseña correcta, clave privada,
 * vigencia, uso de clave y que puede firmar. El archivo llega en memoria (sin temporales en disco), se
 * escribe de forma atómica con permisos 0600 y la contraseña se guarda cifrada (AES-GCM) ligada al departamento.
 */
export const uploadCertificate = async (req: Request, res: Response) => {
  const tenantId = req.tenantId!;
  const file = req.file;
  const password = req.body?.password;

  if (!file) {
    return res.status(400).json({ error: 'No se subió ningún archivo' });
  }
  if (typeof password !== 'string' || password.length === 0) {
    return res.status(400).json({ error: 'La contraseña es obligatoria' });
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: 'La contraseña es demasiado larga' });
  }
  // PKCS#12 es DER: siempre empieza por una SEQUENCE (0x30). Descarta archivos que no lo son sin molestar al motor.
  if (file.buffer.length === 0 || file.buffer[0] !== 0x30) {
    return res.status(400).json({ error: 'El archivo no es un certificado PKCS#12 (.p12/.pfx) válido' });
  }

  let info;
  try {
    info = await TsaService.validateCertificate(file.buffer, password);
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo validar el certificado');
  }

  const certsDir = path.join(process.cwd(), 'uploads', 'certs');
  const finalPath = path.join(certsDir, `${tenantId}.p12`);
  const tempPath = `${finalPath}.${randomUUID()}.tmp`;
  const settingKey = { tenantId_key: { tenantId, key: 'p12_password' } };

  try {
    await fs.promises.mkdir(certsDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(tempPath, file.buffer, { mode: 0o600 });

    // Contraseña y archivo se cambian juntos: si algo falla se restaura la contraseña anterior
    const previous = await prisma.setting.findUnique({ where: settingKey });
    const encrypted = encryptString(password, settingContext('p12_password', tenantId));
    await prisma.setting.upsert({
      where: settingKey,
      update: { value: encrypted, version: { increment: 1 } },
      create: { tenantId, key: 'p12_password', value: encrypted },
    });
    try {
      await fs.promises.rename(tempPath, finalPath);
    } catch (renameError) {
      if (previous) await prisma.setting.update({ where: settingKey, data: { value: previous.value } });
      else await prisma.setting.delete({ where: settingKey });
      throw renameError;
    }

    // Caducidad para el panel IT y el aviso del cron (ajuste interno, no escribible por la API de ajustes)
    await recordCertificateExpiry(tenantId, info.not_after);

    await audit({
      tenantId,
      eventType: 'CERTIFICATE_UPLOADED',
      operatorId: req.operatorId!,
      description: `Certificado de sellado configurado (sujeto: ${info.subject}; caduca: ${info.not_after}).`,
    });

    return res.json({
      message: 'Certificado configurado exitosamente',
      certificate: {
        subject: info.subject,
        issuer: info.issuer,
        notAfter: info.not_after,
        daysRemaining: info.days_remaining,
        selfSigned: info.self_signed,
      },
    });
  } catch (error: unknown) {
    await fs.promises.unlink(tempPath).catch(() => {});
    return sendError(res, error, 'Error interno del servidor al configurar el certificado');
  }
};

/** GET /api/certificate — estado del certificado del departamento (sin datos secretos): caducidad y aviso. */
export const getCertificate = async (req: Request, res: Response) => {
  try {
    return res.json(await getCertificateStatus(req.tenantId!));
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo consultar el certificado');
  }
};
