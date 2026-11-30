#!/bin/bash
# Permisos de los archivos de Docker secrets (auditoría B5). Lo cargan setup-install.sh y migrate-secrets.sh.
#
# Docker Compose (sin swarm) monta cada secreto con el propietario y los permisos del archivo del host,
# así que cada uno se entrega al usuario no root del contenedor que lo lee y nadie más puede leerlo:
#   - backend (usuario node, UID 1000):            jwt_secret, superadmin_jwt_secret, crypto_secret → 0600
#   - motor PDF (usuario engine, UID 10001):       engine_cert_password                               → 0600
#   - ambos:                                       engine_api_key (dueño 1000, grupo 10001)           → 0640
#   - PostgreSQL (UID 70) y db-migrate:            db_password (dueño 70, grupo 1000)                 → 0640
#   - backend y db-migrate (UID 1000):             db_app_password                                    → 0600
#   - PostgreSQL (UID 70), pgBackRest:             pgbackrest_cipher_pass                             → 0600
#   - backend y proxy nginx:                       agent_ca_cert (certificado público)                → 0644
#   - backend y proxy nginx:                       tls_cert (certificado TLS con su cadena, público)  → 0644
#   - proxy nginx (root, sin DAC_OVERRIDE):        tls_key (clave privada TLS, dueño root)            → 0600
# El directorio queda en 0700. Si chown falla (instalación sin sudo) se deja 0644 para que los
# contenedores puedan arrancar, con un aviso para repetir la instalación con sudo.

BACKEND_UID=1000
ENGINE_UID=10001
POSTGRES_UID=70

secure_secret() {
    local file="$1" owner group mode
    case "$(basename "$file")" in
        engine_cert_password) owner=$ENGINE_UID;  group=$ENGINE_UID; mode=600 ;;
        engine_api_key)       owner=$BACKEND_UID; group=$ENGINE_UID; mode=640 ;;
        db_password)          owner=$POSTGRES_UID; group=$BACKEND_UID; mode=640 ;;
        pgbackrest_cipher_pass) owner=$POSTGRES_UID; group=$POSTGRES_UID; mode=600 ;;
        # Certificado (público) de la CA de agentes: lo leen el backend (1000) y el proxy nginx (root sin DAC_OVERRIDE)
        agent_ca_cert)        owner=$BACKEND_UID; group=$BACKEND_UID; mode=644 ;;
        # T-06.1: certificado TLS (público, con su cadena): proxy y backend. Clave TLS: solo el proxy (root)
        tls_cert)             owner=$BACKEND_UID; group=$BACKEND_UID; mode=644 ;;
        tls_key)              owner=0; group=0; mode=600 ;;
        *)                    owner=$BACKEND_UID; group=$BACKEND_UID; mode=600 ;;
    esac
    if chown "$owner:$group" "$file" 2>/dev/null; then
        chmod "$mode" "$file"
    else
        chmod 644 "$file"
        echo "⚠️  No se pudo asignar $file al usuario del contenedor (requiere sudo): queda con permisos 644."
        echo "   Ejecuta la instalación con sudo para dejar los secretos en 600."
    fi
}
