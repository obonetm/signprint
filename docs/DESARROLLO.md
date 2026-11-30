# Entorno de desarrollo

## Docker en sesiones de Claude Code en la nube
Antes de `docker compose`, comprueba `docker info`. Si el demonio no responde, arráncalo y espera:

```bash
(dockerd > /tmp/dockerd.log 2>&1 &) && timeout 90 bash -c 'until docker info >/dev/null 2>&1; do sleep 2; done'
```

En un Mac, abre Docker Desktop.

## Dónde va cada cosa

**Tablet (`frontend-tablet/src/`):**
- `features/<dominio>/` (firmas, documentos, plantillas, departamentos): lógica, hooks y componentes de ese dominio.
- `components/<rol o pantalla>/` (`it`, `superadmin`, `auth`, `dashboard`, `layout`) y `components/ui/`: pantallas por
  rol y piezas de interfaz genéricas. El rol de administración se llama IT, también en carpetas y archivos.
- `pages/` (vistas que carga el router), `hooks/` y `contexts/` (transversales: sesión, red, socket) y `lib/` (utilidades
  sin interfaz).

**Tests del backend (`backend/src/__tests__/`):** una carpeta por el documento que define el identificador del test
(auditoría de seguridad, auditoría de código, funcionalidades o plan); ver su
[README](../backend/src/__tests__/README.md).

## Pruebas

Fecha: 2026-11-29 · Lo que falta está en [PENDIENTES.md](PENDIENTES.md). Los identificadores A1–F7 son
funcionalidades (anexo de [../README.md#funcionalidades](../README.md#funcionalidades)).

Esta guía va de menos a más esfuerzo; cada nivel encuentra fallos distintos. No pase al siguiente hasta que el anterior
esté en verde. Si algo falla, guarde la salida completa del comando. La CI ejecuta el nivel 1 en cada PR; del 4, las pruebas de humo en las PR que tocan backend, tablet o motor, y la suite completa cada noche de lunes a viernes o a mano.

| Nivel | Qué prueba | Necesita | Tiempo |
|---|---|---|---|
| 1 | Compilación, lint, migraciones y tests automáticos | Node, Python, Docker (PostgreSQL de tests) | ~15 min |
| 2 | La aplicación en un PC con navegador | Nivel 1 | ~1 h |
| 3 | Tablet real, lápiz y modo sin conexión (HTTPS) | Docker, una tablet | ~2 h |
| 4 | Pruebas de punta a punta (Playwright) | Nivel 2 arrancado | ~15 min |

Los comandos son de PowerShell y se ejecutan **desde la raíz del proyecto**; en Linux o macOS son los mismos con la
sintaxis de bash (README, «Desarrollo local»).

---

### 0. Preparación (una vez)

Requisitos: Node 22 LTS (≥ 22.12), Python ≥ 3.11, Git y Docker Desktop (el backend necesita PostgreSQL 16).

```powershell
winget install OpenJS.NodeJS.LTS
```

```powershell
winget install Git.Git
```

```powershell
winget install Docker.DockerDesktop
```

Cierre y vuelva a abrir la terminal después de instalar. Trabaje en una rama creada desde `main` (AGENTS.md).

> Si `python` no está en el PATH, sustitúyalo en los comandos por la ruta completa, por ejemplo `& "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe"`.

---

### Nivel 1 · Tests automáticos

**Backend.** jest crea una BD PostgreSQL por archivo de test y le aplica las migraciones, así que también las prueba. Necesita el PostgreSQL de desarrollo (`127.0.0.1:55432`) o `TEST_DATABASE_URL`:

```powershell
cd backend; npm ci; npm run db:test:up; npx prisma generate; npx tsc --noEmit; npm run typecheck:tests; npm run lint; npx jest
```

**Tablet:**

```powershell
cd frontend-tablet; npm ci; npx tsc --noEmit; npm run lint; npm test; npm run build
```

**Motor PDF:**

```powershell
cd python-pdf-engine; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt pytest httpx; .\.venv\Scripts\python -m pytest --ignore=tests/integration -q
```

**Herramienta del custodio:**

```powershell
cd tools\biometric-escrow; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt; .\.venv\Scripts\python -m pytest tests -q
```

**En Windows** (no en Linux, CI ni Docker) es normal que fallen 13 tests de jest de 6 suites antiguas (`m1-certificate-crypto`, `l8-l9-print-profile-upload`, `f5-b3-b5-cors-permissions`, `biometric-key.service`, `m2-service-errors`, `m11-containers`): comprueban permisos POSIX 0600/0700, ejecutan scripts `bash` o simulan `lp`. Si existe `backend\.env` (el del nivel 2), fallan además 6 tests de `l7-tsa-certificate` y `h5-h7-engine-client`, porque leen ese archivo: renómbrelo mientras pasa jest. Si Vitest no consigue arrancar sus procesos a tiempo (antivirus en la primera ejecución), use `npx vitest run --maxWorkers=1`.

Tests de cada funcionalidad, por si hay que localizar un fallo (los del backend están en `backend/src/__tests__/features/`):

| Funcionalidad | Backend (jest) | Tablet (Vitest) | Python |
|---|---|---|---|
| A1 | — | `biometric-capture.test.ts` | — |
| A2 | `a2-biometric-binding.test.ts` | `biometric-binding.test.ts` | — |
| A3 | `a3-evidence-level.test.ts` | `evidence-level.test.ts` | — |
| A4 | `a4-evidence-sheet.test.ts` | — | `test_evidence.py` |
| A5 | `a5-biometric-custody.test.ts`, `a5-biometric-key-service.test.ts` | — | `tools/biometric-escrow/tests/test_escrow.py` |
| F7 | `f7-privacy-notice.test.ts` | `privacy-notice.test.ts` | `test_evidence.py` |
| B1 | `b1-signers.test.ts` | `signers.test.ts` | `test_evidence.py` |
| B2 | `b2-template-fields.test.ts` | `fields.test.ts` | — |

---

### Nivel 2 · La aplicación en un PC

Tres terminales.

**1. Motor PDF**, con certificado de pruebas (sin validez legal) y sin TSA:

```powershell
cd python-pdf-engine; $env:ENGINE_API_KEY='dev-engine-key-local-0123456789abcdef0123'; $env:ENGINE_DEV_CERT='true'; $env:ENABLE_TSA='false'; .\.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

> El motor exige una `ENGINE_API_KEY` de **32 caracteres o más** (con una más corta no arranca) y debe ser la misma en el `.env` del backend.

**2. Backend.** Arranque el PostgreSQL de desarrollo (`cd backend; npm run db:test:up`; usuario `postgres`, contraseña `test`, solo para desarrollo) y cree `backend\.env` (no se versiona) con valores largos y aleatorios en los tres secretos (`openssl rand -hex 32`):

```
DATABASE_URL="postgresql://postgres:test@127.0.0.1:55432/clinicsign"
JWT_SECRET="cambie-esto-por-64-caracteres-aleatorios-1"
SUPERADMIN_JWT_SECRET="cambie-esto-por-64-caracteres-aleatorios-2"
CRYPTO_SECRET="cambie-esto-por-64-caracteres-aleatorios-3"
ENGINE_API_KEY="dev-engine-key-local-0123456789abcdef0123"
PYTHON_ENGINE_URL="http://127.0.0.1:8000"
BIOMETRIC_KEYS_DIR="./keys-dev"
```

Base de datos y datos de demostración (una vez). El seed no lee el `.env`: hay que pasarle `DATABASE_URL`:

```powershell
cd backend; $env:DATABASE_URL='postgresql://postgres:test@127.0.0.1:55432/clinicsign'; npx prisma migrate deploy; $env:SEED_DEMO='true'; npx ts-node prisma/seed.ts
```

Arranque:

```powershell
cd backend; $env:IS_DOCKER='true'; npm run dev
```

- El seed con `SEED_DEMO=true` crea datos de demostración: departamento `departamento-it` con contraseña `admin1234`; SuperAdmin `admin` / `admin1234` y el profesional `ENFERMERO-001` con PIN `1234` (ADR-0018: no hay perfil IT). **Nunca en producción.**
- `IS_DOCKER=true` omite la comprobación de hardware de `license.key`, que está ligada a otro equipo. La firma y la caducidad de la licencia se siguen comprobando.

**3. Tablet (web):**

```powershell
cd frontend-tablet; npm run dev
```

Abra `http://localhost:5173` en Chrome **en el mismo PC**. Con ratón solo se alcanza el nivel de evidencia N1; para N2 hace falta lápiz (nivel 3).

---

### Nivel 3 · Tablet real (HTTPS con Docker)

El cifrado biométrico usa WebCrypto, que el navegador solo activa en HTTPS o en `localhost`. **Una tablet que entra por `http://<IP>:5173` no puede firmar**, y no es un fallo del código. Use el despliegue oficial, que incluye el proxy HTTPS.

`setup-install.sh` necesita Bash (viene con Git para Windows). En pruebas, `--dev-selfsigned` genera un certificado TLS autofirmado (en producción se usa el del hospital):

```powershell
& "C:\Program Files\Git\bin\bash.exe" ./setup-install.sh --dev-selfsigned
```

En el `.env` generado, para la prueba: `ENGINE_DEV_CERT=true` y `ENABLE_TSA=false`. Después:

```powershell
docker compose up -d --build
```

```powershell
Get-Content secrets\first_run_token
```

Ese es el token de la configuración inicial (válido 1 hora; ningún secreto se escribe en el log). Abra `https://<IP-del-PC>/setup`, acepte el aviso del certificado autofirmado e introduzca el token para crear el SuperAdmin y la contraseña del departamento por defecto. Procedimiento completo en la [guía de IT](GUIA_IT.md).

---

### Nivel 4 · Pruebas de punta a punta (Playwright)

Los E2E abren la tablet y la API en `http://localhost:3000`, como el job E2E de la CI: arranque el backend en otro puerto (`$env:PORT='3001'`, con `$env:PUBLIC_BASE_URL='http://localhost:3000'`) y sirva la tablet compilada con `vite preview`, que reenvía `/api`, `/socket.io` y `/downloads` al backend:

```powershell
cd frontend-tablet; npm run build; $env:API_PROXY_TARGET='http://127.0.0.1:3001'; npx vite preview --port 3000 --strictPort
```

Después, en otra consola:

```powershell
cd e2e-tests; npm ci; npx playwright install chromium; npx playwright test
```

Para probar contra la tablet de `npm run dev` (nivel 2), sin compilarla: `$env:E2E_BASE_URL='http://localhost:5173'` (Vite reenvía `/api` al backend). Las URL y las credenciales de demostración se pueden cambiar con las variables de `e2e-tests/helpers/env.ts`.

Requisitos de los E2E:
- **Seed de demostración** (`SEED_DEMO=true`, como en el nivel 2) y las migraciones aplicadas (`npx prisma migrate deploy`) en PostgreSQL.
- **Agente compilado** en `backend/downloads/windows-agent.exe` (`cd windows-agent; npm ci; npm run build:exe`, y copiar `bin/windows-agent.exe`). Sin él, el instalador da 404.
- Si el backend tiene `PUBLIC_BASE_URL`, pase la misma URL a las pruebas: `$env:E2E_PUBLIC_BASE_URL='http://localhost:3000'`.
- Las pruebas crean lo que necesitan: si el departamento de demostración no tiene clave de custodia biométrica, importan una clave **pública** RSA de 4096 bits generada al momento (la privada se descarta; sin clave la tablet no puede cifrar el vector y la firma falla); la plantilla «Plantilla E2E (e2esign v3)» y el profesional `DOC-E2E-FIRMA`: IT no reclama ni firma (D3), así que las pruebas de firma abren el documento como médico (`openAsDoctor`). Se ejecutan en serie porque comparten la sesión y la tablet de demostración.

---

### Lista de comprobación manual (niveles 2 y 3)

| Tarea | Qué hacer | Qué debe verse |
|---|---|---|
| **B2** | En el editor de plantillas, crear una con firma del paciente, iniciales, firma del profesional, texto obligatorio, desplegable, casilla obligatoria, dos opciones de un grupo, fecha y nombre | Se guarda. Un desplegable sin opciones o dos campos con el mismo valor de grupo dan error al guardar |
| **B1** | Asignar roles a las firmas (y un testigo opcional); firmar un documento con esa plantilla | Al confirmar aparece «Identificación de los firmantes» (con los datos del paciente propuestos si el PDF los traía). Un DNI con la letra equivocada da error. El testigo puede no firmar |
| **B2** | Dejar vacío el texto obligatorio o sin marcar la casilla obligatoria | Aviso en la tablet; el servidor responde 422 si se fuerza el envío |
| **A4 / F7 / B1** | Descargar el PDF firmado | Última página «Hoja de evidencias de firma»: firmantes con el documento enmascarado, texto informativo, hashes y eslabón de auditoría. En el documento, la fecha y los nombres en su sitio. Los adjuntos `evidence.json` y `biometric_data` (en Acrobat: panel de adjuntos) |
| **F7** | Configuración → General: guardar un texto informativo y abrir un documento | Franja superior en el editor con el texto; la hoja dice «La tablet confirmó que mostró este texto» |
| **A3** | En la plantilla, exigir N2 en la firma del paciente; firmar con el dedo | No se acepta (o pide justificación si se permitió). Con lápiz, la hoja dice «nivel N2» |
| **A2** | Abrir un documento, liberarlo, volver a abrirlo y firmar | Funciona. En Configuración → Auditoría, `DOCUMENT_SIGNED` dice «vinculado al documento (sobre v2)» y lleva el SHA-256 del PDF firmado |
| **A5** | En `tools\biometric-escrow`: `python escrow.py generate --label Prueba --out .\custodia`; importar `custodia\public.pem` en Integraciones → *Custodia de la clave biométrica*; firmar un documento y descargarlo; `python escrow.py decrypt --pdf <firmado.pdf> --share <parte-1> --share <parte-2> --out .\salida --case prueba` | El panel pasa a «custodia». `salida\acta-custodia.txt` termina en «Resultado: CORRECTO» y hay un CSV de muestras por firma. Con una sola parte, la herramienta se niega |
| **A6** | Firmar un documento, descargarlo y abrir `/verificar` (en el nivel 2: `http://localhost:5173/verificar`, o `http://localhost:3000/verificar` con la tablet servida por `vite preview` como en el nivel 4); escribir el CSV del pie (en minúsculas o sin guiones también vale) y arrastrar el PDF descargado | Cada página lleva «CSV: XXXX-XXXX-XXXX-XXXX» y, si `PUBLIC_BASE_URL` está definida, un QR abajo a la derecha que abre esa misma página. La consulta muestra departamento, tipo de documento, fecha, firmantes y sello; con el PDF descargado dice «Coincide»; con cualquier otro PDF (o el mismo modificado), «No coincide». Un código inventado da «No hay ningún documento firmado con ese código» |
| **B3** | En el editor de plantillas: firma del paciente y del profesional en la última página, una casilla obligatoria que «Lo rellena: Paciente» y la casilla «Lectura obligatoria». Abrir un documento de varias páginas con esa plantilla | Como profesional, la firma y la casilla del paciente están bloqueadas: «Entregar la tablet» → identificación → «Entregue la tablet a: …» → «Ya la tiene: empezar». La tablet queda a pantalla completa, sin cerrar ni cerrar sesión; las firmas se activan al pasar por todas las páginas («Lea todas las páginas… 1 de N»). «He terminado» sin firmar o sin marcar la casilla avisa; con todo, «Devuelva la tablet» y el PIN (uno erróneo no desbloquea). Volver a la página 1 y a la última no borra la firma. «Ampliar» y «Leer en voz alta» funcionan. La hoja de evidencias dice «Tablet entregada en modo firmante… tuvo en pantalla N de N páginas» |
| **B4** | Con la plantilla de B3: entregar la tablet, «No doy mi consentimiento» → «Firmaré mi negativa» → firmar → devolver → PIN → firma del profesional → «Registrar la negativa». En otro documento: «Negativa verbal» en la ficha del paciente → firma del profesional → «Registrar la negativa» | La casilla «Acepto» se desmarca y bloquea al denegar. Sin firma del paciente se pide su identificación y un motivo de al menos 10 caracteres. El PDF lleva la franja roja y la marca diagonal «CONSENTIMIENTO DENEGADO» en cada página y la hoja de evidencias el motivo; la auditoría muestra `CONSENT_REJECTED` sin el motivo; `/verificar` y el listado de firmados dicen «Denegado» |
| **B5** | Con un profesional en la tablet: botón «Revocación» → escribir el CSV de un documento firmado → «Generar la revocación». Abrir «Revocacion - …» en la bandeja, entregar la tablet, motivo opcional y firma del paciente, devolver, PIN, firma del profesional, Confirmar. Después, `/verificar` con el CSV del original | La revocación aparece en la bandeja; pedirla dos veces avisa de que ya hay una pendiente. En la revocación no existe «No doy mi consentimiento». Su PDF identifica el original (tipo, fecha, CSV, huella). La verificación del original dice «Consentimiento revocado el …» con el CSV de la revocación y su PDF no cambia (misma huella). Volver a revocarlo responde que ya estaba revocado |
| **D3** | Con la sesión de IT, tocar un documento pendiente que tenga plantilla; con otra tablet y un profesional, abrir el mismo documento | IT ve la «Vista previa de solo lectura», sin campos de firma ni botón de confirmar, y el documento sigue en «Pendiente». El profesional lo puede reclamar y firmar. En Auditoría aparece `DOCUMENT_DOWNLOADED` de IT y ningún `DOCUMENT_LOCKED` suyo |
| **Sin conexión** (nivel 3) | Desconectar la wifi de la tablet, firmar y volver a conectar | La firma se envía sola al recuperar la red |
| **A1** (nivel 3) | Firmar con lápiz | En la hoja de evidencias: lápiz, más de 50 Hz y presión variable |

---

### Primera ejecución

La primera ejecución completa (2026-11-26, Windows 11, antes de PostgreSQL) y los fallos que encontró están en el historial
de git de este archivo. Hoy la referencia es la CI: backend, tablet, motor, herramienta del custodio y E2E.

### Qué hacer con los resultados

- **Nivel 1 en rojo:** corregir antes de seguir (la CI tampoco lo dejará pasar).
- **Fallos en el nivel 2 o 3:** anotar el paso de la lista, lo que se esperaba y lo que pasó, y guardar captura y log (`docker compose logs backend python-engine`).
- **Todo en verde:** commit en la rama de la tarea y PR (AGENTS.md).

## Rendimiento: línea base y objetivos

> **Medida antes de PD-02, con la base de datos anterior a PostgreSQL: estas cifras ya no son la referencia.** Hay que
> repetirla con el stack actual: `e2e-tests/load/run.sh` arranca ya PostgreSQL 16, importa la clave de custodia
> biométrica y sella en B-T (ver su README). Se conserva hasta entonces como orden de magnitud.

Fecha de las mediciones: 2026-11-28 · Escenarios: [`e2e-tests/load/`](../e2e-tests/load/README.md)

Es la **referencia** con la que se comparan las pruebas de carga (T-09.6): el rendimiento no debe empeorar más de un 10 %. No es un dictamen de capacidad del hospital: se midió en un contenedor en la nube, sin nginx ni límites de recursos (ver «Entorno» y «Límites»).

### Objetivos no funcionales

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

### Qué se midió

- **Código bajo prueba:** `origin/main` en 5e4afcf (backend, motor y PKI de prueba de T-00.3 incluidos). Los escenarios son los de la rama `pd-00/T-00.9`; no se tocó código de producción.
- **Stack:** como el job E2E de la CI (backend con la base de datos anterior a PD-02, motor con uvicorn de un solo proceso), con secretos efímeros, licencia de prueba efímera y datos de demostración. **No** se usó `docker compose` (necesita `license.key` firmada por el proveedor y `./secrets`).
- **TSA:** la de `tests/pki` (T-00.3) por HTTPS con 300 ms de espera añadidos. Su tiempo de servicio real fue de **p50 491 ms (mín. 416 ms, máx. 1,9 s)**: 300 ms de espera + la firma RSA-3072 del sello, que se hace en la misma máquina. `TSA_POLICY=strict` en backend y motor, de modo que un fallo de la TSA se ve como error. Nunca se llamó a una TSA real.
- **Datos:** PDF sintético de 3 páginas (~165 KB), firma PNG sintética (~12 KB) y sobre biométrico v2 con estructura válida y bytes aleatorios (el servidor no lo descifra). Ningún dato real.
- **Herramienta:** k6 v2.4.0 (imagen `grafana/k6`, AGPL-3.0, externa y no distribuida; ver `docs/LICENCIAS.md` §3.6).

#### Entorno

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

### Resultado por objetivo

| Objetivo | Resultado | ¿Cumple? |
| --- | --- | --- |
| PDF impreso → visible en la tablet, p95 ≤ 3 s | p95 **0,55 s** (p99 0,58 s) con 30 documentos/min y 10 tablets; p95 0,67 s con 150 tablets; p95 1,08 s con 600 | **Sí** (margen ×5) |
| Firma → PDF sellado con TSA a 300 ms, p95 ≤ 5 s y p99 ≤ 10 s | A 30 firmas/min: p95 **1,35 s**, p99 **1,40 s**, 0 fallos. Hasta 2 firmas/s (120/min): p95 3,1 s, 0 fallos | **Sí** en carga normal; **se degrada a partir de ~2,5 firmas/s** |
| 150 tablets simultáneas por WebSocket | 150 conectadas sin caídas ni rechazos; tormenta de 150 conexiones a la vez: p95 133 ms. Sin degradación visible hasta 600 | **Sí** (con la reserva de «Límites») |
| 30 documentos/min durante 1 h sin errores | **5 min** medidos: 150 documentos, 0 errores, sin deriva. La hora completa **no se ha ejecutado** | **Pendiente de la prueba de 1 h** (parcial) |
| Tamaño máximo de PDF 20 MB y 100 páginas | No cubierto por k6 (lo cubren tests de límite del backend y el motor) | n/a |

### 1. PDF impreso → visible en la tablet (`pdf-a-tablet`, 3 min)

5 tablets observadoras suben un PDF cada 10 s (30 documentos/min en total) y 5 más escuchan; todas recargan la bandeja 300 ms después de cada aviso, como la tablet real. «Visible» = desde que el agente envía el PDF hasta que la bandeja de una tablet lo contiene.

| Métrica (n = 90) | p50 | p95 | p99 | máx. |
| --- | --- | --- | --- | --- |
| Visible en la tablet (objetivo p95 ≤ 3 s) | 522 ms | **553 ms** | 577 ms | 579 ms |
| Subida (envío → 201) | 205 ms | 238 ms | 262 ms | 266 ms |
| Evento de socket recibido | 205 ms | 238 ms | 261 ms | 265 ms |
| Recarga de la bandeja (GET, 720) | 12 ms | 19 ms | 23 ms | 28 ms |

Errores: 0. 927 peticiones HTTP, 4,9 req/s. Ejecución B: visible p50 531 ms, p95 573 ms, p99 593 ms.
De los ~550 ms, 300 ms son el debounce de la propia tablet y ~210 ms la subida (lectura del PDF, extracción de texto, BD y auditoría). No incluye la cola de impresión de Windows ni el agente.

### 2. Firma → PDF sellado con TSA (`firma-sellado`)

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

### 3. Tablets por WebSocket (`tablets-websocket`)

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

### 4. Carga sostenida (`carga-sostenida`, 5 min)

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

### Cuellos de botella observados

1. **El motor PDF es el techo del sellado.** Un solo proceso uvicorn llega al 100 % de un núcleo a ~2 firmas/s mientras el resto de la máquina está libre (media 164 % de 400 %). Por encima de ~2,5 firmas/s la cola se acumula, las firmas fallan a los 15 s y el motor sigue trabajando peticiones que ya nadie espera (hay que dejarlo reposar entre pruebas). Multiplicar procesos del motor sería la palanca natural (decisión de diseño, fuera de esta tarea).
2. **Fallo bajo saturación sin contrapresión:** 504 a los 15 s y 503 (cliente TSA del motor con timeout de 5 s) en lugar de rechazar pronto o encolar con límite.
3. **«Manada» de recargas de bandeja:** cada aviso hace que todas las tablets pidan hasta 500 documentos. Lineal en tablets y en pendientes (ver la prueba con 300 pendientes).
4. **Limitador de subida por IP:** el backend limita la subida a 100 PDF cada 15 min por IP (`document.routes.ts`, valor fijo). Con una sola IP de agente, la carga sostenida de 30/min sería imposible (~6,7/min por IP). La prueba lo evita simulando una IP por estación mediante `X-Forwarded-For` (el stack se arranca con `TRUST_PROXY=1`, como detrás de nginx). Es un dato de diseño que la integración con el HIS (todas las subidas desde pocas IP) debe tener presente.
5. **Memoria del motor:** de 181 MiB recién arrancado pasó a ~565-590 MiB tras el primer escenario de saturación y no bajó. Para descartar fuga hay que mirarlo en la prueba de 1 h.

### Dispersión y uso como referencia

- Entre las ejecuciones A y B: en carga normal la variación es de ~4-6 % (p95 de sellado 1,35 vs 1,29 s; visible 553 vs 573 ms). Cerca de la saturación es mucho mayor (p95 del paso de 2 firmas/s: 3,09 vs 2,62 s, un 15 %). **La comparación del 10 % de T-09.6 debe hacerse con el escenario de carga normal, no con los pasos cercanos a la saturación**, y mejor con la mediana de varias ejecuciones.
- Los valores comparables, de la ejecución A: `pdf_visible_ms` p95 553 ms; `sellado_ms{escenario:normal}` p95 1,35 s y p99 1,40 s; `pdf_visible_ms{nivel:150}` p95 672 ms; capacidad de sellado ≈ 2 firmas/s (p95 3,1 s); `sellado_ms` en carga sostenida p95 1,33 s.
- Los archivos en bruto (`<escenario>.json`, `.txt`, `.recursos.json`, `.disco.txt`, `entorno.txt`, `tsa-stats.json`) quedan en `$LOAD_RUN_DIR/results/` de cada ejecución y no se versionan; este documento los resume.

### Detección de defectos comprobada (los escenarios fallan cuando algo se rompe)

Se provocó cada defecto sin tocar el código de producción y se comprobó que el escenario lo marca (umbral ✗ y, con `LOAD_ENFORCE_THRESHOLDS=1`, código de salida 99):

| Defecto provocado | Escenario | Resultado |
| --- | --- | --- |
| TSA con 6 s de latencia (el motor espera 5 s y con `strict` no sella) | `firma-sellado` | `firmas_fallidas` = 20 ✗; `sellado_ms` p95 5,7 s ✗ |
| Motor PDF detenido a mitad de la carga | `carga-sostenida` | `documentos_fallidos` = 19 ✗, `http_req_failed` 5,4 % ✗ (la latencia sola no lo habría visto: las respuestas de error son rápidas) |
| Eventos de socket retrasados 4 s (proxy de fallos) | `pdf-a-tablet` | `pdf_visible_ms` p95 3,04 s ✗ |
| Socket que no entrega datos (proxy de fallos) | `tablets-websocket` | `flujo_errores` = 10 ✗ (y, tras esta prueba, se añadió un umbral `count>0` de muestras: sin datos los umbrales de latencia se cumplían en vacío) |

Un intento de romper el código fuente del backend para estas pruebas fue denegado por el sistema de permisos (la orden prohíbe tocar producción); se sustituyó por fallos inyectados desde fuera (parar el motor, TSA lenta, proxy TCP que retrasa o descarta el tráfico WebSocket).

### Límites (leer antes de usar los números)

- **No es un servidor del hospital:** 4 vCPU compartidas entre el generador de carga, la TSA simulada, el backend y el motor. Sin los límites del compose (backend 1 CPU/1 GB, motor 1,5 CPU/2 GB, proxy 0,5 CPU): los valores absolutos de producción serán distintos.
- Sin nginx ni TLS; WebSocket directo en lugar del long-polling inicial del cliente socket.io; base de datos local anterior a PD-02.
- La TSA simulada tarda ~490 ms por petición (300 ms + firma del sello) y consume CPU de la misma máquina; una TSA real tendrá otra latencia y variabilidad.
- El sobre biométrico lleva bytes aleatorios: no se mide la criptografía de la tablet (WebCrypto) ni la cola de impresión de Windows.
- Una sola ejecución de 5 min para la carga sostenida y 3 min para los demás; la **prueba de 1 h no se ha hecho**. Se lanza con `LOAD_K6_DURATION=1h e2e-tests/load/run.sh run carga-sostenida` (README).
- Se usa un solo profesional y un pool de 20 tablets (token de dispositivo) para todas las firmas; los 150+ sockets comparten la sesión del mismo profesional.
- Los umbrales de k6 son informativos en esta línea base; T-09.6 debe activarlos (`LOAD_ENFORCE_THRESHOLDS=1`).
