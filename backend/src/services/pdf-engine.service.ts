// El aplanado con pdf-lib se eliminó (lo hace el motor Python). Este módulo solo se mantiene
// porque signature.service.ts aún importa el tipo desde aquí: borrarlo cuando importe '../types/signature'.
export type { SignatureElement } from '../types/signature';
