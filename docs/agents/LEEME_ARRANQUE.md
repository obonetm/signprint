# Paquete de arranque — Plan de remediación con Claude Code

Este paquete deja el repositorio listo para que los agentes de Claude Code trabajen solos. Contiene:

| Ruta | Qué es |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | Reglas que cargan todos los agentes en cada sesión |
| `.claude/agents/` | Los 10 agentes (orquestador + 9 especialistas) |
| `.claude/settings.json` | Permisos, rutas protegidas y hooks |
| `scripts/agents/` | Bucle del orquestador y hooks |
| `docs/PLAN_REMEDIACION.md` | El plan completo con el backlog al final |
| `docs/agents/BACKLOG.md` | Estado inicial de las 98 tareas |
| `docs/agents/state/_PLANTILLA.md` | Plantilla del diario de cada tarea |

## 1. Requisitos

- Una máquina Linux siempre encendida (VM o servidor de desarrollo, no un portátil que se suspende) **sin datos reales de pacientes ni secretos de producción**.
- Instalado en esa máquina: Git, Docker con Compose, Node 22, Python 3.11, `jq`, `tmux` y la CLI de GitHub `gh` (`gh auth login` con permiso para crear PR e issues).
- Claude Code instalado y con sesión iniciada (`claude` y luego `/login`). Siga el método de instalación de la documentación oficial.
- Zona horaria de la máquina en la suya (`sudo timedatectl set-timezone Europe/Madrid`): el script calcula la hora de restablecimiento del límite con ella.

## 2. Paquete instalado en el repositorio

Ya está hecho con la PR de `pd-00/bootstrap`: `AGENTS.md` y `CLAUDE.md` en la raíz, `.claude/`, `scripts/agents/` (ejecutables), `docs/PLAN_REMEDIACION.md`, `docs/agents/` y las líneas `.agents-estado/` y `.agents-logs/` en `.gitignore`. Este LEEME vive en `docs/agents/LEEME_ARRANQUE.md`.

En la máquina de los agentes basta con clonar el repositorio:

```bash
git clone git@github.com:obonetm/signprint.git && cd signprint
```

## 3. Ajustes de la máquina (una vez)

Active la continuación automática al llegar al límite de uso. Si `~/.claude/settings.json` no existe, cópielo; si existe, añada la clave a mano:

```bash
mkdir -p ~/.claude
[ -f ~/.claude/settings.json ] || echo '{ "autoContinueAtUsageLimit": true }' > ~/.claude/settings.json
```

Compruébelo después dentro de Claude Code con `/config` (opción *Continue automatically at usage limit*). Si su versión usa otro nombre, actívela desde ahí.

## 4. Preparar GitHub (una vez)

```bash
for l in agente seguridad esquema necesita-humano fase-m1 fase-0 fase-1 fase-2 fase-3; do gh label create "$l" --force; done
```

Proteger `main` (PR y CI obligatorias) exige GitHub Pro o un repositorio público. Con el plan gratuito y el repositorio privado no se puede, así que **ningún agente fusiona**: el orquestador deja las PR listas con la etiqueta `listo-para-fusionar` y las fusiona una persona (`AGENTS.md`, «Fusión»). Si en el futuro activa la protección, no proteja `agents/estado`.

La etiqueta `listo-para-fusionar` se crea sola la primera vez que el orquestador la usa.

### Protección de `main`: checks que habría que marcar como obligatorios (T-00.4)

Hoy **no se puede configurar** (repositorio privado en el plan gratuito: sin protección de ramas ni rulesets) y ningún agente debe intentarlo. Si pasa a un plan de pago o el repositorio se hace público, en *Settings → Branches → Branch protection rule* (o en un ruleset) para `main` marque como obligatorios estos checks de `.github/workflows/ci.yml`. El nombre del check es el `name:` del job, tal cual:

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

No marque `E2E (Playwright)`: es manual (`workflow_dispatch`) y en una PR queda omitido. Los tipos, el lint y los tests van dentro de cada job (no hay un check por paso), así que los cuatro primeros de la tabla son el mínimo que pide la orden de T-00.4. Si renombra un job, actualice esta lista; un check obligatorio que ya no existe bloquea todas las PR. Con la protección activa, el check solo pasa si la CI del último commit de la PR está en verde; no proteja `agents/estado`.

## 5. Fusionar el paquete

Revise la PR de `pd-00/bootstrap` y fusiónela usted (es una tarea humana, H-00).

## 6. Primera sesión, a mano y vigilada

```bash
git checkout main && git pull
claude --agent orquestador
```

Dentro de Claude Code compruebe:

- `/agents` muestra los 10 agentes.
- `/permissions` muestra las reglas de `.claude/settings.json` sin errores.
- `/config` tiene activada la continuación automática al límite de uso.

Después pegue esta orden:

```text
Ejecuta solo la tarea T-00.1 de docs/PLAN_REMEDIACION.md. Los archivos de configuración ya
están en main: compruébalos (agentes, hooks ejecutables, JSON válido, AGENTS.md cargado).
Crea la rama agents/estado desde main, ábrela como worktree en .agents-estado/, marca T-00.1
como hecha en su docs/agents/BACKLOG.md, haz commit y push en esa rama y termina con la
línea ESTADO. No empieces ninguna otra tarea.
```

Si todo va bien, pruebe una tarea pequeña también vigilada, por ejemplo:

```text
Ejecuta una ronda del orquestador, pero limita la ronda a la tarea T-00.4.
```

Mire cómo crea la rama, el diario, los puntos de control y el PR. Si algo no le encaja, corríjalo ahora en `AGENTS.md` o en el agente correspondiente.

## 7. Prueba de reanudación (recomendada)

Lance otra ronda y córtela con `Ctrl+C` a mitad de una tarea. Vuelva a lanzar `claude --agent orquestador` y compruebe que retoma la tarea desde el "Siguiente paso" de su diario sin rehacer lo ya hecho.

## 8. Dejarlo en marcha

```bash
tmux new -s agentes './scripts/agents/run-orchestrator.sh'
```

Para salir sin pararlo: `Ctrl+B` y luego `D`. Para volver a verlo: `tmux attach -t agentes`.

El script relanza el orquestador ronda a ronda. Si se agota el límite de uso, espera a la hora de restablecimiento y continúa. Si falla tres veces por otro motivo, abre un issue `necesita-humano` y se detiene.

## 9. Seguimiento diario (10-15 minutos)

- Issues con la etiqueta `necesita-humano`: preguntas y bloqueos de los agentes.
- PR que esperan revisión humana (columna Revisión con H en el backlog).
- `.agents-estado/docs/agents/INFORME.md` y `BACKLOG.md`: qué se hizo y qué queda.
- Decisiones pendientes (ADR) y tareas humanas H-01 a H-08 del final del plan.

## Notas

- La fuente de verdad del estado es `docs/agents/BACKLOG.md` en la rama `agents/estado`. La copia que queda en `main` es solo la inicial.
- Las órdenes de cada tarea están en `docs/PLAN_REMEDIACION.md`. Si cambia el plan, actualice ese archivo con un PR.
- El paquete está escrito para la versión actual de Claude Code. Si alguna opción no existe o se llama distinto en la suya, ajústela antes de dejarlo sin vigilancia.

## Opción B: ejecutar los agentes en Claude Code en la nube

En lugar de una máquina propia, cada ronda del orquestador puede ejecutarse en una sesión de Claude Code en la nube con el entorno «signprint», lanzada por una tarea programada (por ejemplo, cada 3 horas). El estado está en la rama `agents/estado`, así que cada sesión continúa donde lo dejó la anterior.

- El entorno instala las dependencias al empezar cada sesión. Docker lo arranca el propio agente (`AGENTS.md`, «Herramientas de GitHub y Docker según dónde corras»).
- En la nube no se usa `gh`: los agentes usan las herramientas de GitHub de la sesión.
- Si se agota el límite de uso, la ronda termina y la siguiente programada continúa.
- No hace falta `run-orchestrator.sh` ni `tmux`. Los pasos 1, 3, 6 a 8 de esta guía no aplican; el 4 (etiquetas) y el 9 (seguimiento) sí.
