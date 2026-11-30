/**
 * ADR-0018: todos los profesionales tienen el mismo rol (`professional`, todos firman). La categoría es obligatoria e
 * informativa: no da ni quita permisos. Espejo de PROFESSIONAL_CATEGORIES en backend/src/constants.ts.
 */
export const PROFESSIONAL_CATEGORIES = ['doctor', 'nurse', 'administrative'] as const;
export type ProfessionalCategory = typeof PROFESSIONAL_CATEGORIES[number];

export const CATEGORY_LABEL: Record<ProfessionalCategory, string> = {
  doctor: 'Médico',
  nurse: 'Enfermero',
  administrative: 'Administrativo',
};

export const CATEGORY_COLOR: Record<ProfessionalCategory, string> = {
  doctor: 'bg-blue-100 text-blue-700',
  nurse: 'bg-green-100 text-green-700',
  administrative: 'bg-orange-100 text-orange-700',
};

export const isProfessionalCategory = (v: unknown): v is ProfessionalCategory =>
  typeof v === 'string' && (PROFESSIONAL_CATEGORIES as readonly string[]).includes(v);