# Tests del backend (jest)

Cada archivo empieza por el identificador de lo que prueba. Como los identificadores vienen de documentos distintos y
algunos se repiten (por ejemplo, C1 es un hallazgo de seguridad y también una funcionalidad), la carpeta dice de qué
documento es:

| Carpeta | Identificadores | Dónde se definen |
| --- | --- | --- |
| `security/` | C1–C4, H1–H8, M1–M11, L7–L9, B1–B6 (`f5-b…`, `b6-…`) | [Auditoría de seguridad](../../../docs/SECURITY_AUDIT.md) |
| `code-audit/` | `aud-fase…`, CFG, Q, SEC, ROB, SPA, DUP | Auditoría de código inicial (`AUDITORIA.md`), retirada: `git show 949a08c:docs/archivo/AUDITORIA.md` |
| `features/` | A1–F7 | Anexo de [FUNCIONALIDADES.md](../../../docs/FUNCIONALIDADES.md) |
| `plan/` | T-xx.y | Plan de remediación (retirado; en el historial de git). Lo pendiente: [PENDIENTES.md](../../../docs/PENDIENTES.md) |
| `contracts/` | — | [Contratos](../../../docs/contracts/README.md): JSON Schema y OpenAPI |

Los archivos de la raíz son la infraestructura común: BD PostgreSQL por archivo (`global-setup.ts`, `test-db.ts`,
`pg-test-utils.ts`), entorno (`setup-env.ts`), ayudantes (`helpers.ts`, `biometric-helpers.ts`) y la PKI de prueba
(`test-pki.ts`). Un test nuevo va en la carpeta que mejor encaje, con un nombre descriptivo: no se crean identificadores nuevos.
