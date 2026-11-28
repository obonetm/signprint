import fs from 'fs';
import path from 'path';
import { buildOpenApiSpec } from './services/openapi';

/**
 * T-00.8: exporta la especificación OpenAPI 3.1 de la API v1 a `docs/contracts/openapi.json`.
 *
 *   npm run gen:openapi             reescribe ../docs/contracts/openapi.json
 *   npm run gen:openapi -- --check  falla (código 1) si el archivo versionado no coincide con lo generado
 *
 * No duplica la especificación: la fuente es `buildOpenApiSpec` (backend/src/services/openapi.ts), la misma que sirve
 * cada instalación en GET /api/v1/openapi.json. Aquí solo se fija la URL base (la de cada instalación es la suya) para
 * que el archivo versionado sea reproducible. Un test (`contracts/openapi-contract.test.ts`) falla si el archivo
 * versionado no coincide con la salida de `renderOpenApi` y si las rutas de Express y el documento divergen.
 */

/** URL base de ejemplo del archivo versionado (dominio reservado para documentación, RFC 2606). */
export const OPENAPI_EXPORT_BASE_URL = 'https://clinicsign.example.org';

export const OPENAPI_PATH = path.resolve(__dirname, '../../docs/contracts/openapi.json');

/** Texto completo de `docs/contracts/openapi.json` (JSON con sangría de 2 espacios y salto de línea final). */
export function renderOpenApi(): string {
  return `${JSON.stringify(buildOpenApiSpec(OPENAPI_EXPORT_BASE_URL), null, 2)}\n`;
}

if (require.main === module) {
  const generated = renderOpenApi();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(OPENAPI_PATH) ? fs.readFileSync(OPENAPI_PATH, 'utf8') : '';
    if (current !== generated) {
      process.stderr.write('docs/contracts/openapi.json no coincide con openapi.ts: ejecute `npm run gen:openapi` y suba el resultado.\n');
      process.exit(1);
    }
    process.stdout.write('docs/contracts/openapi.json está al día.\n');
  } else {
    fs.mkdirSync(path.dirname(OPENAPI_PATH), { recursive: true });
    fs.writeFileSync(OPENAPI_PATH, generated);
    process.stdout.write(`Escrito ${OPENAPI_PATH}.\n`);
  }
}
