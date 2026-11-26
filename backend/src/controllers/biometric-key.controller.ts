import { Request, Response } from 'express';
import { BiometricKeyService } from '../services/biometric-key.service';
import { sendError } from '../errors';

/** GET /api/settings/biometric-key (IT): clave de custodia vigente, historial y estado de la clave del servidor. */
export const getBiometricKeyStatus = async (req: Request, res: Response) => {
  try {
    if (!req.tenantId) return res.status(400).json({ error: 'Departamento no especificado.' });
    return res.json(await BiometricKeyService.describe(req.tenantId));
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo consultar la clave biométrica.');
  }
};

/** POST /api/settings/biometric-key (IT): importa la clave PÚBLICA de custodia { publicKeyPem, label }. */
export const importBiometricKey = async (req: Request, res: Response) => {
  try {
    if (!req.tenantId || !req.operatorId) return res.status(401).json({ error: 'Sesión no válida.' });
    const result = await BiometricKeyService.importEscrowKey(req.tenantId, req.body?.publicKeyPem, req.body?.label, req.operatorId);
    return res.status(201).json(result);
  } catch (error: unknown) {
    return sendError(res, error, 'No se pudo importar la clave biométrica.');
  }
};
