import { Router } from 'express';
import { sendError } from '../errors';
import { agentExeSha256, buildInstallScript, resolveBaseUrl } from '../services/agent-installer.service';

const router = Router();

// Instalador del agente Windows. Es público (no contiene secretos: la clave del agente se teclea al instalar).
router.get('/install.bat', async (req, res) => {
  try {
    const baseUrl = resolveBaseUrl(req);
    const sha256 = await agentExeSha256();
    if (!sha256) {
      res.status(404).json({ error: 'El ejecutable del agente no está disponible en este servidor.' });
      return;
    }

    res.setHeader('Content-Type', 'application/bat');
    res.setHeader('Content-Disposition', 'attachment; filename="install-clinical-agent.bat"');
    res.setHeader('Cache-Control', 'no-store'); // el contenido depende del hash vigente del ejecutable
    res.send(buildInstallScript({ baseUrl, sha256 }));
  } catch (error: unknown) {
    sendError(res, error, 'No se pudo generar el instalador.');
  }
});

export default router;
