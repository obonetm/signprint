#!/usr/bin/env bash
# Chequeo de licencias de un componente (T-00.5, docs/LICENCIAS.md).
#
# Uso: scripts/check-licenses.sh <componente> [producción|desarrollo] [csv]
#   componente: backend | frontend-tablet | windows-agent | python-pdf-engine | biometric-escrow | audit-verify
#
# Requisitos: dependencias ya instaladas en el componente (npm ci / pip install -r requirements.txt en el
# entorno activo, con `pip-licenses` instalado en ese mismo entorno). Sale con código 1 si hay una licencia
# fuera de scripts/licenses/policy.json que no tenga excepción documentada.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPONENT="${1:?Falta el componente: backend | frontend-tablet | windows-agent | python-pdf-engine | biometric-escrow | audit-verify}"
SCOPE_ES="${2:-producción}"
CSV="${3:-}"
CHECKER_VERSION="4.3.0" # license-checker-rseidelsohn; se fija para que la CI sea reproducible

case "$SCOPE_ES" in
  producción | produccion | production) SCOPE=production ;;
  desarrollo | development) SCOPE=development ;;
  *) echo "Ámbito no válido: $SCOPE_ES (producción | desarrollo)" >&2; exit 2 ;;
esac

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
CSV_ARGS=()
if [ -n "$CSV" ]; then CSV_ARGS=(--csv "$(realpath -m "$CSV")"); fi

case "$COMPONENT" in
  backend | frontend-tablet | windows-agent)
    DIR="$ROOT/$COMPONENT"
    ROOT_PKG="$(node -p "require('$DIR/package.json').name + '@' + require('$DIR/package.json').version")"
    cd "$DIR"
    npx --yes "license-checker-rseidelsohn@$CHECKER_VERSION" "--$SCOPE" --json > "$TMP"
    python3 "$ROOT/scripts/licenses/check_licenses.py" --format node --input "$TMP" --component "$COMPONENT" \
      --scope "$SCOPE" --exclude "$ROOT_PKG" ${CSV_ARGS[@]+"${CSV_ARGS[@]}"}
    ;;
  python-pdf-engine | biometric-escrow | audit-verify)
    # pip-licenses solo ve el entorno activo: no distingue producción de desarrollo, así que el entorno debe
    # contener únicamente requirements.txt (no requirements-dev.txt).
    pip-licenses --format=json --from=mixed --ignore-packages pip-licenses > "$TMP"
    python3 "$ROOT/scripts/licenses/check_licenses.py" --format pip --input "$TMP" --component "$COMPONENT" \
      --scope "$SCOPE" ${CSV_ARGS[@]+"${CSV_ARGS[@]}"}
    ;;
  *)
    echo "Componente desconocido: $COMPONENT" >&2
    exit 2
    ;;
esac
