#!/usr/bin/env bash
# Tests de scripts/ci-changes.sh (los ejecuta el job «Scripts de instalación (shellcheck)» de la CI).
set -euo pipefail

SCRIPT="$(dirname "$0")/ci-changes.sh"
fails=0

# Uso: expect "<archivos separados por espacios>" "<áreas a true separadas por espacios>"
expect() {
  local files="$1" want="$2" got
  got=$(tr ' ' '\n' <<<"$files" | "$SCRIPT" | awk -F= '$2=="true"{print $1}' | sort | xargs)
  want=$(tr ' ' '\n' <<<"$want" | sort | xargs)
  if [[ "$got" != "$want" ]]; then
    echo "FALLO: [$files] → esperado [$want], obtenido [$got]" >&2
    fails=$((fails + 1))
  fi
}

ALL="backend frontend engine escrow agent sdk licenses shell docker"

# Solo documentación: ningún job
expect "docs/PENDIENTES.md README.md AGENTS.md" ""
# Los contratos sí: los leen los tests del backend y los SDK
expect "docs/contracts/openapi.yaml" "backend sdk"
# El código no reconstruye las imágenes: lo compilan los jobs de cada componente
expect "backend/src/app.ts" "backend"
expect "frontend-tablet/src/App.tsx" "frontend"
expect "python-pdf-engine/main.py" "engine"
expect "tools/biometric-escrow/escrow.py" "escrow"
expect "tools/audit-verify/audit_verify.py" "escrow"
expect "windows-agent/agent.js" "agent"
expect "sdk/typescript/src/index.ts" "sdk licenses"
# Archivos de fuera que leen los tests del backend
expect "frontend-tablet/nginx.conf" "backend frontend docker"
expect "frontend-tablet/src/types/index.ts" "backend frontend"
expect "python-pdf-engine/Dockerfile" "backend engine docker"
expect "docker-compose.yml" "backend docker"
expect ".env.example" "backend"
# Vectores compartidos y PKI de prueba
expect "shared/contract-vectors.json" "backend frontend engine escrow"
expect "tests/pki/generate.py" "backend engine escrow"
# Dependencias: licencias
expect "backend/package-lock.json" "backend licenses docker"
expect "python-pdf-engine/requirements.txt" "engine licenses docker"
# Lo que copian o usan los Dockerfile sí reconstruye las imágenes
expect "backend/prisma/schema.prisma" "backend docker"
expect "backend/prisma/seed.ts" "backend docker"
expect "frontend-tablet/.dockerignore" "frontend docker"
expect "nginx-proxy.conf" "backend docker"
# Imagen de PostgreSQL con pgBackRest (T-02.5b)
expect "db/Dockerfile" "backend docker"
expect "db/healthcheck.sh" "backend shell docker"
expect "tools/biometric-escrow/requirements.txt" "escrow licenses"
expect "tools/audit-verify/requirements.txt" "escrow licenses"
# Scripts
expect "scripts/backup.sh" "backend shell"
expect "setup-install.sh" "backend shell"
# La propia CI, o sin archivos: todo
expect ".github/workflows/ci.yml" "$ALL"
expect "scripts/ci-changes.sh" "$ALL"
expect "" "$ALL"
# Varios archivos suman áreas
expect "windows-agent/agent.js docs/README.md sdk/dotnet/ClinicSign.Client/Client.cs" "agent sdk licenses"

# --all: todo
got=$("$SCRIPT" --all | awk -F= '$2=="true"{print $1}' | sort | xargs)
want=$(tr ' ' '\n' <<<"$ALL" | sort | xargs)
[[ "$got" == "$want" ]] || { echo "FALLO: --all → [$got]" >&2; fails=$((fails + 1)); }

# --none: nada (PR en borrador)
got=$("$SCRIPT" --none | awk -F= '$2=="true"{print $1}' | xargs)
[[ -z "$got" ]] || { echo "FALLO: --none → [$got]" >&2; fails=$((fails + 1)); }
# Opción desconocida: error
if "$SCRIPT" --otra </dev/null >/dev/null 2>&1; then echo "FALLO: --otra no da error" >&2; fails=$((fails + 1)); fi

if [[ "$fails" -gt 0 ]]; then
  echo "$fails fallo(s)" >&2
  exit 1
fi
echo "ci-changes: todos los casos en verde"
