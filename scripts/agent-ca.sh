#!/bin/bash
# CA de agentes (PD-05, T-05.1). Lo carga setup-install.sh (y migrate-secrets.sh, para instalaciones anteriores).
#
# Crea, si no existen, los Docker secrets `agent_ca_key` y `agent_ca_cert` en $SECRETS_DIR: una CA propia de
# ClinicSign («ClinicSign Agents CA», EC P-384, 10 años, pathlen 0) que firma los certificados de cliente de los
# agentes Windows (mTLS). Solo la usan nginx y el backend: ningún navegador ni tablet necesita confiar en ella
# (la confianza del TLS del servidor es la de PD-06, ADR-0004).
#
# - Nunca regenera una CA existente: cambiarla invalidaría el certificado de todos los agentes registrados.
# - La clave no se muestra ni se registra; nace con permisos 600 y se entrega al usuario del backend (secure_secret).
# - Si el hospital prefiere emitirla desde su AD CS, basta con sustituir los dos archivos (CA subordinada con
#   pathlen 0, EC o RSA) antes de arrancar: el backend solo lee esas dos rutas.
# - Hay que incluir agent_ca_key en la copia de seguridad cifrada de secretos: sin ella, un fallo de disco obliga
#   a registrar de nuevo todos los agentes.
#
# Requiere secure_secret (scripts/secret-perms.sh) y openssl.

ensure_agent_ca() {
    local dir="$1" key cert tmp
    key="$dir/agent_ca_key"
    cert="$dir/agent_ca_cert"

    if [ -s "$key" ] && [ -s "$cert" ]; then
        echo "ℹ️  $key y $cert ya existen: se conservan."
        secure_secret "$key"
        secure_secret "$cert"
        return 0
    fi
    if [ -s "$key" ] || [ -s "$cert" ]; then
        echo "❌ Solo existe uno de $key y $cert. No se genera una CA nueva para no invalidar los agentes ya registrados:"
        echo "   restaura el que falta de la copia de seguridad o borra ambos y registra de nuevo los agentes."
        return 1
    fi

    # Directorio temporal dentro de $dir (mismo sistema de archivos: el mv es atómico) y con permisos 700
    tmp="$(umask 077; mktemp -d "$dir/.agent-ca.XXXXXX")" || return 1
    if ! (
        umask 077
        openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-384 -out "$tmp/key" 2>/dev/null &&
        openssl req -new -x509 -key "$tmp/key" -sha384 -days 3650 \
            -subj "/O=ClinicSign/CN=ClinicSign Agents CA" \
            -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
            -addext "keyUsage=critical,keyCertSign,cRLSign" \
            -addext "subjectKeyIdentifier=hash" \
            -out "$tmp/cert"
    ); then
        rm -rf "$tmp"
        echo "❌ No se pudo generar la CA de agentes (¿OpenSSL 1.1.1 o superior?)."
        return 1
    fi
    mv "$tmp/key" "$key" && mv "$tmp/cert" "$cert"
    rm -rf "$tmp"
    secure_secret "$key"
    secure_secret "$cert"
    echo "🔐 CA de agentes generada ($cert). La clave ($key) no sale de este servidor: inclúyala en la copia de secretos."
}
