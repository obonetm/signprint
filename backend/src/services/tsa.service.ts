import { promises as fsAsync } from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { CryptoError, decryptString } from '../utils/crypto';
import { settingContext } from './settings-security';
import { AppError } from '../errors';
import { logger } from '../lib/logger';
import { errorStatusCode, prop } from '../utils/unknown';
import type { SignatureElement } from '../types/signature';
import { parseSealInfo, type SealInfo } from './verification.service';
import { ENGINE_KEY_REJECTED_MESSAGE, EngineUnreachableError, engineFetch, looksLikePdf } from '../lib/engine-client';

export interface CertificateInfo {
  subject: string;
  issuer: string;
  not_before: string;
  not_after: string;
  days_remaining: number;
  self_signed: boolean;
}

/** INT-3: respuesta de /api/pdf/validate-cert con la forma esperada, o null. */
export function parseCertificateInfo(raw: unknown): CertificateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 2000;
  if (!str(o.subject) || !str(o.issuer) || !str(o.not_before) || !str(o.not_after)) return null;
  if (typeof o.days_remaining !== 'number' || !Number.isFinite(o.days_remaining) || typeof o.self_signed !== 'boolean') return null;
  return {
    subject: o.subject as string, issuer: o.issuer as string, not_before: o.not_before as string,
    not_after: o.not_after as string, days_remaining: o.days_remaining, self_signed: o.self_signed,
  };
}

/** Política ante la caída de la TSA (L7). Ver docs/IT_DEPLOYMENT_GUIDE.md. */
export type TsaPolicy = 'strict' | 'fallback';
export const DEFAULT_TSA_POLICY: TsaPolicy = 'fallback';

/**
 * Estado del sello de tiempo del PDF firmado (cabecera X-Timestamp-Status del motor):
 *  - STAMPED: sello de tiempo de la TSA incluido.
 *  - UNAVAILABLE: la TSA no respondió y, con política 'fallback', se selló sin sello de tiempo.
 *  - DISABLED: TSA desactivada en el motor (ENABLE_TSA=false) o motor que no informa del estado.
 */
export type TimestampStatus = 'STAMPED' | 'UNAVAILABLE' | 'DISABLED';

/** Marca que se añade a la descripción de DOCUMENT_SIGNED cuando el PDF no lleva sello de tiempo. */
export const TSA_UNAVAILABLE_MARK = '[SIN SELLO DE TIEMPO: TSA no disponible]';

/** SEC-9: marca de DOCUMENT_SIGNED cuando el motor selló con su certificado autofirmado de pruebas. */
export const TEST_CERTIFICATE_MARK = '[CERTIFICADO DE PRUEBAS: sellado con el certificado autofirmado del motor (ENGINE_DEV_CERT), sin validez legal; hay que volver a firmarlo]';

export interface SignedPdf {
  pdf: Buffer;
  timestamp: TimestampStatus;
  /** A6: certificado con el que se selló (cabecera X-Seal-Info del motor); null si el motor no informa. */
  seal?: SealInfo | null;
  /** E5: nivel PAdES alcanzado (X-Pades-Level) y caducidad del sello de archivo (X-Archive-Expires) */
  padesLevel?: string | null;
  archiveExpiresAt?: Date | null;
}

/** E5: cabeceras de nivel PAdES y caducidad del sello de archivo del motor. */
export function parsePadesHeaders(headers: Headers): { padesLevel: string | null; archiveExpiresAt: Date | null } {
  const level = (headers.get('X-Pades-Level') ?? '').trim().toUpperCase();
  const expires = new Date((headers.get('X-Archive-Expires') ?? '').trim());
  return {
    padesLevel: ['B-B', 'B-T', 'B-LTA'].includes(level) ? level : null,
    archiveExpiresAt: Number.isNaN(expires.getTime()) ? null : expires,
  };
}

/** TSA_POLICY del entorno. Un valor desconocido se trata como 'strict' (nunca se relaja la política por error). */
export function getTsaPolicy(env: NodeJS.ProcessEnv = process.env): TsaPolicy {
  const raw = (env.TSA_POLICY ?? '').trim().toLowerCase();
  if (raw === '') return DEFAULT_TSA_POLICY;
  if (raw === 'strict' || raw === 'fallback') return raw;
  logger.error(`[TsaService] TSA_POLICY no válida (${JSON.stringify(env.TSA_POLICY)}): se aplica 'strict'.`);
  return 'strict';
}

function parseTimestampStatus(header: string | null): TimestampStatus {
  switch ((header ?? '').trim().toLowerCase()) {
    case 'stamped': return 'STAMPED';
    case 'unavailable': return 'UNAVAILABLE';
    default: return 'DISABLED';
  }
}

export class TsaService {
  /**
   * Pide al motor que valide un PKCS#12 antes de guardarlo (contraseña, clave privada, vigencia, uso de
   * clave y firma de prueba). Errores: 400/413/422 con el motivo; 503 si el motor no responde.
   */
  static async validateCertificate(p12: Buffer, password: string): Promise<CertificateInfo> {
    const form = new FormData();
    form.append('cert_file', new Blob([p12], { type: 'application/x-pkcs12' }), 'certificate.p12');
    form.append('cert_pass', password);

    let response: Response;
    try {
      response = await engineFetch('/api/pdf/validate-cert', { body: form });
    } catch {
      throw Object.assign(new Error('El motor de firma no responde: no se puede validar el certificado ahora. Inténtelo de nuevo.'), { statusCode: 503 });
    }

    if (response.ok) {
      // INT-3: no se guarda un certificado a partir de una respuesta que no tiene la forma esperada
      const info = parseCertificateInfo(await response.json().catch(() => null));
      if (!info) {
        logger.error('[TsaService] El motor devolvió una validación de certificado con un formato inesperado');
        throw new AppError('El motor de firma devolvió una respuesta no válida al validar el certificado.', 502);
      }
      return info;
    }

    const body: unknown = await response.json().catch(() => ({}));
    const detail = prop(body, 'detail');
    const message = typeof detail === 'string' ? detail : 'Certificado no válido';
    if (response.status === 401) {
      throw Object.assign(new Error(ENGINE_KEY_REJECTED_MESSAGE), { statusCode: 502 });
    }
    const statusCode = [400, 413, 422].includes(response.status) ? response.status : 502;
    throw Object.assign(new Error(message), { statusCode });
  }

  static async flattenAndSignPdf(
    pdfPath: string,
    pdfFileName: string,
    documentId: string,
    elements: SignatureElement[],
    tenantId: string,
    encryptedVector?: string,
    /** A4: registro de evidencias; el motor añade la hoja final y el adjunto evidence.json antes de sellar */
    evidence?: object,
    /** A6: CSV y URL de verificación; el motor los imprime (con QR) en el pie de cada página */
    verification?: { code: string; url: string | null }
  ): Promise<SignedPdf> {
    try {
      logger.info(`[TsaService] Delegando aplanamiento y sellado TSA a python-engine...`);
      const form = new FormData();
      
      const pdfBuffer = await fsAsync.readFile(pdfPath);
      form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), pdfFileName);
      form.append('elements', JSON.stringify(elements));
      form.append('document_id', documentId);
      
      if (encryptedVector) {
        form.append('encrypted_vector', encryptedVector);
      }
      const tsaPolicy = getTsaPolicy();
      form.append('tsa_policy', tsaPolicy);
      if (evidence !== undefined) {
        // La política de TSA aplicada también queda en la hoja de evidencias
        form.append('evidence_json', JSON.stringify({ ...evidence, tsaPolicy }));
      }
      if (verification) {
        form.append('verification_code', verification.code);
        if (verification.url) form.append('verification_url', verification.url);
      }

      // Cargar certificado del tenant si existe
      const certPath = path.join(process.cwd(), 'uploads', 'certs', `${tenantId}.p12`);
      const exists = await fsAsync.access(certPath).then(() => true).catch(() => false);
      if (exists) {
        const certPassSetting = await prisma.setting.findUnique({
          where: { tenantId_key: { tenantId, key: 'p12_password' } }
        });
        // Si el departamento tiene certificado propio se usa ESE o la firma falla: nunca se cae en silencio
        // al certificado por defecto del motor.
        if (!certPassSetting?.value) {
          throw Object.assign(
            new Error('El departamento tiene un certificado pero falta su contraseña. Vuelva a subir el certificado en Configuración.'),
            { statusCode: 422 }
          );
        }
        {
          let pass: string;
          try {
            pass = decryptString(certPassSetting.value, settingContext('p12_password', tenantId));
          } catch (error) {
            if (!(error instanceof CryptoError)) throw error;
            throw Object.assign(
              new Error('La contraseña guardada del certificado no se puede descifrar (CRYPTO_SECRET distinto o dato dañado). Vuelva a subir el certificado en Configuración.'),
              { statusCode: 422 }
            );
          }
          const certBuffer = await fsAsync.readFile(certPath);
          form.append('cert_file', new Blob([certBuffer], { type: 'application/x-pkcs12' }), `${tenantId}.p12`);
          form.append('cert_pass', pass);
          logger.info(`[TsaService] Adjuntando certificado propio del tenant para el sellado.`);
        }
      }

      let response: Response;
      try {
        response = await engineFetch('/api/pdf/flatten', { body: form });
      } catch (error: unknown) {
        if (error instanceof EngineUnreachableError && error.kind === 'timeout') {
          throw new AppError('El motor de firma no respondió a tiempo. Inténtelo de nuevo; si persiste, contacte con IT.', 504);
        }
        throw error; // sin conexión: lo traduce a 502 el catch exterior (con el detalle en el log)
      }
      {
        if (!response.ok) {
          // El cuerpo solo se puede leer una vez: texto primero, JSON después
          const rawBody = await response.text();
          let errorDetail = rawBody;
          let engineMessage: string | undefined;
          try {
            const errorJson = JSON.parse(rawBody);
            errorDetail = JSON.stringify(errorJson);
            if (typeof errorJson?.detail === 'string') engineMessage = errorJson.detail;
          } catch {
            // cuerpo no JSON: se deja el texto tal cual
          }

          // 422 = el motor rechaza el contenido (p. ej. elementos fuera de las páginas del PDF):
          // es un error del cliente, se propaga con su mensaje para mostrarlo al usuario.
          if (response.status === 422 && engineMessage) {
            throw Object.assign(new Error(engineMessage), { statusCode: 422 });
          }
          // 503 = el motor no tiene certificado de sellado, o la TSA no responde con TSA_POLICY=strict:
          // se informa tal cual (no se firma sin sello)
          if (response.status === 503 && engineMessage) {
            throw Object.assign(new Error(engineMessage), { statusCode: 503 });
          }
          if (response.status === 401) {
            throw Object.assign(new Error(ENGINE_KEY_REJECTED_MESSAGE), { statusCode: 502 });
          }
          throw new Error(`El motor PDF respondió ${response.status} ${response.statusText} - ${errorDetail}`);
        }

        const signedPdfBuffer = Buffer.from(await response.arrayBuffer());
        // INT-3: lo que se guarda como documento firmado tiene que ser un PDF
        if (!looksLikePdf(signedPdfBuffer)) {
          throw new Error(`El motor PDF devolvió 200 sin un PDF (${signedPdfBuffer.length} bytes, ${response.headers.get('Content-Type') ?? 'sin Content-Type'})`);
        }
        const timestamp = parseTimestampStatus(response.headers.get('X-Timestamp-Status'));
        // Defensa en profundidad: con 'strict' nunca se acepta un PDF sin sello de tiempo (motor antiguo o mal configurado)
        if (timestamp === 'UNAVAILABLE' && tsaPolicy === 'strict') {
          throw new AppError('El servicio de sellado de tiempo (TSA) no responde y la política del centro exige sello de tiempo. Inténtelo más tarde.', 503);
        }
        if (timestamp === 'UNAVAILABLE') {
          logger.warn(`[TsaService] Documento ${documentId} sellado SIN sello de tiempo: la TSA no respondió (TSA_POLICY=fallback).`);
        }
        logger.info(`[TsaService] Aplanamiento y sellado criptográfico aplicados correctamente.`);
        return { pdf: signedPdfBuffer, timestamp, seal: parseSealInfo(response.headers.get('X-Seal-Info')), ...parsePadesHeaders(response.headers) };
      }
    } catch (error: unknown) {
      // Errores ya pensados para el usuario (422 contenido, 502/504 motor, 503 sin certificado): se propagan tal cual
      if (error instanceof AppError || (error instanceof Error && [422, 502, 503, 504].includes(errorStatusCode(error) as number))) {
        throw error;
      }
      // El detalle (respuesta del motor, errores de red...) queda en el log y no llega al cliente
      logger.error({ err: error }, `[TsaService] Error aplicando el aplanamiento y sellado en Python`);
      throw new AppError('El motor de firma no pudo procesar el documento. Inténtelo de nuevo; si persiste, contacte con IT.', 502);
    }
  }
}
