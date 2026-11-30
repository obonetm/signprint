import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { sharedRateLimitStore } from '../lib/redis';
import { getCertificate } from '../controllers/certificate.controller';
import { checkRole } from '../middlewares/check-role';
import { ROLES } from '../constants';

const router = Router();

// Un .p12 ocupa unos pocos KB. Se procesa en memoria (nunca queda un temporal en disco), con límites estrictos.
export const MAX_CERTIFICATE_BYTES = 512 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CERTIFICATE_BYTES, files: 1, fields: 4, fieldSize: 1024, parts: 6 },
  fileFilter: (_req, file, cb) => {
    if (/\.(p12|pfx)$/i.test(file.originalname)) cb(null, true);
    else cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
  },
});

export const certificateLimiter = rateLimit({
  store: sharedRateLimitStore('certificate'), passOnStoreError: true,
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos de subir el certificado. Inténtelo más tarde.' },
});

/** Traduce los errores de multer (tamaño, tipo, campos de más) a respuestas 4xx claras. */
export function handleCertificateUpload(req: Request, res: Response, next: NextFunction): void {
  upload.single('certificate')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      res.status(tooBig ? 413 : 400).json({
        error: tooBig
          ? `El certificado es demasiado grande (máximo ${MAX_CERTIFICATE_BYTES / 1024} KB).`
          : 'Archivo no válido: se espera un certificado .p12 o .pfx en el campo "certificate".',
      });
      return;
    }
    next(err);
  });
}

// ADR-0018: IT ve el certificado de sello del hospital en solo lectura; lo sube SuperAdmin (superadmin.routes.ts)
router.get('/', checkRole([ROLES.IT]), getCertificate);

export default router;
