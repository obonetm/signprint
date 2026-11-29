#!/bin/bash
# Funciones de PostgreSQL compartidas por backup.sh, restore.sh y restore-test.sh (PD-02, T-02.5).
# Se cargan con `. scripts/pg-common.sh`. Se conectan por el socket local DENTRO del contenedor de la BD como
# app_migrator (el superusuario del contenedor, ADR-0011): no hace falta la contraseña ni publicar puertos.

PG_USER="${PG_USER:-app_migrator}"
PG_DB="${PG_DB:-clinicsign}"

# Tablas de la aplicación (las 17 de prisma/schema.prisma; _prisma_migrations va en el volcado pero no se cuenta)
PG_TABLES="Tenant SuperAdmin GlobalTemplate Template TemplateRule User Setting DeviceMapping Device ApiKey Webhook BiometricKey Document SignatureSlot PendingSeal AuditLog WebhookDelivery"

# psql en el contenedor $1 sobre la BD $2 (resto de argumentos: los de psql)
pg_psql() { local c="$1" db="$2"; shift 2; docker exec -i "$c" psql -X -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$db" "$@"; }

# Recuento por tabla, una línea «Tabla|filas», ordenado por nombre
pg_counts() {
    local c="$1" db="$2" sql="" t
    for t in $PG_TABLES; do sql="${sql}${sql:+ UNION ALL }SELECT '$t', count(*) FROM \"$t\""; done
    pg_psql "$c" "$db" -tA -F '|' -c "$sql" | sort
}

# Espera a que el PostgreSQL del contenedor $1 acepte conexiones (máx. 60 s)
pg_wait() {
    local c="$1"
    for _ in $(seq 1 60); do docker exec "$c" pg_isready -q -U "$PG_USER" >/dev/null 2>&1 && return 0; sleep 1; done
    return 1
}
