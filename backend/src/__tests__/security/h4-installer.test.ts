import '../test-db';
import { removeTestDb } from '../test-db';
import { api, prisma } from '../helpers';
import { isSafeBaseUrl } from '../../services/verification.service';

/**
 * Regresión de H4 / PoC P12. El instalador `install.bat` que generaba el servidor se retiró: el agente se instala con el
 * MSI firmado (docs/GUIA_DESPLIEGUE_AGENTE.md) y se registra con un código de un solo uso. Queda comprobar que la ruta ya
 * no existe y la validación de la URL base, que sigue usando el QR de verificación.
 */
describe('H4 · instalador del agente', () => {
  afterAll(async () => { await prisma.$disconnect(); removeTestDb(); });

  it('GET /api/agent/install.bat ya no sirve ningún instalador', async () => {
    const res = await api().get('/api/agent/install.bat').set('Host', 'evil.com&calc');
    expect(res.status).toBeGreaterThanOrEqual(400); // ruta retirada: sin sesión, 401 antes del 404
    expect(res.headers['content-type']).not.toMatch(/bat/);
    expect(res.text).not.toMatch(/evil\.com|certutil|AGENT_KEY/);
  });

  it.each([
    'http://a.com&calc', 'http://a.com"x', 'ftp://a.com', 'http://', 'http://a.com/ruta', 'http://a.com:99999x', 'javascript:alert(1)', '',
  ])('isSafeBaseUrl rechaza %p', (url) => {
    expect(isSafeBaseUrl(url)).toBe(false);
  });

  it.each(['http://192.168.1.50:3000', 'https://firma.hospital.local', 'http://localhost', 'https://a-b.c.example:8443'])('isSafeBaseUrl acepta %s', (url) => {
    expect(isSafeBaseUrl(url)).toBe(true);
  });
});
