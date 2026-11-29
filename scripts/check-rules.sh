#!/usr/bin/env bash
# Reglas de AGENTS.md que una máquina puede comprobar sobre el diff de una PR.
#
# Uso: scripts/check-rules.sh [base [cabeza]]     (por defecto HEAD^1 y HEAD: el commit de fusión de la PR)
#
# Falla (código 1) si las líneas añadidas contienen:
#   - tests desactivados: skip, only, fixme, xit, xfail…
#   - `@ts-ignore`, `@ts-nocheck` o `# type: ignore` sin «justificado:» en la misma línea
# Avisa (sin fallar) si:
#   - cambia docs/contracts/ y la PR no toca ningún ADR (docs/adr/)
#   - la PR añade más de una migración de Prisma
#   - se borra un archivo de tests o se añade un `eslint-disable`/`noqa`
# Ya los cubren tests propios (no se repiten aquí): escrituras de estado fuera de documentState.ts
# (t00-6-document-state.test.ts) y fugas entre departamentos por la RLS (t02-3c-tenant-leak.test.ts).
set -euo pipefail

BASE="${1:-HEAD^1}"
HEAD_REF="${2:-HEAD}"
fails=0

error() { echo "::error::$1"; fails=$((fails + 1)); }
warning() { echo "::warning::$1"; }

# Líneas añadidas en los archivos que casan con los patrones: «archivo:línea:texto»
added() {
  git diff -U0 --no-color --diff-filter=AM "$BASE" "$HEAD_REF" -- "$@" | awk '
    /^\+\+\+ b\// { file = substr($0, 7); next }
    /^@@/ { match($0, /\+[0-9]+/); n = substr($0, RSTART + 1, RLENGTH - 1) + 0; next }
    /^\+/ { print file ":" n ":" substr($0, 2); n++ }'
}

changed() { git diff --name-only --no-color "$BASE" "$HEAD_REF" -- "$@"; }

TESTS=('*.test.ts' '*.test.tsx' '*.spec.ts' '*test_*.py' '*_test.py' '*conftest.py')
CODE=('*.ts' '*.tsx' '*.js' '*.mjs' '*.py')

# Cuerpo de la regla: lo que sigue a «archivo:línea:», con el inicio de línea o un carácter que no sea de palabra delante
SKIPS="(it|test|describe|suite)\\.(skip|only|fixme|skipIf)([^A-Za-z0-9_]|$)"
SKIPS="$SKIPS|(xit|xtest|xdescribe|fit|fdescribe)\\("
SKIPS="$SKIPS|pytest\\.(mark\\.)?(skip|skipif|xfail)([^A-Za-z0-9_]|$)|unittest\\.skip"
PREFIX='^[^:]+:[0-9]+:(.*[^A-Za-z0-9_.])?'

# Una expresión inválida haría que grep fallara y la regla pasara en silencio: se comprueba antes de usarlas
for re in "${PREFIX}(${SKIPS})" '@ts-ignore|@ts-nocheck|type: *ignore' 'eslint-disable|# *noqa'; do
  rc=0
  grep -Eq "$re" <<<"" || rc=$?
  if [[ "$rc" -gt 1 ]]; then
    echo "check-rules: expresión regular inválida: $re" >&2
    exit 2
  fi
done

while IFS= read -r hit; do
  [[ -n "$hit" ]] || continue
  error "Test desactivado (AGENTS.md, «Prohibido»): ${hit%%:*}:$(cut -d: -f2 <<<"$hit")"
done < <(added "${TESTS[@]}" | grep -E "${PREFIX}(${SKIPS})" || true)

while IFS= read -r hit; do
  [[ -n "$hit" ]] || continue
  [[ "$hit" == *"justificado:"* ]] && continue
  error "Supresión de tipos sin «justificado:» en la misma línea (AGENTS.md, «Prohibido»): ${hit%%:*}:$(cut -d: -f2 <<<"$hit")"
done < <(added "${CODE[@]}" | grep -E '@ts-ignore|@ts-nocheck|type: *ignore' || true)

while IFS= read -r hit; do
  [[ -n "$hit" ]] || continue
  warning "Relaja el lint (eslint-disable/noqa): ${hit%%:*}:$(cut -d: -f2 <<<"$hit"). Justifícalo en la PR."
done < <(added "${CODE[@]}" | grep -E 'eslint-disable|# *noqa' || true)

while IFS= read -r f; do
  [[ -n "$f" ]] || continue
  warning "Se borra un archivo de tests: $f. Justifícalo en la PR."
done < <(git diff --name-only --no-color --diff-filter=D "$BASE" "$HEAD_REF" -- "${TESTS[@]}")

contracts=$(changed 'docs/contracts/' ':!docs/contracts/README.md' | head -1)
adr=$(changed 'docs/adr/' ':!docs/adr/README.md' ':!docs/adr/0000-plantilla.md' | head -1)
if [[ -n "$contracts" && -z "$adr" ]]; then
  warning "Cambia docs/contracts/ ($contracts) y la PR no toca ningún ADR. Los contratos exigen un ADR aceptado."
fi

migrations=$(git diff --name-only --no-color --diff-filter=A "$BASE" "$HEAD_REF" -- 'backend/prisma/migrations/' \
  | awk -F/ 'NF >= 5 { print $4 }' | sort -u | wc -l | tr -d ' ')
if [[ "$migrations" -gt 1 ]]; then
  warning "La PR añade $migrations migraciones; AGENTS.md recomienda una por PR."
fi

if [[ "$fails" -gt 0 ]]; then
  echo "check-rules: $fails regla(s) incumplida(s)." >&2
  exit 1
fi
echo "check-rules: sin incumplimientos."
