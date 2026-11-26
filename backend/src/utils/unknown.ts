/** Lectura segura de campos de valores `unknown` (errores de Prisma/Node, JSON externos) — Q2. */
export const prop = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** `code` de un error desconocido (P2002, ENOENT, EEXIST…). */
export const errorCode = (error: unknown): unknown => prop(error, 'code');
/** `statusCode` de un error de servicio. */
export const errorStatusCode = (error: unknown): unknown => prop(error, 'statusCode');
