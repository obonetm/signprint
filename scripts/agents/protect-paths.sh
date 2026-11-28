#!/usr/bin/env bash
# Hook PreToolUse: bloquea la edición de secretos, volúmenes, certificados y claves reales.
set -euo pipefail
file=$(jq -r '.tool_input.file_path // .tool_input.path // empty')
[ -z "$file" ] && exit 0
case "$file" in
  */tests/pki/*|*/e2e-tests/fixtures/*) exit 0 ;;
esac
if [[ "$file" =~ (^|/)(secrets|volumes)/ ]] || [[ "$file" =~ (\.env$|\.p12$|\.pfx$|\.key$|license\.key$|\.db$) ]]; then
  echo "Ruta protegida: $file. Los agentes no editan secretos, volúmenes ni claves (AGENTS.md)." >&2
  exit 2
fi
exit 0
