# Paquete de arranque — Plan de remediación con Claude Code

Este paquete lleva el plan del documento a un repositorio listo para que los agentes de Claude Code trabajen solos. Contiene:

| Ruta | Qué es |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | Reglas que cargan todos los agentes en cada sesión |
| `.claude/agents/` | Los 10 agentes (orquestador + 9 especialistas) |
| `.claude/settings.json` | Permisos, rutas protegidas y hooks |
| `scripts/agents/` | Bucle del orquestador y hooks |
| `docs/PLAN_REMEDIACION.md` | El plan completo con el backlog al final |
| `docs/agents/BACKLOG.md` | Estado inicial de las 98 tareas |
| `docs/agents/state/_PLANTILLA.md` | Plantilla del diario de cada tarea |
| `maquina/` | Ajustes para la máquina donde corren los agentes (no van al repo) |

## 1. Requisitos

- Una máquina Linux siempre encendida (VM o servidor de desarrollo, no un portátil que se suspende) **sin datos reales de pacientes ni secretos de producción**.
- Instalado en esa máquina: Git, Docker con Compose, Node 22, Python 3.11, `jq`, `tmux` y la CLI de GitHub `gh` (`gh auth login` con permiso para crear PR e issues).
- Claude Code instalado y con sesión iniciada (`claude` y luego `/login`). Siga el método de instalación de la documentación oficial.
- Zona horaria de la máquina en la suya (`sudo timedatectl set-timezone Europe/Madrid`): el script calcula la hora de restablecimiento del límite con ella.

## 2. Copiar el paquete al repositorio

```bash
cd ~/ruta/al/repositorio          # el repo de Clinical Print Sign, ya clonado
git checkout main && git pull
git checkout -b pd-00/bootstrap
unzip ~/Descargas/clinical-print-sign-agentes.zip -d /tmp/kit
cp -r /tmp/kit/.claude /tmp/kit/scripts /tmp/kit/docs /tmp/kit/AGENTS.md .
```

- Si el repo **ya tiene** `CLAUDE.md`, no lo sustituya: añada al principio la línea `@AGENTS.md`. Si no lo tiene: `cp /tmp/kit/CLAUDE.md .`
- Añada al `.gitignore` las líneas de `maquina/gitignore-anadir.txt`:

```bash
cat /tmp/kit/maquina/gitignore-anadir.txt >> .gitignore
chmod +x scripts/agents/*.sh
```

## 3. Ajustes de la máquina (una vez)

Active la continuación automática al llegar al límite de uso. Si `~/.claude/settings.json` no existe, cópielo; si existe, añada la clave a mano:

```bash
mkdir -p ~/.claude
[ -f ~/.claude/settings.json ] || cp /tmp/kit/maquina/claude-user-settings.json ~/.claude/settings.json
```

Compruébelo después dentro de Claude Code con `/config` (opción *Continue automatically at usage limit*). Si su versión usa otro nombre, actívela desde ahí.

## 4. Preparar GitHub (una vez)

```bash
for l in agente seguridad esquema necesita-humano fase-m1 fase-0 fase-1 fase-2 fase-3; do gh label create "$l" --force; done
```

En la web de GitHub, *Settings → Branches* (o *Rules*): proteja `main` exigiendo PR, CI en verde y prohibiendo el push directo. No proteja `agents/estado`.

## 5. Subir el paquete

```bash
git add -A
git commit -m "pd-00: paquete de arranque de agentes"
git push -u origin pd-00/bootstrap
gh pr create --fill --label agente --label fase-m1
```

Revise el PR y fusiónelo usted (es una tarea humana, H-00).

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
