import { Router } from 'express';
import { checkRole } from '../middlewares/check-role';
import { requireGlobalAdmin } from '../middlewares/require-global-admin';
import { getSettings, updateSetting, updateTenantProfile, getAgentKeyStatus, rotateAgentKey } from '../controllers/settings.controller';
import { getBiometricKeyStatus, importBiometricKey } from '../controllers/biometric-key.controller';
import { ROLES, USER_ROLES } from '../constants';
import { listAgents, revokeAgent } from '../services/agent.service';
import { createApiKey, listApiKeys, revokeApiKey } from '../services/api-key.service';
import { createWebhook, deleteWebhook, listDeliveries, listWebhooks, setWebhookActive } from '../services/webhook.service';

const router = Router();

// GET /api/settings requiere autenticación (cualquier rol) para proteger contra fugas cross-tenant
router.get('/', checkRole(USER_ROLES), getSettings);

// Clave del agente de ingesta (windows-agent) del departamento: solo IT
router.get('/agent-key', checkRole([ROLES.IT]), getAgentKeyStatus);
router.post('/agent-key', checkRole([ROLES.IT]), rotateAgentKey);

// A5: clave pública de custodia del vector biométrico del departamento: solo IT
router.get('/biometric-key', checkRole([ROLES.IT]), getBiometricKeyStatus);
router.post('/biometric-key', checkRole([ROLES.IT]), importBiometricKey);

// D1: claves de la API v1 del departamento (la clave en claro solo se devuelve al crearla): solo IT
const it = checkRole([ROLES.IT]);
// T-05.1: agentes Windows del departamento (lista y revocación): solo IT. El registro está en /api/v1/agents
router.get('/agents', it, async (req, res, next) => { try { res.json(await listAgents(req.tenantId)); } catch (e) { next(e); } });
router.post('/agents/:id/revoke', it, async (req, res, next) => { try { res.json(await revokeAgent(req.tenantId, req.operatorId!, String(req.params.id))); } catch (e) { next(e); } });

router.get('/api-keys', it, async (req, res, next) => { try { res.json(await listApiKeys(req.tenantId)); } catch (e) { next(e); } });
router.post('/api-keys', it, async (req, res, next) => { try { res.status(201).json(await createApiKey(req.tenantId, req.operatorId!, req.body?.name, req.body?.scopes)); } catch (e) { next(e); } });
router.delete('/api-keys/:id', it, async (req, res, next) => { try { res.json(await revokeApiKey(req.tenantId, req.operatorId!, String(req.params.id))); } catch (e) { next(e); } });

// D2: webhooks y registro de entregas: solo IT
router.get('/webhooks', it, async (req, res, next) => { try { res.json(await listWebhooks(req.tenantId)); } catch (e) { next(e); } });
router.post('/webhooks', it, async (req, res, next) => { try { res.status(201).json(await createWebhook(req.tenantId, req.operatorId!, req.body?.url, req.body?.events)); } catch (e) { next(e); } });
router.patch('/webhooks/:id', it, async (req, res, next) => { try { res.json(await setWebhookActive(req.tenantId, req.operatorId!, String(req.params.id), req.body?.active === true)); } catch (e) { next(e); } });
router.delete('/webhooks/:id', it, async (req, res, next) => { try { await deleteWebhook(req.tenantId, req.operatorId!, String(req.params.id)); res.status(204).end(); } catch (e) { next(e); } });
router.get('/webhook-deliveries', it, async (req, res, next) => { try { res.json(await listDeliveries(req.tenantId, Number(req.query.limit) || 50)); } catch (e) { next(e); } });

// PUT /api/settings/tenant-profile: el perfil GLOBAL (nombre y logo de toda la plataforma) solo lo edita
// el IT del departamento por defecto o un SuperAdmin (L9); el IT de otro departamento recibe 403
router.put('/tenant-profile', requireGlobalAdmin, updateTenantProfile);

// PUT /api/settings/:key requiere ser de IT
router.put('/:key', checkRole([ROLES.IT]), updateSetting);

export default router;
