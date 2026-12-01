# ClinicSign - IT Deployment & Security Guide

Este documento está dirigido al departamento de Sistemas (IT) del hospital o centro médico. Describe las políticas de seguridad de red necesarias para desplegar el servidor On-Premise con garantías de "Zero Trust" (Confianza Cero).

## 1. Topología de Red (Inbound / Tráfico Entrante)
El servidor que aloja la aplicación **solo necesita recibir tráfico interno de la LAN del hospital** (desde las tablets clínicas o los ordenadores de los doctores).
- **Puerto 80 (HTTP):** Solo para redirección automática a HTTPS.
- **Puerto 443 (HTTPS):** Puerto principal por el que se sirve la aplicación web y la API.

> **Regla Inbound:** `ALLOW TCP 443 FROM 192.168.0.0/16` (O el rango de la intranet hospitalaria). `DROP` todo lo demás.

## 2. Políticas Egress (Tráfico Saliente) y Firma eIDAS
El sistema ClinicSign está configurado por defecto para utilizar una Autoridad de Sello de Tiempo externa (TSA) para garantizar el "No Repudio" legal de las firmas biométricas, cumpliendo con la normativa eIDAS europea.

Para hacer esto de forma segura sin exponer el servidor a vulnerabilidades o descargas de malware, el Firewall perimetral del hospital debe implementar un filtrado estricto de salida (Egress Filtering).

### Reglas Egress Recomendadas
El servidor **no debe tener acceso general a Internet**. Solo debe permitirse el tráfico HTTPS hacia las TSA configuradas en la pantalla «Sello de tiempo» de SuperAdmin o en `TSA_URLS` (ADR-0002: dos prestadores cualificados eIDAS, principal y respaldo; no hay ninguna por defecto).

1. **Permitir tráfico TSA:**
   `ALLOW OUTBOUND TCP 443 TO <host de cada TSA configurada>`
2. **Permitir NTP hacia los servidores del hospital** (solo si configura `NTP_SERVERS`, ver «Reloj del servidor y NTP»):
   `ALLOW OUTBOUND UDP 123 TO <ntp del hospital>`
3. **Bloquear el resto:**
   `DROP OUTBOUND ALL`

De esta forma, si el servidor sufriera un ataque interno, el malware sería incapaz de "llamar a casa" o exfiltrar datos de salud hacia servidores externos, garantizando una arquitectura hiper-segura.

Si se usan webhooks (§2.1), abra también la salida hacia el sistema que los recibe (normalmente un host interno, p. ej. el motor de integración), y solo hacia ese.

### 2.1 Integración con el HIS: API v1 y webhooks (D1/D2)

- **Claves de API:** Configuración → Integraciones → *API para el HIS y webhooks*. Cada clave es de un departamento, tiene permisos (`documents:create`, `documents:read`, `webhooks:manage`) y se muestra una sola vez (el servidor guarda su hash). Revocarla es inmediato. Use una clave por sistema que se integre.
- **Especificación:** `https://<servidor>/api/v1/openapi.json` (OpenAPI 3.1). Operaciones: crear documento (PDF + `templateId`, `externalId` único por departamento y datos del paciente opcionales), listar, consultar estado, descargar el PDF firmado y cancelar un pendiente. Las respuestas no llevan datos del paciente. Límite: `API_V1_RATE_LIMIT_PER_MINUTE` (120) por clave.
- **Webhooks:** solo hacia los hosts de `WEBHOOK_ALLOWED_HOSTS` (vacío = no se pueden crear) y por HTTPS (`WEBHOOK_ALLOW_HTTP=true` solo en una red interna). Eventos: `document.created`, `.locked`, `.completed`, `.consent_rejected`, `.consent_revoked`, `.cancelled`, `.expired`. Cola persistente con 8 intentos en unas 22 h; el panel muestra las últimas entregas.
- **Verificación en el receptor:** calcule `HMAC-SHA256(secreto, "<X-ClinicSign-Timestamp>.<cuerpo>")` en hexadecimal y compárelo, en tiempo constante, con `X-ClinicSign-Signature` (`v1=<hex>`). Rechace marcas de tiempo de más de 5 minutos y descarte duplicados por `X-ClinicSign-Delivery`. Responda 2xx en menos de 10 s.

```js
const expected = 'v1=' + crypto.createHmac('sha256', secret).update(`${req.headers['x-clinicsign-timestamp']}.${rawBody}`).digest('hex');
const received = String(req.headers['x-clinicsign-signature'] ?? '');
const ok = received.length === expected.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(received));
```

## 3. Backups
La base de datos es PostgreSQL 16, en su propio contenedor (`clinicsign-db`), sin puertos publicados y solo accesible desde el backend por una red interna. Todo el estado (datos de PostgreSQL en `./volumes/pg` y PDF físicos) se almacena en la carpeta `./volumes` del directorio de despliegue.

**Aislamiento entre departamentos en la base de datos (ADR-0011).** PostgreSQL aplica Row-Level Security en todas las tablas: el backend se conecta como `clinicsign_app`, un rol sin privilegios propios que en cada consulta adopta `app_user` (solo las filas de su departamento) o `app_superadmin` (operaciones globales). Antes del backend se ejecuta una vez el servicio `clinicsign-db-migrate`, que aplica las migraciones, fija la contraseña de `clinicsign_app` y carga los datos iniciales, y termina (`docker compose ps -a` lo muestra como `Exited (0)`; si termina con otro código, el backend no arranca: revise `docker logs clinicsign-db-migrate`). La contraseña del superusuario (`db_password`) solo la tienen el contenedor de la BD y `db-migrate`, nunca el backend.

No copie `./volumes/pg` con `rsync` con el servicio en marcha: los archivos de PostgreSQL copiados en caliente no forman una BD coherente. Use los scripts de la instalación, que vuelcan la BD en caliente con `pg_dump` (más los roles y el recuento de filas por tabla), cifran cada copia con AES-256 y guardan la huella de cada archivo. Además, PostgreSQL archiva su WAL de forma continua con pgBackRest (ver «Recuperación a un instante»): si se pierde la BD se puede recuperar hasta el último minuto, no solo hasta la copia diaria.

**Dos copias separadas, con destinos y contraseñas distintos:**

| Copia | Contiene | Frecuencia | Destino |
|---|---|---|---|
| Datos (`backup.sh`) | BD + PDF (`uploads`) | Diaria | NAS del hospital |
| Física y WAL (pgBackRest, la lanza `backup.sh`) | Archivos de PostgreSQL (completa los domingos, diferencial el resto de días) y todo el WAL desde la más antigua | Continua (WAL cada minuto como mucho) | `PGBACKREST_REPO_PATH`: mejor otro disco o la NAS |
| Claves (`backup.sh --keys`) | `secrets/`, clave biométrica del servidor (si aún existe), certificado del motor, `license.key`, `.env` | Al instalar y tras cada cambio de claves o certificados | Otro soporte (p. ej. USB cifrado en caja fuerte) |

Separarlas evita que quien obtenga una copia de los datos tenga también con qué descifrar la biometría o falsificar sesiones. La contraseña de cada copia va en un archivo con permisos 600 fuera del destino; guárdela también en el gestor de contraseñas de IT: sin ella la copia es irrecuperable.

```bash
# Contraseñas (una vez)
openssl rand -base64 32 > /root/clinicsign-backup.pass; openssl rand -base64 32 > /root/clinicsign-claves.pass; chmod 600 /root/clinicsign-*.pass

# Copia diaria de datos (cron de root, 02:30). Conserva 30 días (BACKUP_RETENTION_DAYS)
30 2 * * * cd /opt/clinicsign && BACKUP_DEST=/mnt/nas/clinicsign BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/backup.sh >> /var/log/clinicsign-backup.log 2>&1

# Copia de claves (a mano, al instalar y tras cada cambio)
BACKUP_DEST=/media/usb/clinicsign-claves BACKUP_PASSPHRASE_FILE=/root/clinicsign-claves.pass BACKUP_RETENTION_DAYS=0 ./scripts/backup.sh --keys
```

**Prueba de restauración semanal (recomendada) y ensayo trimestral (obligatorio):** `scripts/restore-test.sh` restaura la copia en un PostgreSQL **temporal y sin red**, sin tocar el servicio, y comprueba las huellas, que el volcado se restaura sin errores, que el recuento de cada tabla coincide con el de la copia, la cadena de auditoría de cada departamento y que un PDF firmado al azar coincide con su huella en la BD. Termina con error si algo falla. `restore.sh --drill` hace lo mismo. Guarde la salida como evidencia.

```bash
# Semanal (cron de root, lunes 05:00), sobre la copia más reciente
0 5 * * 1 cd /opt/clinicsign && BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh "$(ls -t /mnt/nas/clinicsign/clinicsign-datos-*.tar.gz.enc | head -1)" >> /var/log/clinicsign-restore-test.log 2>&1

# Ensayo a mano
BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore.sh /mnt/nas/clinicsign/clinicsign-datos-AAAAMMDD-HHMMSS.tar.gz.enc --drill
```

**Restauración real:** igual, con `--yes` en lugar de `--drill`. Primero verifica la copia como el ensayo y, si no pasa, no toca nada. Después para el backend, aparta los PDF (`*.pre-restore-FECHA`) y la BD actual (la renombra a `clinicsign_pre_restore_FECHA`: no se borra), restaura el volcado, ejecuta `db-migrate` (migraciones pendientes y contraseña de `clinicsign_app`) y vuelve a arrancar el backend. Cuando compruebe que todo está bien, puede borrar la BD apartada (`docker exec clinicsign-db dropdb -U app_migrator clinicsign_pre_restore_FECHA`). Para restaurar las claves en un servidor nuevo, restaure primero la copia de claves (`--yes`) y después la de datos.

### Recuperación a un instante (PITR) con pgBackRest (T-02.5b, ADR-0012)

El contenedor `clinicsign-db` lleva [pgBackRest](https://pgbackrest.org) (licencia MIT, paquete de Alpine). PostgreSQL entrega cada segmento de WAL al repositorio de pgBackRest en cuanto se llena, y como mucho cada 60 s (`archive_timeout`): la pérdida máxima con la BD perdida es de un minuto. `backup.sh` hace cada día, además del volcado, una copia física en ese repositorio (completa el día `PGBACKREST_FULL_DAY`, por defecto el domingo; diferencial el resto). Con la última copia física y el WAL posterior se puede volver a cualquier instante desde la copia completa más antigua que se conserve.

- **Repositorio:** `PGBACKREST_REPO_PATH` (por defecto `./volumes/pgbackrest`), carpeta del UID 70 en `750` (la prepara `setup-install.sh`). Póngalo en **otro disco o en la NAS** (montaje NFS con escritura para el UID 70): en el mismo disco que `volumes/pg` no protege de la pérdida del disco. Va cifrado con AES-256 (`repo1-cipher-type`) con la contraseña del secreto `pgbackrest_cipher_pass`, que solo lee el contenedor de la BD (dueño UID 70, `600`) y que entra en la copia de claves (`backup.sh --keys`, carpeta `secrets/`): **sin ella el repositorio es irrecuperable**.
- **Retención:** `PGBACKREST_RETENTION_FULL` (por defecto `2`) copias completas; al caducar una completa, pgBackRest borra sus diferenciales y el WAL anterior a la siguiente. Con una completa semanal, la ventana de PITR va de 1 a 2 semanas. Las copias diarias del volcado siguen su propia retención (`BACKUP_RETENTION_DAYS`).
- **Endurecimiento:** el contenedor sigue con el sistema de archivos de solo lectura, sin capacidades, como UID 70 y solo en la red interna; pgBackRest escribe solo en el repositorio y sus cerrojos en `/tmp` (tmpfs).
- **Vigilancia:** el healthcheck de `clinicsign-db` crea el repositorio la primera vez y marca el contenedor como no sano si no existe (si el WAL no se archiva, se acumula en `volumes/pg` hasta llenar el disco). `./scripts/verify-containers.sh` comprueba que el archivado funciona (`pgbackrest check`). Estado del repositorio: `docker exec clinicsign-db pgbackrest --stanza=clinicsign info`.

**Prueba semanal de PITR.** `./scripts/restore-test.sh --pitr` verifica el repositorio (`pgbackrest verify`), crea un punto de restauración con nombre en la BD en marcha (no cambia datos), restaura la última copia física más el WAL hasta ese punto en un contenedor **temporal, sin red y con el repositorio en solo lectura**, y comprueba que la recuperación se detiene exactamente en el punto, que está el último registro de auditoría anterior y la cadena de auditoría de cada departamento. Añádala al cron semanal detrás de la del volcado:

```bash
0 5 * * 1 cd /opt/clinicsign && BACKUP_PASSPHRASE_FILE=/root/clinicsign-backup.pass ./scripts/restore-test.sh "$(ls -t /mnt/nas/clinicsign/clinicsign-datos-*.tar.gz.enc | head -1)" >> /var/log/clinicsign-restore-test.log 2>&1 && ./scripts/restore-test.sh --pitr >> /var/log/clinicsign-restore-test.log 2>&1
```

**Recuperación real a un instante** (por ejemplo, un borrado masivo por error a las 10:42). Anote la hora justo **anterior** al incidente, en UTC o con zona (`2026-12-01 10:41:00+01`), y:

1. Ensaye antes en un contenedor temporal, sin tocar el servicio, y compruebe los datos:
   ```bash
   REPO="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/pgbackrest"}}{{.Source}}{{end}}{{end}}' clinicsign-db)"
   PASS="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/run/secrets/pgbackrest_cipher_pass"}}{{.Source}}{{end}}{{end}}' clinicsign-db)"
   docker run -d --name clinicsign-pitr --network none --user 70:70 --read-only --tmpfs /tmp --tmpfs /var/run/postgresql \
     -v "$REPO:/var/lib/pgbackrest:ro" -v "$PASS:/run/secrets/pgbackrest_cipher_pass:ro" --entrypoint sh "$(docker inspect -f '{{.Image}}' clinicsign-db)" \
     -c 'pgbackrest --stanza=clinicsign --type=time --target="$1" --target-action=promote restore && exec postgres -c archive_mode=off' sh "2026-12-01 10:41:00+01"
   docker exec -it clinicsign-pitr psql -U app_migrator -d clinicsign   # consulte lo que necesite; luego: docker rm -f -v clinicsign-pitr
   ```
2. Si es lo esperado: haga una copia (`backup.sh`), pare la aplicación y la BD (`docker compose stop backend db`), **aparte** la carpeta de datos (`sudo mv volumes/pg volumes/pg.pre-pitr-FECHA && sudo install -d -o 70 -g 70 -m 700 volumes/pg`) y restaure en ella:
   ```bash
   docker compose run --rm --no-deps --entrypoint pgbackrest db --stanza=clinicsign --type=time --target="2026-12-01 10:41:00+01" --target-action=promote restore
   docker compose up -d
   ```
3. Compruebe `/api/health`, la integridad de la auditoría desde el panel de IT y algún PDF firmado (los PDF no van en el repositorio de pgBackRest: los documentos firmados después del instante elegido quedan en `uploads` sin su fila en la BD). La BD continúa en una línea temporal nueva; haga enseguida una copia completa (`docker exec clinicsign-db pgbackrest --stanza=clinicsign --type=full backup`) y, cuando todo esté bien, borre `volumes/pg.pre-pitr-FECHA`.

Para volver a la última transacción archivada (disco de la BD perdido, sin error humano), omita `--type` y `--target`.

### Custodia de la clave biométrica
El vector biométrico de cada firma (presión, inclinación, tiempos) se cifra en la tablet con una clave pública. Quien tenga la clave **privada** puede leer esos datos, que son de categoría especial (RGPD art. 9). Por eso la privada **no debe estar en el servidor**: se genera y se reparte entre custodios con la herramienta [`tools/biometric-escrow`](../tools/biometric-escrow/README.md), en un equipo sin red. Hacen falta 2 de las 3 partes para descifrar un vector, y siempre con acta. La custodia es **interna** (decisión del 2026-11-26): las partes las guardan tres personas distintas del centro, por ejemplo DPO, IT y dirección.

**Instalación nueva (recomendado):**
1. Con la herramienta, en un equipo sin red: `python escrow.py generate --label "Cirugía 2026" --out ./custodia`. Entregue cada `parte-*.txt` a un custodio distinto y bórrelas de ese equipo.
2. Panel IT → Integraciones → *Custodia de la clave biométrica*: pegue `public.pem` y active la clave. Desde ese momento las tablets del departamento cifran con ella (al iniciar sesión). Cada departamento tiene su propia clave.
3. El servidor no genera ni guarda ninguna clave privada (T-01.1): sin clave de custodia importada, el departamento no puede firmar con biometría (error `BIOMETRIC_KEY_MISSING`).

**Instalaciones anteriores (el servidor generó `biometric_private.pem` en `KEYS_VOLUME_PATH`, por defecto `./volumes/keys`):** **el backend no arranca** mientras ese archivo siga en el servidor (T-01.1, el error lo indica). Para pasarla a custodia sin perder los vectores ya guardados:
1. Con el backend parado, ejecute `python escrow.py migrate-server-key --keys-dir <KEYS_VOLUME_PATH> --out <carpeta fuera del servidor, p. ej. un USB>`. Reparte la privada en 3 partes, comprueba que 2 la reconstruyen, deja en la carpeta solo `biometric_legacy_public.pem` y borra `biometric_private.pem`. Si algo no cuadra, no borra nada. (Para hacerlo en el equipo sin red: copie allí la carpeta de claves, ejecute el comando sobre la copia y devuelva al servidor solo `biometric_legacy_public.pem`; luego borre la privada del servidor.)
2. Entregue cada parte a un custodio distinto, borre la privada de las copias de seguridad y arranque el backend. La variable `BIOMETRIC_SERVER_KEY` ya no existe: se puede quitar del `.env`.
3. En el panel IT importe una clave de custodia nueva generada con `generate` (RSA de 4096 bits, ADR-0001: la clave anterior de 3072 ya no se puede importar, pero se sigue aceptando como clave del servidor durante el periodo de gracia). Los vectores antiguos quedan descifrables con las partes.

**Rotación:** importar otra clave retira la anterior. Las firmas que esperaban en la cola sin conexión cifradas con la anterior se aceptan durante `BIOMETRIC_KEY_GRACE_HOURS` (72 h por defecto); después la tablet debe volver a abrir el documento. Cada cambio queda en la auditoría (`BIOMETRIC_KEY_ROTATED`).

**Descifrado (peritaje o requerimiento judicial):** solo con la herramienta (`decrypt`), con 2 partes, en el equipo sin red. La herramienta comprueba la firma PAdES del PDF, que el vector pertenece a ese documento, PDF original y firmas, y que el resumen de evidencia de la hoja corresponde a las muestras; exporta las muestras y levanta el acta de cadena de custodia (`acta-custodia.txt`). **El servidor ya no puede descifrar** los vectores de una clave de custodia.

**Información al paciente (RGPD art. 13):** en Configuración → General → *Información al paciente antes de firmar* guarde el texto que facilite el DPO. La tablet lo muestra en el editor de firma y cada documento firmado lo recoge en su hoja de evidencias.

**Copias de seguridad:** con custodia, el servidor solo guarda claves públicas: no hay nada que copiar aparte. Las partes las guarda cada custodio; perder más de una hace los vectores irrecuperables.

## 4. Credenciales iniciales, agentes y bloqueo de cuentas

### Primer arranque
Ya **no existen credenciales por defecto** y **ningún secreto inicial aparece en el log** (T-09.1). La configuración inicial se hace en la página `/setup`:

1. `setup-install.sh` crea el token de un solo uso `secrets/first_run_token` (0600), que el backend recibe como Docker secret. Léalo en el servidor:
   ```bash
   sudo cat secrets/first_run_token
   ```
2. Abra `https://<servidor>/setup` e introduzca el token. En el mismo formulario elija el usuario y la contraseña del SuperAdmin (mínimo 12 caracteres), y la contraseña del departamento `departamento-it` (mínimo 10). No se crea ningún perfil IT: los departamentos los administra el SuperAdmin (ADR-0018).
3. En cuanto se crea el SuperAdmin, `/setup` responde 404 para siempre, aunque el archivo del token siga en disco (no lo borre: `docker-compose.yml` lo monta).

El token vale **1 hora** desde que se generó. Si caduca antes de la configuración, genere otro (sin reiniciar): `./scripts/first-run-token.sh --renew`. Si alguien completa `/setup` antes que usted, no podrá entrar con sus credenciales: revise el acceso al servidor.

Lo que IT elige en `/setup` ya es definitivo (no se pide cambiarlo). El resto sigue igual (H-1): cualquier PIN que IT asigne o restablezca a un profesional y la contraseña de un departamento creada o restablecida por un administrador se cambian al entrar; mientras tanto el servidor responde 403 `MUST_CHANGE_SECRET` a todo salvo el cambio y el cierre de sesión. Para instalaciones automatizadas se pueden fijar de antemano en `.env` (`DEFAULT_TENANT_PASSWORD`, `SUPERADMIN_USERNAME`, `SUPERADMIN_INITIAL_PASSWORD`): esas cuentas nacen pendientes de cambio y, con `SUPERADMIN_INITIAL_PASSWORD`, `/setup` no está disponible. Si el servidor detecta una instalación antigua que aún usa `admin1234` / PIN `1234`, lo avisa en el log en cada arranque. La verificación en dos pasos del SuperAdmin es obligatoria con `ADMIN_2FA_REQUIRED=true` (se activa en el primer acceso).

### Quién administra y quién firma (ADR-0018)
- **SuperAdmin = el servicio de informática del hospital.** Hay una cuenta por técnico (panel → **Cuentas SuperAdmin**): todas iguales, cada una con su contraseña y su verificación en dos pasos. Cualquiera da de alta, desactiva o restablece a las demás, nunca la suya, y no se puede quedar la instalación sin ninguna cuenta activa. Así la auditoría muestra quién hizo cada cosa.
- **Administrar un departamento:** panel → Departamentos → **Administrar**. Se abre la administración de ese departamento (profesionales, plantillas, dispositivos, agentes, auditoría…) con un aviso morado; cada acción queda en su auditoría a nombre del SuperAdmin. Se usa desde un PC.
- **Profesionales:** todos firman. Cada uno pertenece a un solo departamento y tiene una categoría obligatoria (médico, enfermero o administrativo) que aparece en la hoja de evidencias; no cambia permisos. En la tablet solo ven la bandeja de firma.
- **Al actualizar desde una versión anterior** (migración 0010): los médicos, enfermeros y administrativos pasan a profesionales con su categoría y **los perfiles IT de los departamentos se desactivan** (no se borran: su autoría sigue en la auditoría). Antes de actualizar, asegúrese de tener una cuenta SuperAdmin que funcione. La variable `INITIAL_IT_PIN` desaparece.

Solo para demos y pruebas E2E: `SEED_DEMO=true` (en local, `cd backend && npm run seed:demo`) crea las credenciales fijas de demostración. **No lo use en producción.**

### Clave del agente de impresión
Cada departamento tiene su propia clave (panel IT → Integraciones → *Clave del agente de impresión*). Se muestra una sola vez; el servidor solo guarda su hash. Configúrela en cada PC clínico (propiedades `AGENT_KEY` y `TENANT_ID` del MSI, o `install.bat`); el ID del departamento aparece en el mismo recuadro. Es la única identidad del agente (ADR-0019): no hay certificado por equipo. Generar otra clave invalida la anterior. Ya no existe el secreto global `LOCAL_AGENT_SECRET` (se acepta como alias de `AGENT_KEY` en el agente, pero el servidor no lo reconoce).

### Acceso desde las tablets
Tras el login de departamento (código + contraseña) la tablet recibe un *token de dispositivo* (30 días, `DEVICE_TOKEN_TTL`) que necesita para listar operadores y enviar el PIN. Cambiar la contraseña del departamento lo invalida. Las tablets que ya estuvieran en uso deberán volver a hacer el login de departamento una vez.

**Inventario (C1):** Configuración → Dispositivos → *Inventario de dispositivos*. Cada tablet aparece al conectarse y conserva su identidad (`TABLET-…`) entre logins. Póngale nombre, fabricante, modelo y nº de serie: constan en la hoja de evidencias de cada firma. **Tablet perdida o robada:** *Bloquear*; su token deja de valer en menos de 30 s, sin cambiar la contraseña del departamento (cámbiela además si cree que también se conoce). Pads de firma y puestos de mostrador se registran a mano y el pad se empareja con su puesto.

El token lleva además la **identidad de la tablet** (`TABLET-…`, la asigna el servidor en cada login de departamento). Un documento solo se puede firmar desde la tablet que lo abrió (H-2): el JWT de un profesional copiado a otro equipo no basta. Las tablets conectadas antes de esta versión verán *"La tablet debe volver a conectarse al departamento"* al firmar: cierre la sesión del departamento (panel IT → Configuración → salir) y vuelva a entrar. Las firmas que queden en la cola offline de una tablet solo se envían desde esa misma tablet.

### Firmas sin conexión (PD-07, ADR-0016)
- Si la tablet pierde la red al firmar, guarda la firma **sellada para el servidor**: se cifra con la clave pública de la cola y la tablet no puede abrirla. En la tablet no queda legible la firma, los datos de los firmantes ni la sesión del profesional. Se envía sola al volver la red, aunque haya cambiado el turno o el profesional haya cerrado sesión, siempre que llegue antes de **12 h** desde que inició la sesión con que firmó (`OFFLINE_SIGNATURE_MAX_HOURS`). Pasado ese plazo, la firma queda como conflicto y hay que repetirla.
- La clave privada es el secreto `secrets/offline_queue_key` (RSA-4096), que crea `setup-install.sh` (o `migrate-secrets.sh` al actualizar). **No la regenere ni la pierda:** las firmas pendientes en las tablets solo se pueden recibir con ella. Va en la copia de claves (`backup.sh --keys`) con el resto de `secrets/`.
- La tablet descarga la clave pública al iniciar sesión con red: una tablet que no se ha conectado nunca con esta versión no puede firmar sin conexión (lo avisa).
- **Límites (T-07.2, T-07.4):** la tablet no deja firmar sin conexión si ya guarda **20 firmas** (`OFFLINE_QUEUE_MAX_SIGNATURES`), si lleva más de 12 h sin contactar con el servidor o si **su reloj difiere más de 5 minutos** del del servidor (lo mide en cada respuesta). En ese caso el profesional ve el motivo; con el reloj, revise la hora y la sincronización NTP de la tablet en el MDM. Las firmas guardadas que superan las 12 h pasan solas a conflictos.
- **Documento cambiado mientras tanto:** si el documento se anuló o se reemplazó en el servidor antes de recibir la firma, la firma no se aplica y la tablet lo muestra como conflicto. La hora que declaró la tablet y su desfase quedan en las evidencias del documento firmado; la hora legal sigue siendo la del sello de tiempo.
- **Tablet perdida o robada:** al bloquearla en el inventario, la próxima vez que contacte con el servidor borra su cola, su caché y su emparejamiento. Las firmas que llevara sin enviar se pierden (estaban cifradas: nadie podía leerlas).

### Certificado TLS del servidor (PD-06)
- **Emitido por la CA del hospital** (ADR-0004: AD CS si existe; si no, una CA interna propia, T-06.2, aplazada del piloto), nunca un autofirmado en producción. Se entrega como Docker secrets: la **cadena completa** (servidor + intermedias, PEM) en `secrets/tls_cert` y la clave en `secrets/tls_key`. `setup-install.sh` los toma de ahí o de `cert.pem` y `key.pem` en `SSL_CERTS_PATH`; si no hay ninguno, para y explica qué falta. **Solo para pruebas o demos:** `./setup-install.sh --dev-selfsigned` genera un autofirmado (397 días, con aviso en rojo de que no es apto para producción).
- **Permisos:** `tls_cert` es público (644, lo leen el proxy y el backend) y `tls_key` pertenece a root y es 600 (solo el proxy). Lo ajusta `scripts/secret-perms.sh`.
- **TLS del proxy (T-06.3):** solo TLS 1.2 y 1.3; en 1.2 solo suites ECDHE con AEAD (perfil intermediate de Mozilla sin DHE); HSTS de un año sin `preload`; OCSP stapling si el certificado indica un respondedor (con un autofirmado se ignora). `./scripts/verify-containers.sh` comprueba con `openssl s_client` desde el host que se rechazan TLS 1.0/1.1 y las suites débiles.
- **Estado y avisos (T-06.1, T-06.5):** `/api/health/details` (solo IT) informa de si el TLS es autofirmado y de los días que le quedan; un TLS autofirmado, ilegible o caducado degrada el estado (207). El panel de IT muestra un aviso ámbar a 30 días y rojo a 7 o menos (también si es autofirmado), y el cron diario de las 7:00 lo escribe en el log (aviso a 30 días, error a 7). El certificado de sello del hospital avisa igual, con error a 7 días.
- **Renovar:** sustituya `secrets/tls_cert` y `secrets/tls_key` y ejecute `docker compose restart proxy backend`. Si cambia la CA raíz, distribúyala antes a las tablets por el MDM ([guía de MDM](GUIA_IT.md)).

### Bloqueo por intentos fallidos
- Un profesional o SuperAdmin se **bloquea 15 min tras 5 PIN/contraseñas erróneos** consecutivos (30 min a los 10, hasta 2 h). Restablecer su PIN lo desbloquea.
- Además hay un límite por IP (30 fallos / 15 min en login de profesional y departamento; 10 en SuperAdmin). Configurable con `LOGIN_RATE_LIMIT_MAX` y `SUPERADMIN_LOGIN_RATE_LIMIT_MAX`.
- Los PIN de los profesionales son solo dígitos, de 4 a 8 (se admiten 4 y 6). Un PIN antiguo que no cumpla la regla deja de valer: restablézcalo desde el panel.
- Un documento que se queda bloqueado en firma (tablet apagada, sesión abandonada) vuelve a la bandeja automáticamente pasados `LOCK_TIMEOUT_MINUTES` minutos (30 por defecto); queda registrado en la auditoría.

### Verificación en dos pasos (IT y SuperAdmin, E2)
- Cada cuenta de IT la activa en Configuración → Seguridad y Firma → *Verificación en dos pasos*: se añade la clave a una app de autenticación (Microsoft o Google Authenticator, FreeOTP, Aegis…), se confirma con un código y se guardan los 10 **códigos de respaldo** (un solo uso). El SuperAdmin, en la pestaña **Seguridad** de su panel (mismo procedimiento; se abre sola al entrar si es obligatoria y aún no la tiene). Para desactivarla o generar códigos de respaldo nuevos pide su contraseña y un código actual.
- Con ella activada, el login pide el código además del PIN o la contraseña. Volver a confirmar el PIN dentro de una sesión abierta (abrir un documento, recuperar la tablet tras un traspaso) no lo pide. Los códigos fallidos cuentan para el bloqueo por intentos.
- **`ADMIN_2FA_REQUIRED=true` (recomendado en producción)** la hace obligatoria: IT y SuperAdmin sin ella solo pueden activarla. Los profesionales sanitarios no se ven afectados.
- **Pérdida del móvil:** use un código de respaldo para entrar y desactívela/actívela con el móvil nuevo. Si tampoco tiene códigos, otro IT puede restablecer la cuenta borrándola y creándola de nuevo, o, en el servidor, poniendo a `NULL` los campos `totp*` del usuario (quede constancia en el registro de incidencias).

### Quién administra la plataforma
Crear, editar y borrar departamentos y gestionar usuarios de **cualquier** departamento solo pueden hacerlo un SuperAdmin o un IT del departamento por defecto (`departamento-it`). Un IT de otro departamento administra únicamente el suyo.

### Configuración del backend: validación al arrancar y `.env.example` (T-00.7a)
- **El backend no arranca con una configuración incorrecta.** Al iniciar valida todas sus variables y, si algo falla, escribe en el log **cada problema** (con el nombre de la variable) y termina con código 1; el contenedor queda reiniciándose hasta que se corrija. Qué falla el arranque: (1) falta `JWT_SECRET` o `SUPERADMIN_JWT_SECRET` (o su `…_FILE`); (2) en producción (`NODE_ENV=production`, como en Docker) falta `ENGINE_API_KEY`; (3) una variable opcional tiene un valor mal escrito (p. ej. `ADMIN_2FA_REQUIRED=True` en vez de `true`, `RETENTION_YEARS=cinco`, `PORT=70000`, `TSA_POLICY=lenient`). Una variable vacía o ausente equivale a su valor por defecto. Los valores de los secretos nunca se escriben en el log.
- **Secretos por archivo.** `JWT_SECRET`, `SUPERADMIN_JWT_SECRET`, `CRYPTO_SECRET` y `ENGINE_API_KEY` pueden darse como `NOMBRE_FILE=/run/secrets/…`; si además existe la variable en claro, manda la variable. `CRYPTO_SECRET` no se exige al arrancar: sin él falla el cifrado de certificados al usarlo.
- **`.env.example` se genera, no se edita a mano.** Los valores por defecto salen del esquema (`backend/src/config-schema.ts`); si cambia un valor por defecto o se añade una variable, ejecute `cd backend && npm run gen:env-example` y suba el resultado (`npm run gen:env-example -- --check` solo comprueba). Un test de la CI falla si el archivo versionado no coincide con lo generado. Las variables de `docker-compose.yml` y del motor PDF (puertos, rutas de volúmenes, TSA, PAdES, certificado) aparecen en el ejemplo como líneas fijas hasta que el motor tenga su propio esquema (T-00.7b).
- **Para desarrollo:** el código lee la configuración solo con `config` (`backend/src/config-schema.ts`), nunca con `process.env`; un test lo vigila. Toda variable nueva se declara en `envSchema`, con su valor por defecto en `DEFAULTS`, y se coloca en `config-env-example.ts` (o se justifica en `NOT_IN_ENV_EXAMPLE`).

### Actualizar una instalación existente
Con Docker las migraciones se aplican al arrancar. En desarrollo: `cd backend && npx prisma migrate deploy`. Antes de `docker compose up`, ejecute `./scripts/migrate-secrets.sh`: crea los secretos que falten de versiones nuevas (token de `/setup`, T-09.1; clave de la cola sin conexión, ADR-0016) y copia el certificado TLS de `SSL_CERTS_PATH` (`cert.pem`, `key.pem`) a `secrets/tls_cert` y `secrets/tls_key` (T-06.1). Sin esos archivos `docker compose` no arranca.

### Ajustes, firma y tiempo real
- La contraseña del certificado y la clave del agente nunca se muestran tras guardarlas; en pantalla solo se indica que están configuradas. Para cambiarlas hay que escribir una nueva. (El envío de documentos por correo está desactivado de momento, por lo que ya no hay configuración SMTP.)
- Un documento solo lo puede firmar el profesional que lo reclamó. Si otro debe hacerlo, el primero lo libera (o un IT lo libera) y el segundo lo reclama de nuevo.
- **IT no reclama ni firma documentos** (D3, ADR-0009): en su bandeja, al tocar un documento pendiente se abre una **vista previa de solo lectura** que no lo bloquea (la descarga queda en la auditoría como `DOCUMENT_DOWNLOADED`). IT sí puede asignar la plantilla a un documento sin ella, liberar el bloqueo de otro y cancelar.
- Las actualizaciones en tiempo real (nuevos documentos, bloqueos) requieren sesión iniciada y solo llegan a los usuarios del mismo departamento.
- **PIN para ver documentos firmados** (Configuración → Seguridad y Firma): es un ajuste del departamento que solo IT puede cambiar y que se aplica a todas sus tablets. Con él activo, el servidor solo sirve un documento firmado si el profesional acaba de introducir su PIN (en los últimos 2 minutos); si no, responde 403 `PIN_REQUIRED` y la tablet lo pide. Los documentos firmados no se pueden eliminar antes del plazo de conservación (los borra la purga automática al vencer): la eliminación solo cancela documentos sin firmar.

### Motor PDF y certificado de sellado
- **Clave del motor:** `ENGINE_API_KEY` (la genera `setup-install.sh`) es obligatoria y debe ser la misma en el backend y en el motor. El motor no es accesible desde fuera de la red interna de Docker ni responde a peticiones sin esa clave.
- **El sistema no sella sin certificado.** Si no hay ninguno, la firma falla con un aviso claro (503) y el documento queda disponible para reintentar; nunca se devuelve un PDF "firmado" sin sello. Opciones:
  1. **Certificado del hospital en SuperAdmin** (recomendado, ADR-0019): un único certificado para todos los departamentos, que se sube en el panel de SuperAdmin → «Certificado de sello». Tiene preferencia sobre el del motor.
  2. **Certificado del motor:** colóquelo en `volumes/engine-cert/` y defina en `.env` `ENGINE_CERT_FILE=/app/cert/clinica.p12` y `ENGINE_CERT_PASSWORD`.
  3. **Solo pruebas/demos:** `ENGINE_DEV_CERT=true` genera un certificado autofirmado en memoria. **Los PDF no tienen validez legal.** Mientras esté activo:
     - `/api/health` responde 207 («degradado»), así que la monitorización lo detecta;
     - el panel de IT muestra un aviso rojo fijo;
     - cada documento sellado así queda marcado con «CERTIFICADO DE PRUEBAS» en su evento de firma de la auditoría.

     Aunque después se configure un certificado real, el aviso sigue visible, con el número de documentos afectados, mientras el departamento conserve documentos sellados así: hay que volver a firmarlos. Una vez revisados, IT puede pulsar «Marcar como revisado» en el aviso: queda registrado en la auditoría (`TEST_CERTIFICATE_ACKNOWLEDGED`) y el aviso reaparece si se sella otro documento con el certificado de pruebas. El aviso de que el motor *está* sellando con el certificado de pruebas no se puede cerrar. Si una instalación de demo pasa a producción, cambie el certificado (opción 1 o 2) y quite `ENGINE_DEV_CERT`.
- **La PKI de pruebas del proyecto (`tests/pki`) no sirve en un despliegue.** Sus claves privadas están en el repositorio, así que cualquiera podría falsificar sellos con ellas. Salvo con `ENVIRONMENT=development`, el motor la rechaza:
  - no arranca si `ENGINE_CERT_FILE` o `PADES_TRUST_ROOTS_FILE` son de esa PKI;
  - el panel de SuperAdmin no acepta subirla como certificado de sello (422);
  - nunca sella con ella.

  `./scripts/verify-containers.sh` falla si el certificado TLS del proxy es de esa PKI. Se reconocen por la organización «ClinicSign PRUEBAS - SIN VALIDEZ LEGAL». El certificado autofirmado de `ENGINE_DEV_CERT` no se ve afectado: su clave es aleatoria y sigue siendo solo para demos.
- `certificado_dev.p12` y `generate_cert.py` se eliminaron del repositorio (Q3); si queda una copia antigua de `certificado_dev.p12` en el servidor, bórrela.
- **El motor valida toda su configuración al arrancar** (`python-pdf-engine/settings.py`): si falta una variable obligatoria (la clave del motor, o la contraseña cuando hay `ENGINE_CERT_FILE`) o alguna tiene un valor no válido (`ENABLE_TSA`, `TSA_URL` sin HTTPS con la TSA activa, `TSA_POLICY`, `PADES_LEVEL`, `PADES_ALLOW_FETCHING`, `PADES_TRUST_ROOTS_FILE` ilegible), el contenedor no arranca. `docker compose logs python-engine` muestra un `SettingsError` con **todos** los problemas a la vez, uno por línea; nunca incluye el valor de la clave ni de la contraseña. Las variables, sus valores por defecto y sus reglas están en la cabecera de ese archivo. Una variable vacía equivale a no definida.

### Instalador del agente Windows
- Defina `PUBLIC_BASE_URL` en `.env` (p. ej. `https://clinicsign.hospital.local`). En producción el instalador no se genera sin ella, y no se confía en las cabeceras de la petición.
- El `.bat` descarga el ejecutable de `/downloads/windows-agent.exe`, **comprueba su SHA-256** y cancela si no coincide. Pide el ID del departamento y la clave del agente (panel IT → Integraciones) y los guarda en `C:\ClinicSign\.env`, accesible solo para el usuario que instala. Si no existe el ejecutable en `downloads/` responde 404.
- Para firmar el ejecutable con Authenticode (recomendado) hágalo antes de publicarlo en `windows-agent/bin`.
- **Certificado del servidor (HTTPS).** Si el servidor usa un certificado de la CA interna del hospital (o el autofirmado de `--dev-selfsigned`), el agente no confía en él y no sube nada. Copie el certificado raíz de la CA (o, con el autofirmado, `secrets/tls_cert`) en formato PEM al PC y añada a `C:\ClinicSign\.env` la línea `AGENT_CA_FILE=C:\ClinicSign\ca.pem`. Un certificado de una CA pública no lo necesita. El `curl` del instalador `.bat` tampoco acepta un certificado autofirmado: en ese caso, copie el ejecutable a mano.
- **Instalación como servicio (T-05.4).** El agente se instala con un MSI (servicio de Windows `ClinicSignAgent` con WinSW): ver [GUIA_IT.md](GUIA_IT.md) (propiedades `SERVER_URL`, `TENANT_ID`, `AGENT_KEY`, `CA_FILE`, `SPOOL_DIR` y `DEPARTMENT`, GPO, Intune, actualización y desinstalación). La impresora virtual es **bioPDF con licencia del hospital**, instalada por su IT antes del MSI (ADR-0015); el MSI solo la configura. El agente no se actualiza solo: IT despliega cada versión nueva del MSI (ADR-0019).
- **Identidad del agente (ADR-0019).** El agente se autentica con la clave del agente de su departamento sobre HTTPS; no hay CA de agentes, certificados de cliente ni registro por equipo.
- **Subidas.** Cada subida tiene 120 s de margen (`UPLOAD_TIMEOUT_MS`). Si el servidor pide esperar (429) se respeta su `Retry-After` y el documento no va a `errores`. Un PDF que el servidor ya aceptó pero que no se pudo mover a `procesados` (antivirus, bloqueo) queda apuntado en `.subidos.json` y no se vuelve a subir. Sin `AGENT_KEY` el agente no arranca. Antes de subir, el agente abre el archivo, comprueba que empieza por `%PDF-` y que no supera `MAX_PDF_BYTES` (20 MB por defecto) y calcula su SHA-256, que envía como `Idempotency-Key`; los intentos fallidos y las esperas se guardan en `spooler-mock/.cola.json` y sobreviven a un reinicio. El servidor responde 409 al mismo PDF del mismo equipo dentro de `UPLOAD_DUPLICATE_WINDOW_MINUTES` (60 por defecto) y el agente lo da por entregado; imprimir de nuevo el mismo documento dentro de esa ventana no genera otro.

### Requisitos de versiones (dependencias actualizadas por seguridad)
- **Motor PDF:** Python 3.11 o superior (la imagen Docker usa 3.11). Si tiene un entorno virtual antiguo en `python-pdf-engine/.venv`, bórrelo y vuelva a crearlo con Python 3.11 (`python3.11 -m venv .venv` y `pip install -r requirements.txt`): las dependencias parcheadas no se instalan sobre Python 3.9.
- **Node.js:** 22 LTS, 22.12 o superior (Node 20 dejó de tener soporte el 30-04-2026). El despliegue es Docker: el backend ya no se empaqueta como ejecutable. El agente de Windows sí se empaqueta con `@yao-pkg/pkg` y Node 22: `npm run build:exe` en `windows-agent/` genera `bin/windows-agent.exe`. Se compila sin bytecode (`--no-bytecode`), así que se puede generar el `.exe` x64 desde un Mac con Apple Silicon; el código va legible dentro del ejecutable, como en cualquier instalación con Node.
- Revise las dependencias periódicamente: `npm audit --omit=dev` en cada carpeta y `pip-audit -r python-pdf-engine/requirements.txt`.

### Estado del servicio (`/api/health`)
- **Público** (healthcheck de Docker, monitorización externa): `GET /api/health` devuelve solo `{"status":"ok"}` (200) o `{"status":"degraded"}` (207 si el motor PDF no responde o la licencia no es válida; 503 si no hay base de datos). El healthcheck del contenedor solo considera fallo un 5xx.
- **Detalle para IT**: `GET /api/health/details` con la sesión de un IT del departamento (cabeceras `X-Tenant-Id` y `Authorization`) devuelve el estado de la BD, el motor y la licencia (fecha de caducidad, modo solo lectura), las versiones (backend, Node, motor) y el tiempo en marcha. Incluye `clock`: la deriva del reloj frente al NTP (ver «Reloj del servidor y NTP»).

### Reloj del servidor y NTP (T-03.6)
- **El host debe sincronizar su reloj con los servidores NTP del hospital** (los mismos que usa el resto de la red; no los públicos de Internet si el cortafuegos no los permite). Todos los contenedores comparten el reloj del núcleo del host, así que se corrige una sola vez, en el host:
  - **Linux con chrony:** en `/etc/chrony/chrony.conf` (o `/etc/chrony.conf`) deje solo `server ntp1.hospital.local iburst` y `server ntp2.hospital.local iburst`; `sudo systemctl restart chrony`; compruebe con `chronyc tracking` y `chronyc sources -v`.
  - **Linux con systemd-timesyncd:** `NTP=ntp1.hospital.local ntp2.hospital.local` en `/etc/systemd/timesyncd.conf`; `sudo systemctl restart systemd-timesyncd`; compruebe con `timedatectl` (`System clock synchronized: yes`).
  - **Windows (host de Docker Desktop):** si el equipo está en el dominio, sincroniza con el controlador de dominio (`w32tm /query /status`; `w32tm /resync`); si no, `w32tm /config /manualpeerlist:"ntp1.hospital.local ntp2.hospital.local" /syncfromflags:manual /update`. (Con Docker Desktop los contenedores usan el reloj de su máquina virtual, que puede atrasarse al suspender el equipo.)
- **Cómo avisa ClinicSign.** Si define `NTP_SERVERS` en el `.env` (lista `host[:puerto]` separada por comas, máximo 5; nombres o IPv4), el backend compara su reloj con el de esos servidores mediante SNTP (UDP 123) y lo guarda en memoria 5 minutos (60 s si ningún servidor responde), así que el healthcheck de Docker no genera tráfico NTP continuo. Se usa el primer servidor de la lista que responda. `NTP_MAX_DRIFT_MS` (por defecto 1000) es la deriva máxima tolerada. Vacío = comprobación no configurada: no avisa ni falla. Tras cambiar el `.env`: `docker compose up -d`.
- **Qué significa cada estado** (`clock.status` en `GET /api/health/details`; `driftMs` es «reloj del servidor menos reloj del NTP», positivo = servidor adelantado):
  - `ok`: la deriva está dentro del umbral.
  - `drift`: la deriva supera `NTP_MAX_DRIFT_MS`. **Es un aviso, no una caída:** `/api/health` pasa a `207 degradado` (el healthcheck de Docker lo sigue dando por sano, solo falla con 5xx) y el log del backend lo registra. Corrija la sincronización NTP del host; el aviso desaparece solo en la siguiente comprobación (máximo 5 minutos).
  - `unreachable`: ningún servidor de `NTP_SERVERS` respondió en 2 s. No se puede medir la deriva y no degrada el estado, pero hay que revisar `NTP_SERVERS` y la regla de salida UDP 123.
  - `not_configured`: `NTP_SERVERS` vacío.
- **Por qué importa, y relación con la TSA (ADR-0002).** Un reloj desviado **no invalida el sello de tiempo de la TSA**: lo firma la TSA con su propio reloj y es lo que da valor legal a la firma. Lo que sí rompe es todo lo que depende del reloj del servidor: la coherencia de la auditoría (las marcas de tiempo de los eventos y su orden frente al sello de la TSA y a los sistemas del hospital, p. ej. el SIEM), la caducidad de tokens y sesiones (un reloj adelantado los caduca antes de tiempo; uno atrasado los alarga) y la comprobación de la vigencia de los certificados.
- **Comprobación manual:** `./scripts/verify-containers.sh` incluye el bloque `[reloj]`: indica si el host está sincronizado (`timedatectl` o `chronyc`) y mide la deriva desde el backend con `NTP_SERVERS`. Los problemas de reloj salen como avisos (`!`) y no cambian el código de salida.

### Licencia
La licencia es un control contractual, no una medida de seguridad. Se comprueba al arrancar (sin licencia válida el servidor no arranca) y después cada 6 h (`LICENSE_CHECK_INTERVAL_MS`). Si deja de ser válida (caducada, sustituida o borrada) el servidor **no se detiene**: pasa a **solo lectura**. Se pueden consultar y descargar documentos e iniciar o cerrar sesión, pero subidas, firmas, impresiones y cambios responden 503 `LICENSE_READ_ONLY` con un aviso en la tablet; las respuestas llevan la cabecera `X-License-Status: invalid` y el log lo indica. A menos de 30 días de la caducidad el log avisa en cada comprobación. Al renovar `license.key` el servicio se recupera solo en la siguiente comprobación (o al reiniciar).

### Orígenes permitidos (CORS)
En Docker (detrás del proxy) se aceptan el propio host y los orígenes de `ALLOWED_ORIGINS` (lista separada por comas); nunca uno cualquiera ni, por estar en la red local, una dirección privada que no esté en la lista. Si otra aplicación del hospital llama a la API desde el navegador con otro origen (p. ej. `https://intranet.hospital.local`), añádalo a `ALLOWED_ORIGINS`. Socket.io aplica la misma regla.

### Permisos de archivos
- El backend crea todo con permisos privados (umask 077): PDF, plantillas, certificados y la clave biométrica quedan en `0600` y sus carpetas en `0700`; al arrancar corrige la carpeta y el archivo de la clave biométrica si tenían permisos más abiertos.
- Al arrancar avisa en el log si encuentra copias `.env.bak.*` (las deja `migrate-secrets.sh` con los secretos en claro: bórrelas cuando compruebe que todo funciona) o un `.env` / `license.key` legible por otros usuarios (`chmod 600`).
- PostgreSQL se ejecuta como UID 70 y exige su carpeta en `0700`: `sudo chown -R 70:70 volumes/pg && sudo chmod 700 volumes/pg` (lo hace `setup-install.sh`).
- El repositorio de pgBackRest también es del UID 70: `sudo mkdir -p volumes/pgbackrest && sudo chown -R 70:70 volumes/pgbackrest && sudo chmod 750 volumes/pgbackrest` (o la ruta de `PGBACKREST_REPO_PATH`; lo hace `setup-install.sh`). Si falta o no es del UID 70, `clinicsign-db` no pasa a sano y la aplicación no arranca.
- **Plantillas globales.** El SuperAdmin puede crear y editar plantillas globales directamente con el editor completo (pestaña *Plantillas Globales* de su panel) o publicar como global una copia de la plantilla de un departamento, y la administración del departamento la importa como copia propia (*Plantillas → Plantillas globales*). Los PDF base de las globales se guardan en `uploads/_global/templates/`; inclúyala en las copias de seguridad. Retirar una global no cambia las copias ya importadas.
- **Cuarentena de departamentos eliminados.** Al dar de baja un departamento, sus PDF, plantillas y certificado no se borran: se mueven a `uploads/_deleted/<id>-<fecha>/` (la baja queda en la auditoría global con esa ruta). Pueden estar sujetos a plazos legales de conservación (por defecto 5 años, `RETENTION_YEARS`): vacíe esa carpeta a mano cuando venzan, y consérvela mientras tanto en las copias de seguridad.

### Endurecimiento de contenedores y secretos
- **Secretos como archivos.** `./setup-install.sh` crea `./secrets/` (permisos 700) con `jwt_secret`, `superadmin_jwt_secret`, `crypto_secret`, `engine_api_key`, `engine_cert_password`, `db_password` (superusuario de PostgreSQL `app_migrator`, que leen el contenedor de la BD y el servicio `db-migrate`: dueño UID 70, grupo 1000, `640`), `db_app_password` (rol `clinicsign_app` del backend, `600`) y `pgbackrest_cipher_pass` (cifrado del repositorio de WAL, solo el contenedor de la BD: dueño UID 70, `600`); Docker los monta en `/run/secrets`. Ya no están en el `.env` ni son visibles con `docker inspect`. **Ejecute la instalación con `sudo`**: cada archivo se asigna al usuario del contenedor que lo lee y queda en `600` (backend UID 1000; `engine_cert_password` del motor, UID 10001) y `engine_api_key`, que comparten ambos, en `640` con el grupo del motor. Sin `sudo` no se pueden asignar y quedan en `644` con un aviso (los contenedores no podrían leer un `600` ajeno). En una instalación existente: `sudo ./scripts/migrate-secrets.sh` los deja igual. **Incluya `./secrets` en las copias de seguridad** (en especial `crypto_secret`: sin él no se pueden descifrar las contraseñas de los certificados guardados) y no lo suba a ningún repositorio.
- **Instalación existente con secretos en el `.env`:** ejecute una vez `./scripts/migrate-secrets.sh` (conserva los valores actuales, genera `engine_api_key`, `db_password`, `db_app_password` y `pgbackrest_cipher_pass` si no existían y guarda una copia `.env.bak.*` que debe borrar cuando todo funcione) y luego `docker compose up -d --build`.
- **Contenedores:** sistema de archivos de solo lectura, sin capacidades de Linux, sin escalada de privilegios, límite de procesos y healthchecks. Ningún proceso de aplicación se ejecuta como root; el proxy nginx arranca como root solo para abrir los puertos 80/443 y sus procesos de trabajo pasan a un usuario sin privilegios.
- **Comprobación tras desplegar:** `docker compose up -d && ./scripts/verify-containers.sh` (revisa solo lectura, capacidades, usuario, healthcheck y que no haya secretos en el entorno; en `clinicsign-db`, además, que no publique puertos, que solo esté en la red interna y que el WAL se archive con pgBackRest; y avisa si el reloj del host no está sincronizado o se desvía del NTP; ver «Reloj del servidor y NTP»).
- **Si un contenedor no arranca tras activar el endurecimiento**, mire `docker compose logs <servicio>`: un error "Read-only file system" indica una ruta de escritura no prevista; añádala como volumen o `tmpfs` en `docker-compose.yml` (no desactive `read_only` globalmente).
- El frontend escucha en el puerto interno **8080** (el proxy apunta a `frontend:8080`).

### Cabeceras de seguridad y puerto HTTPS
- El proxy (`nginx-proxy.conf`) y el contenedor del frontend (`frontend-tablet/nginx.conf`) envían HSTS, `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` y `Referrer-Policy: no-referrer`, y no revelan la versión de nginx. Si cambia la CSP, cámbiela **en los dos archivos** (un test lo comprueba).
- **HSTS:** tras la primera visita por HTTPS, el navegador se niega durante un año a usar HTTP en ese nombre de host. Use un certificado en el que las tablets confíen antes de exponerlo; no active HSTS en un nombre que también sirva otras aplicaciones solo por HTTP.
- La tablet usa las fuentes del sistema (Roboto en Android, San Francisco en iPad, Segoe UI en Windows): no descarga nada de Internet y la CSP no admite ningún origen externo.
- **Puerto HTTPS no estándar:** `nginx-proxy.conf` es una plantilla. Al arrancar, la imagen nginx sustituye `${HTTPS_PORT}` (lo pasa `docker-compose.yml` desde el `.env`) y el redirect HTTP→HTTPS apunta a `https://<host>:<HTTPS_PORT>/`. Si cambia `HTTPS_PORT`, basta con `docker compose up -d proxy`. Si usa nginx fuera de este compose, sustituya `${HTTPS_PORT}` a mano en el archivo.
- Comprobación: `curl -sI http://<host>:<HTTP_PORT>/` debe devolver `301` con `Location: https://<host>:<HTTPS_PORT>/`, y `curl -skI https://<host>:<HTTPS_PORT>/` las cabeceras anteriores.

### Límites de subida y análisis de PDF
- Documentos y plantillas: máximo **20 MB** por PDF (el usuario recibe `413`); certificados: 512 KB. Peticiones JSON: 1 MB, salvo la firma (10 MB).
- El texto del PDF (para asignar plantilla y extraer DNI/NHC) se analiza en un hilo aparte, solo en las primeras **10 páginas** y durante un máximo de **15 s**. Si se supera, el documento entra igualmente en la cola **sin metadatos** (se asigna la plantilla a mano) y el log muestra `[DocumentIntelligence] Extracción de texto cancelada…`. Ajustable con `PDF_TEXT_MAX_PAGES` y `PDF_TEXT_TIMEOUT_MS` en el entorno del backend.

### Nombres de los PDF firmados (sin datos personales)
- Los PDF firmados se guardan como `uploads/<departamento>/completed/AAAA/MM/<uuid>_firmado.pdf`: ni el nombre ni la ruta llevan DNI, nombre, apellidos o NHC. El **patrón de nombre de la plantilla** (`[DNI]_[APELLIDO1]…`) ya no se usa en disco: solo da el nombre que ve el usuario al descargar (cabecera `Content-Disposition`). Los originales pendientes ya se guardaban con un nombre aleatorio. Al imprimir, el trabajo de CUPS lleva el nombre UUID.
- Los PDF del puesto (carpeta del agente Windows: `spooler-mock`, `procesados`, `errores`) conservan el nombre que les da el sistema que imprime; el agente no lo cambia y en sus logs solo aparece un hash. Si ese nombre lleva datos del paciente, limpie esas carpetas según la política del centro.

### Verificación de documentos firmados (CSV y QR)
- Cada documento firmado lleva en el pie de **todas** sus páginas un **Código Seguro de Verificación** (`CSV: XXXX-XXXX-XXXX-XXXX`) y, en la esquina inferior derecha, un **QR** con la URL `https://<servidor>/verificar?csv=…`. Ambos se imprimen antes del sello PAdES, así que forman parte de lo firmado.
- La URL del QR sale de `VERIFY_BASE_URL` o, si está vacía, de `PUBLIC_BASE_URL`. Sin ninguna válida (`http(s)://host[:puerto]`) el PDF lleva el CSV **sin QR** y el log lo avisa una vez. **Fije la URL antes de firmar en producción:** cada PDF conserva para siempre el QR con el que se selló.
- La página `https://<servidor>/verificar` no pide sesión: se introduce el CSV (o se llega desde el QR) y muestra estado, departamento, tipo de documento, fecha, roles de los firmantes, certificado de sellado y si lleva sello de tiempo. Para comprobar una copia, el usuario arrastra el PDF: la huella SHA-256 se calcula **en su navegador** (requiere HTTPS) y el archivo no se envía.
- La consulta (`GET /api/verify/<CSV>`) no devuelve nombres, números de documento ni identificadores internos. Está limitada a `VERIFY_RATE_LIMIT_MAX` consultas por minuto e IP (30 por defecto). Tras la purga RGPD responde «plazo de conservación finalizado» y conserva la huella, de modo que el paciente aún puede comprobar su copia.
- **Por defecto solo es accesible desde la red interna** (como el resto). Para que pacientes o terceros verifiquen desde fuera, use [`nginx-verify-public.conf.example`](../nginx-verify-public.conf.example): publica con otro nombre **solo** `/verificar`, sus archivos estáticos y `GET /api/verify/`; todo lo demás responde 404. Ponga ese nombre en `VERIFY_BASE_URL` y anótelo en la EIPD. **Desde Internet, reenvíe el tráfico solo al puerto propio de la verificación (8443), nunca al 443 del proxy:** el 443 atiende cualquier nombre de host con la aplicación completa, y el cortafuegos no filtra por nombre. La regla de entrada de la sección 1 cambia para ese nombre.
- Los documentos firmados antes de esta versión no tienen CSV: no se pueden consultar en `/verificar` (su integridad se sigue comprobando con la huella de la auditoría).

### Sello de tiempo (TSA) y política si no responde
- **Dónde se configura (ADR-0017):** en el panel de SuperAdmin, **«Sello de tiempo»**, sin tocar `.env` ni reiniciar. Se dan de alta las TSA en orden de preferencia (la primera es la principal; ADR-0002: **dos TSA cualificadas**, principal y respaldo; si la primera no responde se pide a la siguiente), cada una con su autenticación: sin autenticación, **usuario y contraseña**, **cabecera con token** (p. ej. `Authorization: Bearer …` o `X-Api-Key`) o **certificado de cliente** (.p12, TLS mutuo). Las credenciales se guardan cifradas con `CRYPTO_SECRET` y no se vuelven a mostrar; si cambia `CRYPTO_SECRET` hay que volver a escribirlas. Los cambios tardan hasta 30 s en aplicarse y quedan en la auditoría global (`TSA_CONFIG_CHANGED`, sin URL ni secretos).
- **«Probar conexión»** pide un sello de prueba con lo que está escrito (sin guardarlo) y muestra el certificado de la TSA, su cadena y la huella SHA-256 de la raíz. Coteje esa huella con la que publica el prestador y pulse «Confirmar esta raíz», o suba el certificado raíz en PEM. Compruebe además en la lista de confianza de la UE (EUTL) que el servicio es un sello de tiempo **cualificado**: el software no lo puede comprobar. Cada prueba queda en la auditoría (`TSA_CONNECTION_TESTED`).
- **Alternativa por variables:** `ENABLE_TSA=true` y `TSA_URLS` (HTTPS, separadas por comas, en orden) en `.env`. Solo se usan si la pantalla no tiene ninguna TSA, y no admiten credenciales. Con `ENABLE_TSA=true` y sin TSA, el motor no arranca. `TSA_URL` (una sola) se sigue aceptando por compatibilidad.
- **Empezar sin TSA (ADR-0017):** se puede poner en producción antes de contratar la TSA. Mientras no haya ninguna (ni en la pantalla ni en el motor), los documentos se sellan **sin sello de tiempo**, con la hora del servidor; el panel de IT lo avisa, la auditoría lo marca (`[SIN SELLO DE TIEMPO: no hay TSA configurada…]`) y `/verificar` lo dice. Al configurar la TSA, un trabajo (al guardar y luego cada hora, a y 20) añade a esos documentos un **sello de tiempo posterior**, conserva la versión anterior del PDF y lo audita (`LATE_TIMESTAMP_ADDED`). Ese sello prueba que el documento existía en esa fecha, **no la hora de la firma**: explíqueselo al hospital antes de empezar sin TSA.
- `TSA_POLICY` decide qué pasa si **ninguna** TSA responde (backend y motor leen la misma variable del `.env`):
  - `strict` (por defecto en `docker-compose.yml`, obligatorio en producción, ADR-0002): **la firma no se pierde**. El documento queda *Firmado, pendiente de sello* (`PENDING_TIMESTAMP`, ADR-0010), la tablet queda libre y el backend reintenta el sellado solo (cada 1, 2, 4… minutos, como mucho cada hora). Si un documento lleva más de 30 minutos esperando, se registra `TSA_PENDING_ALERT` (va al SIEM): revise las TSA y la conectividad.
  - `fallback` (solo desarrollo y demo): se firma igualmente, **sin sello de tiempo** (la fecha la pone el servidor). Queda en la auditoría con la marca `[SIN SELLO DE TIEMPO: TSA no disponible]` y un evento `TSA_UNAVAILABLE`.
  - Un valor distinto impide arrancar el motor; el backend lo trata como `strict`.
- **Error de sellado** (`SEAL_ERROR`, ADR-0010): tras sellar, el motor valida el PDF con pyHanko (firma íntegra, confianza si hay `PADES_TRUST_ROOTS_FILE`, sello de tiempo y, en B-LT/B-LTA, la información de validación). Si no la supera, el PDF no se entrega, se registra `DOCUMENT_SEAL_FAILED` y el documento queda en *Error de sellado*. Corrija la causa (raíces de confianza, revocación, certificado) y reinténtelo como IT con `POST /api/documents/<id>/retry-seal`.

### Conservación a largo plazo: PAdES B-LT y B-LTA (E5, T-03.1)
- Con la TSA activa, el nivel por defecto es `PADES_LEVEL=B-LT`: sello de tiempo de la TSA y la información de validación (cadenas de certificados y respuestas OCSP/CRL) dentro del PDF. `B-LTA` añade además un **sello de tiempo de archivo** desde el principio. `B-T` es solo el sello de tiempo. Así el documento sigue siendo verificable cuando caduquen el certificado de sellado y el de la TSA, durante todo el plazo de conservación.
- **Salida de red:** para obtener OCSP/CRL el motor debe poder llegar a las URL de revocación de la CA del certificado de sellado y de la TSA (abra solo esas en el cortafuegos). Con red, la revocación es **obligatoria**: si no se obtiene, el sellado falla (no baja de nivel en silencio). Con `PADES_ALLOW_FETCHING=false` se incluyen las cadenas sin revocación y el informe de autovalidación lo indica (`revocation: not-fetched`).
- **Confianza:** las raíces de las TSA se confirman en la pantalla «Sello de tiempo» (ver arriba). La raíz de la CA del certificado de sello, y cualquier otra, puede ir en `PADES_TRUST_ROOTS_FILE` (PEM, p. ej. `/app/cert/raices.pem` en el volumen del certificado); las dos fuentes se suman. Sin ninguna raíz, la autovalidación no puede comprobar la confianza y solo lo avisa en el log.
- Si no se puede reunir la información de validación, el sellado falla y el documento queda en *Error de sellado* (antes se sellaba en B-T anunciando otro nivel). El nivel de cada documento queda guardado y se muestra en `/verificar`.
- **Renovación automática (T-03.3):** cada día a las 4:30 el backend amplía, en una revisión incremental, los documentos B-LT y B-LTA cuyo certificado de TSA caduca en menos de `PADES_RENEW_BEFORE_DAYS` días (180): a un B-LT se le añade su primer sello de archivo (pasa a B-LTA) y a un B-LTA, uno nuevo. La firma original no cambia; **la versión anterior del PDF se conserva** junto al documento (`<nombre>.vN.pdf`, se purga con él) y `/verificar` sigue aceptando las copias ya entregadas. Cada renovación queda en la auditoría (`ARCHIVE_TIMESTAMP_RENEWED`). Si no hay TSA configurada, el log avisa de los pendientes.

### Impresión (CUPS)
- El backend imprime con `lp`, que necesita un servidor CUPS. **En Docker es obligatorio** definir en `.env` `CUPS_SERVER=<host>[:puerto]` (p. ej. `cups.hospital.local:631`): el contenedor no tiene CUPS propio ni ve las impresoras del host. Sin él, el botón Imprimir responde «La impresión no está configurada: defina CUPS_SERVER…» y no se envía nada.
- Las impresoras (`printer_name` global o la del mapeo de cada PC) deben existir con ese nombre en el servidor CUPS. Permita el tráfico del backend al puerto 631 de ese servidor. Comprobación rápida desde el host: `docker compose exec backend lp -h "$CUPS_SERVER" -d <impresora> /etc/hostname`.
- Fuera de Docker (solo desarrollo en Linux/macOS): sin `CUPS_SERVER` se usa el CUPS local.

### Perfil global de la plataforma
- El nombre y logotipo globales (Configuración → Apariencia) solo los cambia el IT del departamento por defecto o un SuperAdmin; el IT de cualquier otro departamento recibe «Acceso denegado».

### Certificado de sello del hospital (ADR-0019)
- Hay **un único certificado** para todo el hospital. Lo sube SuperAdmin en su panel → **«Certificado de sello»**. **El servidor lo valida antes de guardarlo**: contraseña correcta, clave privada, vigencia, uso de clave y que realmente puede firmar un PDF. Si algo falla se muestra el motivo y no se guarda nada (el certificado anterior sigue vigente). Se aceptan `.p12`/`.pfx` de hasta 512 KB. Tras subirlo se muestran el titular, el emisor y la caducidad; un certificado autofirmado se avisa pero se admite. La subida queda en la auditoría global (`CERTIFICATE_UPLOADED`).
- El archivo y su contraseña se guardan **cifrados en la base de datos** (AES-GCM con la clave `crypto_secret`), nunca en disco. IT ve en Configuración → Seguridad y Firma el titular y la caducidad, en solo lectura.
- **Si el certificado guardado no se puede descifrar, las firmas fallan con un mensaje claro** (no se usa en silencio el certificado del motor). Súbalo de nuevo para restablecerlo.
- **Aviso de caducidad:** se muestra en rojo a IT y a SuperAdmin si quedan menos de 30 días o ya caducó. Cada día a las 7:00 el backend escribe en el log `[Cron] [CERTIFICADO] … caduca en N día(s)` (aviso; error a 7 días o menos) o `CADUCÓ` (error). Conviene que la monitorización del centro alerte con esas líneas.
- **Nunca cambie `crypto_secret`** con el certificado ya configurado: lo haría ilegible y habría que volver a subirlo.

### Registro de auditoría
- Configuración → **Auditoría** (solo el SuperAdmin, administrando el departamento; cada departamento ve únicamente sus propios eventos): tabla con filtros por fechas, tipo de evento, profesional y documento, y **Exportar CSV** (hasta 10 000 filas; la exportación queda registrada como `AUDIT_EXPORTED`).
- **Integridad**: cada evento lleva el hash del anterior. El indicador de la pestaña (o `GET /api/audit/verify`) recorre la cadena: en verde, número de registros comprobados y el **último eslabón** (número y hash); en rojo, el primer registro alterado y el motivo (modificado, borrado, intercalado o insertado fuera del sistema). Si sale en rojo: no toque la base de datos, guarde una copia de `./volumes` y avise al responsable de seguridad.
- **Solo de inserción (ADR-0020):** la aplicación no puede modificar ni borrar la auditoría, y un trigger de PostgreSQL lo impide también al dueño de la tabla. Un error se corrige con un evento nuevo, nunca editando. Por eso **un departamento con actividad no se borra: se desactiva** (Departamentos → Editar → inactivo); solo se puede borrar uno recién creado y sin ningún evento.
- **Anclas cada hora (ADR-0020):** a y 45 de cada hora, por cada departamento con actividad, el servidor calcula la raíz Merkle de los eventos nuevos, la encadena con la anterior y la sella con la TSA de la pantalla «Sello de tiempo». Queda en la auditoría como `AUDIT_CHAIN_SEALED` (con el rango, la raíz y el hash del ancla). Sin TSA o con la TSA caída, el ancla se guarda sin sello y se reintenta cada hora. Quien controle la base de datos podría rehacer la cadena entera, pero no los sellos de la TSA ni las anclas que ya salieron del servidor.
- **Copia de las anclas fuera del servidor:** con SIEM, cada `AUDIT_CHAIN_SEALED` se envía siempre con su descripción (no lleva datos personales). Use `SIEM_SYSLOG_PROTOCOL=tls` (RFC 5425) y, si el colector usa una CA interna, `SIEM_SYSLOG_CA_FILE` con la ruta del PEM dentro del contenedor (móntelo con un volumen). **Sin SIEM**, la única copia externa es la copia de seguridad diaria al NAS, que custodia el mismo equipo de IT: es un riesgo aceptado (ADR-0020); en ese caso, guarde también de vez en cuando una exportación verificable fuera del servidor.
- **Exportación verificable y `tools/audit-verify`:** en la pestaña, **Exportación verificable** descarga un JSON con la cadena completa y las anclas con sus sellos (queda como `AUDIT_EXPORTED`). Cualquiera puede comprobarlo sin el servidor con `tools/audit-verify` (Python; ver su README): `python audit_verify.py auditoria.json --raices-tsa raices.pem --anclas-externas siem.log`. Detecta registros alterados, borrados o intercalados, una cadena rehecha y sellos que no corresponden; con `--anclas-externas` (las líneas del SIEM o una exportación anterior), también anclas rehechas.
- No inserte ni edite filas de `AuditLog` a mano: la base de datos lo impide y la verificación lo detectaría como manipulación.
- **Derechos del paciente (F3):** en la misma pestaña, *Derechos del paciente (RGPD)*. Busque por NHC o DNI/NIE y descargue un ZIP para el derecho de acceso: PDF firmados, `resumen.json` (estado, consentimiento, firmantes e identificación, fecha hasta la que se conserva) y `LEEME.txt` para el paciente. Cada búsqueda o exportación queda en la auditoría como `DATA_SUBJECT_ACCESS`, sin el identificador. La supresión no es posible hasta cumplir el plazo de conservación (`RETENTION_YEARS`); la tabla muestra la fecha por documento. El vector biométrico no se incluye (lo tramita el DPO con los custodios).
- **Envío al SIEM (F2):** con `SIEM_SYSLOG_HOST` (y `SIEM_SYSLOG_PORT`, `SIEM_SYSLOG_PROTOCOL=udp|tcp|tls`) cada evento se envía por syslog RFC 5424 (facility local0; `warning` para fallos de login, TSA caída o exportaciones; `notice` para cambios de seguridad) con un JSON: id, fecha, departamento, evento, operador (código interno), documento (UUID), posición y hash en la cadena. Solo se envía tras el commit. La descripción, que puede llevar nombres, no se envía salvo `SIEM_INCLUDE_DESCRIPTION=true`. En TCP hay reconexión y una cola de 1000 eventos; si se desborda, el log avisa de cuántos se descartaron (la auditoría en la BD sigue completa). Abra en el cortafuegos la salida hacia el colector y solo hacia él.
- **Logs técnicos al SIEM:** use el driver de logging de Docker (p. ej. `logging: { driver: syslog, options: { syslog-address: "udp://siem.hospital.local:514", tag: "clinicsign-{{.Name}}" } }` en cada servicio de `docker-compose.override.yml`); ya son JSON sin datos personales (ver *Logs*).

### Errores y soporte
- Cuando algo falla de forma inesperada, el usuario ve un mensaje genérico con una **referencia** de 8 caracteres (también en la cabecera `X-Request-Id`). El detalle real **solo** está en el log del servidor: `docker compose logs backend | grep '"requestId":"<referencia>"'` (todas las líneas de esa petición llevan la misma referencia).
- Los errores de configuración que el usuario puede resolver (certificado caducado o sin contraseña, impresora sin configurar, motor sin certificado) sí se muestran tal cual.
- Los orígenes CORS no autorizados reciben `403`; las rutas `/api` inexistentes, `404`; ambos en JSON.



### Logs (`LOG_LEVEL`)
- **Formato.** En producción (Docker) el backend escribe **una línea JSON por evento** en la salida estándar (`docker compose logs backend`), con `time`, `level`, `msg` y, si ocurre durante una petición, `requestId`. Ejemplo para filtrar errores: `docker compose logs backend | grep '"level":"error"'`. En desarrollo (`npm run dev`) se ve en texto legible. El motor PDF escribe `fecha [NIVEL] pdf-engine – mensaje`.
- **Nivel.** Variable `LOG_LEVEL` en el `.env` (Docker la pasa al backend y al motor): `trace`, `debug`, `info`, `warn`, `error`, `fatal` o `silent`; en el motor un valor no reconocido equivale a `info`, que es el valor por defecto; el backend, en cambio, no arranca con un valor no válido (ver *Configuración del backend*). Con `debug` el backend añade las conexiones de sockets y los eventos emitidos; no lo deje activado de forma permanente.
- **Sin datos personales.** Antes de escribir, el backend y el motor sustituyen por `[REDACTED]` contraseñas, PIN, tokens, cabeceras de autenticación, vectores biométricos y metadatos del paciente; en el texto, los DNI/NIE pasan a `[DNI]`, los NHC y la cadena `DNI_APELLIDOS_NHC…` se ocultan y las rutas de `uploads/` se recortan a `uploads/[REDACTED]`. Los logs pueden contener identificadores internos (documento, departamento, operador) para poder investigar incidencias. Si un recolector de logs centralizado los reenvía fuera del servidor, aplique igualmente la política de retención del centro.
- **Sin credenciales iniciales en el log** (T-09.1): el primer arranque solo avisa de que falta la configuración inicial en `/setup`; el token está en `secrets/first_run_token`, nunca en el log (ver *Primer arranque*). Si actualiza desde una versión anterior que sí las escribía y su sistema conserva esos logs, purgue esas líneas.

## 5. Alta disponibilidad: varias réplicas del backend (opcional)

El piloto funciona con **un solo backend** (ADR-0007: un servidor, RTO de 4 h) y no necesita nada de esta sección: sin REDIS_URL todo va en memoria, como siempre. Esta sección es para quien, más adelante, quiera ejecutar varias réplicas del backend.

- **Activar el estado compartido.** En el .env pon REDIS_URL=redis://redis:6379 y arranca con docker compose --profile ha up -d. El servicio 
edis (imagen 7.2, la última con licencia BSD) solo guarda estado efímero (eventos de Socket.io, contadores de límites y cerrojos): sin persistencia, sin puertos y en una red interna; puede reiniciarse sin perder datos.
- **Qué falta para desplegar réplicas.** Este cambio deja el backend preparado, pero el compose actual no escala: hay que quitar container_name del backend, poner un balanceador con **afinidad de sesión** (Socket.io usa sondeo largo) y compartir el volumen uploads entre réplicas. Está fuera de esta tarea.

Estado que vive en la memoria de cada proceso y cómo queda con varias réplicas:

| Estado | Con varias réplicas |
| --- | --- |
| Cadena de auditoría por departamento (cola en memoria) | Resuelto, con o sin Redis: withAuditTransaction toma pg_advisory_xact_lock en PostgreSQL hasta el commit, y el índice único (tenantId, chainSeq) queda como última red |
| Eventos de Socket.io | Con REDIS_URL pasan por el adaptador de Redis: una tablet recibe lo que emite cualquier réplica |
| Límites de peticiones (login, subida, API v1, verificación, telemetría…) | Con REDIS_URL el contador es del conjunto. Sin él, cada réplica cuenta aparte (el límite real es N veces mayor). Si Redis cae, los límites no bloquean (se registra el error): no debe impedir el login |
| Trabajos programados (
ode-cron) y cola de webhooks | Con REDIS_URL un cerrojo por trabajo hace que solo una réplica lo ejecute en cada turno; si Redis falla, el turno se salta y se reintenta. **Sin REDIS_URL, todas lo ejecutarían: no se admiten varias réplicas sin Redis** |
| Caché de 30 s del estado de las tablets | No se comparte: bloquear una tablet puede tardar hasta 30 s en verse en cada réplica (igual que hoy en una sola) |
| Hash del instalador del agente, comprobación de reloj (NTP), cola de envío al SIEM, temporizador de licencia, caché de claves | Por proceso y sin efecto: cada réplica hace lo suyo (cada una envía al SIEM los registros que escribe y verifica la licencia) |

## Anexo A. Despliegue del agente Windows en los PC clínicos

> **Estado: sin verificar en un PC real.** El MSI, WinSW y las acciones personalizadas se escribieron sin acceso a Windows
> con WiX ni a un servicio de WinSW: pruebe todo en un PC piloto antes de desplegar. Lo que sí se probó en Windows de
> desarrollo: las ACL con `icacls`, la validación de parámetros de `configure.ps1` y los tests del agente. La impresora virtual usa **bioPDF con licencia del hospital** (ADR-0015, aceptado): su configuración se
> escribió según la documentación de bioPDF pero **no se ha probado con bioPDF instalado**.

### Qué instala el MSI

- `C:\Program Files\ClinicSign Agent\`: `windows-agent.exe`, el servicio de Windows **ClinicSignAgent** (WinSW), los
  scripts de configuración y el `.env` con el servidor, el departamento (`TENANT_ID`) y la clave del agente (`AGENT_KEY`).
  El `.env` solo lo leen SYSTEM, la cuenta del servicio y los administradores.
- La carpeta de impresión (`C:\ProgramData\ClinicalPrintSign\spool` por defecto) la escribe la cola de impresión y la
  lee el agente.
- El agente se identifica con la **clave del agente de su departamento** sobre HTTPS (ADR-0019): no hay certificado por
  equipo ni registro.

### Requisito previo del hospital: bioPDF (impresora virtual)

El flujo es «imprimir a una carpeta»: el profesional elige la impresora «Firma en tablet - {departamento}» y el PDF aparece,
sin diálogos y con nombre único, en la carpeta que vigila el agente. Esa impresora usa **bioPDF** (la versión comercial de
Bullzip PDF Printer) y su **licencia es del hospital**: ClinicSign **no la incluye, no la instala ni redistribuye bioPDF ni
Ghostscript** (ADR-0015). La versión gratuita de Bullzip solo cubre el uso comercial hasta 10 usuarios; compruebe la
licencia vigente antes de comprar.

1. IT compra la licencia de bioPDF y **la despliega en los PC antes del MSI**, por GPO o Intune, con su instalador (consulte
   en la documentación de bioPDF las opciones de instalación desatendida: este proyecto no las ha verificado). bioPDF instala
   la impresora «PDF Writer - bioPDF»; Ghostscript va con bioPDF y lo instala el hospital como parte de él.
2. Al instalar el MSI con la propiedad `DEPARTMENT`, el MSI **detecta** esa impresora y crea la cola «Firma en tablet -
   {DEPARTMENT}» con su mismo controlador y puerto, y le escribe un `global.ini` de guardado automático (formato de la
   documentación de bioPDF: `Output=<SPOOL_DIR>\<basedocname>_<guid>.pdf`, `ShowSettings=never`, `ShowSaveAs=never`, sin
   avisos de sobrescritura). El archivo va en `C:\ProgramData\PDF Writer\Firma en tablet - {DEPARTMENT}\global.ini`.
3. **Si bioPDF no está instalado, el MSI no falla**: no crea la impresora y deja el código de salida 3 en el registro
   (`/l*v`: «CustomAction ConfigurePrinter returned actual error code 3»). Instale bioPDF y repita en ese PC, como
   administrador: `"C:\Program Files\ClinicSign Agent\windows-agent.exe" --configure-printer --department "Urgencias"`.
4. **Sin verificar con bioPDF real** (pruébelo en el PC piloto antes de desplegar): que la cola nueva lea el `global.ini` de
   su propio nombre y el nombre exacto de la impresora base. Compruébelo con
   `"C:\Program Files\bioPDF\PDF Writer\gui.exe" printer="Firma en tablet - Urgencias" info` (muestra las rutas de
   configuración que usa) e imprimiendo un documento: debe aparecer un PDF `<nombre>_<guid>.pdf` en `SPOOL_DIR` sin diálogos.
   Si el nombre de la impresora base es otro, use `--base-printer "<nombre>"`.

El nombre del PDF conserva el del documento que se imprime (lo usan las reglas de plantilla por palabra clave): si ese nombre
puede llevar datos del paciente, limpie las carpetas del puesto según la política del centro.

### Antes de desplegar

1. IT genera la **clave del agente** del departamento en el panel (Configuración → Integraciones → «Clave del agente de
   impresión»). Se muestra una sola vez; en el mismo recuadro aparece el **ID del departamento** (`TENANT_ID`). La misma
   clave sirve para todos los PC del departamento.
2. Copie la CA del hospital a los PC si el servidor usa una CA interna (propiedad `CA_FILE`).
3. Compruebe el SHA-256 de `ClinicSignAgent-X.Y.Z.msi` con `SHA256SUMS.txt` del artefacto de la compilación. Si el hospital
   usa AppLocker/WDAC y exige ejecutables firmados, hace falta el certificado de firma de código (H-07); sin él el MSI sale
   sin firmar.

### Instalación silenciosa

Propiedades del MSI:

| Propiedad | Obligatoria | Descripción |
| --- | --- | --- |
| `SERVER_URL` | Sí | `https://servidor` (solo HTTPS) |
| `TENANT_ID` | Sí (al instalar) | ID del departamento (panel de IT → Integraciones → Clave del agente de impresión) |
| `AGENT_KEY` | Sí (al instalar) | Clave del agente del departamento. Oculta en el registro de `msiexec`. En una actualización se puede omitir junto con `TENANT_ID`: se conservan las del `.env` |
| `CA_FILE` | No | Ruta en el PC a la CA del hospital (PEM) |
| `SPOOL_DIR` | No | Carpeta de impresión (por defecto `C:\ProgramData\ClinicalPrintSign\spool`; sin barra final) |
| `DEPARTMENT` | No | Nombre del departamento (letras, números, espacios, `.`, `-` y `_`; máx. 60). Con bioPDF ya instalado, crea la impresora «Firma en tablet - {DEPARTMENT}». Sin él, no se toca ninguna impresora |

Comando (como administrador o SYSTEM):

```powershell
msiexec /i ClinicSignAgent-1.0.0.msi /qn /l*v C:\Windows\Temp\clinicsign-agent.log SERVER_URL=https://clinicsign.hospital.local TENANT_ID=<id del departamento> AGENT_KEY=<clave del agente> CA_FILE=C:\ClinicSign\ca.pem DEPARTMENT=Urgencias
```

`AGENT_KEY` está marcada como oculta: no aparece en el registro de `msiexec`. Aun así es un secreto: no la deje en scripts
versionados ni en recursos compartidos que pueda leer cualquiera. Si se filtra, genere otra en el panel y vuelva a
desplegar el MSI con la nueva en los PC del departamento.

#### GPO

Un MSI de GPO (Configuración del equipo → Directivas → Configuración de software) no admite propiedades por línea de
comandos; use una **transformación** (`.mst`) con `SERVER_URL`, `TENANT_ID`, `AGENT_KEY`, `CA_FILE` y `DEPARTMENT`
(una por departamento), o un script de inicio del equipo con el comando anterior. Guarde la transformación donde solo
puedan leerla las cuentas de equipo del departamento: contiene la clave del agente.

#### Intune

Aplicación de línea de negocio (`.msi`) con la línea de comandos de instalación:

```text
msiexec /i "ClinicSignAgent-1.0.0.msi" /qn SERVER_URL=https://clinicsign.hospital.local TENANT_ID=<id> AGENT_KEY=<clave> CA_FILE=C:\ClinicSign\ca.pem
```

Regla de detección: «MSI» con el código de producto, o archivo `C:\Program Files\ClinicSign Agent\windows-agent.exe`.
Asigne la aplicación al grupo de equipos de cada departamento (una por departamento, cada una con su clave).

### Comprobar la instalación

```powershell
Get-Service ClinicSignAgent
```

Debe estar `Running`. Imprima un documento de prueba: debe aparecer en la bandeja de las tablets del departamento, y en la
auditoría como `DOCUMENT_RECEIVED` con el nombre del PC. En el PC: logs en `C:\Program Files\ClinicSign Agent\` (`agent-AAAA-MM-DD.log` y los de WinSW).

### Actualizar

No hay actualización automática (ADR-0019). Despliegue la versión nueva del MSI por GPO o Intune, o instálela encima a mano
(`SERVER_URL` basta: si omite `TENANT_ID` y `AGENT_KEY` se conservan los del `.env`). Conserva el servicio y la
configuración.

### Desinstalar

```powershell
msiexec /x ClinicSignAgent-1.0.0.msi /qn
```

Detiene y elimina el servicio. **No borra** `C:\ProgramData\ClinicalPrintSign\` (PDF pendientes): bórrela si retira el
equipo. Un PC concreto no se puede revocar por separado: si un equipo retirado o robado conservaba la clave, genere otra
en el panel y redepliegue el MSI en el resto de PC del departamento.

### Problemas frecuentes

- **No aparece la impresora «Firma en tablet - …»:** bioPDF no estaba instalado al instalar el MSI (código 3 en el registro) o
  no se pasó `DEPARTMENT`; instale bioPDF y ejecute `windows-agent.exe --configure-printer --department "<nombre>"`.
- **El servicio no arranca:** revise `SERVER_URL` y `CA_FILE` en `C:\Program Files\ClinicSign Agent\.env` y el log.
- **El servidor deniega al agente (401/403 en los logs):** la clave del agente no es la vigente (se generó otra en el
  panel) o el `TENANT_ID` no es el del departamento. Reinstale el MSI con los valores actuales.
- **El MSI falla con «Faltan las propiedades TENANT_ID y AGENT_KEY»:** es una instalación nueva; páselas en la línea de
  comandos o en la transformación.

## Anexo B. Configuración de las tablets con MDM

Para IT del hospital. Cómo preparar las tablets con el MDM del centro (Intune, Jamf, Workspace ONE u otro) para que
confíen en el certificado del servidor de ClinicSign y queden dedicadas a la firma. La prueba en tablets reales del
centro está en [PENDIENTES.md](PENDIENTES.md): esta guía describe el procedimiento; los nombres exactos de los menús dependen de la
versión de cada MDM.

### Por qué hace falta

La tablet usa el service worker, WebCrypto e IndexedDB del navegador, que solo funcionan en un **contexto seguro**
(HTTPS con un certificado en el que la tablet confía). Con un certificado autofirmado la tablet muestra avisos, el modo
sin conexión falla de forma intermitente y el personal se acostumbra a aceptar avisos de certificado, lo que facilita
un ataque de intermediario. Por eso el servidor usa un certificado de la CA del hospital (ADR-0004) y las tablets
reciben esa CA por el MDM. Nunca se pide al usuario que acepte un aviso de certificado.

### 1. Exportar la raíz de la CA

- **CA del hospital (AD CS, opción preferida del ADR-0004).** Exporte el certificado de la **CA raíz** (no el del
  servidor) en formato DER (`.cer`) o PEM. Si el certificado del servidor lo emite una CA intermedia, basta con
  distribuir la raíz: el servidor ya envía la cadena completa (`secrets/tls_cert`).
- **CA interna propia (T-06.2, si el hospital no tiene AD CS).** Exporte su raíz del mismo modo.
- Compruebe la huella SHA-256 de la raíz antes de distribuirla y anótela:
  ```bash
  openssl x509 -in raiz.pem -noout -fingerprint -sha256
  ```

### 2. Distribuir la raíz a las tablets

#### iPadOS (Apple Business Manager + MDM)

1. Cree un perfil de configuración con una carga de **certificado** (en Intune: perfil «Certificado de confianza»;
   en Jamf: carga «Certificate»; o un `.mobileconfig` con una carga `com.apple.security.root`) con la raíz.
2. Asígnelo al grupo de tablets de firma.
3. Un certificado raíz instalado por el MDM es de confianza para TLS sin más pasos. Si alguna vez se instala a mano
   (pruebas), hay que activarlo en Ajustes → General → Información → Ajustes de confianza de certificados.

#### Android Enterprise

1. Cree un perfil de **certificado de confianza** con la raíz (en Intune: «Certificado de confianza» para Android
   Enterprise, dispositivo dedicado o totalmente gestionado).
2. Asígnelo al grupo de tablets. Chrome confía en las CA instaladas así para la navegación y para la PWA.

### 3. Tablet dedicada a la firma (modo quiosco)

- **iPadOS:** dispositivos supervisados. Añada un **Web Clip** con la URL del servidor (`https://<servidor>/`) en
  pantalla completa y bloquee el dispositivo en modo de aplicación única (en Intune: perfil de quiosco; en Jamf:
  «Single App Mode»), o use Acceso guiado si el centro no supervisa los iPad.
- **Android Enterprise:** dispositivo dedicado (COSU) con la pantalla de inicio gestionada del MDM (en Intune:
  Managed Home Screen) en modo de aplicación única con Chrome, o con la PWA instalada desde Chrome.
- Deshabilite en ambos la instalación de aplicaciones, las capturas de pantalla y el acceso a los ajustes.

### 4. Bloqueo y borrado remotos

- Código de desbloqueo obligatorio y bloqueo automático tras pocos minutos de inactividad (la aplicación además
  cierra la sesión del profesional por inactividad).
- Cifrado del dispositivo activado (por defecto en iPadOS y en Android con código).
- Procedimiento de pérdida o robo: **bloqueo y borrado remotos** desde el MDM y, en el panel de IT de ClinicSign,
  bloquear la tablet en el inventario (la tablet deja de poder usar la API: 403 `DEVICE_BLOCKED`).

### 5. Comprobaciones tras la distribución

En una tablet de cada modelo, con el perfil ya aplicado:

1. Abra `https://<servidor>/`: el navegador no muestra ningún aviso y el candado indica una conexión segura. Si
   aparece un aviso, la raíz no llegó o el certificado del servidor no incluye el nombre con el que se accede
   (revise el SAN del certificado).
2. Inicie sesión en el departamento y compruebe que se ven los documentos.
3. **Service worker registrado:** desde un ordenador conectado a la tablet, con el inspector remoto (Safari →
   Desarrollo en un Mac para iPad; `chrome://inspect` en Chrome para Android), en Aplicación → Service workers debe
   aparecer el de ClinicSign como activo. En Android también se ve en `chrome://serviceworker-internals`.
4. Desconecte la red, firme un documento de prueba y vuelva a conectarla: la firma se envía sola (modo offline).
5. En el panel de IT del servidor, `/api/health/details` no debe avisar de certificado autofirmado
   (`serverCertificates.tls.selfSigned` en `false`).

### 6. Renovación del certificado del servidor

El panel de IT avisa a 30 días y de forma crítica a 7 días de la caducidad del certificado TLS (T-06.5). Al renovarlo
con la misma CA raíz, las tablets no necesitan cambios: sustituya `secrets/tls_cert` (cadena completa) y
`secrets/tls_key` en el servidor y ejecute `docker compose restart proxy backend`. Si cambia la CA raíz, distribuya la
nueva por el MDM **antes** de cambiar el certificado del servidor.

## Anexo C. Auditoría de seguridad del 2026-10-27

Auditoría del 2026-10-27 sobre `backend/`, `python-pdf-engine/`, `windows-agent/`, `frontend-tablet/`, `docker-compose.yml`,
`nginx-proxy.conf` y los scripts de instalación, con pruebas de concepto contra una copia aislada. **Todos los hallazgos
están corregidos.** Este documento se conserva solo como índice: sus identificadores los citan el código, los tests
(`backend/src/__tests__/security/`) y la EIPD. Lo que falta está en
[PENDIENTES.md](PENDIENTES.md). El informe completo, con las pruebas y los arreglos de cada hallazgo, está en
el historial de git de este archivo.

| ID | Gravedad | Hallazgo | Corrección | Tests |
| --- | --- | --- | --- | --- |
| C1 | Crítica | Lectura de datos de pacientes sin autenticación | Sesión obligatoria y token de dispositivo | `c1-*` |
| C2 | Crítica | Secreto del agente de ingesta por defecto | Clave por departamento, guardada con hash y rotable | `c2-*` |
| C3 | Crítica | Credenciales por defecto conocidas | Secretos iniciales aleatorios y `/setup` con token (T-09.1) | `c3-*` |
| C4 | Crítica | Escalada horizontal entre departamentos (rol IT) | Usuarios y rutas acotados por departamento | `c4-*` |
| H1 | Alta | Sin límite de intentos ni bloqueo | Bloqueo de cuenta y limitador por IP en los logins | `h1-*` |
| H2 | Alta | Secretos expuestos a cualquier rol | Ajustes enmascarados y lista blanca de escritura | `h2-*` |
| H3 | Alta | Firma por un operador distinto del que reclamó | El firmante debe ser quien reclamó | `h3-*` |
| H4 | Alta | Instalador `install.bat`: inyección y sin integridad | Listas blancas y comprobación del SHA-256 del ejecutable | `h4-*` |
| H5 | Alta | Motor PDF sin autenticación | `X-Engine-Key` obligatoria y sin root | `test_security.py`, `h5-h7-*` |
| H6 | Alta | Sockets sin autenticación y error de sala | JWT en el handshake y sala por departamento | `h6-*` |
| H7 | Alta | Sellado degradable en silencio | Sin certificado no se sella; nunca un PDF sin firma | `test_security.py`, `h5-h7-*` |
| H8 | Alta | Dependencias con vulnerabilidades conocidas | Actualizadas; `npm audit` y `pip-audit` en la CI | CI |
| H-1 | Alta (fase 5) | Secretos iniciales sin cambio obligatorio | `mustChangeSecret` y pantalla de cambio forzoso | `f5-h1-*` |
| H-2 | Alta (fase 5) | Firma desde una tablet distinta de la que reclamó | Identidad de tablet en el token de dispositivo | `f5-h2-*` |
| M1 | Media | Cifrado débil de la contraseña del `.p12` | AES-256-GCM con scrypt; validación del certificado al subirlo | `m1-*` |
| M2 | Media | Errores internos expuestos | Manejador global de errores con referencia por petición | `m2-*` |
| M3 | Media | Telemetría sin autenticación ni límites | Token de dispositivo, límites de tamaño y de peticiones | `m3-*` |
| M4 | Media | Plantilla de otro departamento asignable | Comprobación del departamento en la transacción | `m4-*` |
| M5 | Media | Sesión sin revocación y caché de la API en el service worker | `tokenVersion` y sin caché de `/api/` | `m5-*` |
| M6 | Media | Cabeceras de seguridad ausentes | CSP, HSTS y cabeceras en nginx | `m6-*` |
| M7 | Media | DoS por subidas y análisis de PDF | Límites de tamaño y análisis en un worker con tiempo máximo | `m7-*` |
| M8 | Media | Correo con adjunto a cualquier destinatario | Envío por correo eliminado | `m8-*` |
| M9 | Media | Datos personales en nombres de archivo; la purga no borraba los PDF | Nombres con UUID (M9-a); la purga borra los PDF (M9-b) | `m9a-*` |
| M10 | Media | Auditoría insuficiente | Eventos nuevos, cadena de hash por departamento, consulta y exportación | `m10-*` |
| M11 | Media | Contenedores con root y secretos en variables | Solo lectura, sin capacidades y Docker secrets | `m11-*` |
| B1 | Baja | `/api/health` público demasiado detallado | Detalle solo para IT en `/api/health/details` | `f5-b1-*` |
| B2 | Baja | Licencia comprobada solo al arrancar | Comprobación periódica y modo de solo lectura | `f5-b2-*` |
| B3 | Baja | CORS permisivo en el modo standalone (retirado) | Lista de orígenes y comparación del puerto | `f5-b3-*` |
| B4 | Baja | Enumeración de usuarios | Resuelto con C1 | `c1-*` |
| B5 | Baja | Secretos débiles y archivos legibles | umask 077 y permisos de los secretos | `f5-b5-*` |
| B6 | Baja | Logs con datos personales | Logger único con redacción | `b6-logger`, `test_logging.py` |
| L7 | Baja | TSA caída sin política definida | `TSA_POLICY` y evento `TSA_UNAVAILABLE` | `l7-*`, `test_tsa_policy.py` |
| L8 | Baja | `CUPS_SERVER` sin validar | Lista blanca de caracteres | `l8-l9-*` |
| L9 | Baja | Perfil global modificable por cualquier IT | Solo el administrador global | `l8-l9-*` |
