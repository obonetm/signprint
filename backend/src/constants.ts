import { config } from './config-schema';
/** Código (slug) del departamento por defecto creado por el seed. Está protegido contra borrado y renombrado. */
/** CFG-7: nombre del producto en textos visibles (API, 2FA, instalador). Los identificadores técnicos no cambian. */
export const PRODUCT_NAME = 'ClinicSign';

export const DEFAULT_TENANT_SLUG = 'departamento-it';

/** Sala de Socket.io de un departamento. Única definición: la usan la suscripción y la emisión. */
export const tenantRoom = (tenantId: string): string => `tenant:${tenantId}`;

/**
 * Regla única del PIN de los profesionales: solo dígitos, entre PIN_MIN_LENGTH y PIN_MAX_LENGTH.
 * Se aplica en el alta, el cambio y la verificación (login). La UI de la tablet replica estos valores en
 * `frontend-tablet/src/lib/pin.ts`: si se cambian aquí, cambiarlos también allí.
 * Por defecto 4–8 para admitir tanto los PIN actuales de 4 dígitos como los de 6.
 */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;
export const PIN_PATTERN = new RegExp(`^\\d{${PIN_MIN_LENGTH},${PIN_MAX_LENGTH}}$`);
export const PIN_RULE_MESSAGE = `El PIN debe tener entre ${PIN_MIN_LENGTH} y ${PIN_MAX_LENGTH} dígitos numéricos.`;
export const isValidPin = (pin: unknown): pin is string => typeof pin === 'string' && PIN_PATTERN.test(pin);

/**
 * Bloqueos de firma: un documento en PROCESSING cuyo `lockedAt` sea más antiguo que este umbral se
 * devuelve a PENDING en el cron. Configurable con LOCK_TIMEOUT_MINUTES (por defecto 30 minutos).
 */
export const lockTimeoutMs = (): number => {
  return config.lockTimeoutMinutes * 60 * 1000;
};

// SPA-7: antes en cron.service (las importaban un controlador y data-subject, arrastrando node-cron)
/** Horas que un documento puede esperar en PENDING antes de caducar, si su plantilla no fija otras (B6). */
export const PENDING_EXPIRATION_HOURS = 12;
/** B6: límites de la caducidad por plantilla (en horas). */
export const MIN_EXPIRATION_HOURS = 1;
export const MAX_EXPIRATION_HOURS = 720;

/**
 * Plazo de conservación: 5 años desde la firma (los no firmados, desde su creación). Decisión del
 * 2026-11-26, alineada con el mínimo de la Ley 41/2002 (art. 17.1); antes eran 4. Configurable con
 * RETENTION_YEARS (p. ej. si la normativa autonómica exige más).
 */
export const retentionYears = (): number => {
  return config.retentionYears;
};

/**
 * Cambio forzoso del secreto (H-1). Mientras la cuenta tenga `mustChangeSecret`, cualquier ruta protegida
 * distinta del cambio de secreto y del cierre de sesión responde 403 con este código; la UI lo reconoce y
 * muestra la pantalla de cambio obligatorio.
 */
export const MUST_CHANGE_SECRET_CODE = 'MUST_CHANGE_SECRET';
export const MUST_CHANGE_SECRET_MESSAGE = 'Debe cambiar su credencial inicial antes de continuar.';
/** Longitud mínima de las contraseñas que se eligen al cambiarlas (departamento y SuperAdmin). */
export const TENANT_PASSWORD_MIN_LENGTH = 10;
export const SUPERADMIN_PASSWORD_MIN_LENGTH = 12;

/**
 * Estados de un documento (Q2). `Document.status` es el enum `DocumentStatus` de PostgreSQL (T-00.6): estos son los
 * únicos valores que escribe el backend. Espejo en `frontend-tablet/src/types/index.ts`: si se
 * cambian aquí, cambiarlos allí. Un estado nuevo exige un ADR (docs/contracts/estados-documento.md).
 *
 * T-00.6: las transiciones, quién puede provocarlas y su auditoría están en `domain/documentState.ts`, que los
 * reexporta como `DocumentState` y es el único que escribe `status` (lo vigila t00-6-document-state.test.ts).
 */
export const DOCUMENT_STATUS = {
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  MARKING_FOR_DELETION: 'MARKING_FOR_DELETION',
  EXPIRED: 'EXPIRED',
  /** ADR-0010 (especificación: PENDIENTE_SELLO_TIEMPO): firmado, ninguna TSA respondió; se reintenta solo */
  PENDING_TIMESTAMP: 'PENDING_TIMESTAMP',
  /** ADR-0010 (especificación: ERROR_SELLADO): el PDF sellado no superó la autovalidación; no se entrega, IT reintenta */
  SEAL_ERROR: 'SEAL_ERROR',
} as const;
export type DocumentStatus = typeof DOCUMENT_STATUS[keyof typeof DOCUMENT_STATUS];

/** ADR-0010: códigos de error del motor que deciden el estado del documento al sellar. */
export const TSA_UNAVAILABLE_CODE = 'TSA_UNAVAILABLE';
export const SEAL_VALIDATION_FAILED_CODE = 'SEAL_VALIDATION_FAILED';
/** Estados en los que el documento sigue en la cola de firma. */
export const ACTIVE_DOCUMENT_STATUSES: DocumentStatus[] = [DOCUMENT_STATUS.PENDING, DOCUMENT_STATUS.PROCESSING];
/**
 * Operador de auditoría del agente de ingesta del PC clínico (autenticado con la clave del departamento). Lo fija
 * `allowLocalhostOrAuth` junto con la marca `req.isLocalAgent` (ADR-0009: las subidas registran el operador real).
 */
export const LOCAL_AGENT_OPERATOR_ID = 'INGESTA-LOCAL';

/**
 * ADR-0009: operadores que la auditoría usa para el agente, el sistema y el SuperAdmin. Nadie puede crear un
 * profesional con ellos (se compara sin distinguir mayúsculas): `INGESTA-LOCAL`, los que empiezan por `SYSTEM`
 * (`SYSTEM`, `SYSTEM_CRON`…) y los que empiezan por `SUPERADMIN:`.
 */
export const RESERVED_OPERATOR_ID_MESSAGE = 'Ese ID de profesional está reservado para el sistema (INGESTA-LOCAL, SYSTEM…, SUPERADMIN:…).';
export function isReservedOperatorId(operatorId: string): boolean {
  const id = operatorId.trim().toUpperCase();
  return id === LOCAL_AGENT_OPERATOR_ID || id.startsWith('SYSTEM') || id.startsWith('SUPERADMIN:');
}

/** Nombre que deja la purga RGPD (M9-b) en un documento purgado; la verificación (A6) lo usa para detectarlo. */
export const PURGED_FILENAME = '[PURGED].pdf';

/**
 * Roles (ADR-0018). Los profesionales de un departamento tienen todos el rol 'professional' (todos firman) y una
 * categoría informativa. 'IT' es la administración de un departamento y solo la ejerce el SuperAdmin que trabaja en
 * él (checkRole le asigna ese rol); ningún usuario de departamento puede tenerlo. SUPERADMIN solo viaja en su JWT.
 * Espejo en `frontend-tablet/src/types/index.ts`.
 */
export const ROLES = {
  IT: 'IT',
  PROFESSIONAL: 'professional',
  SUPERADMIN: 'SUPERADMIN',
} as const;
export type Role = typeof ROLES[keyof typeof ROLES];
export type UserRole = Exclude<Role, typeof ROLES.SUPERADMIN>;
/** Cualquier sesión que actúa en un departamento: el profesional o el SuperAdmin administrándolo. */
export const USER_ROLES: UserRole[] = [ROLES.IT, ROLES.PROFESSIONAL];
/** Roles que firman en la tablet: todos los profesionales. */
export const SIGNER_ROLES: UserRole[] = [ROLES.PROFESSIONAL];

/** ADR-0018: categoría del profesional (obligatoria, informativa: no da ni quita permisos). */
export const PROFESSIONAL_CATEGORIES = ['doctor', 'nurse', 'administrative'] as const;
export type ProfessionalCategory = typeof PROFESSIONAL_CATEGORIES[number];
export const PROFESSIONAL_CATEGORY_LABEL: Readonly<Record<ProfessionalCategory, string>> = {
  doctor: 'Médico',
  nurse: 'Enfermero',
  administrative: 'Administrativo',
};
export const isProfessionalCategory = (v: unknown): v is ProfessionalCategory =>
  typeof v === 'string' && (PROFESSIONAL_CATEGORIES as readonly string[]).includes(v);
