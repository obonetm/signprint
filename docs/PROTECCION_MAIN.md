# Protección de `main`: checks que habría que marcar como obligatorios

Hoy **no se puede configurar** (repositorio privado en el plan gratuito: sin protección de ramas ni rulesets). Si pasa a un plan de pago o el repositorio se hace público, en *Settings → Branches → Branch protection rule* (o en un ruleset) para `main` marque como obligatorios estos checks de `.github/workflows/ci.yml`. El nombre del check es el `name:` del job, tal cual:

| Qué garantiza | Check obligatorio (nombre exacto) |
| --- | --- |
| Tipos, lint y tests del backend | `Backend (tsc, lint, jest, audit)` |
| Tipos, lint, tests y compilación de la tablet | `Frontend (tsc, lint, vitest, build, audit)` |
| Tests del motor PDF | `Motor PDF (pytest, pip-audit)` |
| Tests de la herramienta del custodio | `Herramienta del custodio (pytest)` |
| Sintaxis del agente Windows | `Agente Windows (sintaxis, audit)` |
| Tipos y compilación de los SDK | `SDK de la API v1 (TypeScript y .NET)` |
| Licencias (T-00.5) | `Licencias (producción y desarrollo)` |
| Scripts de instalación | `Scripts de instalación (shellcheck)` |
| Las imágenes se construyen | `Imágenes Docker (build)` |
| E2E de humo (vacío hasta T-09.3; márquelo cuando T-09.3 lo rellene) | `E2E smoke (vacío hasta T-09.3)` |

No marque `E2E (Playwright)`: es manual (`workflow_dispatch`) y en una PR queda omitido. Los tipos, el lint y los tests van dentro de cada job (no hay un check por paso), así que los cuatro primeros de la tabla son el mínimo que pide la orden de T-00.4. Si renombra un job, actualice esta lista; un check obligatorio que ya no existe bloquea todas las PR. Con la protección activa, el check solo pasa si la CI del último commit de la PR está en verde.
