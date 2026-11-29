#!/usr/bin/env bash
# Pruebas de carga k6 de ClinicSign (T-00.9). Arranca el stack como el job E2E de la CI (PostgreSQL 16 efímero en
# Docker, backend compilado y motor PDF con uvicorn, sin docker compose), con secretos efímeros y una TSA local
# con latencia añadida, lanza los escenarios de e2e-tests/load/scenarios/ y apaga todo.
#
#   ./run.sh up                 arranca TSA simulada, motor y backend (datos de demostración)
#   ./run.sh down               apaga el stack y borra lo que `up` creó
#   ./run.sh run <escenario>    lanza un escenario contra el stack ya arrancado (ver `./run.sh list`)
#   ./run.sh all                up + todos los escenarios de la línea base + down
#   ./run.sh list              escenarios disponibles
#
# Todo lo de la ejecución (secretos, licencia de prueba, p12, registros, resultados) va a LOAD_RUN_DIR, fuera
# del repositorio. Nada de esto se versiona. Detalles y variables: e2e-tests/load/README.md.
set -euo pipefail

LOAD_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$LOAD_DIR/../.." && pwd)
RUN_DIR=${LOAD_RUN_DIR:-${TMPDIR:-/tmp}/clinicsign-load}
PYTHON=${LOAD_PYTHON:-python3}
TSA_LATENCY_MS=${TSA_LATENCY_MS:-300}
BACKEND_PORT=${LOAD_BACKEND_PORT:-3000}
ENGINE_PORT=${LOAD_ENGINE_PORT:-8000}
# B-T: sello de la TSA simulada. B-LT (el valor por defecto en producción) necesita la revocación de las URL OCSP y CRL
# de la PKI de prueba (pki.clinicsign.test), que aquí no existen: se mediría un fallo, no el sellado. Por lo mismo el
# motor no consulta en red (PADES_ALLOW_FETCHING=false) y la autovalidación comprueba la confianza con tests/pki
PADES_LEVEL=${LOAD_PADES_LEVEL:-B-T}
PG_PORT=${LOAD_PG_PORT:-55433}
PG_CONTAINER=${LOAD_PG_CONTAINER:-clinicsign-load-pg}
PG_IMAGE=${LOAD_PG_IMAGE:-postgres:16-alpine}
BASE_URL=${BASE_URL:-http://127.0.0.1:${BACKEND_PORT}}
K6_IMAGE=${K6_IMAGE:-grafana/k6:latest}
PID_FILE="$RUN_DIR/pids"
CREATED_FILE="$RUN_DIR/created-paths"
RESULTS_DIR="$RUN_DIR/results"
DATA_DIR="$RUN_DIR/datos"

# Escenarios de la línea base, en el orden en que se ejecutan con `all`
SCENARIOS=(pdf-a-tablet firma-sellado tablets-websocket carga-sostenida)

log() { printf '[load] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

list_scenarios() { printf '%s\n' "${SCENARIOS[@]}"; }

# ── Comprobaciones ──────────────────────────────────────────────────────────
need() { command -v "$1" >/dev/null 2>&1 || die "Falta '$1' en el PATH."; }

# Rutas que `up` crea dentro del repositorio (todas ignoradas por git). Si ya existen, pueden ser datos reales
# de desarrollo: no se pisan ni se borran.
guard_paths() {
  local p
  for p in backend/license.key backend/uploads; do
    [ ! -e "$REPO_ROOT/$p" ] || die "Ya existe $p: podría ser una instalación de desarrollo con datos. Muévalo o bórrelo a mano y repita."
  done
}

# ── Arranque ────────────────────────────────────────────────────────────────
wait_http() { # url, segundos
  local url=$1 deadline=$((SECONDS + $2))
  until curl -fsS -o /dev/null "$url" 2>/dev/null; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 1
  done
}

wait_file() { # archivo, segundos
  local f=$1 deadline=$((SECONDS + $2))
  until [ -s "$f" ]; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 0.5
  done
}

cmd_up() {
  need node; need npm; need openssl; need curl; need docker; need "$PYTHON"
  [ ! -e "$PID_FILE" ] || die "Ya hay un stack arrancado ($PID_FILE). Ejecute './run.sh down' antes."
  guard_paths
  ! docker container inspect "$PG_CONTAINER" >/dev/null 2>&1 || die "Ya existe el contenedor $PG_CONTAINER. Bórrelo (docker rm -f $PG_CONTAINER) y repita."

  mkdir -p "$RUN_DIR" "$RESULTS_DIR"
  chmod 700 "$RUN_DIR"
  : >"$PID_FILE"
  : >"$CREATED_FILE"

  # Secretos efímeros: solo existen en el entorno de estos procesos (nunca en un archivo versionado ni en ./secrets)
  local jwt superadmin crypto engine_key cert_pass pg_pass database_url
  pg_pass=$(openssl rand -hex 24)
  jwt=$(openssl rand -hex 32)
  superadmin=$(openssl rand -hex 32)
  crypto=$(openssl rand -hex 32)
  engine_key=$(openssl rand -hex 32)
  cert_pass=$(openssl rand -hex 16)

  # 0. PDF y firma SINTÉTICOS (nunca datos reales) con los que suben y firman los escenarios
  "$PYTHON" "$LOAD_DIR/tools/generar_datos.py" --out-dir "$DATA_DIR" >"$RUN_DIR/datos.log" 2>&1 \
    || die "No se pudieron generar los datos de prueba (ver $RUN_DIR/datos.log)."

  # 1. TSA simulada (HTTPS, 300 ms) y certificado de sellado de la PKI de prueba
  log "Arrancando la TSA simulada (${TSA_LATENCY_MS} ms)..."
  LOAD_ENGINE_CERT_PASSWORD=$cert_pass "$PYTHON" "$LOAD_DIR/tools/tsa_simulada.py" \
    --run-dir "$RUN_DIR" --latency-ms "$TSA_LATENCY_MS" >"$RUN_DIR/tsa.log" 2>&1 &
  echo "tsa=$!" >>"$PID_FILE"
  wait_file "$RUN_DIR/tsa_url" 60 || die "La TSA simulada no arrancó (ver $RUN_DIR/tsa.log)."
  local tsa_url
  tsa_url=$(cat "$RUN_DIR/tsa_url")

  # 2. Motor PDF: sella con department-seal y pide el sello de tiempo a la TSA simulada (política strict:
  #    si la TSA falla, se ve como error y no como sello «silenciosamente» omitido). ENVIRONMENT=development: el
  #    certificado es de la PKI de prueba de tests/pki, que el motor rechaza en producción (issue #7)
  log "Arrancando el motor PDF..."
  (
    cd "$REPO_ROOT/python-pdf-engine"
    ENVIRONMENT=development ENGINE_API_KEY=$engine_key ENGINE_CERT_FILE="$RUN_DIR/engine-seal.p12" ENGINE_CERT_PASSWORD=$cert_pass \
      ENABLE_TSA=true TSA_URLS=$tsa_url TSA_POLICY=strict PADES_LEVEL="$PADES_LEVEL" \
      PADES_TRUST_ROOTS_FILE="$REPO_ROOT/tests/pki/generated/trust-roots.pem" PADES_ALLOW_FETCHING=false \
      exec "$PYTHON" "$LOAD_DIR/tools/motor_con_tsa_local.py" --bundle-out "$RUN_DIR/ca-bundle.pem" \
        --host 127.0.0.1 --port "$ENGINE_PORT"
  ) >"$RUN_DIR/engine.log" 2>&1 &
  echo "motor=$!" >>"$PID_FILE"
  wait_http "http://127.0.0.1:${ENGINE_PORT}/health" 90 || die "El motor no arrancó (ver $RUN_DIR/engine.log)."

  # 3. PostgreSQL 16 efímero (como el servicio postgres del job E2E de la CI): solo en 127.0.0.1, sin volumen
  log "Arrancando PostgreSQL ($PG_IMAGE en 127.0.0.1:$PG_PORT)..."
  docker run -d --name "$PG_CONTAINER" -p "127.0.0.1:${PG_PORT}:5432" -e POSTGRES_PASSWORD="$pg_pass" \
    -e POSTGRES_DB=clinicsign "$PG_IMAGE" >"$RUN_DIR/postgres.log" 2>&1 || die "No arrancó PostgreSQL (ver $RUN_DIR/postgres.log)."
  echo "$PG_CONTAINER" >"$RUN_DIR/pg-container"
  local deadline=$((SECONDS + 60))
  until docker exec "$PG_CONTAINER" pg_isready -U postgres -d clinicsign >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$deadline" ] || die "PostgreSQL no quedó listo (ver docker logs $PG_CONTAINER)."
    sleep 1
  done
  database_url="postgresql://postgres:${pg_pass}@127.0.0.1:${PG_PORT}/clinicsign"

  # 4. Backend con datos de demostración (como el job E2E de la CI)
  log "Preparando el backend (licencia efímera, migración, datos de demostración, compilación)..."
  openssl genrsa -out "$RUN_DIR/license_priv.pem" 2048 2>/dev/null
  openssl rsa -in "$RUN_DIR/license_priv.pem" -pubout -out "$RUN_DIR/license_pub.pem" 2>/dev/null
  mkdir -p "$RUN_DIR/biometric-keys"
  (
    cd "$REPO_ROOT/backend"
    [ -d node_modules ] || npm ci >"$RUN_DIR/npm-ci.log" 2>&1
    echo "backend/license.key" >>"$CREATED_FILE"
    LICENSE_PRIV="$RUN_DIR/license_priv.pem" node -e "
      const crypto = require('crypto'), fs = require('fs');
      const payload = { machineId: require('node-machine-id').machineIdSync(), expirationDate: new Date(Date.now() + 7 * 86400000).toISOString() };
      const signature = crypto.sign('sha256', Buffer.from(JSON.stringify(payload)), fs.readFileSync(process.env.LICENSE_PRIV));
      fs.writeFileSync('license.key', JSON.stringify({ ...payload, signature: signature.toString('base64') }));
    "
    echo "backend/uploads" >>"$CREATED_FILE"
    DATABASE_URL=$database_url npx prisma migrate deploy >"$RUN_DIR/prisma.log" 2>&1
    DATABASE_URL=$database_url SEED_DEMO=true JWT_SECRET=$jwt SUPERADMIN_JWT_SECRET=$superadmin \
      CRYPTO_SECRET=$crypto ENGINE_API_KEY=$engine_key BIOMETRIC_KEYS_DIR="$RUN_DIR/biometric-keys" \
      npm run seed:demo >>"$RUN_DIR/prisma.log" 2>&1
    npm run build >"$RUN_DIR/backend-build.log" 2>&1
  ) || die "No se pudo preparar el backend (ver $RUN_DIR/*.log)."

  log "Arrancando el backend..."
  (
    cd "$REPO_ROOT/backend"
    SEED_DEMO=true PORT=$BACKEND_PORT DATABASE_URL=$database_url \
      PYTHON_ENGINE_URL="http://127.0.0.1:${ENGINE_PORT}" ENGINE_API_KEY=$engine_key \
      JWT_SECRET=$jwt SUPERADMIN_JWT_SECRET=$superadmin CRYPTO_SECRET=$crypto \
      LICENSE_PUBLIC_KEY_PATH="$RUN_DIR/license_pub.pem" BIOMETRIC_KEYS_DIR="$RUN_DIR/biometric-keys" \
      TSA_POLICY=strict TRUST_PROXY=1 \
      exec node dist/server.js
  ) >"$RUN_DIR/backend.log" 2>&1 &
  echo "backend=$!" >>"$PID_FILE"
  wait_http "$BASE_URL/api/health" 90 || die "El backend no arrancó (ver $RUN_DIR/backend.log)."

  # 5. Clave PÚBLICA de custodia biométrica (PD-01): el servidor no genera ninguna y sin ella la tablet no puede
  #    cifrar el vector. Se importa como lo haría IT; la privada se descarta (la carga nunca descifra).
  BASE_URL=$BASE_URL node "$LOAD_DIR/tools/importar_clave_custodia.mjs" >"$RUN_DIR/clave-custodia.log" 2>&1 \
    || die "No se pudo importar la clave de custodia (ver $RUN_DIR/clave-custodia.log)."
  write_environment
  log "Stack listo: backend $BASE_URL, motor 127.0.0.1:$ENGINE_PORT, TSA $tsa_url"
}

# Entorno de la ejecución, para que los resultados se puedan interpretar y comparar (T-09.6)
write_environment() {
  {
    echo "fecha: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "commit: $(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo desconocido)"
    echo "kernel: $(uname -sr)"
    echo "cpu: $(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | sed 's/^ //') x $(nproc) núcleos"
    echo "memoria: $(awk '/MemTotal/ {printf "%.1f GiB", $2/1048576}' /proc/meminfo 2>/dev/null)"
    echo "node: $(node -v)"
    echo "python: $("$PYTHON" --version 2>&1)"
    echo "tsa_latencia_añadida_ms: $TSA_LATENCY_MS"
    if command -v k6 >/dev/null 2>&1; then echo "k6: $(k6 version | head -n1)"; else echo "k6: imagen $K6_IMAGE ($(docker run --rm "$K6_IMAGE" version 2>/dev/null | head -n1))"; fi
  } >"$RESULTS_DIR/entorno.txt"
}

# Tamaño de la BD y de los PDF tras un escenario (crecimiento de almacenamiento)
snapshot_disk() { # nombre
  {
    echo "bd_KiB: $(docker exec "$PG_CONTAINER" psql -U postgres -d clinicsign -tAc "SELECT pg_database_size('clinicsign') / 1024" 2>/dev/null)"
    echo "pdf_KiB: $(du -sk "$REPO_ROOT/backend/uploads" 2>/dev/null | cut -f1)"
    echo "pdf_ficheros: $(find "$REPO_ROOT/backend/uploads" -type f 2>/dev/null | wc -l)"
  } >"$RESULTS_DIR/$1.disco.txt"
}

pid_of() { sed -n "s/^$1=//p" "$PID_FILE" | head -n1; }

cmd_down() {
  if [ -e "$PID_FILE" ]; then
    local line name pid
    while IFS= read -r line; do
      name=${line%%=*}
      pid=${line#*=}
      [ -n "$pid" ] || continue
      if kill -0 "$pid" 2>/dev/null; then
        log "Parando $name ($pid)"
        kill -TERM "$pid" 2>/dev/null || true
        # El backend y el motor se paran solos; la TSA escribe sus estadísticas al recibir SIGTERM
        for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
        kill -KILL "$pid" 2>/dev/null || true
      fi
    done <"$PID_FILE"
    rm -f "$PID_FILE"
  fi
  # Peticiones que atendió la TSA simulada (las escribe al pararse)
  if [ -f "$RUN_DIR/tsa-stats.json" ]; then mkdir -p "$RESULTS_DIR" && mv -f "$RUN_DIR/tsa-stats.json" "$RESULTS_DIR/tsa-stats.json"; fi
  if [ -e "$CREATED_FILE" ]; then
    local rel
    while IFS= read -r rel; do
      [ -n "$rel" ] || continue
      rm -rf "${REPO_ROOT:?}/${rel:?}"
    done <"$CREATED_FILE"
    rm -f "$CREATED_FILE"
  fi
  # PostgreSQL efímero: sin volumen, así que con el contenedor se va la base de datos de la ejecución
  if [ -f "$RUN_DIR/pg-container" ]; then
    docker rm -f "$(cat "$RUN_DIR/pg-container")" >/dev/null 2>&1 || true
    rm -f "$RUN_DIR/pg-container"
  fi
  # Secretos y claves de la ejecución; los resultados y los registros se conservan en $RUN_DIR
  rm -f "$RUN_DIR/license_priv.pem" "$RUN_DIR/license_pub.pem" "$RUN_DIR/engine-seal.p12" "$RUN_DIR/ca-bundle.pem" "$RUN_DIR/tsa_url"
  rm -rf "$RUN_DIR/biometric-keys"
}

# Un escenario de saturación deja peticiones en cola en el motor (sigue sellando aunque k6 ya haya terminado). Antes de
# cada escenario se espera a que el motor y el backend queden ociosos (menos de un 10 % de un núcleo durante 5 s).
cpu_ticks() { awk '{ i = index($0, ")"); split(substr($0, i + 2), f, " "); print f[12] + f[13] }' "/proc/$1/stat" 2>/dev/null || echo 0; }

wait_idle() { # segundos máximos
  local deadline=$((SECONDS + ${1:-300})) clk motor backend before after
  clk=$(getconf CLK_TCK)
  motor=$(pid_of motor)
  backend=$(pid_of backend)
  while true; do
    before=$(($(cpu_ticks "$motor") + $(cpu_ticks "$backend")))
    sleep 5
    after=$(($(cpu_ticks "$motor") + $(cpu_ticks "$backend")))
    [ $(((after - before) * 100)) -ge $((clk * 5 * 10)) ] || return 0
    if [ "$SECONDS" -ge "$deadline" ]; then
      log "AVISO: el stack no quedó ocioso tras ${1:-300} s; el escenario empieza con carga residual."
      return 0
    fi
    log "Esperando a que el stack quede ocioso..."
  done
}

# ── k6 ──────────────────────────────────────────────────────────────────────
# Usa el binario `k6` si está en el PATH; si no, la imagen oficial de Docker con la red del host. k6 es AGPL-3.0:
# es una herramienta externa que no se instala ni se distribuye con el repositorio.
cmd_run() {
  local name=${1:-}
  [ -n "$name" ] || die "Indique un escenario ($(list_scenarios | tr '\n' ' '))."
  shift
  local script="$LOAD_DIR/scenarios/$name.js"
  [ -f "$script" ] || die "No existe el escenario '$name'."
  [ -e "$PID_FILE" ] || die "No hay stack arrancado: ejecute './run.sh up'."
  mkdir -p "$RESULTS_DIR"
  wait_idle 300
  # LOAD_RESULT_TAG distingue varias ejecuciones del mismo escenario con parámetros distintos (p. ej. «150-con-bandeja»)
  local out=$name${LOAD_RESULT_TAG:+.$LOAD_RESULT_TAG}

  # Muestreo de CPU y memoria de los procesos mientras dura el escenario
  "$PYTHON" "$LOAD_DIR/tools/muestreo.py" --out "$RESULTS_DIR/$out.recursos.json" --interval 2 \
    "backend=$(pid_of backend)" "motor=$(pid_of motor)" "tsa=$(pid_of tsa)" &
  local sampler=$!

  local status=0
  # Variables de entorno de usuario para k6 (LOAD_*, BASE_URL...) como -e CLAVE=valor
  local -a envs=(-e "BASE_URL=$BASE_URL" -e "TSA_LATENCY_MS=$TSA_LATENCY_MS")
  local var
  while IFS= read -r var; do envs+=(-e "$var=${!var}"); done < <(compgen -e | grep '^LOAD_K6_' || true)

  log "Escenario $name..."
  local trend_stats="avg,min,med,p(90),p(95),p(99),max,count"
  local -a k6_flags=(--no-color --quiet --summary-trend-stats "$trend_stats")
  if command -v k6 >/dev/null 2>&1; then
    (cd "$LOAD_DIR" && k6 run "${envs[@]}" -e "DATA_DIR=$DATA_DIR" "${k6_flags[@]}" \
      --summary-export "$RESULTS_DIR/$out.json" "$@" "scenarios/$name.js") 2>&1 | tee "$RESULTS_DIR/$out.txt" || status=${PIPESTATUS[0]}
  else
    need docker
    docker run --rm --network host --user "$(id -u):$(id -g)" -v "$LOAD_DIR:/load:ro" -v "$DATA_DIR:/datos:ro" -v "$RESULTS_DIR:/results" -w /load \
      "$K6_IMAGE" run "${envs[@]}" -e "DATA_DIR=/datos" "${k6_flags[@]}" \
      --summary-export "/results/$out.json" "$@" "scenarios/$name.js" 2>&1 | tee "$RESULTS_DIR/$out.txt" || status=${PIPESTATUS[0]}
  fi

  kill -TERM "$sampler" 2>/dev/null || true
  wait "$sampler" 2>/dev/null || true
  snapshot_disk "$out"
  # Línea base: los umbrales de k6 son informativos y no hacen fallar la ejecución (código 99 = umbral cruzado).
  # Con LOAD_ENFORCE_THRESHOLDS=1 (CI nocturna, T-09.6) el código 99 se propaga.
  if [ "$status" -eq 99 ] && [ "${LOAD_ENFORCE_THRESHOLDS:-0}" != 1 ]; then
    log "Algún umbral de k6 se cruzó (informativo en la línea base; LOAD_ENFORCE_THRESHOLDS=1 lo convierte en fallo)."
    status=0
  fi
  return "$status"
}

cmd_all() {
  cmd_up
  local status=0 s
  for s in "${SCENARIOS[@]}"; do
    cmd_run "$s" "$@" || { log "El escenario $s terminó con error."; status=1; }
  done
  cmd_down
  return "$status"
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  run) shift; cmd_run "$@" ;;
  all) shift; cmd_all "$@" ;;
  list) list_scenarios ;;
  *) sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
