# Clientes de la API v1 (D5)

Clientes para integrar el HIS u otros sistemas con ClinicSign. No tienen dependencias externas y siguen la especificación que publica cada instalación en `https://<servidor>/api/v1/openapi.json`.

| Cliente | Carpeta | Requisitos | Estado |
|---|---|---|---|
| TypeScript / JavaScript | [`typescript/`](typescript/) | Node 18+ o navegador | Probado contra el backend (crear, buscar, duplicado, cancelar, webhook) |
| .NET | [`dotnet/ClinicSign.Client/`](dotnet/ClinicSign.Client/) | .NET 8 | Escrito, **sin compilar** en el equipo de desarrollo (no tiene el SDK de .NET) |

Necesita una **clave de API** del departamento. IT la crea en Configuración → Integraciones → *API para el HIS y webhooks*, con los permisos justos (`documents:create`, `documents:read`, `webhooks:manage`).

## TypeScript

```bash
cd sdk/typescript && npm run build   # genera dist/ (tsc)
```

```ts
import { ClinicSignClient, verifyWebhook } from '@clinicsign/api-client';

const client = new ClinicSignClient({ baseUrl: 'https://clinicsign.hospital.local', apiKey: process.env.CLINICSIGN_API_KEY! });

// 1. Enviar un consentimiento a firmar. externalId hace la operación idempotente (un reintento da 409)
const doc = await client.createDocument({
  pdf: await fs.promises.readFile('consentimiento.pdf'),
  filename: 'consentimiento.pdf',
  templateId: 'id-de-la-plantilla',
  externalId: 'HIS-2026-000123',
  patient: { nhc: '445566', nombre: 'Ana', apellido1: 'García' },
});

// 2. Al recibir el aviso document.completed (o consultando):
const final = await client.getDocument(doc.id);
if (final.status === 'COMPLETED') {
  const { pdf } = await client.downloadSignedPdf(doc.id);     // comprueba su SHA-256
  console.log(final.consent, final.verificationCode);       // GRANTED | REJECTED | REVOKED, CSV
}

// 3. Receptor de webhooks (Express): use el cuerpo crudo
app.post('/firmas', express.text({ type: 'application/json' }), async (req, res) => {
  try {
    const aviso = await verifyWebhook(req.body, {
      'x-clinicsign-signature': req.header('x-clinicsign-signature'),
      'x-clinicsign-timestamp': req.header('x-clinicsign-timestamp'),
    }, process.env.CLINICSIGN_WEBHOOK_SECRET!);
    // descartar duplicados por aviso.id; procesar aviso.event / aviso.data
    res.sendStatus(204);
  } catch {
    res.sendStatus(401);
  }
});
```

## .NET

```csharp
using var http = new HttpClient();
var client = new ClinicSignClient(http, new Uri("https://clinicsign.hospital.local"), apiKey);

var doc = await client.CreateDocumentAsync(File.ReadAllBytes("consentimiento.pdf"), "consentimiento.pdf",
    externalId: "HIS-2026-000123", patient: new PatientData { Nhc = "445566" });

var final = await client.GetDocumentAsync(doc.Id);
if (final.Status == "COMPLETED") File.WriteAllBytes($"{doc.Id}.pdf", await client.DownloadSignedPdfAsync(doc.Id));

// Receptor de webhooks (ASP.NET Core)
app.MapPost("/firmas", async (HttpRequest req) =>
{
    var body = await new StreamReader(req.Body).ReadToEndAsync();
    try
    {
        var aviso = ClinicSignWebhookVerifier.Verify(body, req.Headers["X-ClinicSign-Signature"], req.Headers["X-ClinicSign-Timestamp"], secret);
        return Results.NoContent();
    }
    catch { return Results.Unauthorized(); }
});
```

## Errores

Todas las respuestas de error tienen la forma `{ "error": { "code", "message" } }`. Los clientes lanzan `ClinicSignApiError` / `ClinicSignApiException` con el estado HTTP y el código. Los más habituales:

| HTTP | Código | Qué hacer |
|---|---|---|
| 401 | `UNAUTHORIZED` | Clave ausente, errónea o revocada |
| 403 | `FORBIDDEN` | La clave no tiene ese permiso |
| 404 | `NOT_FOUND`, `TEMPLATE_NOT_FOUND` | No existe en el departamento de la clave |
| 409 | `DUPLICATE_EXTERNAL_ID` | Ya se creó: búsquelo con `findByExternalId` |
| 409 | `NOT_SIGNED`, `NOT_CANCELLABLE` | El estado del documento no lo permite todavía |
| 410 | `PURGED` | Plazo de conservación cumplido |
| 429 | `RATE_LIMITED` | Espere (cabecera `Retry-After`) |
