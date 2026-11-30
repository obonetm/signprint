#!/bin/bash
# Certificado TLS del proxy como Docker secrets (T-06.1). Lo cargan setup-install.sh y migrate-secrets.sh.
#
#   $SECRETS_DIR/tls_cert  certificado del servidor CON LA CADENA COMPLETA (servidor + intermedias), PEM.
#                          Público: lo leen el proxy (nginx) y el backend (estado en /api/health/details y avisos).
#   $SECRETS_DIR/tls_key   clave privada, PEM. Solo la lee el proxy (root dentro del contenedor, sin CAP_DAC_OVERRIDE).
#
# ensure_tls_cert <secrets_dir> <dir_antiguo> <dev_selfsigned:true|false> [nombre_dns]
#   1. Si ya existen tls_cert y tls_key, se conservan (no se regeneran nunca).
#   2. Si no, y en <dir_antiguo> (SSL_CERTS_PATH, instalaciones anteriores) hay cert.pem y key.pem, se copian.
#   3. Si no, y se pidió --dev-selfsigned, se genera un autofirmado de PRUEBAS (con aviso: no apto para producción).
#   4. Si no, devuelve 1 con las instrucciones para colocar el certificado del hospital (ADR-0004: AD CS del hospital;
#      si no hay, la CA interna propia, T-06.2).

# shellcheck source=scripts/secret-perms.sh
. "$(dirname "${BASH_SOURCE[0]}")/secret-perms.sh"

ensure_tls_cert() {
    local dir="$1" legacy="$2" dev="$3" dns="${4:-clinicsign.local}"
    local red='\033[1;31m' nc='\033[0m'

    if [ -s "$dir/tls_cert" ] && [ -s "$dir/tls_key" ]; then
        echo "ℹ️  $dir/tls_cert y $dir/tls_key ya existen: se conservan."
    elif [ -s "$legacy/cert.pem" ] && [ -s "$legacy/key.pem" ]; then
        (umask 077; cp "$legacy/cert.pem" "$dir/tls_cert"; cp "$legacy/key.pem" "$dir/tls_key")
        echo "🔐 Certificado TLS copiado de $legacy (cert.pem y key.pem) a $dir/tls_cert y $dir/tls_key."
        echo "   Asegúrese de que tls_cert lleva la cadena completa (servidor + intermedias)."
    elif [ "$dev" = "true" ]; then
        # SAN obligatorio: los navegadores actuales ignoran el CN. 397 días: el máximo que aceptan los navegadores
        (umask 077; openssl req -x509 -nodes -days 397 -newkey rsa:2048 \
            -keyout "$dir/tls_key" -out "$dir/tls_cert" \
            -subj "/O=ClinicSign PRUEBAS/CN=$dns" \
            -addext "subjectAltName=DNS:$dns,DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1) || {
            echo -e "${red}❌ No se pudo generar el certificado TLS autofirmado (¿openssl 1.1.1 o posterior?).${nc}"
            return 1
        }
        echo -e "${red}⚠️  CERTIFICADO TLS AUTOFIRMADO DE PRUEBAS (--dev-selfsigned): NO APTO PARA PRODUCCIÓN.${nc}"
        echo -e "${red}   Las tablets mostrarán avisos y el modo offline puede fallar. Sustitúyalo por el del hospital.${nc}"
    else
        echo -e "${red}❌ Falta el certificado TLS del servidor.${nc}"
        echo "   Coloque el certificado emitido por la CA del hospital (cadena completa, PEM) en $dir/tls_cert"
        echo "   y su clave privada en $dir/tls_key, y vuelva a ejecutar el script."
        echo "   Solo para pruebas o demos: vuelva a ejecutarlo con --dev-selfsigned."
        return 1
    fi
    secure_secret "$dir/tls_cert"
    secure_secret "$dir/tls_key"
}
