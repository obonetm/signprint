/**
 * src/types/index.ts
 * Tipos de dominio centrales de la plataforma de firma digital clínica.
 * Alineados 1:1 con el schema Prisma del backend.
 */

/**
 * Estados de un documento: espejo de `DOCUMENT_STATUS` en `backend/src/constants.ts` (cambiar ambos a la vez).
 * La cola de la tablet solo muestra PENDING y PROCESSING; el resto llega en el histórico o en eventos.
 */
export const DOCUMENT_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  MARKING_FOR_DELETION: 'MARKING_FOR_DELETION',
  EXPIRED: 'EXPIRED',
  /** ADR-0010: firmado, pendiente del sello de tiempo (se completa solo) */
  PENDING_TIMESTAMP: 'PENDING_TIMESTAMP',
  /** ADR-0010: el sellado no superó la validación; lo revisa IT */
  SEAL_ERROR: 'SEAL_ERROR',
} as const;
export type DocumentStatus = typeof DOCUMENT_STATUS[keyof typeof DOCUMENT_STATUS];
export const isActiveStatus = (status: string): boolean =>
  status === DOCUMENT_STATUS.PENDING || status === DOCUMENT_STATUS.PROCESSING;

/**
 * Roles: espejo de `ROLES` en `backend/src/constants.ts` (ADR-0018). Todos los profesionales tienen el rol
 * 'professional' y firman; 'IT' es la administración de un departamento y solo la ejerce el SuperAdmin.
 */
export const ROLES = {
  IT: 'IT',
  PROFESSIONAL: 'professional',
  SUPERADMIN: 'SUPERADMIN',
} as const;
export type Role = typeof ROLES[keyof typeof ROLES];

export interface TemplateRule {
  id?: string;
  keyword: string;
}

/** Elemento que se estampa al firmar: espejo de `SignatureElement` en `backend/src/types/signature.ts`. */
export interface SignatureElement {
  tipo: 'firma' | 'texto' | 'checkbox';
  pagina: number;
  x: number;
  y: number;
  width: number;
  height: number;
  valor?: string;
  /** B1: id del campo de la plantilla (las firmas lo necesitan para saber de qué firmante son). */
  campoId?: string;
}

export interface Template {
  id: string;
  name: string;
  schemaJson: string;
  filenamePattern?: string | null;
  basePdfPath?: string | null;
  hasPdf?: boolean;
  /** B3: cada firmante (salvo el profesional) debe recorrer todas las páginas antes de firmar */
  requireFullRead?: boolean;
  /** B6: horas sin firmar antes de caducar (null/ausente = 12) */
  expirationHours?: number | null;
  version?: number;
  rules?: TemplateRule[];
  createdAt?: string;
}

export interface Document {
  id: string;
  tenantId: string;
  filename: string;
  originPc: string;
  status: DocumentStatus;
  templateId: string | null;
  template?: Template;
  lockedByTabletId: string | null;
  deviceGroup?: string | null;
  createdAt: string;           // ISO 8601
  signedAt: string | null;
  /** Ruta relativa del archivo en el servidor, p.ej. "pdf-1721145600-123456789.pdf" */
  pdfFilePath?: string;
  signedPdfPath?: string;
  /** B4: 'REJECTED' si el interesado denegó el consentimiento (el PDF lleva la marca). */
  consentDecision?: string | null;
  /** B5: este documento es la revocación del consentimiento de otro. */
  revokesDocumentId?: string | null;
  /** B5: el consentimiento de este documento se revocó (su PDF no cambia). */
  revokedAt?: string | null;
  auditLogs?: AuditLog[];
  /** Optimistic Concurrency Control — se incrementa en cada escritura */
  version: number;
  /** Vector biométrico cifrado (presión, inclinación, timing — ISO 19794-7) */
  encryptedVector?: string | null;
  /**
   * Solo en el cliente: nonce de firma de un solo uso que devuelve el reclamo (A2). Vincula el vector
   * biométrico a este reclamo. Nunca viene en los listados.
   */
  signNonce?: string;
  /** Datos del paciente extraídos del PDF (JSON: DNI, NOMBRE, APELLIDO1…); B1 los propone al identificar al paciente. */
  extractedMetadata?: string | null;
}

export interface AuditLog {
  id: string;
  documentId: string;
  eventType: string;
  operatorId: string;
  timestamp: string;
  description: string;
}

/**
 * Payload de los eventos WebSocket `document:new|updated|locked|completed`.
 * Solo id, estado y grupo de quiosco: nunca datos del paciente. El detalle se pide a la API.
 */
export interface DocumentEventPayload {
  id: string;
  status: DocumentStatus;
  deviceGroup: string | null;
}

/** Departamento tal como lo lista la administración global (`GET /api/superadmin/tenants`). */
export interface SuperAdminTenant {
  id: string;
  name: string;
  slug: string;
  isActive: boolean;
  _count?: { documents?: number; users?: number };
}

/** Plantilla global o de un departamento en las listas de publicación e importación (sin campos ni ruta del PDF). */
export interface TemplateSummary {
  id: string;
  name: string;
  filenamePattern: string | null;
  createdAt: string;
  hasPdf: boolean;
  requireFullRead?: boolean;
  expirationHours?: number | null;
  keywords?: string[];
  version?: number;
}

export interface User {
  id: string;
  tenantId: string;
  operatorId: string;
  name: string;
  role: string;
  pin: string;
}

/** Background Sync (aún no está en lib.dom de TypeScript): registro de la sincronización diferida de firmas. */
export interface ServiceWorkerRegistrationWithSync extends ServiceWorkerRegistration {
  sync: { register(tag: string): Promise<void> };
}
