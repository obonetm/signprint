# PostgreSQL 16 con pgBackRest para el archivado continuo de WAL y la recuperación a un instante (PD-02, T-02.5b,
# ADR-0012). pgBackRest viene del repositorio firmado de Alpine (licencia MIT); no se descarga nada más.
FROM postgres:19-alpine

RUN apk add --no-cache pgbackrest

COPY pgbackrest.conf /etc/pgbackrest/pgbackrest.conf
# Envoltorio que lee la contraseña del repositorio del Docker secret (va delante de /usr/bin en el PATH)
COPY pgbackrest-wrapper.sh /usr/local/bin/pgbackrest
COPY healthcheck.sh /usr/local/bin/db-healthcheck
COPY initdb-pgbackrest.sh /docker-entrypoint-initdb.d/90-pgbackrest.sh
RUN chmod 0644 /etc/pgbackrest/pgbackrest.conf \
 && chmod 0755 /usr/local/bin/pgbackrest /usr/local/bin/db-healthcheck /docker-entrypoint-initdb.d/90-pgbackrest.sh \
 && install -d -o 70 -g 70 -m 0750 /var/lib/pgbackrest

# archive_timeout=60: con poca actividad, un segmento de WAL se archiva al menos cada minuto (pérdida máxima ~1 min)
CMD ["postgres", \
     "-c", "wal_level=replica", \
     "-c", "archive_mode=on", \
     "-c", "archive_command=pgbackrest --stanza=clinicsign archive-push %p", \
     "-c", "archive_timeout=60"]
