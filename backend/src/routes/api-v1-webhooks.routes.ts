import { Router } from 'express';
import { requireScope } from '../middlewares/api-key-auth';
import { createWebhook, deleteWebhook, listWebhooks } from '../services/webhook.service';

/** D2 · Gestión de webhooks por la API v1 (permiso webhooks:manage). IT también puede hacerlo desde el panel. */
const router = Router();
router.use(requireScope('webhooks:manage'));

router.get('/', async (req, res, next) => {
  try { res.json(await listWebhooks(req.tenantId)); } catch (e) { next(e); }
});

router.post('/', async (req, res, next) => {
  try { res.status(201).json(await createWebhook(req.tenantId, req.operatorId!, req.body?.url, req.body?.events)); } catch (e) { next(e); }
});

router.delete('/:id', async (req, res, next) => {
  try { await deleteWebhook(req.tenantId, req.operatorId!, String(req.params.id)); res.status(204).end(); } catch (e) { next(e); }
});

export default router;
