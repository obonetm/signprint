import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { BiometricKeyService } from '../services/biometric-key.service';
import { USER_ROLES } from '../constants';
import { sendError } from '../errors';

const router = Router();

// Clave PÚBLICA con la que la tablet cifra el vector biométrico: la de custodia del departamento (A5) o,
// si aún no tiene, la del servidor. Requiere sesión.
router.get('/public-key', checkRole(USER_ROLES), async (req, res) => {
  try {
    if (!req.tenantId) {
      res.status(400).json({ error: 'Departamento no especificado.' });
      return;
    }
    res.json(await BiometricKeyService.getPublicKey(req.tenantId));
  } catch (error: unknown) {
    sendError(res, error, 'No se pudo obtener la clave de cifrado biométrico.');
  }
});

export default router;
