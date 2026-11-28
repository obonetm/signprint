#!/usr/bin/env bash
# Bucle del orquestador con espera automática al límite de uso.
# Uso: tmux new -s agentes './scripts/agents/run-orchestrator.sh'
set -uo pipefail
ROOT=$(git rev-parse --show-toplevel); cd "$ROOT" || exit 1
ESTADO="$ROOT/.agents-estado"
LOGS="$ROOT/.agents-logs"; mkdir -p "$LOGS"
PROMPT="Ejecuta una ronda del orquestador según AGENTS.md y docs/PLAN_REMEDIACION.md. Relee $ESTADO/docs/agents/BACKLOG.md y los diarios antes de actuar. Si alguna tarea quedó interrumpida (en_curso sin PR), reanúdala desde su Siguiente paso."
FALLOS=0
# GNU date (en macOS, gdate de coreutils) para interpretar la hora de fin del límite de uso
DATE_CMD=$(command -v gdate || command -v date)

[ -d "$ESTADO" ] || git worktree add "$ESTADO" agents/estado

while true; do
  git -C "$ESTADO" pull --quiet --rebase || true
  if grep -q '^ESTADO_GLOBAL: TERMINADO' "$ESTADO/docs/agents/BACKLOG.md" 2>/dev/null; then
    echo "[$(date '+%F %T')] Backlog terminado."; exit 0
  fi

  OUT="$LOGS/ronda-$(date +%Y%m%d-%H%M%S).json"
  claude -p "$PROMPT" --agent orquestador --permission-mode acceptEdits \
         --output-format json > "$OUT" 2>&1
  CODE=$?

  # 1) Límite de uso: esperar al restablecimiento y continuar.
  if grep -qiE 'usage limit|session limit|weekly limit|limit reached|hit your .*limit' "$OUT"; then
    HORA=$(grep -oiE 'resets? (at )?[^".]{1,40}' "$OUT" | head -1 | sed -E 's/^resets? (at )?//I; s/\(.*\)//')
    ESPERA=1800
    if [ -n "$HORA" ] && OBJ=$("$DATE_CMD" -d "$HORA" +%s 2>/dev/null); then
      AHORA=$(date +%s); [ "$OBJ" -le "$AHORA" ] && OBJ=$((OBJ + 86400))
      ESPERA=$((OBJ - AHORA + 180))
    fi
    echo "[$(date '+%F %T')] Límite de uso alcanzado. Reanudo en $((ESPERA / 60)) min."
    sleep "$ESPERA"; FALLOS=0; continue
  fi

  # 2) Otro error: reintentar con espera creciente; a los 3 fallos, avisar a una persona.
  if [ "$CODE" -ne 0 ]; then
    FALLOS=$((FALLOS + 1))
    if [ "$FALLOS" -ge 3 ]; then
      gh issue create --label necesita-humano \
        --title "Orquestador detenido tras 3 errores seguidos" --body-file "$OUT"
      exit 1
    fi
    sleep $((300 * FALLOS)); continue
  fi
  FALLOS=0

  # 3) Ronda correcta: decidir cuándo lanzar la siguiente.
  RES=$(jq -r '.result // empty' "$OUT" 2>/dev/null)
  case "$RES" in
    *"ESTADO: TERMINADO"*)        echo "Terminado."; exit 0 ;;
    *"ESTADO: ESPERANDO_HUMANO"*) sleep 3600 ;;   # revisar cada hora si una persona desbloqueó algo
    *)                            sleep 60 ;;
  esac
done
