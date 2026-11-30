import { Router } from 'express';
import { completeSetup, setupStatus } from '../services/first-run-setup.service';
import { createLoginLimiter } from '../middlewares/login-limiter';
import { config } from '../config-schema';

/**
 * T-09.1: configuración inicial con token de un solo uso. Sin sesión: la protege el token del Docker secret
 * `first_run_token` y deja de existir (404) en cuanto hay un SuperAdmin.
 */
const router = Router();
const setupLimiter = createLoginLimiter({ max: config.superadminLoginRateLimitMax });

// GET /api/setup → { available: true, expiresAt } o 404
router.get('/', async (_req, res, next) => {
  try {
    const status = await setupStatus();
    if (!status) { res.status(404).json({ error: 'No disponible.', code: 'SETUP_NOT_AVAILABLE' }); return; }
    res.json({ available: true, expiresAt: status.expiresAt.toISOString() });
  } catch (e) { next(e); }
});

// POST /api/setup { token, username, password, tenantPassword, itPin }
router.post('/', setupLimiter, async (req, res, next) => {
  try {
    const body: Record<string, unknown> = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : {};
    const { username } = await completeSetup({
      token: body.token, username: body.username, password: body.password, tenantPassword: body.tenantPassword, itPin: body.itPin,
    });
    res.status(201).json({ ok: true, username });
  } catch (e) { next(e); }
});

export default router;
