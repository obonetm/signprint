import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../lib/redis';
import { checkRole } from '../middlewares/check-role';
import { ROLES } from '../constants';
import { audit } from '../services/audit.service';
import { exportSubject, parseSubjectQuery, searchSubject } from '../services/data-subject.service';

/** F3 · Derechos del interesado: búsqueda y exportación por NHC o DNI/NIE. Solo IT; cada consulta se audita. */
const router = Router();
const it = checkRole([ROLES.IT]);
// Buscar por identificador es sensible: límite bajo para que no sirva para enumerar pacientes
const limiter = rateLimit({ store: sharedRateLimitStore('data-subject'), passOnStoreError: true, windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Demasiadas consultas; espere unos minutos.' } });

/** En la auditoría no va el identificador del paciente, solo qué tipo se usó y cuántos documentos salieron. */
const describe = (q: { nhc?: string; dni?: string }) => [q.nhc ? 'NHC' : '', q.dni ? 'DNI/NIE' : ''].filter(Boolean).join(' y ');

router.post('/search', limiter, it, async (req, res, next) => {
  try {
    const q = parseSubjectQuery(req.body);
    const result = await searchSubject(req.tenantId, q);
    await audit({ tenantId: req.tenantId, eventType: 'DATA_SUBJECT_ACCESS', operatorId: req.operatorId ?? 'IT', description: `Búsqueda de documentos de un paciente por ${describe(q)}: ${result.documents.length} resultado(s).` });
    res.json(result);
  } catch (e) { next(e); }
});

router.post('/export', limiter, it, async (req, res, next) => {
  try {
    const q = parseSubjectQuery(req.body);
    const { zip, count } = await exportSubject(req.tenantId, q, req.tenantName ?? '');
    await audit({ tenantId: req.tenantId, eventType: 'DATA_SUBJECT_ACCESS', operatorId: req.operatorId ?? 'IT', description: `Exportación para el derecho de acceso (por ${describe(q)}): ${count} documento(s).` });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="derecho-acceso-${new Date().toISOString().slice(0, 10)}.zip"`);
    res.send(zip);
  } catch (e) { next(e); }
});

export default router;
