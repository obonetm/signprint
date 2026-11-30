# ADR-0012: Archivado continuo de WAL con pgBackRest para recuperar a un instante

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-29
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** IT (responsable técnico del producto)
- **Tareas que bloquea:** T-02.5b

## Contexto y problema

Desde PD-02 la base de datos es PostgreSQL 16 en el contenedor `db` (`docker-compose.yml`): UID 70, sistema de archivos
de solo lectura, sin capacidades y solo en la red interna `clinicsign-db`. Las copias son un `pg_dump` diario cifrado
(`scripts/backup.sh`) que `scripts/restore-test.sh` prueba cada semana (T-02.5). Si se pierde la BD, se pierde todo
lo ocurrido desde la última copia diaria: firmas, auditoría y documentos de hasta 24 horas.

La orden de T-02.5 pide «archivado WAL con pgBackRest». Al implementarlo (T-02.5b) la elección es discutible por un
motivo nuevo: el 27 de abril de 2026 el proyecto pgBackRest anunció que dejaba de mantenerse y el 18 de mayo rectificó
y anunció que continuaba. Desde entonces ha publicado 2.59 (julio), 2.60.0 (octubre) y 2.60.1 (16 de noviembre de 2026).
Una herramienta de copias es una dependencia de muchos años, así que la elección la confirma una persona.

## Factores de decisión

- Licencia permisiva (sin GPL/AGPL nuevas, regla de AGENTS.md).
- Mantenimiento: publicaciones recientes, compatibilidad con PostgreSQL 16 y las siguientes.
- Cadena de suministro de la imagen: preferible un paquete firmado de la distribución a descargar un binario.
- Encaja en el endurecimiento del contenedor `db` (solo lectura, UID 70, sin red de salida) y en un repositorio local
  o en la NAS del hospital (no hay nube: on-premise).
- Cifrado del repositorio, retención, verificación de integridad y restauración a un instante incluidos, sin scripts propios
  (AGENTS.md prohíbe la criptografía propia).

## Opciones consideradas

### Opción A: pgBackRest
- A favor: licencia MIT. Paquete `pgbackrest` del repositorio firmado de Alpine (2.58.0 en Alpine 3.24, la base de
  `postgres:16-alpine`): `apk add` y nada que descargar ni compilar. Cifrado AES-256 del repositorio, compresión zstd,
  retención por copias completas que borra también el WAL caducado, `verify` (integridad del repositorio), `check`
  (archivado operativo) y restauración por instante, punto con nombre o transacción. Es la herramienta que nombra la
  orden del plan. Probado aquí de punta a punta (ver T-02.5b).
- En contra: el aviso de abandono de abril de 2026, retirado en mayo. La versión de Alpine va algo por detrás de la
  última (2.58 frente a 2.60.1). Su cliente arrastra bibliotecas que no usamos (libssh2, libxml2, krb5): unos 40 MB más en
  la imagen.

### Opción B: WAL-G
- A favor: licencia Apache-2.0, un solo binario en Go, mantenido (3.0.8 en enero de 2026; la usan proveedores grandes).
  Cifrado con libsodium u OpenPGP, almacenamiento en archivo local o S3.
- En contra: no está en los repositorios de Alpine: habría que descargar el binario de GitHub con su suma fijada o
  compilarlo en una etapa de la imagen (cadena de suministro y mantenimiento de la versión a mano). Su diseño apunta a
  almacenamiento en la nube; el repositorio local existe pero es menos habitual. Retención y verificación con comandos
  aparte (`delete retain`, `wal-verify`) que habría que programar. Publica con menos frecuencia.

### Opción C: archive_command con cp y pg_basebackup (sin herramienta)
- A favor: sin dependencias.
- En contra: cifrado, compresión, retención del WAL y verificación quedarían en scripts propios, justo lo que hay que
  evitar en un sistema con valor legal. Descartada.

## Recomendación del plan

Opción A, pgBackRest: es lo que pide la orden, viene firmado en la distribución de la imagen y trae de serie todo lo que
la opción B obliga a programar. El riesgo de mantenimiento queda acotado: el formato del repositorio está documentado,
el volcado diario con `pg_dump` sigue como copia independiente de cualquier herramienta, y cambiar a WAL-G más
adelante solo exige una copia completa nueva con la otra herramienta (no hay migración de datos).

## Información que falta para decidir

- [x] Confirmar que el riesgo de mantenimiento de pgBackRest es aceptable (aceptado el 2026-11-29; revisar el estado del
      proyecto en pgbackrest.org una vez al año).
- [ ] Dónde va el repositorio en cada hospital (`PGBACKREST_REPO_PATH`): otro disco o la NAS. Se decide en cada
      instalación; no bloquea esta decisión.

## Decisión

Opción A, pgBackRest, la recomendada: archivado continuo de WAL con el paquete `pgbackrest` de Alpine, repositorio
cifrado en volumen propio y prueba semanal de PITR, tal como se implementa en T-02.5b (PR #38). Decisión del usuario,
en nombre de IT (responsable técnico del producto), en la sesión del 2026-11-29. Se acepta el riesgo de mantenimiento
del proyecto con revisión anual; el volcado diario con `pg_dump` se mantiene como copia independiente.

## Consecuencias

- **Si se acepta A:** se fusiona T-02.5b tal como está (imagen `db/` con pgBackRest, secreto `pgbackrest_cipher_pass`,
  volumen `PGBACKREST_REPO_PATH`, `backup.sh` con copia física diaria, `restore-test.sh --pitr` semanal y en la CI). La
  pérdida máxima pasa de un día a un minuto (`archive_timeout=60`). Seguimiento anual del mantenimiento del proyecto.
- **Si se elige B:** se rehace T-02.5b con WAL-G (imagen con el binario descargado y verificado, retención y verificación
  programadas en `backup.sh`); el resto del diseño (volumen, secreto, prueba de PITR) se mantiene.
- **En ambos casos:** el contenedor `db` deja de usar la imagen oficial tal cual y pasa a construirse (`db/Dockerfile`),
  y una instalación existente necesita el secreto nuevo (`migrate-secrets.sh`) y la carpeta del repositorio (UID 70).

## Referencias

- `db/Dockerfile`, `db/pgbackrest.conf`, `scripts/backup.sh`, `scripts/restore-test.sh`, `docs/GUIA_IT.md` §3.
- `git show e302611:docs/historial-tareas/T-02.5b.md` (retirado).
- pgBackRest: https://pgbackrest.org/ y su historial de publicaciones https://pgbackrest.org/release.html
- WAL-G: https://github.com/wal-g/wal-g y el anuncio de 3.0.8 https://www.postgresql.org/about/news/wal-g-308-released-3219/
