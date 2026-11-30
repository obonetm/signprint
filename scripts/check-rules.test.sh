#!/usr/bin/env bash
# Tests de scripts/check-rules.sh: crean un repositorio temporal, añaden un commit y comprueban el resultado.
set -euo pipefail

SCRIPT="$(cd "$(dirname "$0")" && pwd)/check-rules.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
fails=0

git -C "$TMP" init -q
git -C "$TMP" config user.email t@example.com
git -C "$TMP" config user.name t
mkdir -p "$TMP/backend/src" "$TMP/docs/contracts" "$TMP/docs/adr" "$TMP/backend/prisma/migrations"
echo "base" >"$TMP/README.md"
echo "it('x', () => {});" >"$TMP/backend/src/a.test.ts"
git -C "$TMP" add -A && git -C "$TMP" commit -q -m base

# Uso: expect <código esperado> <texto esperado en la salida> <archivo> <contenido> [<archivo> <contenido>]...
expect() {
  local want="$1" text="$2" out code=0
  shift 2
  git -C "$TMP" reset -q --hard HEAD
  git -C "$TMP" clean -qfd
  while [[ $# -ge 2 ]]; do
    mkdir -p "$TMP/$(dirname "$1")"
    printf '%s\n' "$2" >"$TMP/$1"
    shift 2
  done
  git -C "$TMP" add -A && git -C "$TMP" commit -q -m case
  out=$(cd "$TMP" && "$SCRIPT" HEAD^1 HEAD 2>&1) || code=$?
  if [[ "$code" != "$want" || "$out" != *"$text"* ]]; then
    echo "FALLO: esperado código $want con «$text»; obtenido $code:" >&2
    echo "$out" >&2
    fails=$((fails + 1))
  fi
  git -C "$TMP" reset -q --hard HEAD^1
}

expect 0 "sin incumplimientos" README.md "cambio de documentación"
expect 1 "Test desactivado" backend/src/b.test.ts "it.skip('x', () => {});"
expect 1 "Test desactivado" backend/src/b.test.ts "describe.only('x', () => {});"
expect 1 "Test desactivado" backend/src/b.test.ts "xit('x', () => {});"
expect 1 "Test desactivado" tests/test_x.py "@pytest.mark.xfail"
expect 0 "sin incumplimientos" backend/src/b.test.ts "const skipped = 1; // it.skipping no es skip"
expect 1 "Supresión de tipos" backend/src/c.ts "// @ts-ignore"
expect 1 "Supresión de tipos" engine/c.py "x = f()  # type: ignore"
expect 0 "sin incumplimientos" backend/src/c.ts "// @ts-ignore justificado: la librería no tipa X"
expect 0 "Relaja el lint" backend/src/c.ts "// eslint-disable-next-line no-console"
expect 0 "no toca ningún ADR" docs/contracts/openapi.json "{}"
expect 0 "sin incumplimientos" docs/contracts/openapi.json "{}" docs/adr/0100-x.md "# ADR"
# Varias migraciones en una PR ya se permiten (una PR por bloque): sin aviso
expect 0 "sin incumplimientos" backend/prisma/migrations/0100_a/migration.sql "-- a" backend/prisma/migrations/0101_b/migration.sql "-- b"

if [[ "$fails" -gt 0 ]]; then
  echo "$fails caso(s) fallido(s)" >&2
  exit 1
fi
echo "check-rules.test: todos los casos correctos"
