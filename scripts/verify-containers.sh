#!/bin/bash
# Comprueba, sobre los contenedores EN EJECUCIÓN, que el endurecimiento se ha aplicado (auditoría M11)
# que el reloj del servidor no se desvía del NTP del hospital (T-03.6), que el TLS del proxy no es de tests/pki (issue #7)
# y que solo negocia TLS 1.2/1.3 con suites fuertes (T-06.3; necesita openssl en el host).
# Uso: docker compose up -d && ./scripts/verify-containers.sh
#
# Códigos de salida: 0 todo correcto (aunque haya avisos de reloj) · 1 alguna comprobación de endurecimiento falló.
# La deriva del reloj es un AVISO («!»), nunca un fallo: igual que en /api/health, donde degrada pero no tira el servicio.
FAIL=0
WARN=0
ok()   { echo "  ✓ $1"; }
bad()  { echo "  ✗ $1"; FAIL=1; }
warn() { echo "  ! $1"; WARN=$((WARN + 1)); }
info() { echo "  - $1"; }

for c in clinicsign-backend clinicsign-python-engine clinicsign-frontend clinicsign-proxy clinicsign-db; do
    echo "[$c]"
    if ! docker inspect "$c" >/dev/null 2>&1; then bad "no está en ejecución"; continue; fi

    if [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$c")" = "true" ]; then ok "sistema de archivos de solo lectura"; else bad "sistema de archivos escribible"; fi
    if docker inspect -f '{{.HostConfig.CapDrop}}' "$c" | grep -qi all; then ok "capacidades de Linux eliminadas (ALL)"; else bad "no elimina todas las capacidades"; fi
    if docker inspect -f '{{.HostConfig.SecurityOpt}}' "$c" | grep -q 'no-new-privileges'; then ok "no-new-privileges"; else bad "falta no-new-privileges"; fi

    STATUS="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}sin-healthcheck{{end}}' "$c")"
    if [ "$STATUS" = "healthy" ]; then ok "healthcheck: healthy"; else bad "healthcheck: $STATUS"; fi

    # Usuario del proceso principal (el proxy arranca como root para enlazar 80/443; sus workers no)
    if [ "$c" = "clinicsign-proxy" ]; then
        if docker exec "$c" ps -o user,comm 2>/dev/null | grep -q '^nginx'; then ok "workers de nginx sin privilegios"; else bad "no se encontraron workers sin privilegios"; fi
    else
        UID_IN="$(docker exec "$c" id -u 2>/dev/null)"
        if [ -n "$UID_IN" ] && [ "$UID_IN" != "0" ]; then ok "se ejecuta como uid $UID_IN (no root)"; else bad "se ejecuta como root"; fi
    fi

    # Ningún secreto en las variables de entorno del contenedor (visibles con docker inspect)
    if docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" | grep -qE '^(JWT_SECRET|SUPERADMIN_JWT_SECRET|CRYPTO_SECRET|ENGINE_API_KEY|ENGINE_CERT_PASSWORD|POSTGRES_PASSWORD|DB_PASSWORD|DB_APP_PASSWORD|DATABASE_URL)='; then
        bad "hay secretos en las variables de entorno"
    else
        ok "sin secretos en las variables de entorno"
    fi

    # PostgreSQL (PD-02): sin puertos publicados y solo en la red interna con el backend
    if [ "$c" = "clinicsign-db" ]; then
        if [ -z "$(docker port "$c" 2>/dev/null)" ]; then ok "sin puertos publicados"; else bad "publica puertos"; fi
        NETS="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$c")"
        if [ "$NETS" = "clinicsign-db " ] && [ "$(docker network inspect -f '{{.Internal}}' clinicsign-db 2>/dev/null)" = "true" ]; then
            ok "solo en la red interna clinicsign-db"
        else
            bad "redes inesperadas: $NETS"
        fi
        # T-02.5b: el WAL se archiva en el repositorio de pgBackRest (check fuerza un cambio de segmento y espera)
        if docker exec "$c" pgbackrest --stanza=clinicsign check >/dev/null 2>&1; then
            ok "archivado de WAL con pgBackRest operativo"
        else
            bad "el WAL no se archiva: docker exec $c pgbackrest --stanza=clinicsign check"
        fi
    fi
done

# ── Reloj (T-03.6) ───────────────────────────────────────────────────────────────────────────────
# Todos los contenedores comparten el reloj del núcleo del host: basta con comprobar el host y medir desde el backend.
echo "[reloj]"

# 1. ¿El host sincroniza con un NTP? (systemd-timesyncd o chrony; en otros sistemas no se puede saber desde aquí)
if command -v timedatectl >/dev/null 2>&1 && SYNC="$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" && [ -n "$SYNC" ]; then
    if [ "$SYNC" = "yes" ]; then ok "el host está sincronizado con NTP (timedatectl)"; else warn "el host NO está sincronizado con NTP (timedatectl): configure chrony o systemd-timesyncd con los NTP del hospital"; fi
elif command -v chronyc >/dev/null 2>&1 && TRACKING="$(chronyc tracking 2>/dev/null)" && [ -n "$TRACKING" ]; then
    if echo "$TRACKING" | grep -q '^Leap status *: Normal'; then ok "el host está sincronizado con NTP (chrony)"; else warn "chrony no está sincronizado: revise 'chronyc sources'"; fi
else
    info "no se pudo comprobar la sincronización del host (sin timedatectl ni chronyc); verifíquela con el sistema operativo"
fi

# 2. Deriva medida por el propio backend contra NTP_SERVERS (la misma comprobación que /api/health/details)
if docker inspect clinicsign-backend >/dev/null 2>&1; then
    CLOCK_JS="require('./dist/services/clock.service').checkClock({force:true}).then(r=>{console.log([r.status,r.driftMs,r.server,r.maxDriftMs].join('|'));process.exit(0)}).catch(()=>process.exit(2))"
    CLOCK="$(docker exec -e LOG_LEVEL=silent clinicsign-backend node -e "$CLOCK_JS" 2>/dev/null | tail -n 1)"
    IFS='|' read -r CLOCK_STATUS CLOCK_DRIFT CLOCK_SERVER CLOCK_MAX <<< "$CLOCK"
    case "$CLOCK_STATUS" in
        ok)             ok "deriva del reloj del backend: ${CLOCK_DRIFT} ms (umbral ${CLOCK_MAX} ms) frente a ${CLOCK_SERVER}" ;;
        drift)          warn "el reloj del servidor se desvía ${CLOCK_DRIFT} ms de ${CLOCK_SERVER} (umbral ${CLOCK_MAX} ms): corrija la sincronización NTP del host" ;;
        unreachable)    warn "ningún servidor de NTP_SERVERS responde: no se puede medir la deriva (¿UDP 123 de salida bloqueado?)" ;;
        not_configured) info "NTP_SERVERS está vacío: deriva no comprobada (recomendado configurarlo con los NTP del hospital; ver la guía de IT)" ;;
        *)              warn "no se pudo consultar la deriva al backend (¿imagen anterior a T-03.6?)" ;;
    esac
else
    info "backend no está en ejecución: deriva no comprobada"
fi

# Issue #7: la PKI de prueba de tests/pki tiene las claves en el repositorio; su TLS no puede servir en un despliegue
echo
echo "[tls]"
if docker ps --format '{{.Names}}' | grep -qx clinicsign-proxy; then
    # T-06.1: el certificado del servidor es el Docker secret tls_cert
    TLS_PEM=$(docker exec clinicsign-proxy cat /run/secrets/tls_cert 2>/dev/null)
    TLS_NAMES=$(printf '%s\n' "$TLS_PEM" | openssl x509 -noout -subject -issuer 2>/dev/null)
    if [ -z "$TLS_NAMES" ]; then
        bad "no se pudo leer el certificado TLS del proxy (/run/secrets/tls_cert)"
    elif echo "$TLS_NAMES" | grep -q 'ClinicSign PRUEBAS - SIN VALIDEZ LEGAL'; then
        bad "el certificado TLS del proxy es de la PKI de prueba de tests/pki (claves públicas): sustitúyalo por el del hospital"
    else
        ok "el certificado TLS del proxy no es de la PKI de prueba"
        SUBJ=$(printf '%s\n' "$TLS_PEM" | openssl x509 -noout -subject -nameopt RFC2253 2>/dev/null | sed 's/^subject=//')
        ISS=$(printf '%s\n' "$TLS_PEM" | openssl x509 -noout -issuer -nameopt RFC2253 2>/dev/null | sed 's/^issuer=//')
        if [ "$SUBJ" = "$ISS" ]; then warn "el certificado TLS es AUTOFIRMADO (--dev-selfsigned): no apto para producción"; fi
        if ! printf '%s\n' "$TLS_PEM" | openssl x509 -noout -checkend $((30 * 86400)) >/dev/null 2>&1; then
            warn "el certificado TLS caduca en menos de 30 días: $(printf '%s\n' "$TLS_PEM" | openssl x509 -noout -enddate 2>/dev/null)"
        fi
    fi

    # T-06.3: protocolos y suites negociables desde fuera. Falla si se acepta TLS 1.0/1.1 o una suite débil en 1.2
    HTTPS_PORT_HOST="$(docker port clinicsign-proxy 443/tcp 2>/dev/null | head -1 | sed 's/.*://')"
    HTTPS_PORT_HOST="${HTTPS_PORT_HOST:-443}"
    handshake() { echo | timeout 10 openssl s_client -connect "127.0.0.1:$HTTPS_PORT_HOST" -servername localhost "$@" >/dev/null 2>&1; }
    if handshake -tls1_2; then ok "TLS 1.2 disponible"; else bad "no se pudo negociar TLS 1.2 con el proxy (puerto $HTTPS_PORT_HOST)"; fi
    if handshake -tls1_3; then ok "TLS 1.3 disponible"; else warn "TLS 1.3 no negociado (¿openssl del host antiguo?)"; fi
    # SECLEVEL=0: que sea el servidor, y no el openssl del host, quien rechace los protocolos y suites antiguos
    for proto in -tls1 -tls1_1; do
        if handshake "$proto" -cipher 'DEFAULT@SECLEVEL=0'; then bad "el proxy acepta ${proto#-} (solo debe aceptar TLS 1.2 y 1.3)"; else ok "rechaza ${proto#-}"; fi
    done
    for weak in AES128-SHA AES256-GCM-SHA384 ECDHE-RSA-AES128-SHA DES-CBC3-SHA; do
        if handshake -tls1_2 -cipher "$weak:@SECLEVEL=0"; then bad "el proxy acepta la suite débil $weak en TLS 1.2"; else ok "rechaza la suite $weak"; fi
    done
else
    info "proxy no está en ejecución: certificado TLS no comprobado"
fi

echo
if [ $FAIL -eq 0 ]; then echo "Todo correcto."; else echo "HAY COMPROBACIONES FALLIDAS."; fi
if [ $WARN -gt 0 ]; then echo "Avisos: $WARN (no cambian el resultado; revise las líneas marcadas con «!»)."; fi
exit $FAIL
