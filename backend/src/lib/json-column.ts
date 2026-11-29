import { Prisma } from '@prisma/client';

/**
 * Columnas jsonb (T-02.1d). Hasta ahora eran texto con JSON dentro; ahora PostgreSQL guarda el valor ya decodificado
 * (`jsonb`: valida el JSON, lo normaliza y permite consultar por ruta). La API pública sigue mostrando texto
 * (ver `jsonTextReplacer`), así que los contratos de docs/contracts/ y el frontend no cambian.
 *
 * Reglas:
 *  - Para ESCRIBIR, `toJson`/`toJsonOrNull` reciben el texto JSON y devuelven el valor. Un texto que no sea JSON
 *    lanza `SyntaxError` (antes se guardaba cualquier cosa). `Prisma.DbNull` es el NULL de la columna.
 *  - Para LEER, `decodeJson` devuelve el valor tanto si llega decodificado (jsonb) como si llega su texto.
 *  - La purga RGPD guarda la cadena `[GDPR_PURGED]` (una cadena JSON, no un objeto); `jsonText` la devuelve tal cual.
 */

/**
 * jsonb no admite el carácter NUL (ni su escape \u0000, que JSON.stringify sí genera): la consulta fallaría con 500 donde el
 * texto lo aceptaba. Se quita de los valores de texto (nunca es un carácter legítimo de un dato clínico).
 */
const withoutNul = (_key: string, value: unknown): unknown => (typeof value === 'string' ? value.replaceAll('\u0000', '') : value);

/** Texto JSON → valor para una columna jsonb obligatoria. Lanza SyntaxError si no es JSON. */
export function toJson(text: string): Prisma.InputJsonValue {
  return JSON.parse(text, withoutNul) as Prisma.InputJsonValue;
}

/** Texto JSON (o null) → valor para una columna jsonb opcional; null/undefined → NULL de la base de datos. */
export function toJsonOrNull(text: string | null | undefined): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return text == null ? Prisma.DbNull : toJson(text);
}

/** Vuelve a escribir un valor leído de una columna jsonb opcional (copiarlo o deshacer un cambio); null → NULL. */
export function reuseJson(value: Prisma.JsonValue | null | undefined): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value == null ? Prisma.DbNull : (value as Prisma.InputJsonValue);
}

/** Valor de una columna jsonb (o, por compatibilidad, su texto JSON) → valor decodificado; null si no hay o no se lee. */
export function decodeJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Valor de una columna jsonb → texto JSON (para los lectores que trabajan con texto); null si no hay valor. */
export function jsonText(value: unknown): string | null {
  if (value == null) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Campos que eran texto JSON en la API y siguen mostrándose como texto aunque la BD los guarde como jsonb.
 * `previousPdfSha256s` y `previousPdfPaths` no están: ninguna respuesta los publica como texto (la verificación
 * pública devuelve `previousPdfSha256s` como lista, y debe seguir así).
 */
export const JSON_TEXT_KEYS: ReadonlySet<string> = new Set(['extractedMetadata', 'schemaJson', 'evidenceJson', 'sealJson']);

/**
 * `json replacer` de Express: en cada respuesta, los campos de JSON_TEXT_KEYS que llegan decodificados
 * (objeto o lista) se serializan a texto, como antes de pasar a jsonb. Una cadena (p. ej. la marca de la purga
 * RGPD) y null no se tocan.
 */
export function jsonTextReplacer(key: string, value: unknown): unknown {
  return JSON_TEXT_KEYS.has(key) && value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
}
