# Protección de `main`: checks que hay que marcar como obligatorios

En el plan gratuito no se puede configurar (repositorio privado: sin protección de ramas ni rulesets). Con un plan de pago de la cuenta (GitHub Pro o Team) sí: en *Settings → Branches → Branch protection rule* (o en un ruleset) para `main` marque como obligatorios estos checks de `.github/workflows/ci.yml`. El nombre del check es el `name:` del job, tal cual:

| Qué garantiza | Check obligatorio (nombre exacto) |
| --- | --- |
| Qué jobs hacen falta, shellcheck y tests de los scripts, sintaxis y tests del agente Windows, y tipos y compilación de los SDK | `Filtro y comprobaciones rápidas (scripts, agente, SDK)` |
| Tipos, lint y tests del backend | `Backend (tsc, lint, jest, audit)` |
| Tipos, lint, tests y compilación de la tablet | `Frontend (tsc, lint, vitest, build, audit)` |
| Tests del motor PDF | `Motor PDF (pytest, pip-audit)` |
| Tests de la herramienta del custodio | `Herramienta del custodio (pytest)` |
| Licencias (T-00.5) | `Licencias (producción y desarrollo)` |
| Las imágenes se construyen | `Imágenes Docker (build)` |

No marque `E2E (Playwright)`: es manual (`workflow_dispatch`) y en una PR queda omitido. El E2E de humo de cada PR llegará con T-09.3, con su propio check; añádalo entonces a esta tabla. Los tipos, el lint y los tests van dentro de cada job (no hay un check por paso). Si renombra un job, actualice esta lista; un check obligatorio que ya no existe bloquea todas las PR. Con la protección activa, el check solo pasa si la CI del último commit de la PR está en verde.

**Jobs omitidos por el filtro.** El primer job (`changes`, con `scripts/ci-changes.sh`) solo lanza los jobs de las partes que cambian; los demás salen como omitidos («skipped»), y GitHub cuenta un check omitido como superado. Por eso `Filtro y comprobaciones rápidas (scripts, agente, SDK)` debe ser obligatorio: si falla él, el resto se omite y, sin ese check, la PR parecería en verde. La ejecución semanal (lunes) y la manual lo ejecutan todo.

**PR en borrador.** No ejecutan nada (todos los checks salen omitidos). Un borrador no se puede fusionar; al marcarla *Ready for review* la CI corre con normalidad.
