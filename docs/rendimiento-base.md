# Línea base de rendimiento (T-00.9)

> **Medida antes de PD-02, con la base de datos anterior a PostgreSQL: estas cifras ya no son la referencia.** Hay que
> repetirla con el stack actual: `e2e-tests/load/run.sh` arranca ya PostgreSQL 16, importa la clave de custodia
> biométrica y sella en B-T (ver su README). Se conserva hasta entonces como orden de magnitud.

Fecha de las mediciones: 2026-11-28 · Escenarios: [`e2e-tests/load/`](../e2e-tests/load/README.md)

Es la **referencia** con la que se comparan las pruebas de carga (T-09.6): el rendimiento no debe empeorar más de un 10 %. No es un dictamen de capacidad del hospital: se midió en un contenedor en la nube, sin nginx ni límites de recursos (ver «Entorno» y «Límites»).

## Objetivos no funcionales

Propuestos para un hospital mediano (un servidor, hasta 150 tablets); hay que confirmarlos con el primer cliente. Los
escenarios de `e2e-tests/load/` los usan como umbrales.

| Métrica | Objetivo | Cómo se mide |
| --- | --- | --- |
| PDF impreso → visible en la tablet | p95 ≤ 3 s | k6 + marca de tiempo en auditoría |
| Firma enviada → PDF sellado con TSA | p95 ≤ 5 s, p99 ≤ 10 s | k6 contra TSA simulada con 300 ms |
| Tablets conectadas por servidor | 150 simultáneas | k6 WebSocket |
| Carga sostenida | 30 documentos por minuto durante 1 h sin errores | k6 |
| Tamaño máximo de PDF | 20 MB y 100 páginas | Test de límite en backend y motor |
| Pérdida máxima de datos (RPO) | ≤ 15 min (hoy ~1 min con el WAL) | Archivado WAL + prueba de restauración |
| Tiempo de recuperación (RTO) | ≤ 4 h con un servidor (ADR-0007) | Simulacro documentado |
| Disponibilidad en horario asistencial | 99,5 % | Monitorización de `/api/health` |
| Firma sin conexión | Hasta 12 h (ADR-0016) y 20 firmas (`OFFLINE_QUEUE_MAX_SIGNATURES`) | E2E con red cortada |
| Vulnerabilidades | 0 críticas o altas con arreglo disponible | `npm audit` y `pip-audit` en la CI |

## Qué se midió

- **Código bajo prueba:** `origin/main` en 5e4afcf (backend, motor y PKI de prueba de T-00.3 incluidos). Los escenarios son los de la rama `pd-00/T-00.9`; no se tocó código de producción.
- **Stack:** como el job E2E de la CI (backend con la base de datos anterior a PD-02, motor con uvicorn de un solo proceso), con secretos efímeros, licencia de prueba efímera y datos de demostración. **No** se usó `docker compose` (necesita `license.key` firmada por el proveedor y `./secrets`).
- **TSA:** la de `tests/pki` (T-00.3) por HTTPS con 300 ms de espera añadidos. Su tiempo de servicio real fue de **p50 491 ms (mín. 416 ms, máx. 1,9 s)**: 300 ms de espera + la firma RSA-3072 del sello, que se hace en la misma máquina. `TSA_POLICY=strict` en backend y motor, de modo que un fallo de la TSA se ve como error. Nunca se llamó a una TSA real.
- **Datos:** PDF sintético de 3 páginas (~165 KB), firma PNG sintética (~12 KB) y sobre biométrico v2 con estructura válida y bytes aleatorios (el servidor no lo descifra). Ningún dato real.
- **Herramienta:** k6 v2.4.0 (imagen `grafana/k6`, AGPL-3.0, externa y no distribuida; ver `docs/LICENCIAS.md` §3.6).

### Entorno

| Elemento | Valor |
| --- | --- |
| Máquina | Contenedor/VM en la nube (kernel 6.18.44), no un servidor del hospital |
| CPU | Intel Xeon @ 2,10 GHz, **4 vCPU** (compartidas con k6, la TSA simulada, el backend y el motor) |
| Memoria | 15,7 GiB, sin swap |
| Software | Node 22.23.5, Python 3.13.18 (la imagen del motor usa 3.11), k6 v2.4.0, base de datos anterior a PD-02 |
| Procesos | backend `node dist/server.js` (1 proceso), motor uvicorn (1 proceso, como `CMD` del Dockerfile), TSA simulada (Python) |
| Red | Bucle local (127.0.0.1); sin nginx ni TLS; WebSocket directo, sin long-polling previo |

Ejecuciones: `./run.sh all` (pdf-a-tablet, firma-sellado, tablets-websocket, carga-sostenida) más dos ejecuciones exploratorias de `tablets-websocket` (hasta 600 tablets y con 300 documentos en la bandeja). Los números principales son de la **ejecución A**. `pdf-a-tablet` y `firma-sellado` se repitieron una segunda vez (**B**) para medir la dispersión; la ejecución B se cortó al llegar a `tablets-websocket` y no se repitió entera.

La primera ejecución completa se descartó: los escenarios de saturación dejaban peticiones en cola en el motor y contaminaban el siguiente. Desde entonces `run.sh` espera a que el motor y el backend queden ociosos antes de cada escenario.

## Resultado por objetivo

| Objetivo | Resultado | ¿Cumple? |
| --- | --- | --- |
| PDF impreso → visible en la tablet, p95 ≤ 3 s | p95 **0,55 s** (p99 0,58 s) con 30 documentos/min y 10 tablets; p95 0,67 s con 150 tablets; p95 1,08 s con 600 | **Sí** (margen ×5) |
| Firma → PDF sellado con TSA a 300 ms, p95 ≤ 5 s y p99 ≤ 10 s | A 30 firmas/min: p95 **1,35 s**, p99 **1,40 s**, 0 fallos. Hasta 2 firmas/s (120/min): p95 3,1 s, 0 fallos | **Sí** en carga normal; **se degrada a partir de ~2,5 firmas/s** |
| 150 tablets simultáneas por WebSocket | 150 conectadas sin caídas ni rechazos; tormenta de 150 conexiones a la vez: p95 133 ms. Sin degradación visible hasta 600 | **Sí** (con la reserva de «Límites») |
| 30 documentos/min durante 1 h sin errores | **5 min** medidos: 150 documentos, 0 errores, sin deriva. La hora completa **no se ha ejecutado** | **Pendiente de la prueba de 1 h** (parcial) |
| Tamaño máximo de PDF 20 MB y 100 páginas | No cubierto por k6 (lo cubren tests de límite del backend y el motor) | n/a |

## 1. PDF impreso → visible en la tablet (`pdf-a-tablet`, 3 min)

5 tablets observadoras suben un PDF cada 10 s (30 documentos/min en total) y 5 más escuchan; todas recargan la bandeja 300 ms después de cada aviso, como la tablet real. «Visible» = desde que el agente envía el PDF hasta que la bandeja de una tablet lo contiene.

| Métrica (n = 90) | p50 | p95 | p99 | máx. |
| --- | --- | --- | --- | --- |
| Visible en la tablet (objetivo p95 ≤ 3 s) | 522 ms | **553 ms** | 577 ms | 579 ms |
| Subida (envío → 201) | 205 ms | 238 ms | 262 ms | 266 ms |
| Evento de socket recibido | 205 ms | 238 ms | 261 ms | 265 ms |
| Recarga de la bandeja (GET, 720) | 12 ms | 19 ms | 23 ms | 28 ms |

Errores: 0. 927 peticiones HTTP, 4,9 req/s. Ejecución B: visible p50 531 ms, p95 573 ms, p99 593 ms.
De los ~550 ms, 300 ms son el debounce de la propia tablet y ~210 ms la subida (lectura del PDF, extracción de texto, BD y auditoría). No incluye la cola de impresión de Windows ni el agente.

## 2. Firma → PDF sellado con TSA (`firma-sellado`)

Cada ciclo: subida, reclamo, descarga y firma; se mide el `POST /sign` hasta recibir `COMPLETED` con `STAMPED` (sello de tiempo de la TSA simulada). Todas las firmas pasan por el motor (aplanado, biometría, evidencias, PAdES B-T).

**Escenario `normal`: 30 firmas/min durante 3 min (n = 90)**

| p50 | p95 | p99 | máx. | fallos |
| --- | --- | --- | --- | --- |
| 1,26 s | **1,35 s** | **1,40 s** | 1,41 s | 0 |

Ejecución B: p50 1,21 s, p95 1,29 s, p99 1,32 s, 0 fallos. Las ~1,25 s de una firma sola son aproximadamente 0,5 s de TSA simulada y ~0,75 s de motor y backend.

**Escenario `escalera`: tasa creciente de firmas/s (1 min por paso)**

| Paso (firmas/s) | n | p50 | p95 | p99 | Fallos | Estado |
| --- | --- | --- | --- | --- | --- | --- |
| 1 (60/min) | 57 | 1,26 s | 1,34 s | 1,38 s | 0 | cumple |
| 2 (120/min) | 117 | 2,24 s | 3,09 s | 3,31 s | 0 | cumple |
| 3 (180/min) | 178 | 7,25 s | 11,6 s | 13,0 s | 47 (26 %) | **no cumple: saturado** |
| 4 | 231 | 12,5 s | 15,0 s | 15,0 s | 176 (76 %) | saturado |
| 6 | 321 | 15,0 s | 15,0 s | 15,0 s | 319 (99 %) | saturado |
| 8 | 444 | 15,0 s | 15,0 s | 15,0 s | 444 (100 %) | saturado |

Ejecución B, mismos pasos: p95 1,35 s / **2,62 s** / 10,6 s / 15,0 s…; fallos 0 / 0 / 35 / 189 / 322 / 443.

**Dónde se degrada:** la capacidad de sellado está entre 2 y 3 firmas/s (120–180 por minuto), unas 4-6 veces el objetivo de 30/min. Por encima, la cola crece sin límite: las firmas fallan a los 15 s (límite fijo `ENGINE_TIMEOUTS.default` del backend → **504** «el motor no respondió a tiempo») o por **503** (el cliente TSA del motor, con `timeout=5`, no logra respuesta a tiempo y con `strict` no sella). Parte de esos 503 puede deberse a que la TSA simulada compite por la misma CPU. Los pasos 6 y 8 también dejaron 72 iteraciones sin lanzar (`dropped_iterations`) por el tope de VU de k6.

Recursos en este escenario (A): motor CPU media 55 % y máx. 108 % (un núcleo completo: **cuello de botella**), backend media 14 % (picos 89 %), TSA simulada media 31 % (máx. 83 %), máquina media 164 % de 400 %. Memoria máxima del motor 563 MiB y del backend 250 MiB.

## 3. Tablets por WebSocket (`tablets-websocket`)

La orden de la tarea decía 40 tablets y la tabla de objetivos 150: se hizo la escalera hasta 150 (y, aparte, más allá). Cada tablet mantiene un socket y recarga la bandeja tras cada `document:new`/`document:updated`; con N tablets, cada aviso provoca N recargas casi simultáneas («manada»). 5 observadoras suben 30 documentos/min y miden lo que tardan en verlo. 60 s por escalón, n = 30 por escalón.

| Tablets conectadas | Visible p50 | Visible p95 (objetivo ≤ 3 s) |
| --- | --- | --- |
| 10 | 515 ms | 548 ms |
| 25 | 528 ms | 582 ms |
| 50 | 546 ms | 599 ms |
| 75 | 557 ms | 615 ms |
| 100 | 569 ms | 611 ms |
| 125 | 576 ms | 627 ms |
| **150** | 595 ms | **672 ms** |

- Sin caídas de socket (0), sin rechazos (0), 0 errores HTTP en 16 062 peticiones.
- Recarga de la bandeja (todos los escalones, n = 15 615): p50 71 ms, p95 123 ms, p99 140 ms.
- **Tormenta** (150 conexiones simultáneas, p. ej. tras reiniciar el servidor): conexión p50 75 ms, p95 133 ms, máx. 144 ms.
- CPU del backend: media 10 %, máx. 90 %; memoria 231 MiB.

**¿Dónde degrada?** Hasta 150 tablets **no degrada**. Exploración más allá (ejecución A, 40 s por escalón, bandeja casi vacía): visible p95 645 ms (150), 737 ms (300), 896 ms (450), **1,08 s (600)**; recarga p95 462 ms con 600; tormenta de 600 conexiones p95 320 ms; 0 caídas ni rechazos; CPU del backend media 29 %, memoria 323 MiB. La degradación es gradual, sin punto de ruptura hasta 600 (k6 con 600 VU en la misma máquina ya es una limitación del propio banco).
**Con la bandeja llena pesa mucho más:** con 300 documentos pendientes de antemano y 150 tablets, la recarga sube a p50 348 ms / **p95 732 ms** (con la bandeja vacía: 71 / 123 ms) y «visible» a **p95 1,27 s** (805 ms con 50 tablets). El coste crece con tablets × documentos pendientes (la bandeja devuelve hasta 500 y cada aviso la recarga en todas las tablets); sigue dentro del objetivo, pero es el primer lugar donde esperar problemas con muchas tablets y colas largas.

## 4. Carga sostenida (`carga-sostenida`, 5 min)

30 documentos/min con ciclo completo (subida → reclamo → descarga → firma sellada con TSA) y 40 tablets conectadas recargando la bandeja.

| Métrica | p50 | p95 | p99 | máx. |
| --- | --- | --- | --- | --- |
| Sellado (firma → PDF sellado) | 1,24 s | 1,33 s | 1,37 s | 1,39 s |
| Ciclo completo | 1,47 s | 1,57 s | 1,64 s | 1,65 s |
| Recarga de bandeja (6 000) | 28 ms | 42 ms | 50 ms | 55 ms |

- 150 documentos completados, **0 fallidos**, 0 errores HTTP (6 627 peticiones, 21,6 req/s), 0 caídas de socket.
- Sin deriva en 5 tramos de 1 min: p95 de sellado 1,36 / 1,33 / 1,28 / 1,32 / 1,33 s.
- CPU media: motor 17 %, backend 8 %, TSA simulada 13 %; máquina 57 % de 400 %. Memoria máxima: motor 590 MiB, backend 220 MiB.
- Almacenamiento: ~380 KiB de PDF por documento (original ~165 KiB + sellado ~215 KiB) y ~36 KiB de BD por documento (sobre biométrico, evidencias y auditoría). A 30 documentos/min, 1 h = ~670 MiB de PDF y ~63 MiB de BD.

## Cuellos de botella observados

1. **El motor PDF es el techo del sellado.** Un solo proceso uvicorn llega al 100 % de un núcleo a ~2 firmas/s mientras el resto de la máquina está libre (media 164 % de 400 %). Por encima de ~2,5 firmas/s la cola se acumula, las firmas fallan a los 15 s y el motor sigue trabajando peticiones que ya nadie espera (hay que dejarlo reposar entre pruebas). Multiplicar procesos del motor sería la palanca natural (decisión de diseño, fuera de esta tarea).
2. **Fallo bajo saturación sin contrapresión:** 504 a los 15 s y 503 (cliente TSA del motor con timeout de 5 s) en lugar de rechazar pronto o encolar con límite.
3. **«Manada» de recargas de bandeja:** cada aviso hace que todas las tablets pidan hasta 500 documentos. Lineal en tablets y en pendientes (ver la prueba con 300 pendientes).
4. **Limitador de subida por IP:** el backend limita la subida a 100 PDF cada 15 min por IP (`document.routes.ts`, valor fijo). Con una sola IP de agente, la carga sostenida de 30/min sería imposible (~6,7/min por IP). La prueba lo evita simulando una IP por estación mediante `X-Forwarded-For` (el stack se arranca con `TRUST_PROXY=1`, como detrás de nginx). Es un dato de diseño que la integración con el HIS (todas las subidas desde pocas IP) debe tener presente.
5. **Memoria del motor:** de 181 MiB recién arrancado pasó a ~565-590 MiB tras el primer escenario de saturación y no bajó. Para descartar fuga hay que mirarlo en la prueba de 1 h.

## Dispersión y uso como referencia

- Entre las ejecuciones A y B: en carga normal la variación es de ~4-6 % (p95 de sellado 1,35 vs 1,29 s; visible 553 vs 573 ms). Cerca de la saturación es mucho mayor (p95 del paso de 2 firmas/s: 3,09 vs 2,62 s, un 15 %). **La comparación del 10 % de T-09.6 debe hacerse con el escenario de carga normal, no con los pasos cercanos a la saturación**, y mejor con la mediana de varias ejecuciones.
- Los valores comparables, de la ejecución A: `pdf_visible_ms` p95 553 ms; `sellado_ms{escenario:normal}` p95 1,35 s y p99 1,40 s; `pdf_visible_ms{nivel:150}` p95 672 ms; capacidad de sellado ≈ 2 firmas/s (p95 3,1 s); `sellado_ms` en carga sostenida p95 1,33 s.
- Los archivos en bruto (`<escenario>.json`, `.txt`, `.recursos.json`, `.disco.txt`, `entorno.txt`, `tsa-stats.json`) quedan en `$LOAD_RUN_DIR/results/` de cada ejecución y no se versionan; este documento los resume.

## Detección de defectos comprobada (los escenarios fallan cuando algo se rompe)

Se provocó cada defecto sin tocar el código de producción y se comprobó que el escenario lo marca (umbral ✗ y, con `LOAD_ENFORCE_THRESHOLDS=1`, código de salida 99):

| Defecto provocado | Escenario | Resultado |
| --- | --- | --- |
| TSA con 6 s de latencia (el motor espera 5 s y con `strict` no sella) | `firma-sellado` | `firmas_fallidas` = 20 ✗; `sellado_ms` p95 5,7 s ✗ |
| Motor PDF detenido a mitad de la carga | `carga-sostenida` | `documentos_fallidos` = 19 ✗, `http_req_failed` 5,4 % ✗ (la latencia sola no lo habría visto: las respuestas de error son rápidas) |
| Eventos de socket retrasados 4 s (proxy de fallos) | `pdf-a-tablet` | `pdf_visible_ms` p95 3,04 s ✗ |
| Socket que no entrega datos (proxy de fallos) | `tablets-websocket` | `flujo_errores` = 10 ✗ (y, tras esta prueba, se añadió un umbral `count>0` de muestras: sin datos los umbrales de latencia se cumplían en vacío) |

Un intento de romper el código fuente del backend para estas pruebas fue denegado por el sistema de permisos (la orden prohíbe tocar producción); se sustituyó por fallos inyectados desde fuera (parar el motor, TSA lenta, proxy TCP que retrasa o descarta el tráfico WebSocket).

## Límites (leer antes de usar los números)

- **No es un servidor del hospital:** 4 vCPU compartidas entre el generador de carga, la TSA simulada, el backend y el motor. Sin los límites del compose (backend 1 CPU/1 GB, motor 1,5 CPU/2 GB, proxy 0,5 CPU): los valores absolutos de producción serán distintos.
- Sin nginx ni TLS; WebSocket directo en lugar del long-polling inicial del cliente socket.io; base de datos local anterior a PD-02.
- La TSA simulada tarda ~490 ms por petición (300 ms + firma del sello) y consume CPU de la misma máquina; una TSA real tendrá otra latencia y variabilidad.
- El sobre biométrico lleva bytes aleatorios: no se mide la criptografía de la tablet (WebCrypto) ni la cola de impresión de Windows.
- Una sola ejecución de 5 min para la carga sostenida y 3 min para los demás; la **prueba de 1 h no se ha hecho**. Se lanza con `LOAD_K6_DURATION=1h e2e-tests/load/run.sh run carga-sostenida` (README).
- Se usa un solo profesional y un pool de 20 tablets (token de dispositivo) para todas las firmas; los 150+ sockets comparten la sesión del mismo profesional.
- Los umbrales de k6 son informativos en esta línea base; T-09.6 debe activarlos (`LOAD_ENFORCE_THRESHOLDS=1`).
