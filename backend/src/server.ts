import { SocketService } from './services/socket.service';
import { registerSocketHandlers } from './socket/socket-auth';

import http from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { app, isOriginAllowed, prisma } from './app';
import { BiometricKeyService } from './services/biometric-key.service';
import { startLicenseMonitor, verifyLicense } from './services/license.service';
import { findInsecureFiles } from './utils/secure-fs';
import { startCronJobs } from './services/cron.service';
import { startWebhookWorker } from './services/webhook.service';
import { logger } from './lib/logger';
import { attachSocketAdapter } from './lib/redis';
import { config } from './config-schema';

// La licencia se verificará antes de arrancar el servidor (al final del archivo)

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    // Misma política que CORS (B3): solo la lista de orígenes
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => callback(null, !origin || isOriginAllowed(origin)),
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    credentials: true
  }
});

// Adjuntar la instancia de Socket.io al app de Express para evitar dependencias circulares

// Inicializar SocketService
SocketService.init(io);

// Socket.io: autenticación del handshake y suscripción a la sala del departamento
registerSocketHandlers(io);

const PORT = config.port;
verifyLicense().then(async () => {
  // T-02.6: con REDIS_URL, varias réplicas comparten los eventos de Socket.io (antes de aceptar conexiones)
  await attachSocketAdapter(io);
  // A partir de aquí una licencia que deje de ser válida pone el servidor en solo lectura, no lo detiene (B2)
  startLicenseMonitor();
  // B5: copias .env.bak.* con secretos en claro y archivos sensibles legibles por otros
  for (const warning of findInsecureFiles([process.cwd(), path.join(process.cwd(), '..')])) {
    logger.warn(`⚠️  [Seguridad] ${warning}`);
  }
  BiometricKeyService.init();
  // Iniciar procesos en segundo plano
  startCronJobs();
  startWebhookWorker();
  server.listen(PORT, () => {
    logger.info(`[Server] Servidor backend corriendo en http://localhost:${PORT}`);
  });
}).catch(err => {
  logger.error({ err }, 'Error verificando licencia');
  process.exit(1);
});

export { prisma, io };
