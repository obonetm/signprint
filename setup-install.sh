#!/bin/bash
# ==============================================================================
# SCRIPT DE AUTOMATIZACIÓN DE DESPLIEGUE - CLINICSIGN
# Asistente Interactivo de Instalación Profesional (Zero-Config)
# ==============================================================================
set -e

# Permisos de los Docker secrets (B5)
# shellcheck source=scripts/secret-perms.sh
. "$(dirname "$0")/scripts/secret-perms.sh"
# shellcheck source=scripts/agent-ca.sh
. "$(dirname "$0")/scripts/agent-ca.sh"
# shellcheck source=scripts/first-run-token.sh
. "$(dirname "$0")/scripts/first-run-token.sh"
# shellcheck source=scripts/tls-cert.sh
. "$(dirname "$0")/scripts/tls-cert.sh"
# shellcheck source=scripts/offline-queue-key.sh
. "$(dirname "$0")/scripts/offline-queue-key.sh"

# T-06.1: el certificado TLS autofirmado solo se genera a petición expresa (pruebas y demos)
DEV_SELFSIGNED="false"
for arg in "$@"; do
    case "$arg" in
        --dev-selfsigned) DEV_SELFSIGNED="true" ;;
        *) echo "Opción desconocida: $arg (uso: $0 [--dev-selfsigned])"; exit 2 ;;
    esac
done

# Colores
CYAN='\033[1;36m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m' # No Color

echo -e "${CYAN}======================================================================${NC}"
echo -e "${CYAN}🚀 CLINICSIGN - ASISTENTE DE INSTALACIÓN ON-PREMISE        ${NC}"
echo -e "${CYAN}======================================================================${NC}"
echo ""

# 1. Comprobar requisitos previos
if ! command -v docker &> /dev/null; then
    echo -e "${RED}❌ ERROR: Docker no está instalado. Por favor, instálalo primero.${NC}"
    exit 1
fi

if ! command -v openssl &> /dev/null; then
    echo -e "${RED}❌ ERROR: OpenSSL no está instalado. Por favor, instálalo primero.${NC}"
    exit 1
fi

# Variables por defecto
HTTP_PORT=80
HTTPS_PORT=443
BASE_VOLUME_PATH="./volumes"
ENABLE_TSA="false"
ENGINE_DEV_CERT="false"

# 2. Cuestionario Interactivo
echo -e "${YELLOW}--- 1. Puertos de Red ---${NC}"
read -p "¿Deseas usar los puertos estándar HTTP (80) y HTTPS (443)? (Y/n): " use_std_ports
if [[ "$use_std_ports" =~ ^[Nn]$ ]]; then
    read -p "Introduce el puerto HTTP (ej. 8080): " HTTP_PORT
    read -p "Introduce el puerto HTTPS (ej. 8443): " HTTPS_PORT
fi
echo ""

echo -e "${YELLOW}--- 2. Almacenamiento NAS ---${NC}"
read -p "¿Deseas guardar los PDFs y la Base de Datos en la ruta local por defecto (./volumes) o en una ruta externa/NAS? (D/e): " use_nas
if [[ "$use_nas" =~ ^[Ee]$ ]]; then
    read -p "Introduce la ruta absoluta (ej. /mnt/nas_hospital/firmas): " BASE_VOLUME_PATH
fi
UPLOADS_VOLUME_PATH="$BASE_VOLUME_PATH/uploads"
SSL_CERTS_PATH="$BASE_VOLUME_PATH/certs"
# Datos de PostgreSQL (PD-02)
PG_VOLUME_PATH="$BASE_VOLUME_PATH/pg"
# Repositorio de pgBackRest: copias físicas y WAL archivado para recuperar a un instante (T-02.5b)
PGBACKREST_REPO_PATH="$BASE_VOLUME_PATH/pgbackrest"
KEYS_VOLUME_PATH="$BASE_VOLUME_PATH/keys"
echo ""

echo -e "${YELLOW}--- 4. Firma Legal eIDAS ---${NC}"
read -p "¿Este servidor tiene salida a Internet para usar la Autoridad de Sellado de Tiempo externa? (y/N): " use_tsa
if [[ "$use_tsa" =~ ^[YySs]$ ]]; then
    ENABLE_TSA="true"
fi
echo ""

echo -e "${YELLOW}--- 4b. Certificado de sellado de los PDF ---${NC}"
echo "El motor NO sella documentos sin certificado (rechaza la firma en lugar de devolver un PDF sin sello)."
echo "Cada departamento puede subir el suyo desde el panel de IT, o puedes montar el de la clínica en"
echo "volumes/engine-cert y definir ENGINE_CERT_FILE / ENGINE_CERT_PASSWORD en el .env."
read -p "¿Activar un certificado AUTOFIRMADO DE PRUEBAS (sin validez legal; solo demos)? (y/N): " use_dev_cert
if [[ "$use_dev_cert" =~ ^[YySs]$ ]]; then
    ENGINE_DEV_CERT="true"
    echo -e "${RED}⚠️  Los PDF sellados con el certificado de pruebas NO tienen validez legal.${NC}"
fi
echo ""

echo -e "${YELLOW}--- 5. Certificado TLS del servidor ---${NC}"
echo "El servidor necesita un certificado emitido por la CA del hospital (ADR-0004), nunca un autofirmado:"
echo "  - cadena completa (servidor + intermedias) en ./secrets/tls_cert y su clave en ./secrets/tls_key, o"
echo "  - cert.pem y key.pem en $SSL_CERTS_PATH (se copian a ./secrets)."
if [ "$DEV_SELFSIGNED" = "true" ]; then
    echo -e "${RED}⚠️  --dev-selfsigned: si no hay certificado, se generará uno AUTOFIRMADO DE PRUEBAS (no apto para producción).${NC}"
fi
echo ""

# 3. Generación del JWT Secret Automático
if [ -f .env ]; then
    echo -e "${YELLOW}⚠️  Ya existe un .env: se sustituirá por la configuración de este asistente.${NC}"
    echo -e "${YELLOW}   Los secretos de ./secrets que ya existan se conservan (no se regeneran).${NC}"
    read -p "¿Sobrescribirlo? (y/N): " overwrite_env
    if [[ ! "$overwrite_env" =~ ^[YySs]$ ]]; then
        echo -e "${RED}Instalación cancelada. El .env existente no se ha modificado.${NC}"
        exit 1
    fi
fi

# Los secretos se guardan como ARCHIVOS (Docker secrets): no van en el .env ni aparecen en `docker inspect`.
# El directorio es 700; cada archivo pertenece al usuario no root del contenedor que lo lee y queda en 600
# (engine_api_key, compartido por backend y motor, en 640 con el grupo del motor). Ver scripts/secret-perms.sh.
# Un secreto que ya existe NUNCA se regenera: cambiar CRYPTO_SECRET haría ilegibles las contraseñas de los .p12
# ya guardadas, y cambiar los de JWT cerraría todas las sesiones.
SECRETS_DIR="./secrets"
mkdir -p "$SECRETS_DIR"
chmod 700 "$SECRETS_DIR"
write_secret() { (umask 077; printf '%s' "$2" > "$SECRETS_DIR/$1"); secure_secret "$SECRETS_DIR/$1"; }
write_secret_once() {
    if [ -s "$SECRETS_DIR/$1" ]; then
        echo -e "ℹ️  $SECRETS_DIR/$1 ya existe: se conserva."
        secure_secret "$SECRETS_DIR/$1"
    else
        write_secret "$1" "$(openssl rand -hex 32)"
    fi
}
echo -e "${GREEN}🔐 Generando los secretos que falten (criptográficamente seguros)...${NC}"
write_secret_once jwt_secret
write_secret_once superadmin_jwt_secret
write_secret_once crypto_secret
write_secret_once engine_api_key
# Contraseña de PostgreSQL (PD-02): la leen el contenedor db y el backend (que compone DATABASE_URL)
write_secret_once db_password
# Contraseña del rol de la aplicación clinicsign_app (ADR-0011): la usa el backend; db-migrate la fija en PostgreSQL
write_secret_once db_app_password
# Contraseña de cifrado del repositorio de pgBackRest (T-02.5b): la lee el contenedor db. Va también en la copia de claves
write_secret_once pgbackrest_cipher_pass
# CA de agentes Windows (T-05.1): agent_ca_key y agent_ca_cert; no se regenera si ya existe (scripts/agent-ca.sh)
ensure_agent_ca "$SECRETS_DIR" || exit 1
# Token de un solo uso de la configuración inicial /setup (T-09.1): las credenciales iniciales ya no van al log
ensure_first_run_token "$SECRETS_DIR"
# Clave de la cola de firmas sin conexión (ADR-0016): nunca se regenera
ensure_offline_queue_key "$SECRETS_DIR" || exit 1
# Contraseña del certificado de la clínica (ENGINE_CERT_FILE): vacío salvo que se configure; no se pisa si ya existe
if [ ! -f "$SECRETS_DIR/engine_cert_password" ]; then write_secret engine_cert_password ""; fi

# También es la base del código QR de verificación (A6) que se estampa en cada PDF firmado
read -p "URL pública del servidor, para el instalador del agente y el QR de verificación (ej. https://clinicsign.hospital.local, Enter para omitir): " PUBLIC_BASE_URL
if [ -n "$PUBLIC_BASE_URL" ] && [[ ! "$PUBLIC_BASE_URL" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
    echo -e "${YELLOW}⚠️  URL no válida (solo http(s)://host[:puerto]); se omite. El instalador del agente no estará disponible hasta definir PUBLIC_BASE_URL en .env.${NC}"
    PUBLIC_BASE_URL=""
fi

# 4. Crear archivo .env
echo -e "${GREEN}📝 Creando archivo de configuración .env...${NC}"
cat > .env <<EOF
# Configuración generada automáticamente por setup-install.sh
HTTP_PORT=$HTTP_PORT
HTTPS_PORT=$HTTPS_PORT

UPLOADS_VOLUME_PATH=$UPLOADS_VOLUME_PATH
SSL_CERTS_PATH=$SSL_CERTS_PATH
PG_VOLUME_PATH=$PG_VOLUME_PATH
PGBACKREST_REPO_PATH=$PGBACKREST_REPO_PATH
KEYS_VOLUME_PATH=$KEYS_VOLUME_PATH
# Certificado de sellado de la clínica (se monta en /app/cert del motor); en la NAS si se eligió
ENGINE_CERT_DIR=$BASE_VOLUME_PATH/engine-cert

ENABLE_TSA=$ENABLE_TSA
TSA_URL=https://timestamp.digicert.com

# URL pública del servidor (instalador del agente Windows)
PUBLIC_BASE_URL=$PUBLIC_BASE_URL

# Secretos (JWT, cifrado, clave del motor PDF): archivos en $SECRETS_DIR montados como Docker secrets.
# No se guardan aquí. Contraseña del certificado de la clínica: $SECRETS_DIR/engine_cert_password
SECRETS_DIR=$SECRETS_DIR

# Sellado: certificado de la clínica (opcional) o, SOLO PRUEBAS, certificado autofirmado
ENGINE_DEV_CERT=$ENGINE_DEV_CERT
# ENGINE_CERT_FILE=/app/cert/clinica.p12
EOF
chmod 600 .env

if [ ! -f license.key ]; then
    echo -e "${YELLOW}⚠️  No se encuentra license.key en $(pwd). El backend no arrancará sin ella.${NC}"
fi

# El backend sirve el agente de Windows desde ./windows-agent/bin (se compila en un PC con Node: npm run build:exe)
if [ ! -f windows-agent/bin/windows-agent.exe ]; then
    echo -e "${YELLOW}⚠️  Falta windows-agent/bin/windows-agent.exe: el instalador del agente (/api/agent/install.bat) responderá 404 hasta copiarlo.${NC}"
fi

# 5. Crear directorios de volúmenes persistentes
echo -e "${GREEN}📁 Creando estructura de directorios persistentes...${NC}"
mkdir -p "$UPLOADS_VOLUME_PATH"
mkdir -p "$SSL_CERTS_PATH"
mkdir -p "$PG_VOLUME_PATH"
mkdir -p "$PGBACKREST_REPO_PATH"
mkdir -p "$KEYS_VOLUME_PATH"
mkdir -p "$BASE_VOLUME_PATH/engine-cert"

# 6. Ajustar permisos para los contenedores (El usuario 'node' suele tener UID 1000)
echo -e "${GREEN}🔐 Ajustando permisos (chown UID 1000) para el acceso seguro de Docker...${NC}"
chown -R 1000:1000 "$UPLOADS_VOLUME_PATH" "$SSL_CERTS_PATH" "$KEYS_VOLUME_PATH" 2>/dev/null || echo -e "${YELLOW}⚠️ chown falló (requiere sudo). Ejecuta: sudo chown -R 1000:1000 $BASE_VOLUME_PATH${NC}"
# PostgreSQL se ejecuta como UID 70 (usuario postgres de la imagen alpine) y exige su directorio en 0700
chown -R 70:70 "$PG_VOLUME_PATH" 2>/dev/null && chmod 700 "$PG_VOLUME_PATH" || echo -e "${YELLOW}⚠️ chown falló (requiere sudo). Ejecuta: sudo chown -R 70:70 $PG_VOLUME_PATH && sudo chmod 700 $PG_VOLUME_PATH${NC}"
chown -R 70:70 "$PGBACKREST_REPO_PATH" 2>/dev/null && chmod 750 "$PGBACKREST_REPO_PATH" || echo -e "${YELLOW}⚠️ chown falló (requiere sudo). Ejecuta: sudo chown -R 70:70 $PGBACKREST_REPO_PATH && sudo chmod 750 $PGBACKREST_REPO_PATH${NC}"
# Solo las carpetas (755, para que el contenedor las recorra). Los archivos no se tocan: los PDF de pacientes,
# la BD y key.pem deben seguir sin permiso de lectura para otros si el script se vuelve a ejecutar (B5).
find "$UPLOADS_VOLUME_PATH" "$SSL_CERTS_PATH" -type d -exec chmod 755 {} +
chmod 700 "$KEYS_VOLUME_PATH"  # claves biométricas públicas (la privada la tienen los custodios, T-01.1)

# 7. Certificado TLS del servidor como Docker secrets (T-06.1). El autofirmado, solo con --dev-selfsigned
TLS_DNS="clinicsign.local"
if [ -n "$PUBLIC_BASE_URL" ]; then
    TLS_DNS="$(printf '%s' "$PUBLIC_BASE_URL" | sed -E 's#^https?://##; s#:[0-9]+$##')"
fi
echo -e "${GREEN}🔐 Certificado TLS del servidor...${NC}"
if ! ensure_tls_cert "$SECRETS_DIR" "$SSL_CERTS_PATH" "$DEV_SELFSIGNED" "$TLS_DNS"; then
    echo -e "${RED}El resto de la instalación está preparado: coloque el certificado y vuelva a ejecutar este script.${NC}"
    exit 1
fi

# 8. Finalización
echo ""
echo -e "${CYAN}======================================================================${NC}"
echo -e "${GREEN}✅ INSTALACIÓN PREPARADA CON ÉXITO${NC}"
echo -e "${CYAN}======================================================================${NC}"
echo ""
echo -e "Tras arrancar, haga la configuración inicial en https://<servidor>/setup con el token de"
echo -e "$SECRETS_DIR/first_run_token (sudo cat $SECRETS_DIR/first_run_token). Vale 1 hora; para otro:"
echo -e "./scripts/first-run-token.sh --renew. Ahí se crean el SuperAdmin, la contraseña del departamento y el PIN de IT."
echo ""
echo -e "${YELLOW}Siguiente paso recomendado:${NC}"
echo -e "   docker compose up -d --build"
echo ""
