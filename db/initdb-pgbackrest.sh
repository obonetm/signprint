#!/bin/sh
# Instalación nueva (PD-02, T-02.5b): crea el repositorio de WAL (stanza) con el servidor provisional del
# entrypoint de postgres, para que el primer segmento de WAL ya se archive. En instalaciones que ya tenían datos
# lo hace el healthcheck (db/healthcheck.sh) en el primer arranque.
set -eu
pgbackrest --stanza=clinicsign stanza-create
