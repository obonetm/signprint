#!/usr/bin/env bash
# Decide qué jobs de la CI hacen falta según los archivos que cambia una PR (.github/workflows/ci.yml, job `changes`).
#
# Uso:
#   git diff --name-only HEAD^1 HEAD | scripts/ci-changes.sh   # una ruta por línea en la entrada
#   scripts/ci-changes.sh --all                                 # todos los jobs (semanal, ejecución manual)
#   scripts/ci-changes.sh --none                                # ninguno (PR en borrador)
#
# Escribe una línea `área=true|false` por área, en el formato de $GITHUB_OUTPUT. Ante la duda ejecuta de más:
# sin archivos en la entrada, o si cambia la propia CI, todas las áreas salen a true.
#
# Las listas incluyen los archivos de fuera de cada carpeta que leen sus tests (p. ej. los tests de jest leen los
# Dockerfile, docker-compose.yml, shared/ y docs/contracts/). Si un test empieza a leer otro archivo, añádalo aquí;
# la ejecución semanal completa (lunes) descubre lo que se haya escapado.
set -euo pipefail

AREAS=(backend frontend engine escrow agent sdk licenses shell docker)

declare -A run=()
for a in "${AREAS[@]}"; do run[$a]=false; done

all_true() { for a in "${AREAS[@]}"; do run[$a]=true; done; }

print() { for a in "${AREAS[@]}"; do echo "$a=${run[$a]}"; done; }

case "${1:-}" in
  --all) all_true; print; exit 0 ;;
  --none) print; exit 0 ;;
  "") ;;
  *) echo "Uso: $0 [--all|--none] < lista de archivos" >&2; exit 2 ;;
esac

seen=0
while IFS= read -r f || [[ -n "$f" ]]; do
  [[ -z "$f" ]] && continue
  seen=1
  case "$f" in
    # La propia CI: se comprueba entera
    .github/workflows/*|scripts/ci-changes.sh|scripts/ci-changes.test.sh) all_true ;;
  esac
  case "$f" in
    backend/*|shared/*|docs/contracts/*|tests/pki/*|docker-compose.yml|.env.example|nginx-proxy.conf|setup-install.sh|\
    scripts/*|db/*|frontend-tablet/src/types/*|frontend-tablet/nginx.conf|frontend-tablet/Dockerfile|python-pdf-engine/Dockerfile)
      run[backend]=true ;;
  esac
  case "$f" in
    frontend-tablet/*|shared/*) run[frontend]=true ;;
  esac
  case "$f" in
    python-pdf-engine/*|shared/*|tests/pki/*) run[engine]=true ;;
  esac
  case "$f" in
    tools/biometric-escrow/*|tools/audit-verify/*|shared/*|tests/pki/*) run[escrow]=true ;;
  esac
  case "$f" in
    windows-agent/*) run[agent]=true ;;
  esac
  case "$f" in
    sdk/*|docs/contracts/*) run[sdk]=true ;;
  esac
  case "$f" in
    backend/package.json|backend/package-lock.json|frontend-tablet/package.json|frontend-tablet/package-lock.json|\
    windows-agent/package.json|windows-agent/package-lock.json|python-pdf-engine/requirements*.txt|\
    tools/biometric-escrow/requirements*.txt|tools/audit-verify/requirements*.txt|sdk/*|scripts/check-licenses.sh|scripts/licenses/*)
      run[licenses]=true ;;
  esac
  case "$f" in
    *.sh|scripts/*) run[shell]=true ;;
  esac
  # Imágenes: solo lo que puede romper su construcción sin que lo detecten los otros jobs. El código lo compilan ya
  # `tsc` (backend) y `npm run build` (tablet) con las mismas dependencias; el motor solo instala requirements.txt.
  case "$f" in
    */Dockerfile|*/.dockerignore|docker-compose.yml|nginx-proxy.conf|db/*|\
    backend/package.json|backend/package-lock.json|backend/prisma/*|backend/tsconfig.json|backend/keys/*|\
    frontend-tablet/package.json|frontend-tablet/package-lock.json|frontend-tablet/nginx.conf|\
    python-pdf-engine/requirements*.txt)
      run[docker]=true ;;
  esac
done

# Sin lista de archivos no se sabe qué cambió: se ejecuta todo
[[ "$seen" -eq 0 ]] && all_true

print
