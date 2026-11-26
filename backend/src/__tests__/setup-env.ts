// Entorno determinista para los tests (se ejecuta antes de importar la aplicación)
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-' + 'x'.repeat(40);
process.env.SUPERADMIN_JWT_SECRET = 'test-superadmin-secret-' + 'y'.repeat(40);
process.env.CRYPTO_SECRET = 'test-crypto-secret-' + 'z'.repeat(20);
// Los limitadores por IP tienen su propio test; en el resto se desactivan de facto
process.env.LOGIN_RATE_LIMIT_MAX = '100000';
process.env.SUPERADMIN_LOGIN_RATE_LIMIT_MAX = '100000';
