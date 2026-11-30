# ClinicSign

Firma de documentos clínicos en tablet, **on-premise**. Los PC de la clínica «imprimen» un PDF (consentimiento, informe…) en una carpeta vigilada por un agente; el documento aparece al momento en la bandeja de las tablets de su departamento; el paciente o el profesional firma con el dedo o el lápiz, y el sistema devuelve un PDF aplanado, sellado con el certificado del departamento (PAdES) y, si se activa, con sello de tiempo de una TSA (se configura, con sus credenciales, en el panel de SuperAdmin).

- Sin nube: todo corre en un servidor de la red del hospital. La única salida a Internet opcional es la TSA.
- Multidepartamento (cada departamento es un *tenant* con sus usuarios, plantillas).
- El vector biométrico de la firma (presión, inclinación, tiempos) se cifra en la tablet con la clave pública del servidor antes de salir del navegador, también en modo offline.
- Registro de auditoría encadenado con hash, consultable y exportable por IT.
- Roles: profesional (enfermería, medicina…), **IT** (administración del departamento) y SuperAdmin (gestión de departamentos).

## Arquitectura

```
 PC clínico (Windows)                         Servidor (Docker)
 ┌──────────────────────┐        HTTPS        ┌──────────────────────────────────────────────────┐
 │ windows-agent        │ ──── subida PDF ──▶ │  proxy  (nginx, 80/443, TLS, cabeceras CSP/HSTS) │
 │ vigila una carpeta   │   (AGENT_KEY)       │    │                         │                   │
 └──────────────────────┘                     │    ▼ /                       ▼ /api, /socket.io  │
                                              │  frontend                  backend               │
 Tablet (navegador / PWA)                     │  (nginx sin root,          (Node 22 + Express    │
 ┌──────────────────────┐   HTTPS + WebSocket │   SPA React)                + Prisma + Socket.io)│
 │ frontend-tablet      │ ◀─────────────────▶ │                              │        │          │
 │ React + Vite         │                     │                PostgreSQL ◀──┘        │ X-Engine-Key
 │ IndexedDB + SW       │                     │                    volumes/pg         ▼          │
 │ (cola offline)       │                     │                    volumes/uploads  python-engine│
 └──────────────────────┘                     │                    volumes/keys     (FastAPI,    │
                                              │                                      reportlab,  │
                                              │                                      pyHanko) ───┼──▶ TSA (opcional)
                                              └──────────────────────────────────────────────────┘
```

| Carpeta | Qué es | Tecnología | Tests |
|---|---|---|---|
| [`backend/`](backend) | API, colas de documentos, usuarios, auditoría, tiempo real | Node 22, Express, TypeScript, Prisma (PostgreSQL 16), Socket.io | jest |
| [`frontend-tablet/`](frontend-tablet) | Bandeja, firma, panel de IT y de SuperAdmin; PWA con cola offline | React 19, Vite, Tailwind, Dexie | Vitest |
| [`python-pdf-engine/`](python-pdf-engine) | Aplanado de firmas, sellado PAdES, TSA, validación de certificados | Python 3.11+, FastAPI, reportlab, pypdf, pyHanko | pytest |
| [`windows-agent/`](windows-agent) | Agente de los PC clínicos: vigila la carpeta de impresión y sube los PDF | Node, chokidar | node:test |
| [`e2e-tests/`](e2e-tests) | Pruebas de punta a punta en navegador | Playwright | Playwright |
| [`tools/biometric-escrow/`](tools/biometric-escrow) | Herramienta offline del custodio: genera y reparte (Shamir 2 de 3) la clave biométrica, descifra con acta | Python, cryptography, pypdf | pytest |
| [`db/`](db) | Imagen de PostgreSQL 16 con pgBackRest: archivado continuo de WAL y recuperación a un instante | postgres:16-alpine, pgBackRest | `restore-test.sh --pitr` |
| [`scripts/`](scripts) | Copias de seguridad y restauración, migración de secretos, verificación de contenedores | bash / Node | — |

El backend es el único que habla con el motor PDF (red interna de Docker, clave compartida `X-Engine-Key`); el motor no publica puertos.

## Puesta en marcha con Docker (despliegue oficial)

Requisitos: Docker con Compose v2 y OpenSSL.

```bash
./setup-install.sh
```

```bash
docker compose up -d --build
```

```bash
./scripts/verify-containers.sh
```

`setup-install.sh` crea `.env` a partir de [`.env.example`](.env.example), los secretos como archivos en `./secrets` (Docker secrets: no aparecen en `docker inspect`), incluido el certificado TLS del hospital (`secrets/tls_cert` con la cadena completa y `secrets/tls_key`; un autofirmado solo con `--dev-selfsigned`, para pruebas), y las carpetas de `volumes/`. Antes de abrirlo a la red:

- Defina `PUBLIC_BASE_URL` en `.env` (lo usa el instalador del agente Windows).
- Cargue el certificado de sello del hospital (uno solo para todos los departamentos) en el panel de SuperAdmin → «Certificado de sello», o el del motor en `volumes/engine-cert`. **Sin certificado el sistema no sella**: nunca devuelve un PDF sin firma.
- Haga la configuración inicial en `https://<servidor>/setup` con el token de `secrets/first_run_token` (válido 1 hora; `./scripts/first-run-token.sh --renew` genera otro): ahí se crean el SuperAdmin y la contraseña del departamento por defecto. No hay perfiles IT en los departamentos: los administra el SuperAdmin (ADR-0018), que puede dar de alta una cuenta por técnico. Ningún secreto inicial se escribe en el log.
- Haga copia de `volumes/` (BD y PDF) y, por separado, de `secrets/`. El WAL de la BD se archiva de forma continua en `volumes/pgbackrest` (`PGBACKREST_REPO_PATH`, mejor en otro disco o la NAS). `volumes/keys` solo guarda claves públicas: la privada biométrica la tienen los custodios (guía de IT, «Custodia de la clave biométrica»).

Todo lo de operación (red, egress, copias, agentes, certificados, auditoría, actualizaciones) está en la [guía de despliegue para IT](docs/IT_DEPLOYMENT_GUIDE.md).

## Desarrollo local

Requisitos: Node 22 LTS (≥ 22.12), Python ≥ 3.11.

**Motor PDF** (puerto 8000):

```bash
cd python-pdf-engine && python3.11 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
```

```bash
ENGINE_API_KEY=dev-engine-key-local-0123456789abcdef0123 ENGINE_DEV_CERT=true uvicorn main:app --host 127.0.0.1 --port 8000
```

`ENGINE_DEV_CERT=true` genera un certificado autofirmado en memoria: **los PDF no tienen validez legal**. `ENGINE_API_KEY` debe tener al menos 32 caracteres (el motor no arranca con una más corta) y ser la misma en el backend.

**Backend** (puerto 3000). Necesita PostgreSQL: `cd backend && npm run db:test:up` arranca uno de desarrollo en `127.0.0.1:55432` (usuario `postgres`, contraseña `test`, solo para desarrollo). Cree `backend/.env` (no se versiona) con al menos `DATABASE_URL="postgresql://postgres:test@127.0.0.1:55432/clinicsign"`, `JWT_SECRET`, `SUPERADMIN_JWT_SECRET`, `CRYPTO_SECRET` (valores largos aleatorios, p. ej. `openssl rand -hex 32`), `ENGINE_API_KEY=dev-engine-key-local-0123456789abcdef0123` (la misma que el motor) y `PYTHON_ENGINE_URL=http://localhost:8000`:

```bash
cd backend && npm install && npx prisma migrate deploy && npm run dev
```

`npm run seed:demo` carga datos de demostración (los usan los E2E).

**Frontend** (Vite, puerto 5173, con proxy de `/api` al backend):

```bash
cd frontend-tablet && npm ci && npm run dev
```

**Agente Windows** (opcional en desarrollo): `cd windows-agent && npm install && node agent.js` con su `.env` (`AGENT_KEY`, `TENANT_ID`, `API_BASE_URL`).

El backend necesita PostgreSQL y el despliegue es Docker. En desarrollo la tablet se sirve con Vite (`npm run dev`), que reenvía `/api`, `/socket.io` y `/downloads` al backend.

## Tests y calidad

| Qué | Dónde | Comando |
|---|---|---|
| Tipos | `backend/`, `frontend-tablet/` | `npx tsc --noEmit` |
| Lint (ESLint, flat config) | `backend/`, `frontend-tablet/` | `npm run lint` |
| API y seguridad (jest, una BD PostgreSQL por archivo; antes `npm run db:test:up` o `TEST_DATABASE_URL`) | `backend/` | `npx jest` |
| Frontend (Vitest + Testing Library: PIN, avisos, cifrado, sesión de `api.ts`, filtrado por quiosco) | `frontend-tablet/` | `npm test` |
| Motor PDF (pytest) | `python-pdf-engine/` | `pytest --ignore=tests/integration` |
| Agente Windows (node:test) | `windows-agent/` | `npm test` |
| Herramienta del custodio (pytest) | `tools/biometric-escrow/` | `pytest tests` |
| Integración del motor con TSA simulada (Docker + toxiproxy) | `python-pdf-engine/` | `docker compose -f docker-compose.test.yml up -d` y `pytest tests/integration` |
| De punta a punta (Playwright, con `SEED_DEMO=true`; por defecto contra `http://localhost:3000`, como la CI: con la tablet de `npm run dev`, `E2E_BASE_URL=http://localhost:5173`; ver [guía de pruebas](docs/GUIA_PRUEBAS.md), nivel 4) | `e2e-tests/` | `npm ci && npx playwright install chromium && npx playwright test` |
| Dependencias | `backend/`, `frontend-tablet/`, `python-pdf-engine/` | `npm audit --omit=dev`, `pip-audit -r requirements.txt` |

La integración continua ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta todo lo anterior salvo la integración con TSA. Playwright ([`e2e.yml`](.github/workflows/e2e.yml)) corre las pruebas de humo (`@smoke`) en las PR que tocan backend, tablet o motor, y la suite completa de lunes a viernes por la noche o a mano (*Run workflow*).

## Documentación

- [Pendientes](docs/PENDIENTES.md): lo que falta, para el piloto y después, y los riesgos.
- [Pendientes para el piloto](docs/PILOTO_PENDIENTES.md): lo que deben hacer IT, el DPO y la dirección antes de empezar.
- [Funcionalidades](docs/FUNCIONALIDADES.md): qué hace el producto e identificadores A1–F7 que citan el código y las guías.
- [Auditoría de seguridad](docs/SECURITY_AUDIT.md) del 2026-10-27: tabla de hallazgos (C1–C4, H1–H8, M1–M11, B1–B6), todos corregidos, cuyos identificadores citan el código y los tests.
- [Guía de despliegue para IT](docs/IT_DEPLOYMENT_GUIDE.md): red, secretos, certificados, copias, agentes, auditoría.
- [Licencias de las dependencias](docs/LICENCIAS.md): inventario, licencias permitidas (sin copyleft fuerte desde el ADR-0008) y chequeo de la CI.
- [Contratos de datos y API](docs/contracts/README.md): máquina de estados del documento, JSON Schema (sobre biométrico, auditoría, webhooks) y OpenAPI 3.1 de la API v1; cambiarlos exige un ADR.
- [Guía de pruebas](docs/GUIA_PRUEBAS.md): niveles de prueba, de los tests automáticos a la tablet real, y lista de comprobación manual.
- [Entorno de desarrollo](docs/DESARROLLO.md) (Docker en sesiones en la nube) y [guía de diseño de la tablet](docs/DISENO_TABLET.md).
- [EIPD de la firma biométrica](docs/EIPD_FIRMA_BIOMETRICA.md) (borrador para el DPD) y [ceremonia de claves](docs/CEREMONIA_CLAVES.md) de la custodia biométrica.
- [Línea base de rendimiento](docs/rendimiento-base.md) (pruebas de carga con k6).

## Normas del repositorio

- Nunca se versionan secretos, `.env`, `license.key`, certificados, bases de datos ni PDF (ver [`.gitignore`](.gitignore)); revise `git status` antes de cada commit. Excepciones: la clave **pública** de verificación de licencias (`backend/keys/public_key.pem`) y la PKI de prueba de `tests/pki`, solo para tests.
- `main` siempre verde y solo por PR; las tareas relacionadas de un mismo bloque van en una rama y una PR. Reglas completas en [`AGENTS.md`](AGENTS.md).
