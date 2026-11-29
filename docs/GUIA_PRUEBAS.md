# Guía de pruebas — plan de evolución (A1–A6, F7, B1–B5)

Fecha: 2026-11-26 · Complementa el [plan de remediación](PLAN_REMEDIACION.md). Los planes anteriores (trabajo y evolución) se retiraron; siguen en el historial de git.

Todo lo de las tareas A1–A5, F7, B1 y B2 está escrito **sin ejecutar**: 7 migraciones y unos 160 tests nuevos. Esta guía va de menos a más esfuerzo; cada nivel encuentra fallos distintos. No pase al siguiente hasta que el anterior esté en verde. Si algo falla, guarde la salida completa del comando.

| Nivel | Qué prueba | Necesita | Tiempo |
|---|---|---|---|
| 1 | Compilación, lint, migraciones y tests automáticos | Node, Python | ~15 min |
| 2 | La aplicación en un PC con navegador | Nivel 1 | ~1 h |
| 3 | Tablet real, lápiz y modo sin conexión (HTTPS) | Docker, una tablet | ~2 h |
| 4 | Pruebas de punta a punta (Playwright) | Nivel 2 arrancado | ~15 min |

Todos los comandos son de PowerShell y se ejecutan **desde la raíz del proyecto**.

---

## 0. Preparación (una vez)

Requisitos: Node 22 LTS (≥ 22.12), Python ≥ 3.11, Git y, para el nivel 3, Docker Desktop.

```powershell
winget install OpenJS.NodeJS.LTS
```

```powershell
winget install Git.Git
```

```powershell
winget install Docker.DockerDesktop
```

Cierre y vuelva a abrir la terminal después de instalar.

**Guarde el estado actual antes de probar.** Si la carpeta no tiene repositorio git:

```powershell
git init; git add -A; git status
```

Compruebe en `git status` que no aparecen `.env`, `license.key`, bases de datos ni PDF (los excluye el `.gitignore`), y después:

```powershell
git commit -m "Plan de evolución: A1-A5, F7, B1, B2 (sin probar)"
```

Si el repositorio original con su historial está en otro equipo, lleve allí los cambios en una rama.

> Si `python` no está en el PATH, sustitúyalo en los comandos por la ruta completa, por ejemplo `& "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe"`.

---

## Nivel 1 · Tests automáticos

**Backend** (jest aplica él mismo las migraciones a una base de datos temporal, así que también las prueba):

```powershell
cd backend; npm ci; npx prisma generate; npx tsc --noEmit; npm run typecheck:tests; npm run lint; npx jest
```

**Tablet:**

```powershell
cd frontend-tablet; npm ci --legacy-peer-deps; npx tsc --noEmit; npm run lint; npm test; npm run build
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

Tests nuevos de este plan, por si hay que localizar un fallo:

| Tarea | Backend (jest) | Tablet (Vitest) | Python |
|---|---|---|---|
| A1 | — | `biometric-capture.test.ts` | — |
| A2 | `a2-biometric-binding.test.ts` | `biometric-binding.test.ts` | — |
| A3 | `a3-evidence-level.test.ts` | `evidence-level.test.ts` | — |
| A4 | `a4-evidence-sheet.test.ts` | — | `test_evidence.py` |
| A5 | `a5-biometric-custody.test.ts`, `services/__tests__/biometric-key.service.test.ts` | — | `tools/biometric-escrow/tests/test_escrow.py` |
| F7 | `f7-privacy-notice.test.ts` | `privacy-notice.test.ts` | `test_evidence.py` |
| B1 | `b1-signers.test.ts` | `signers.test.ts` | `test_evidence.py` |
| B2 | `b2-template-fields.test.ts` | `fields.test.ts` | — |

---

## Nivel 2 · La aplicación en un PC

Tres terminales.

**1. Motor PDF**, con certificado de pruebas (sin validez legal) y sin TSA:

```powershell
cd python-pdf-engine; $env:ENGINE_API_KEY='dev-engine-key-local-0123456789abcdef0123'; $env:ENGINE_DEV_CERT='true'; $env:ENABLE_TSA='false'; .\.venv\Scripts\python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

> El motor exige una `ENGINE_API_KEY` de **32 caracteres o más** (con una más corta no arranca) y debe ser la misma en el `.env` del backend.

**2. Backend.** Cree `backend\.env` (no se versiona) con valores largos y aleatorios en los tres secretos:

```
DATABASE_URL="file:./dev.db"
JWT_SECRET="cambie-esto-por-64-caracteres-aleatorios-1"
SUPERADMIN_JWT_SECRET="cambie-esto-por-64-caracteres-aleatorios-2"
CRYPTO_SECRET="cambie-esto-por-64-caracteres-aleatorios-3"
ENGINE_API_KEY="dev-engine-key-local-0123456789abcdef0123"
PYTHON_ENGINE_URL="http://127.0.0.1:8000"
BIOMETRIC_KEYS_DIR="./keys-dev"
```

Base de datos y datos de demostración (una vez). El seed no lee el `.env`: hay que pasarle `DATABASE_URL`:

```powershell
cd backend; npx prisma migrate deploy; $env:SEED_DEMO='true'; $env:DATABASE_URL='file:./dev.db'; npx ts-node prisma/seed.ts
```

Arranque:

```powershell
cd backend; $env:IS_DOCKER='true'; npm run dev
```

- El seed con `SEED_DEMO=true` crea datos de demostración: departamento `departamento-it` con contraseña `admin1234`; `IT-ADMIN` y `ENFERMERO-001` con PIN `1234`. **Nunca en producción.**
- `IS_DOCKER=true` omite la comprobación de hardware de `license.key`, que está ligada a otro equipo. La firma y la caducidad de la licencia se siguen comprobando.

**3. Tablet (web):**

```powershell
cd frontend-tablet; npm run dev
```

Abra `http://localhost:5173` en Chrome **en el mismo PC**. Con ratón solo se alcanza el nivel de evidencia N1; para N2 hace falta lápiz (nivel 3).

---

## Nivel 3 · Tablet real (HTTPS con Docker)

El cifrado biométrico usa WebCrypto, que el navegador solo activa en HTTPS o en `localhost`. **Una tablet que entra por `http://<IP>:5173` no puede firmar**, y no es un fallo del código. Use el despliegue oficial, que incluye el proxy HTTPS.

`setup-install.sh` necesita Bash (viene con Git para Windows):

```powershell
& "C:\Program Files\Git\bin\bash.exe" ./setup-install.sh
```

En el `.env` generado, para la prueba: `ENGINE_DEV_CERT=true` y `ENABLE_TSA=false`. Después:

```powershell
docker compose up -d --build
```

```powershell
docker compose logs backend
```

Las credenciales iniciales aparecen en el log, una sola vez. En la tablet abra `https://<IP-del-PC>` y acepte el aviso del certificado autofirmado. Procedimiento completo en la [guía de IT](IT_DEPLOYMENT_GUIDE.md).

---

## Nivel 4 · Pruebas de punta a punta (Playwright)

Los E2E abren la tablet y la API en `http://localhost:3000`, como el job E2E de la CI: arranque el backend en otro puerto (`$env:PORT='3001'`, con `$env:PUBLIC_BASE_URL='http://localhost:3000'`) y sirva la tablet compilada con `vite preview`, que reenvía `/api`, `/socket.io` y `/downloads` al backend:

```powershell
cd frontend-tablet; npm run build; $env:API_PROXY_TARGET='http://127.0.0.1:3001'; npx vite preview --port 3000 --strictPort
```

Después, en otra consola:

```powershell
cd e2e-tests; npm ci; npx playwright install chromium; npx playwright test
```

Requisitos de los E2E:
- **Seed de demostración** (`SEED_DEMO=true`) y las migraciones aplicadas (`npx prisma migrate deploy`).
- **Agente compilado** en `backend/downloads/windows-agent.exe` (`cd windows-agent; npm ci; npm run build:exe`, y copiar `bin/windows-agent.exe`). Sin él, el instalador da 404.
- Si el backend tiene `PUBLIC_BASE_URL`, pase la misma URL a las pruebas: `$env:E2E_PUBLIC_BASE_URL='http://localhost:3000'`.
- Las pruebas crean lo que necesitan: la plantilla «Plantilla E2E (e2esign v3)» y el profesional `DOC-E2E-FIRMA` (IT no puede firmar). Se ejecutan en serie porque comparten la sesión y la tablet de demostración.

---

## Lista de comprobación manual (niveles 2 y 3)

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
| **Sin conexión** (nivel 3) | Desconectar la wifi de la tablet, firmar y volver a conectar | La firma se envía sola al recuperar la red |
| **A1** (nivel 3) | Firmar con lápiz | En la hoja de evidencias: lápiz, más de 50 Hz y presión variable |

---

## Resultados de la primera ejecución (2026-11-26, Windows 11, Node 22.23.5, Python 3.11.9)

| Nivel | Resultado |
|---|---|
| 1 · Backend | `tsc` y lint OK; jest 464 correctos, 13 fallos propios de Windows (ver nivel 1), 11 omitidos. Todas las suites nuevas (A2–B2, F7) en verde |
| 1 · Tablet | `tsc`, lint y build OK; Vitest 71/71 |
| 1 · Motor PDF | pytest 101/101 |
| 1 · Herramienta del custodio | pytest 20/20 |
| 2 · Aplicación | Dos firmas completas en el navegador: plantilla con los 9 tipos de campo, identificación del paciente (DNI con letra errónea rechazado), testigo opcional sin firmar, PDF con hoja de evidencias y adjuntos, firma PAdES sobre el archivo entero, SHA-256 igual al de la auditoría; aviso informativo confirmado en la hoja; vector cifrado con clave de custodia y descifrado con 2 de 3 partes (acta «CORRECTO», 9 comprobaciones OK); con 1 parte, rechazado |
| 4 · E2E | 15 correctos (tarea 0.3). La suite se actualizó al flujo actual: traspaso B3, plantilla propia, firma con un profesional sanitario y agente compilado. Al ponerla al día apareció un error real: con token de dispositivo y sesión a la vez, `GET /api/users` devolvía la lista sin roles y Configuración ocultaba las pestañas de IT (corregido en `requireDeviceOrUser`) |

**Fallos encontrados y corregidos en la prueba:**
1. **Subir un PDF tumbaba el backend** (cierre nativo 0xC0000005 en Windows): se terminaba el hilo de `pdf-parse` mientras liberaba su módulo nativo. El análisis del PDF pasa a un **proceso hijo** con memoria limitada, sin secretos en su entorno y que se mata si se pasa de tiempo (M7: 8/8).
2. **Confirmar no se activaba tras el último trazo**: el lienzo informaba de «vacío» con un estado de React aún sin actualizar. Ahora se lee de una referencia (verificado en el navegador). Afectaba también a la firma libre.
3. **Herramienta del custodio en Windows**: escribía el acta en cp1252 y fallaba con «≠»; ahora todo en UTF-8. Además silencia la traza de pyHanko con certificados autofirmados.
4. **Test de A3** sin el `fieldId` que añadió B1 (solo tipos).

**Pendiente de probar** (no se puede en un PC sin tablet): lápiz con presión (N2), modo sin conexión y despliegue Docker con HTTPS (nivel 3).

## Qué hacer con los resultados

- **Nivel 1 en rojo:** es lo esperable en código escrito sin ejecutar. Corregir antes de seguir; la mayoría serán tipos, imports o detalles de los tests.
- **Fallos en el nivel 2 o 3:** anotar el paso de la lista, lo que se esperaba y lo que pasó, y guardar captura y log (`docker compose logs backend python-engine`).
- **Todo en verde:** commit, y marcar en el plan de evolución las tareas como probadas (hoy figuran como «hecho en código, sin ejecutar»).
