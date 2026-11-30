# Pruebas de carga (k6) · T-00.9

Escenarios k6 de los **objetivos no funcionales** (`docs/rendimiento-base.md`, «Objetivos no funcionales»).
Hoy sirven de **línea base**: los resultados de la última ejecución están en
[`docs/rendimiento-base.md`](../../docs/rendimiento-base.md). Los umbrales de k6 de cada escenario son los
objetivos del plan, pero son **informativos**: `run.sh` no falla aunque se crucen (salvo `LOAD_ENFORCE_THRESHOLDS=1`).
T-09.6 los convertirá en un job nocturno que sí falla.

| Escenario | Objetivo del plan | Qué hace |
| --- | --- | --- |
| `pdf-a-tablet` | PDF impreso → visible en la tablet, p95 ≤ 3 s | Agentes de impresión suben PDF; 10 tablets por socket; mide hasta que la bandeja de la tablet lo muestra |
| `firma-sellado` | Firma enviada → PDF sellado con TSA, p95 ≤ 5 s y p99 ≤ 10 s | Ciclo subir-reclamar-descargar-firmar contra la TSA simulada (300 ms): `normal` a 30 firmas/min y `escalera` de 1 a 8 firmas/s |
| `tablets-websocket` | 150 tablets simultáneas | Escalera de 10 a 150 sockets (la orden decía 40; la tabla del plan, 150), con el efecto «manada» de las recargas de bandeja, y una `tormenta` de 150 conexiones a la vez |
| `carga-sostenida` | 30 documentos/min durante 1 h sin errores | Ciclo completo a 30 documentos/min con 40 tablets conectadas; 5 min en la línea base |

El objetivo «tamaño máximo de PDF» lo cubren los tests de límite del backend y del motor, no k6.

## Uso

```bash
# Requisitos: node >=22 y npm, python3 con el entorno del motor (pyHanko, reportlab, pypdf, uvicorn...), openssl, curl y,
# para k6, el binario `k6` o Docker (imagen grafana/k6, que se usa si no hay binario).
python3 -m venv /tmp/venv-carga && /tmp/venv-carga/bin/pip install -r python-pdf-engine/requirements.txt
export LOAD_PYTHON=/tmp/venv-carga/bin/python

e2e-tests/load/run.sh all                       # arranca el stack, lanza los 4 escenarios y apaga todo (~30 min)
e2e-tests/load/run.sh up                        # solo arrancar el stack
e2e-tests/load/run.sh run firma-sellado         # un escenario contra el stack arrancado
e2e-tests/load/run.sh down                      # apagar y limpiar
e2e-tests/load/run.sh list                      # escenarios
```

Todo lo que genera una ejecución (registros, resultados, secretos, licencia y p12 de prueba) va a `LOAD_RUN_DIR`
(por defecto `$TMPDIR/clinicsign-load`), **fuera del repositorio**. Los resultados quedan en `$LOAD_RUN_DIR/results/`:
`<escenario>.json` (resumen de k6), `<escenario>.txt` (salida), `<escenario>.recursos.json` (CPU y memoria de backend,
motor y TSA), `<escenario>.disco.txt` (BD y PDF), `entorno.txt` y `tsa-stats.json`.

### Variables

| Variable | Por defecto | Efecto |
| --- | --- | --- |
| `LOAD_RUN_DIR` | `$TMPDIR/clinicsign-load` | directorio de la ejecución |
| `LOAD_PYTHON` | `python3` | intérprete con las dependencias del motor |
| `TSA_LATENCY_MS` | `300` | latencia añadida por la TSA simulada |
| `K6_IMAGE` | `grafana/k6:latest` | imagen de k6 si no hay binario |
| `LOAD_ENFORCE_THRESHOLDS` | `0` | `1`: un umbral de k6 cruzado hace fallar `run.sh` (código 99) |
| `LOAD_RESULT_TAG` | vacío | sufijo de los archivos de resultados (varias ejecuciones del mismo escenario con otros parámetros) |
| `BASE_URL` | `http://127.0.0.1:3000` | URL del backend (permite pasar por un proxy de fallos para comprobar que los escenarios detectan defectos) |
| `LOAD_K6_*` | ver cada escenario | parámetros de los escenarios (se pasan a k6 como `-e`) |

Parámetros de los escenarios (cabecera de cada archivo de `scenarios/`): `LOAD_K6_DURATION`, `LOAD_K6_RATE_PER_MIN`,
`LOAD_K6_TABLETS`, `LOAD_K6_LEVELS`, `LOAD_K6_HOLD`, `LOAD_K6_STEP`, `LOAD_K6_LADDER_RATES`, `LOAD_K6_LADDER=0`,
`LOAD_K6_STORM=0`, `LOAD_K6_BACKLOG`, `LOAD_K6_OBSERVERS`, `LOAD_K6_LISTENERS`, `LOAD_K6_UPLOAD_EVERY_S`, `LOAD_K6_TABLET_POOL`.

### La prueba de 1 hora del plan

```bash
e2e-tests/load/run.sh up
LOAD_K6_DURATION=1h e2e-tests/load/run.sh run carga-sostenida   # 30 documentos/min, 1800 documentos
e2e-tests/load/run.sh down
```

Con duraciones largas, `carga-sostenida` agrupa las métricas en tramos de 10 minutos (etiqueta `ventana`) para ver si
la latencia o los errores derivan con el tiempo. Vigile también `<escenario>.recursos.json` (memoria) y
`<escenario>.disco.txt` (crecimiento de la base de datos PostgreSQL, con `pg_database_size`, y de los PDF). La sesión del profesional de carga dura 4 h (JWT).

## Cómo arranca el stack

Igual que el job `e2e` de `.github/workflows/ci.yml`, sin `docker compose` (necesita `license.key` firmada por el
proveedor y `./secrets`): `run.sh up` arranca

1. **TSA simulada** (`tools/tsa_simulada.py`): la TSA RFC 3161 de `tests/pki` (T-00.3) por HTTPS, con 300 ms de espera
   añadidos a cada respuesta. Nunca se llama a una TSA real. Escribe también el p12 de sellado de la PKI de prueba.
2. **Motor PDF** (uvicorn, un solo proceso, como la imagen Docker) con `ENABLE_TSA=true`, `TSA_POLICY=strict` y la TSA
   anterior, en `ENVIRONMENT=development` (sella con la PKI de prueba, que el motor rechaza en producción) y con
   `PADES_LEVEL=B-T` y `PADES_ALLOW_FETCHING=false`: B-LT necesitaría las URL OCSP y CRL de la PKI de prueba
   (`pki.clinicsign.test`), que aquí no existen. La autovalidación comprueba la confianza con las raíces de `tests/pki`
   (`LOAD_PADES_LEVEL` cambia el nivel). El motor solo confía en el bundle de certifi, que no conoce la PKI de prueba: `tools/motor_con_tsa_local.py`
   sustituye `certifi.where()` por un bundle temporal (certifi + raíz de prueba) y arranca `main:app` **sin tocar el
   código del motor ni relajar TLS**.
3. **PostgreSQL 16** efímero en Docker (`postgres:16-alpine`, solo en `127.0.0.1:55433`, sin volumen; `LOAD_PG_PORT`
   cambia el puerto), como el servicio postgres del job E2E. `down` borra el contenedor y con él la base de datos.
4. **Backend** compilado (`node dist/server.js`) sobre ese PostgreSQL, con datos de demostración (`SEED_DEMO`),
   licencia con un par de claves efímero (`LICENSE_PUBLIC_KEY_PATH`, solo válido fuera de producción),
   `TSA_POLICY=strict` y `TRUST_PROXY=1`.
5. **Clave pública de custodia biométrica** (`tools/importar_clave_custodia.mjs`): sin ella la tablet no puede cifrar el
   vector y la firma falla. Se importa como lo haría IT, una RSA de 4096 bits generada al momento; la privada se descarta.

Secretos: `JWT_SECRET`, `SUPERADMIN_JWT_SECRET`, `CRYPTO_SECRET`, `ENGINE_API_KEY`, la contraseña de PostgreSQL y la del p12 se generan con
`openssl rand` en cada `up` y solo existen en el entorno de los procesos (nunca en un archivo versionado, ni en
`./secrets`, ni en `.env`). Las credenciales de demostración (`departamento-it`/`admin1234`, SuperAdmin `admin`/`admin1234`) son las de
los E2E de Playwright. `up` crea `backend/license.key` y `backend/uploads` (ignorados por git) y el contenedor
`clinicsign-load-pg`; si alguno ya existe, **se niega a arrancar** para no pisar datos de desarrollo, y `down` borra solo lo que creó.

Datos de prueba: `tools/generar_datos.py` genera un PDF **sintético** de 3 páginas (~165 KB) y una imagen de firma
(~12 KB) con ruido aleatorio. El sobre biométrico de la firma tiene la estructura v2 válida (con el `keyId` de la clave de custodia activa) y bytes aleatorios (el
servidor solo lo valida y lo guarda: nunca lo descifra). No hay datos de pacientes ni criptografía propia.

### Diferencias con producción (límites de los números)

- Sin nginx ni TLS entre tablets y backend (en producción todo pasa por el proxy). Sin límites de CPU y memoria del
  compose (backend 1 CPU / 1 GB, motor 1,5 CPU / 2 GB). k6, la TSA simulada, el backend y el motor comparten la misma
  máquina.
- El WebSocket es directo (`transport=websocket`); el cliente socket.io real empieza con long-polling y sube a WebSocket.
- La TSA simulada firma cada sello (RSA-3072) en el mismo equipo: su tiempo de servicio real es de ~440-500 ms (300 ms de espera
  + firma), no 300 ms exactos.
- Las IP de origen distintas (una por estación de impresión o tablet) se simulan con `X-Forwarded-For`; solo sirve porque el
  stack se arranca con `TRUST_PROXY=1`. Sin esto, el limitador de subida del backend (100 PDF cada 15 min por IP, fijo en
  `document.routes.ts`) limitaría la carga a ~6,7 documentos/min por IP.
- La criptografía de la tablet (WebCrypto) y la cola de impresión de Windows no se miden.

## Estructura

```
run.sh                  orquesta: up, down, run, all, list
scenarios/*.js          un escenario por objetivo (umbrales = objetivos del plan)
lib/common.js           autenticación, subida, flujo de firma, cliente socket.io mínimo
lib/tablet.js           comportamiento de una tablet (recarga de la bandeja) y de una tablet observadora
tools/*.py              TSA simulada, lanzador del motor, datos sintéticos y muestreo de CPU y memoria
```

Para añadir un escenario: crear `scenarios/<nombre>.js`, añadirlo a `SCENARIOS` de `run.sh` y documentarlo aquí.
Comprobaciones al cambiar `run.sh`: `shellcheck e2e-tests/load/run.sh`.

## Licencia de k6

k6 es AGPL-3.0. Es una herramienta externa: no se añade a ningún `package.json`, no se instala con el producto ni se
distribuye. Ver `docs/LICENCIAS.md` §3.6.
