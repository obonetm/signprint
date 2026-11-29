# ADR-0007: Alta disponibilidad (un servidor o dos con PostgreSQL replicado)

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** Dirección (coste y compromiso de servicio) con IT del hospital (infraestructura y operación). **Requiere validación humana.**
- **Tareas que bloquea:** T-02.6 (escalado horizontal con Redis). Condiciona los objetivos no funcionales (plan, líneas 562-564: RTO ≤ 4 h con un servidor y ≤ 15 min con HA) y la fase 3.

## Contexto y problema

Hoy el producto no admite varias instancias:

- La base de datos es SQLite: `backend/prisma/schema.prisma:7` (`provider = "sqlite"`), volumen `./volumes/db` en `docker-compose.yml:99`. La migración a PostgreSQL es PD-02 (T-02.1), y es requisito previo de cualquier HA.
- Socket.IO sin adaptador (`backend/package.json`, `socket.io`); no hay Redis. El plan (línea 218) reconoce: «No hay alta disponibilidad ni posibilidad de varias instancias del backend».
- Las copias son `scripts/backup.sh` y `scripts/restore.sh` (copia en caliente de SQLite, según `docs/IT_DEPLOYMENT_GUIDE.md`, sección 3).

Nota: T-02.6 solo añade el adaptador Redis de Socket.IO y revisa el estado en memoria; **no** implementa la replicación de PostgreSQL ni la conmutación. Si se elige la opción B, hará falta una tarea adicional que hoy no existe.

## Factores de decisión

- Objetivos de continuidad pactados con el hospital (RTO/RPO, horario asistencial 99,5 % o 99,9 %).
- Coste y complejidad operativa de un segundo servidor, replicación y conmutación.
- Capacidad de IT del hospital para operar PostgreSQL replicado.
- Madurez de las copias y de la restauración (T-02.5, simulacro).

## Opciones consideradas

### Opción A: un servidor con copias y RTO de 4 h
- A favor: sencillo; coincide con el objetivo del piloto del plan (RTO ≤ 4 h, RPO ≤ 15 min con archivado WAL y pruebas de restauración).
- En contra: una avería de hardware o de host implica una parada de hasta 4 h.

### Opción B: dos servidores con PostgreSQL replicado
- A favor: RTO ≤ 15 min y 99,9 % de disponibilidad (objetivo del plan en fase 3).
- En contra: más hardware y operación; exige la tarea de replicación y conmutación (no definida) y que no quede estado en memoria del proceso (T-02.6); mayor superficie a proteger.

## Recomendación del plan

Un servidor con copias y RTO de 4 h en piloto; HA después. Recomendación, no decisión.

## Información que falta para decidir

- [ ] Compromiso de disponibilidad que exigirá el primer hospital (contrato o pliego) y qué ocurre en un corte (¿hay procedimiento en papel?).
- [ ] ¿Dispone el hospital de segundo servidor, virtualización con HA (VMware, Hyper-V) o almacenamiento replicado? Esa infraestructura podría cubrir parte de la necesidad sin replicar PostgreSQL.
- [ ] Capacidad de IT para operar replicación y conmutación.
- [ ] Efecto en el modo offline de la tablet (PD-07): la cola de firmas ya tolera cortes breves.

## Decisión

**Aceptada el 2026-11-29 por obonetm**.

1. **El piloto se despliega en un solo servidor** con copias cifradas y un tiempo de recuperación de 4 h.
2. La alta disponibilidad (PostgreSQL replicado, Redis para Socket.io) queda para después del piloto (T-02.6).
3. Relacionado: el modo standalone (ejecutable con SQLite, sin Docker) se retira al pasar a PostgreSQL.

## Consecuencias

- Aceptar A: T-02.6 pasa a fase 3 como tarea opcional; se mantiene el simulacro de recuperación dentro del RTO de 4 h.
- Aceptar B: hay que definir y presupuestar la tarea de replicación/conmutación y adelantar T-02.6.

## Referencias

- `backend/prisma/schema.prisma:7`, `docker-compose.yml:99`, `scripts/backup.sh`, `scripts/restore.sh`
- `docs/IT_DEPLOYMENT_GUIDE.md` (sección 3, Backups)
- `docs/PLAN_REMEDIACION.md` (PD-02, T-02.5, T-02.6, objetivos no funcionales)
