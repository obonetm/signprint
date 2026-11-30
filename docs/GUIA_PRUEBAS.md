# Guía de pruebas

Fecha: 2026-11-29 · Lo que falta está en [PENDIENTES.md](PENDIENTES.md). Los identificadores A1–F7 son
funcionalidades (anexo de [FUNCIONALIDADES.md](FUNCIONALIDADES.md)).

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

## 0. Preparación (una vez)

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

## Nivel 1 · Tests automáticos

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

## Nivel 2 · La aplicación en un PC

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

## Nivel 3 · Tablet real (HTTPS con Docker)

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

Ese es el token de la configuración inicial (válido 1 hora; ningún secreto se escribe en el log). Abra `https://<IP-del-PC>/setup`, acepte el aviso del certificado autofirmado e introduzca el token para crear el SuperAdmin y la contraseña del departamento por defecto. Procedimiento completo en la [guía de IT](IT_DEPLOYMENT_GUIDE.md).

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

Para probar contra la tablet de `npm run dev` (nivel 2), sin compilarla: `$env:E2E_BASE_URL='http://localhost:5173'` (Vite reenvía `/api` al backend). Las URL y las credenciales de demostración se pueden cambiar con las variables de `e2e-tests/helpers/env.ts`.

Requisitos de los E2E:
- **Seed de demostración** (`SEED_DEMO=true`, como en el nivel 2) y las migraciones aplicadas (`npx prisma migrate deploy`) en PostgreSQL.
- **Agente compilado** en `backend/downloads/windows-agent.exe` (`cd windows-agent; npm ci; npm run build:exe`, y copiar `bin/windows-agent.exe`). Sin él, el instalador da 404.
- Si el backend tiene `PUBLIC_BASE_URL`, pase la misma URL a las pruebas: `$env:E2E_PUBLIC_BASE_URL='http://localhost:3000'`.
- Las pruebas crean lo que necesitan: si el departamento de demostración no tiene clave de custodia biométrica, importan una clave **pública** RSA de 4096 bits generada al momento (la privada se descarta; sin clave la tablet no puede cifrar el vector y la firma falla); la plantilla «Plantilla E2E (e2esign v3)» y el profesional `DOC-E2E-FIRMA`: IT no reclama ni firma (D3), así que las pruebas de firma abren el documento como médico (`openAsDoctor`). Se ejecutan en serie porque comparten la sesión y la tablet de demostración.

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
| **D3** | Con la sesión de IT, tocar un documento pendiente que tenga plantilla; con otra tablet y un profesional, abrir el mismo documento | IT ve la «Vista previa de solo lectura», sin campos de firma ni botón de confirmar, y el documento sigue en «Pendiente». El profesional lo puede reclamar y firmar. En Auditoría aparece `DOCUMENT_DOWNLOADED` de IT y ningún `DOCUMENT_LOCKED` suyo |
| **Sin conexión** (nivel 3) | Desconectar la wifi de la tablet, firmar y volver a conectar | La firma se envía sola al recuperar la red |
| **A1** (nivel 3) | Firmar con lápiz | En la hoja de evidencias: lápiz, más de 50 Hz y presión variable |

---

## Primera ejecución

La primera ejecución completa (2026-11-26, Windows 11, antes de PostgreSQL) y los fallos que encontró están en el historial
de git de este archivo. Hoy la referencia es la CI: backend, tablet, motor, herramienta del custodio y E2E.

## Qué hacer con los resultados

- **Nivel 1 en rojo:** corregir antes de seguir (la CI tampoco lo dejará pasar).
- **Fallos en el nivel 2 o 3:** anotar el paso de la lista, lo que se esperaba y lo que pasó, y guardar captura y log (`docker compose logs backend python-engine`).
- **Todo en verde:** commit en la rama de la tarea y PR (AGENTS.md).
