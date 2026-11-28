import { API_SCOPES } from './api-key.service';
import { WEBHOOK_EVENTS } from './webhook.service';
import { PRODUCT_NAME } from '../constants';

/**
 * D1 · Especificación OpenAPI 3.1 de la API v1. La sirve cada instalación en GET /api/v1/openapi.json
 * (con su propia URL), para generar clientes (D5) o importarla en el motor de integración del hospital.
 */
export function buildOpenApiSpec(baseUrl: string) {
  const err = { $ref: '#/components/responses/Error' };
  const docId = { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } };
  const secured = (scope: string) => ({ security: [{ apiKey: [] }], 'x-required-scope': scope });

  return {
    openapi: '3.1.0',
    info: {
      title: `${PRODUCT_NAME} · API v1`,
      version: '1.0.0',
      description: [
        'Integración con el HIS: crear documentos para firmar en las tablets, consultar su estado, descargar el PDF firmado y recibir avisos (webhooks).',
        'Autenticación: `Authorization: Bearer clinicsign_…` (o `X-Api-Key`) con una clave creada por IT en Configuración → Integraciones. Cada clave pertenece a un departamento y tiene permisos: ' + API_SCOPES.join(', ') + '.',
        'Límite: 120 peticiones por minuto y clave (API_V1_RATE_LIMIT_PER_MINUTE). Las respuestas no contienen datos del paciente.',
      ].join('\n\n'),
    },
    servers: [{ url: `${baseUrl.replace(/\/+$/, '')}/api/v1` }],
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Clave de API del departamento (clinicsign_…)' } },
      responses: {
        Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
      schemas: {
        Error: {
          type: 'object', required: ['error'],
          properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', examples: ['VALIDATION_ERROR'] }, message: { type: 'string' } } } },
        },
        Document: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            externalId: { type: ['string', 'null'], description: 'Identificador en el sistema que lo creó' },
            status: { type: 'string', enum: ['PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'MARKING_FOR_DELETION', 'EXPIRED'] },
            filename: { type: ['string', 'null'] },
            template: { type: ['object', 'null'], properties: { id: { type: 'string' }, name: { type: ['string', 'null'] } } },
            createdAt: { type: 'string', format: 'date-time' },
            signedAt: { type: ['string', 'null'], format: 'date-time' },
            consent: { type: ['string', 'null'], enum: ['GRANTED', 'REJECTED', 'REVOKED', null], description: 'Solo en documentos firmados' },
            revokedAt: { type: ['string', 'null'], format: 'date-time' },
            revokedByDocumentId: { type: ['string', 'null'] },
            revokesDocumentId: { type: ['string', 'null'], description: 'Si este documento es una revocación, el consentimiento que revoca' },
            verificationCode: { type: ['string', 'null'], description: 'Código seguro de verificación (CSV) impreso en el PDF' },
            signedPdfSha256: { type: ['string', 'null'] },
            purged: { type: 'boolean', description: 'El PDF ya no se conserva (plazo de conservación cumplido)' },
          },
        },
        Webhook: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' }, url: { type: 'string', format: 'uri' },
            events: { type: 'array', items: { type: 'string', enum: [...WEBHOOK_EVENTS, '*'] } },
            active: { type: 'boolean' }, createdAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    paths: {
      '/documents': {
        post: {
          summary: 'Crear un documento para firmar', ...secured('documents:create'),
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object', required: ['pdf'],
                  properties: {
                    pdf: { type: 'string', format: 'binary', description: 'PDF (máx. 20 MB)' },
                    filename: { type: 'string' },
                    templateId: { type: 'string', format: 'uuid', description: 'Sin ella se aplican las reglas y la detección automática' },
                    externalId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,100}$', description: 'Único por departamento (idempotencia)' },
                    originPc: { type: 'string', description: 'Origen para las reglas y el grupo de tablets (por defecto API)' },
                    patient: { type: 'string', description: 'JSON: {"nhc","dni","nombre","apellido1","apellido2"} (prioridad sobre la extracción del PDF)' },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Creado', content: { 'application/json': { schema: { $ref: '#/components/schemas/Document' } } } }, 400: err, 401: err, 403: err, 404: err, 409: err, 415: err, 429: err },
        },
        get: {
          summary: 'Listar documentos', ...secured('documents:read'),
          parameters: [
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'externalId', in: 'query', schema: { type: 'string' } },
            { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
            { name: 'cursor', in: 'query', schema: { type: 'string', format: 'uuid' }, description: 'nextCursor de la página anterior' },
          ],
          responses: {
            200: { description: 'Página', content: { 'application/json': { schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Document' } }, nextCursor: { type: ['string', 'null'] } } } } } },
            400: err, 401: err, 403: err,
          },
        },
      },
      '/documents/{id}': {
        get: { summary: 'Estado de un documento', ...secured('documents:read'), parameters: [docId], responses: { 200: { description: 'Documento', content: { 'application/json': { schema: { $ref: '#/components/schemas/Document' } } } }, 401: err, 403: err, 404: err } },
      },
      '/documents/{id}/signed-pdf': {
        get: {
          summary: 'Descargar el PDF firmado (PAdES)', ...secured('documents:read'), parameters: [docId],
          responses: { 200: { description: 'PDF; cabecera X-Signed-Pdf-Sha256', content: { 'application/pdf': {} } }, 401: err, 403: err, 404: err, 409: err, 410: err },
        },
      },
      '/documents/{id}/cancel': {
        post: { summary: 'Cancelar un documento pendiente', ...secured('documents:create'), parameters: [docId], responses: { 200: { description: 'Cancelado', content: { 'application/json': { schema: { $ref: '#/components/schemas/Document' } } } }, 401: err, 403: err, 404: err, 409: err } },
      },
      '/webhooks': {
        get: { summary: 'Listar webhooks', ...secured('webhooks:manage'), responses: { 200: { description: 'Lista', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Webhook' } } } } }, 401: err, 403: err } },
        post: {
          summary: 'Crear un webhook (el secreto de firma se devuelve una sola vez)', ...secured('webhooks:manage'),
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url', 'events'], properties: { url: { type: 'string', format: 'uri' }, events: { type: 'array', items: { type: 'string' } } } } } } },
          responses: { 201: { description: 'Creado: { webhook, secret }' }, 400: err, 401: err, 403: err },
        },
      },
      '/webhooks/{id}': {
        delete: { summary: 'Borrar un webhook', ...secured('webhooks:manage'), parameters: [docId], responses: { 204: { description: 'Borrado' }, 401: err, 403: err, 404: err } },
      },
    },
    webhooks: {
      documentEvent: {
        post: {
          summary: 'Aviso de cambio de estado de un documento',
          description: [
            'Cabeceras: `X-ClinicSign-Event`, `X-ClinicSign-Delivery` (id único: úselo para descartar duplicados), `X-ClinicSign-Timestamp` (segundos Unix) y',
            '`X-ClinicSign-Signature: v1=<hex>` = HMAC-SHA256(secreto, `${timestamp}.${cuerpo}`). Compruebe la firma en tiempo constante y',
            'rechace marcas de tiempo de más de 5 minutos. Responda 2xx en menos de 10 s; si no, se reintenta con espera exponencial',
            '(hasta 8 intentos en unas 24 h).',
          ].join(' '),
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'Id de la entrega' },
                    event: { type: 'string', enum: [...WEBHOOK_EVENTS] },
                    createdAt: { type: 'string', format: 'date-time' },
                    data: { $ref: '#/components/schemas/Document' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'Recibido' } },
        },
      },
    },
  };
}
