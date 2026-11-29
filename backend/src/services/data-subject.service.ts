import fs from 'fs';
import path from 'path';
import prisma from '../lib/prisma';
import { AppError } from '../errors';
import { DOCUMENT_STATUS, PURGED_FILENAME } from '../constants';
import { retentionYears } from '../constants';
import { buildZip, type ZipEntry } from '../utils/zip';

/**
 * F3 · Derechos del interesado (RGPD arts. 15 y 17).
 *
 * - Acceso: IT busca por NHC o DNI/NIE los documentos del departamento de un paciente y entrega un ZIP con
 *   los PDF firmados, un resumen (firmantes, identificación, estados y eventos) y una explicación.
 * - Supresión: no se borra nada mientras dure la obligación de conservación (Ley 41/2002 art. 17.1: mínimo
 *   5 años desde el alta; RETENTION_YEARS). El sistema informa, por documento, desde cuándo podría suprimirse;
 *   el cron de conservación ya purga lo vencido.
 *
 * El vector biométrico cifrado no se incluye: solo lo pueden descifrar los custodios (A5); el DPO lo tramita.
 */

const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
const MAX_DOCUMENTS = 200;

export interface SubjectQuery { nhc?: string; dni?: string }

export function parseSubjectQuery(body: unknown): SubjectQuery {
  const b = (body ?? {}) as Record<string, unknown>;
  const nhc = typeof b.nhc === 'string' ? b.nhc.trim() : '';
  const dni = typeof b.dni === 'string' ? b.dni.trim().toUpperCase() : '';
  if (nhc && !/^[A-Za-z0-9-]{1,20}$/.test(nhc)) throw new AppError('NHC no válido.', 400, 'INVALID_NHC');
  if (dni && !/^[A-Z0-9]{5,20}$/.test(dni)) throw new AppError('DNI/NIE no válido (sin espacios ni guiones).', 400, 'INVALID_DNI');
  if (!nhc && !dni) throw new AppError('Indique el NHC o el DNI/NIE del paciente.', 400, 'SUBJECT_REQUIRED');
  return { ...(nhc ? { nhc } : {}), ...(dni ? { dni } : {}) };
}

/** Fecha a partir de la cual el documento podría suprimirse (aproximación: firma + años de conservación). */
export function retainUntil(signedAt: Date | null, createdAt: Date): Date {
  const d = new Date(signedAt ?? createdAt);
  d.setFullYear(d.getFullYear() + retentionYears());
  return d;
}

export async function findSubjectDocuments(tenantId: string, q: SubjectQuery) {
  const or: object[] = [];
  // extractedMetadata es el JSON de Document Intelligence o de la API v1: {"DNI":"…","NHC":"…",…} (jsonb, T-02.1d).
  // NHC y DNI se guardan tal como venían en el PDF o en la API v1 y la búsqueda no debe distinguir mayúsculas. Los
  // filtros JSON de Prisma no admiten `mode: 'insensitive'`, así que los ids se buscan con una consulta de solo lectura
  // (lower() de la clave, igualdad exacta). Va dentro de una transacción para que lleve el contexto del departamento (RLS).
  if (q.nhc || q.dni) {
    const nhc = q.nhc ?? null;
    const dni = q.dni ?? null;
    const ids = await prisma.$transaction(tx => tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Document"
      WHERE "tenantId" = ${tenantId}::uuid
        AND (   (${nhc}::text IS NOT NULL AND lower("extractedMetadata"->>'NHC') = lower(${nhc}::text))
             OR (${dni}::text IS NOT NULL AND lower("extractedMetadata"->>'DNI') = lower(${dni}::text)))`);
    if (ids.length) or.push({ id: { in: ids.map(r => r.id) } });
  }
  if (q.dni) {
    or.push({ signatureSlots: { some: { signerIdNumber: { equals: q.dni, mode: 'insensitive' } } } });
  }
  // Sin coincidencias posibles (ni por metadatos ni por firmante) no se consulta: `OR: []` devolvería todo vacío
  if (or.length === 0) return [];
  return prisma.document.findMany({
    where: { tenantId, OR: or },
    orderBy: { createdAt: 'asc' },
    take: MAX_DOCUMENTS + 1,
    select: {
      id: true, status: true, filename: true, createdAt: true, signedAt: true, signedPdfPath: true,
      consentDecision: true, revokedAt: true, revokesDocumentId: true, verificationCode: true, signedPdfSha256: true,
      template: { select: { name: true } },
      signatureSlots: {
        orderBy: { order: 'asc' },
        select: { role: true, status: true, signerName: true, signerIdType: true, signerIdNumber: true, identificationMethod: true, relation: true, signedAt: true, evidenceLevel: true },
      },
    },
  });
}

type SubjectDoc = Awaited<ReturnType<typeof findSubjectDocuments>>[number];

function summary(d: SubjectDoc) {
  const purged = d.filename === PURGED_FILENAME;
  return {
    id: d.id,
    template: d.template?.name ?? null,
    status: d.status,
    createdAt: d.createdAt,
    signedAt: d.signedAt,
    consent: d.status !== DOCUMENT_STATUS.COMPLETED ? null : d.consentDecision === 'REJECTED' ? 'DENEGADO' : d.revokedAt ? 'REVOCADO' : 'OTORGADO',
    revokedAt: d.revokedAt,
    isRevocationOf: d.revokesDocumentId,
    verificationCode: d.verificationCode,
    signedPdfSha256: d.signedPdfSha256,
    purged,
    retainUntil: retainUntil(d.signedAt, d.createdAt),
    signers: d.signatureSlots,
  };
}

export async function searchSubject(tenantId: string, q: SubjectQuery) {
  const docs = await findSubjectDocuments(tenantId, q);
  return { truncated: docs.length > MAX_DOCUMENTS, documents: docs.slice(0, MAX_DOCUMENTS).map(summary), retentionYears: retentionYears() };
}

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
const safe = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);

/** ZIP del derecho de acceso. */
export async function exportSubject(tenantId: string, q: SubjectQuery, departmentName: string) {
  const docs = (await findSubjectDocuments(tenantId, q)).slice(0, MAX_DOCUMENTS);
  if (docs.length === 0) throw new AppError('No hay documentos de ese paciente en el departamento.', 404, 'SUBJECT_NOT_FOUND');

  const entries: ZipEntry[] = [];
  const items = [];
  for (const d of docs) {
    const item = summary(d);
    let pdf: string | null = null;
    if (d.status === DOCUMENT_STATUS.COMPLETED && d.signedPdfPath && !item.purged && !d.signedPdfPath.includes('..')) {
      const data = await fs.promises.readFile(path.join(UPLOADS_DIR, d.signedPdfPath)).catch(() => null);
      if (data) {
        pdf = `documentos/${fmt(d.signedAt)}_${safe(d.template?.name ?? 'documento')}_${d.id.slice(0, 8)}.pdf`;
        entries.push({ name: pdf, data });
      }
    }
    items.push({ ...item, pdf });
  }

  const generatedAt = new Date();
  const resumen = { generatedAt, department: departmentName, subject: q, retentionYears: retentionYears(), documents: items };
  entries.push({ name: 'resumen.json', data: Buffer.from(JSON.stringify(resumen, null, 2), 'utf8') });
  entries.push({ name: 'LEEME.txt', data: Buffer.from(readme(departmentName, q, generatedAt, items.length), 'utf8') });
  return { zip: buildZip(entries, generatedAt), count: docs.length };
}

function readme(department: string, q: SubjectQuery, at: Date, n: number): string {
  return [
    'Copia de sus documentos de consentimiento (derecho de acceso, RGPD art. 15)',
    '',
    `Departamento: ${department}`,
    `Paciente: ${[q.nhc ? `NHC ${q.nhc}` : '', q.dni ? `DNI/NIE ${q.dni}` : ''].filter(Boolean).join(' · ')}`,
    `Generado: ${at.toISOString()}  ·  Documentos: ${n}`,
    '',
    'Contenido:',
    '- documentos/: los PDF firmados. Cada uno lleva un código seguro de verificación (CSV) y un QR; puede',
    '  comprobar su autenticidad en la página /verificar del centro.',
    '- resumen.json: por documento, estado, fechas, decisión sobre el consentimiento (otorgado, denegado,',
    '  revocado), quién firmó y cómo se le identificó, y la fecha hasta la que debe conservarse.',
    '',
    'Datos biométricos de la firma: se guardan cifrados y solo pueden descifrarse con la intervención de los',
    'custodios del centro. Si desea acceder a ellos, diríjase al Delegado de Protección de Datos.',
    '',
    'Supresión (RGPD art. 17.3.b y c): la documentación clínica debe conservarse como mínimo 5 años desde el',
    `alta (Ley 41/2002, art. 17.1; en este centro, ${retentionYears()} años). Hasta esa fecha no puede suprimirse;`,
    'después el sistema la elimina automáticamente. Puede revocar un consentimiento en cualquier momento',
    '(Ley 41/2002, art. 8.5): se registra como un nuevo documento firmado, sin borrar el original.',
    '',
  ].join('\r\n');
}
