import { Request, Response } from 'express';
import { TsaService } from '../services/tsa.service';
import { sendError } from '../errors';
import { auditGlobal } from '../services/audit.service';
import { getCertificateStatus } from '../services/certificate-expiry.service';
import { saveSealCertificate } from '../services/seal-certificate.service';

const MAX_PASSWORD_LENGTH = 256;

/**
 * POST /api/superadmin/seal-certificate — SuperAdmin configura el certificado de sello ÚNICO del hospital (.p12/.pfx,
 * ADR-0018).
 *
 * Nada se guarda hasta que el motor confirma que el certificado sirve: contraseña correcta, clave privada, vigencia, uso
 * de clave y que puede firmar. El archivo llega en memoria (sin temporales en disco) y se guarda cifrado, con su
 * contraseña, en la base de datos.
 */
export const uploadSealCertificate = async (req: Request, res: Response) => {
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

  try {
    await saveSealCertificate(file.buffer, password, {
      subject: info.subject, issuer: info.issuer, notAfter: info.not_after, selfSigned: info.self_signed,
    });

    await auditGlobal({
      eventType: 'CERTIFICATE_UPLOADED',
      operatorId: `SUPERADMIN:${req.currentUser?.name ?? req.currentUser?.id ?? ''}`,
      description: `Certificado de sello del hospital configurado (sujeto: ${info.subject}; caduca: ${info.not_after}).`,
    });

    return res.json({
      message: 'Certificado configurado exitosamente',
      certificate: await getCertificateStatus(),
    });
  } catch (error: unknown) {
    return sendError(res, error, 'Error interno del servidor al configurar el certificado');
  }
};

/**
 * Estado del certificado de sello del hospital (sin datos secretos): sujeto, emisor y caducidad. Lo ven IT
 * (`GET /api/certificate`, solo lectura) y SuperAdmin (`GET /api/superadmin/seal-certificate`).
 */
export const getCertificate = async (_req: Request, res: Response) => {
  try {
    return res.json(await getCertificateStatus());
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo consultar el certificado');
  }
};
