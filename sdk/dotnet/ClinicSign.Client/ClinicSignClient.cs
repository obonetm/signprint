// Cliente .NET de la API v1 de ClinicSign (plan de evolución, D5).
// Sin dependencias externas (HttpClient + System.Text.Json). Incluye la verificación de webhooks (D2).
//
//   using var http = new HttpClient();
//   var client = new ClinicSignClient(http, new Uri("https://clinicsign.hospital.local"), apiKey);
//   var doc = await client.CreateDocumentAsync(File.ReadAllBytes("consentimiento.pdf"), "consentimiento.pdf",
//       externalId: "HIS-123", patient: new PatientData { Nhc = "445566" });

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace ClinicSign.Client
{
    public sealed class ClinicSignDocument
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("externalId")] public string? ExternalId { get; set; }
        /// <summary>PENDING, PROCESSING, COMPLETED, CANCELLED, MARKING_FOR_DELETION o EXPIRED</summary>
        [JsonPropertyName("status")] public string Status { get; set; } = "";
        [JsonPropertyName("filename")] public string? Filename { get; set; }
        [JsonPropertyName("template")] public ClinicSignTemplateRef? Template { get; set; }
        [JsonPropertyName("createdAt")] public DateTimeOffset CreatedAt { get; set; }
        [JsonPropertyName("signedAt")] public DateTimeOffset? SignedAt { get; set; }
        /// <summary>GRANTED, REJECTED, REVOKED o null (sin firmar)</summary>
        [JsonPropertyName("consent")] public string? Consent { get; set; }
        [JsonPropertyName("revokedAt")] public DateTimeOffset? RevokedAt { get; set; }
        [JsonPropertyName("revokedByDocumentId")] public string? RevokedByDocumentId { get; set; }
        [JsonPropertyName("revokesDocumentId")] public string? RevokesDocumentId { get; set; }
        [JsonPropertyName("verificationCode")] public string? VerificationCode { get; set; }
        [JsonPropertyName("signedPdfSha256")] public string? SignedPdfSha256 { get; set; }
        [JsonPropertyName("purged")] public bool Purged { get; set; }

        public bool IsFinal => Status != "PENDING" && Status != "PROCESSING";
    }

    public sealed class ClinicSignTemplateRef
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("name")] public string? Name { get; set; }
    }

    public sealed class PatientData
    {
        [JsonPropertyName("nhc")] public string? Nhc { get; set; }
        [JsonPropertyName("dni")] public string? Dni { get; set; }
        [JsonPropertyName("nombre")] public string? Nombre { get; set; }
        [JsonPropertyName("apellido1")] public string? Apellido1 { get; set; }
        [JsonPropertyName("apellido2")] public string? Apellido2 { get; set; }
    }

    public sealed class DocumentPage
    {
        [JsonPropertyName("items")] public List<ClinicSignDocument> Items { get; set; } = new();
        [JsonPropertyName("nextCursor")] public string? NextCursor { get; set; }
    }

    public sealed class ClinicSignWebhook
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("url")] public string Url { get; set; } = "";
        [JsonPropertyName("events")] public List<string> Events { get; set; } = new();
        [JsonPropertyName("active")] public bool Active { get; set; }
    }

    public sealed class CreatedWebhook
    {
        [JsonPropertyName("webhook")] public ClinicSignWebhook Webhook { get; set; } = new();
        /// <summary>Secreto de firma: solo se devuelve al crearlo.</summary>
        [JsonPropertyName("secret")] public string Secret { get; set; } = "";
    }

    public sealed class WebhookPayload
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("event")] public string Event { get; set; } = "";
        [JsonPropertyName("createdAt")] public DateTimeOffset CreatedAt { get; set; }
        [JsonPropertyName("data")] public ClinicSignDocument Data { get; set; } = new();
    }

    /// <summary>Error de la API: { error: { code, message } } con el estado HTTP.</summary>
    public sealed class ClinicSignApiException : Exception
    {
        public HttpStatusCode Status { get; }
        public string Code { get; }
        public ClinicSignApiException(HttpStatusCode status, string code, string message) : base(message) { Status = status; Code = code; }
    }

    public sealed class ClinicSignClient
    {
        private static readonly JsonSerializerOptions Json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
        private readonly HttpClient _http;
        private readonly Uri _base;
        private readonly string _apiKey;

        /// <param name="http">HttpClient compartido de la aplicación (no se libera aquí)</param>
        /// <param name="baseUrl">URL del servidor, sin /api/v1</param>
        /// <param name="apiKey">Clave de API del departamento (clinicsign_…)</param>
        public ClinicSignClient(HttpClient http, Uri baseUrl, string apiKey)
        {
            if (!apiKey.StartsWith("clinicsign_", StringComparison.Ordinal)) throw new ArgumentException("apiKey no tiene el formato clinicsign_…", nameof(apiKey));
            _http = http;
            _base = new Uri(baseUrl.ToString().TrimEnd('/') + "/api/v1/");
            _apiKey = apiKey;
        }

        private HttpRequestMessage Request(HttpMethod method, string path, HttpContent? content = null)
        {
            var req = new HttpRequestMessage(method, new Uri(_base, path)) { Content = content };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _apiKey);
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            return req;
        }

        private async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken ct)
        {
            var res = await _http.SendAsync(req, ct).ConfigureAwait(false);
            if (res.IsSuccessStatusCode) return res;
            string code = "HTTP_ERROR", message = $"HTTP {(int)res.StatusCode}";
            try
            {
                using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
                if (doc.RootElement.TryGetProperty("error", out var e))
                {
                    if (e.TryGetProperty("code", out var c)) code = c.GetString() ?? code;
                    if (e.TryGetProperty("message", out var m)) message = m.GetString() ?? message;
                }
            }
            catch (JsonException) { /* cuerpo no JSON */ }
            throw new ClinicSignApiException(res.StatusCode, code, message);
        }

        private async Task<T> JsonAsync<T>(HttpRequestMessage req, CancellationToken ct)
        {
            using var res = await SendAsync(req, ct).ConfigureAwait(false);
            var body = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            return JsonSerializer.Deserialize<T>(body, Json) ?? throw new ClinicSignApiException(res.StatusCode, "EMPTY", "Respuesta vacía");
        }

        /// <summary>Crea un documento para firmar en las tablets del departamento.</summary>
        public Task<ClinicSignDocument> CreateDocumentAsync(byte[] pdf, string filename, string? templateId = null, string? externalId = null,
            PatientData? patient = null, string? originPc = null, CancellationToken ct = default)
        {
            var form = new MultipartFormDataContent();
            var file = new ByteArrayContent(pdf);
            file.Headers.ContentType = new MediaTypeHeaderValue("application/pdf");
            form.Add(file, "pdf", filename);
            form.Add(new StringContent(filename), "filename");
            if (templateId != null) form.Add(new StringContent(templateId), "templateId");
            if (externalId != null) form.Add(new StringContent(externalId), "externalId");
            if (originPc != null) form.Add(new StringContent(originPc), "originPc");
            if (patient != null) form.Add(new StringContent(JsonSerializer.Serialize(patient, Json)), "patient");
            return JsonAsync<ClinicSignDocument>(Request(HttpMethod.Post, "documents", form), ct);
        }

        public Task<ClinicSignDocument> GetDocumentAsync(string id, CancellationToken ct = default) =>
            JsonAsync<ClinicSignDocument>(Request(HttpMethod.Get, "documents/" + Uri.EscapeDataString(id)), ct);

        public Task<DocumentPage> ListDocumentsAsync(string? status = null, string? externalId = null, DateTimeOffset? since = null,
            int limit = 50, string? cursor = null, CancellationToken ct = default)
        {
            var q = new List<string> { "limit=" + limit.ToString(CultureInfo.InvariantCulture) };
            if (status != null) q.Add("status=" + Uri.EscapeDataString(status));
            if (externalId != null) q.Add("externalId=" + Uri.EscapeDataString(externalId));
            if (since != null) q.Add("since=" + Uri.EscapeDataString(since.Value.UtcDateTime.ToString("o", CultureInfo.InvariantCulture)));
            if (cursor != null) q.Add("cursor=" + Uri.EscapeDataString(cursor));
            return JsonAsync<DocumentPage>(Request(HttpMethod.Get, "documents?" + string.Join("&", q)), ct);
        }

        public async Task<ClinicSignDocument?> FindByExternalIdAsync(string externalId, CancellationToken ct = default) =>
            (await ListDocumentsAsync(externalId: externalId, limit: 1, ct: ct).ConfigureAwait(false)).Items.FirstOrDefault();

        /// <summary>PDF firmado (PAdES); comprueba su SHA-256 con el que declara el servidor.</summary>
        public async Task<byte[]> DownloadSignedPdfAsync(string id, CancellationToken ct = default)
        {
            using var res = await SendAsync(Request(HttpMethod.Get, $"documents/{Uri.EscapeDataString(id)}/signed-pdf"), ct).ConfigureAwait(false);
            var pdf = await res.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
            if (res.Headers.TryGetValues("X-Signed-Pdf-Sha256", out var values))
            {
                using var sha = SHA256.Create();
                var actual = string.Concat(sha.ComputeHash(pdf).Select(b => b.ToString("x2", CultureInfo.InvariantCulture)));
                if (!string.Equals(actual, values.First(), StringComparison.OrdinalIgnoreCase))
                    throw new ClinicSignApiException(HttpStatusCode.BadGateway, "HASH_MISMATCH", "El PDF recibido no coincide con su huella SHA-256.");
            }
            return pdf;
        }

        public Task<ClinicSignDocument> CancelDocumentAsync(string id, CancellationToken ct = default) =>
            JsonAsync<ClinicSignDocument>(Request(HttpMethod.Post, $"documents/{Uri.EscapeDataString(id)}/cancel"), ct);

        public Task<List<ClinicSignWebhook>> ListWebhooksAsync(CancellationToken ct = default) =>
            JsonAsync<List<ClinicSignWebhook>>(Request(HttpMethod.Get, "webhooks"), ct);

        public Task<CreatedWebhook> CreateWebhookAsync(string url, IEnumerable<string> events, CancellationToken ct = default)
        {
            var body = new StringContent(JsonSerializer.Serialize(new { url, events }, Json), Encoding.UTF8, "application/json");
            return JsonAsync<CreatedWebhook>(Request(HttpMethod.Post, "webhooks", body), ct);
        }

        public async Task DeleteWebhookAsync(string id, CancellationToken ct = default)
        {
            using var _ = await SendAsync(Request(HttpMethod.Delete, "webhooks/" + Uri.EscapeDataString(id)), ct).ConfigureAwait(false);
        }
    }

    /// <summary>Verificación de los avisos (webhooks) en el sistema que los recibe.</summary>
    public static class ClinicSignWebhookVerifier
    {
        /// <summary>
        /// Comprueba X-ClinicSign-Signature = v1=HMAC-SHA256(secreto, "{timestamp}.{cuerpo}") y que X-ClinicSign-Timestamp no tenga más de
        /// <paramref name="toleranceSeconds"/>. Use el cuerpo exacto recibido. Descarte duplicados por payload.Id (X-ClinicSign-Delivery).
        /// </summary>
        public static WebhookPayload Verify(string rawBody, string? signatureHeader, string? timestampHeader, string secret, int toleranceSeconds = 300)
        {
            if (!long.TryParse(timestampHeader, NumberStyles.Integer, CultureInfo.InvariantCulture, out var ts))
                throw new InvalidOperationException("Falta X-ClinicSign-Timestamp");
            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (Math.Abs(now - ts) > toleranceSeconds) throw new InvalidOperationException("Aviso demasiado antiguo (o reloj desfasado)");

            using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
            var mac = hmac.ComputeHash(Encoding.UTF8.GetBytes($"{ts}.{rawBody}"));
            var expected = Encoding.ASCII.GetBytes("v1=" + string.Concat(mac.Select(b => b.ToString("x2", CultureInfo.InvariantCulture))));
            var received = Encoding.ASCII.GetBytes(signatureHeader ?? "");
            if (!CryptographicOperations.FixedTimeEquals(expected, received)) throw new InvalidOperationException("Firma del webhook no válida");

            return JsonSerializer.Deserialize<WebhookPayload>(rawBody) ?? throw new InvalidOperationException("Cuerpo vacío");
        }
    }
}
