#!/usr/bin/env bash
# Hook Stop/SubagentStop: no dejar terminar con trabajo sin commit en una rama de tarea.
set -uo pipefail
input=$(cat)
# Evita bucles: si el hook ya forzó una continuación, deja parar.
[ "$(echo "$input" | jq -r '.stop_hook_active // false')" = "true" ] && exit 0
branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")
case "$branch" in pd-*) ;; *) exit 0 ;; esac
if [ -n "$(git status --porcelain)" ]; then
  echo "Hay cambios sin commit en $branch. Haz punto de control: commit wip, push y actualiza docs/agents/state/<ID>.md con el Siguiente paso." >&2
  exit 2
fi
exit 0
