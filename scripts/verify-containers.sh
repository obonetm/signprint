#!/bin/bash
# Comprueba, sobre los contenedores EN EJECUCIÓN, que el endurecimiento se ha aplicado (auditoría M11).
# Uso: docker compose up -d && ./scripts/verify-containers.sh
FAIL=0
ok()   { echo "  ✓ $1"; }
bad()  { echo "  ✗ $1"; FAIL=1; }

for c in clinicsign-backend clinicsign-python-engine clinicsign-frontend clinicsign-proxy; do
    echo "[$c]"
    if ! docker inspect "$c" >/dev/null 2>&1; then bad "no está en ejecución"; continue; fi

    [ "$(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' $c)" = "true" ] && ok "sistema de archivos de solo lectura" || bad "sistema de archivos escribible"
    docker inspect -f '{{.HostConfig.CapDrop}}' $c | grep -qi all && ok "capacidades de Linux eliminadas (ALL)" || bad "no elimina todas las capacidades"
    docker inspect -f '{{.HostConfig.SecurityOpt}}' $c | grep -q 'no-new-privileges' && ok "no-new-privileges" || bad "falta no-new-privileges"

    STATUS="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}sin-healthcheck{{end}}' $c)"
    [ "$STATUS" = "healthy" ] && ok "healthcheck: healthy" || bad "healthcheck: $STATUS"

    # Usuario del proceso principal (el proxy arranca como root para enlazar 80/443; sus workers no)
    if [ "$c" = "clinicsign-proxy" ]; then
        docker exec $c ps -o user,comm 2>/dev/null | grep -q '^nginx' && ok "workers de nginx sin privilegios" || bad "no se encontraron workers sin privilegios"
    else
        UID_IN="$(docker exec $c id -u 2>/dev/null)"
        [ -n "$UID_IN" ] && [ "$UID_IN" != "0" ] && ok "se ejecuta como uid $UID_IN (no root)" || bad "se ejecuta como root"
    fi

    # Ningún secreto en las variables de entorno del contenedor (visibles con docker inspect)
    if docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $c | grep -qE '^(JWT_SECRET|SUPERADMIN_JWT_SECRET|CRYPTO_SECRET|ENGINE_API_KEY|ENGINE_CERT_PASSWORD)='; then
        bad "hay secretos en las variables de entorno"
    else
        ok "sin secretos en las variables de entorno"
    fi
done

echo
[ $FAIL -eq 0 ] && echo "Todo correcto." || echo "HAY COMPROBACIONES FALLIDAS."
exit $FAIL
