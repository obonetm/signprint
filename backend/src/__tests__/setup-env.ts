import path from 'path';
// Entorno determinista para los tests (se ejecuta antes de importar la aplicación)
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-' + 'x'.repeat(40);
process.env.SUPERADMIN_JWT_SECRET = 'test-superadmin-secret-' + 'y'.repeat(40);
// T-05.1: la CA de agentes de la PKI de pruebas (tests/pki, SOLO PRUEBAS)
const pkiDir = path.resolve(__dirname, '../../../tests/pki/generated');
process.env.AGENT_CA_KEY_FILE = pkiDir + '/keys/agents-ca.key';
process.env.AGENT_CA_CERT_FILE = pkiDir + '/certs/agents-ca.pem';
process.env.CRYPTO_SECRET = 'test-crypto-secret-' + 'z'.repeat(20);
// Los limitadores por IP tienen su propio test; en el resto se desactivan de facto
process.env.LOGIN_RATE_LIMIT_MAX = '100000';
process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX = '100000';
