import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import multer from 'multer';
import { AppError } from '../errors';

/** Tamaño máximo de un PDF subido (documentos y plantillas; auditoría M7). Por encima: 413 en errorHandler. */
export const PDF_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

type SubdirResolver = 'pending' | 'templates' | ((req: Request) => string | null);

/**
 * Subida de un PDF bajo `uploads/<subcarpeta>/` (AUDITORIA DUP-5: antes la misma configuración estaba
 * copiada en las rutas de documentos y de plantillas, y la API v1 la importaba de otro archivo de rutas).
 * En disco, no en memoria (concurrencia alta sin agotar la RAM); solo PDF; un archivo de 20 MB como máximo.
 * Con subcarpeta de departamento ('pending' | 'templates') exige req.tenantId fijado por un middleware previo.
 */
export function pdfDiskUpload(subdir: SubdirResolver, filePrefix: (fieldname: string) => string) {
  return multer({
    storage: multer.diskStorage({
      destination: (req, _file, cb) => {
        const relDir = typeof subdir === 'function'
          ? subdir(req)
          : (req.tenantId ? path.join(req.tenantId, subdir) : null);
        if (!relDir) return cb(new Error('Subida sin departamento'), '');
        const dir = path.join(process.cwd(), 'uploads', relDir);
        fs.mkdir(dir, { recursive: true, mode: 0o700 }, (err) => {
          if (err) return cb(err, '');
          cb(null, dir);
        });
      },
      filename: (_req, file, cb) => {
        cb(null, `${filePrefix(file.fieldname)}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.pdf`);
      },
    }),
    limits: { fileSize: PDF_UPLOAD_MAX_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (file.mimetype === 'application/pdf') cb(null, true);
      else cb(new AppError('Solo se permiten archivos PDF.', 415));
    },
  });
}

/** PDF de documentos (agente de impresión, tablet y API v1): uploads/<departamento>/pending/<campo>-….pdf */
export const documentPdfUpload = pdfDiskUpload('pending', fieldname => fieldname);

/** PDF base de las plantillas: uploads/<departamento>/templates/template-….pdf */
export const templatePdfUpload = pdfDiskUpload('templates', () => 'template');

/** PDF base de plantillas globales (SuperAdmin): uploads/_global/templates/template-….pdf */
export const globalTemplatePdfUpload = pdfDiskUpload(() => path.join('_global', 'templates'), () => 'template');
