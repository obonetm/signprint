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

Todo lo de operación (red, egress, copias, agentes, certificados, auditoría, actualizaciones) está en la [guía de despliegue para IT](docs/GUIA_IT.md).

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
| De punta a punta (Playwright, con `SEED_DEMO=true`; por defecto contra `http://localhost:3000`, como la CI: con la tablet de `npm run dev`, `E2E_BASE_URL=http://localhost:5173`; ver [guía de pruebas](docs/DESARROLLO.md), nivel 4) | `e2e-tests/` | `npm ci && npx playwright install chromium && npx playwright test` |
| Dependencias | `backend/`, `frontend-tablet/`, `python-pdf-engine/` | `npm audit --omit=dev`, `pip-audit -r requirements.txt` |

La integración continua ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta todo lo anterior salvo la integración con TSA. Playwright ([`e2e.yml`](.github/workflows/e2e.yml)) corre las pruebas de humo (`@smoke`) en las PR que tocan backend, tablet o motor, y la suite completa de lunes a viernes por la noche o a mano (*Run workflow*).

## Documentación

- [Pendientes](docs/PENDIENTES.md): lo que falta (desarrollo y tareas de IT, DPO y Dirección para el piloto) y los riesgos.
- [Guía de IT](docs/GUIA_IT.md): despliegue, red, secretos, certificados, copias, auditoría; anexos del agente Windows, del MDM de las tablets y de la auditoría de seguridad de 2026-10-27 (hallazgos C1–C4, H1–H8, M1–M11, B1–B6).
- [Desarrollo y pruebas](docs/DESARROLLO.md): entorno, niveles de prueba hasta la tablet real y línea base de rendimiento (k6).
- [Diseño de la tablet](docs/DISENO_TABLET.md).
- [Contratos de datos y API](docs/contracts/README.md): máquina de estados, JSON Schema y OpenAPI de la API v1. Decisiones de arquitectura: [ADR](docs/adr/README.md).
- [EIPD de la firma biométrica](docs/EIPD_FIRMA_BIOMETRICA.md) (para el DPD), [ceremonia de claves](docs/CEREMONIA_CLAVES.md) (custodios) y [licencias](docs/LICENCIAS.md).
- Funcionalidades: [más abajo](#funcionalidades), con los identificadores A1–F7 que citan el código y los tests.

## Normas del repositorio

- Nunca se versionan secretos, `.env`, `license.key`, certificados, bases de datos ni PDF (ver [`.gitignore`](.gitignore)); revise `git status` antes de cada commit. Excepciones: la clave **pública** de verificación de licencias (`backend/keys/public_key.pem`) y la PKI de prueba de `tests/pki`, solo para tests.
- `main` siempre verde y solo por PR; las tareas relacionadas de un mismo bloque van en una rama y una PR. Reglas completas en [`AGENTS.md`](AGENTS.md).

## Funcionalidades

Firma biométrica de consentimientos y documentos clínicos en tablet, con sellado PAdES, evidencias verificables y despliegue en las instalaciones del hospital. Estado a 2026-11-29.

### 1. Llegada de documentos
- **Agente de Windows** en los PC clínicos: vigila una carpeta y envía los PDF al servidor. Se instala con un MSI como servicio de Windows (o con `install.bat`) y se identifica con la clave del agente de su departamento, sobre HTTPS. Las versiones nuevas las despliega IT.
- **API REST v1** para el HIS: crear documentos con plantilla, identificador externo y datos del paciente.
- **Asignación automática de plantilla**: reglas por PC de origen o palabra clave, y detección por el texto del PDF. Si no se reconoce, el profesional elige la plantilla.
- **Extracción de datos del paciente** (NHC, DNI, nombre) del texto del PDF.
- **Bandeja en tiempo real** en las tablets, con grupos de quiosco (qué PC envía a qué tablets).
- **Caducidad por plantilla** de los documentos sin firmar, con aviso en la bandeja antes de caducar.

### 2. Firma en la tablet
- **Aplicación web instalable (PWA)** para tablets genéricas, en modo quiosco.
- **Captura biométrica**: trazo, presión, inclinación, tiempos y tipo de puntero (dedo o lápiz), cifrada en la tablet y ligada al documento y al campo.
- **Varios firmantes**: paciente, representante legal, testigo, intérprete y profesional, con la identificación de cada uno (documento y método de verificación).
- **Traspaso de la tablet**: el profesional la entrega bloqueada en el documento, el firmante solo puede leer y firmar sus campos, y la recupera con su PIN.
- **Lectura completa obligatoria** por plantilla, lupa y lectura en voz alta.
- **Idiomas del firmante**: castellano, catalán e inglés, con atributos de accesibilidad.
- **Denegación del consentimiento**: negativa firmada o verbal (con el motivo); el PDF sale marcado como «Consentimiento denegado».
- **Revocación posterior** (Ley 41/2002, art. 8.5): documento de revocación que firma el paciente, vinculado al original. El PDF original no se toca.
- **Niveles de evidencia** por campo (N1 a N3), con exigencia de lápiz y justificación cuando no se alcanza el nivel.
- **Cola sin conexión**: firmas cifradas en la tablet que se envían al recuperar la red.

### 3. Plantillas
- **Editor visual** sobre el PDF: firma, iniciales, texto, número, desplegable, casilla, nombre y fecha automáticos.
- Para cada campo: firmante, quién lo rellena, si es obligatorio y nivel de evidencia mínimo.
- Plantillas globales (SuperAdmin) y por departamento.

### 4. Sellado, evidencias y verificación
- **Firma PAdES** con el certificado de sello del hospital, único para todos los departamentos, que se sube desde SuperAdmin.
- **Sello de tiempo** obligatorio de una TSA, con TSA de respaldo; si ninguna responde, el documento queda «pendiente de sello» y se reintenta solo.
- **PAdES B-LT** por defecto (sello de tiempo e información de validación) y **B-LTA** con sello de archivo y **renovación automática** antes de que caduque; cada versión anterior se conserva.
- **Autovalidación** del PDF sellado antes de entregarlo; si falla, no se entrega y IT puede reintentar.
- **Hoja de evidencias** al final del PDF y `evidence.json` incrustado: huellas, firmantes, nivel de evidencia, tablet (nombre y número de serie), traspasos, decisión del paciente y texto informativo mostrado.
- **Código Seguro de Verificación (CSV) y QR** en cada página.
- **Página pública `/verificar`**: estado, sello y firmantes, y comprobación en el navegador de que la copia del paciente es la original (también las copias anteriores a una renovación).
- **Custodia de la clave biométrica** repartida entre 3 custodios (hacen falta 2), con una herramienta para el peritaje y el acta de cadena de custodia.

### 5. Seguridad
- Login de departamento con token de dispositivo por tablet, y login del profesional con PIN.
- Bloqueo progresivo por intentos fallidos y límite de peticiones por IP.
- **Verificación en dos pasos (TOTP)** para IT y SuperAdmin, que se puede hacer obligatoria, con códigos de respaldo.
- Cambio obligatorio de las credenciales iniciales.
- Roles (ADR-0018): profesionales, que firman todos (categoría médico, enfermero o administrativo), y SuperAdmin, una cuenta por técnico de informática, que administra cada departamento desde su panel con todas las acciones auditadas.
- **Inventario de dispositivos**: tablets registradas al conectarse, y pads y puestos de mostrador. Bloquear una tablet perdida la desactiva al momento.
- **Auditoría encadenada** con hash: detecta alteraciones, se verifica desde el panel y se exporta a CSV.
- **Envío al SIEM** por syslog, sin datos personales.
- Contenedores endurecidos (sin root, solo lectura, sin capacidades), secretos como archivos, cabeceras de seguridad y logs sin datos personales.
- Licencia con modo de solo lectura si no es válida.

### 6. Administración
- Varios departamentos aislados entre sí; SuperAdmin para la plataforma (departamentos, sello de tiempo y certificado de sello del hospital).
- Panel de IT: usuarios, plantillas, ajustes de seguridad, certificado (solo lectura), apariencia, dispositivos, integraciones y auditoría.
- Estado del servicio (`/api/health`, y detalle para IT).
- Impresión de copias en la impresora de planta (CUPS).

### 7. Integración
- **API v1** con especificación OpenAPI 3.1, claves por departamento con permisos y límite de peticiones por clave.
- **Webhooks firmados** (HMAC) en cada cambio de estado, con cola persistente, reintentos y registro de entregas.
- **Clientes** TypeScript y .NET, con verificación de los webhooks.

### 8. Protección de datos
- Conservación configurable (5 años por defecto) y **purga automática** al vencer.
- **Derecho de acceso**: búsqueda por NHC o DNI y exportación en ZIP; explica al paciente por qué no se puede suprimir antes del plazo.
- Información al paciente antes de firmar, registrada en las evidencias.
- EIPD de la firma biométrica documentada.

### 9. Instalación y operación
- Despliegue con Docker Compose (PostgreSQL 16 con aislamiento por departamento, backend, motor PDF, frontend y proxy HTTPS) con un script de instalación.
- Copias cifradas de los datos y, por separado, de las claves, con ensayo de restauración; archivado continuo del WAL y recuperación a un instante (pgBackRest).
- Guías de despliegue para IT y de pruebas; pruebas automáticas (backend, motor, tablet y E2E).

### Anexo: identificadores de funcionalidad (A1 a F7)

El código, los tests y algunas guías citan las funcionalidades por un identificador (por ejemplo «funcionalidad A3» o
«Derechos del paciente (F3)»). Vienen del plan de evolución, ya retirado (sigue en el historial de git). Esta tabla
solo da el nombre de cada uno: lo que está hecho es lo que describe este documento, y el trabajo pendiente está en
[PENDIENTES.md](docs/PENDIENTES.md). Las que no aparecen en las secciones anteriores no están implementadas.

| Id | Funcionalidad |
| --- | --- |
| A1 | Captura enriquecida en la PWA |
| A2 | Sobre biométrico v2 |
| A3 | Niveles de evidencia y política por plantilla |
| A4 | Hoja de evidencias |
| A5 | Custodia de la clave biométrica |
| A6 | Verificación y CSV |
| B1 | Modelo de firmantes |
| B2 | Plantillas con roles y campos ricos |
| B3 | Flujo de traspaso en la tablet |
| B4 | Denegación del consentimiento |
| B5 | Revocación posterior |
| B6 | Caducidad y recordatorios por plantilla |
| B7 | Firma secuencial con sellos intermedios |
| C1 | Registro y emparejamiento de dispositivos |
| C2 | Proveedor WebHID |
| C3 | Puente local en el agente Windows |
| C4 | Puesto de firma de mostrador |
| C5 | Envoltorio nativo Android |
| C6 | Laboratorio y certificación interna |
| C7 | Firma en el móvil del paciente |
| D1 | API REST v1 |
| D2 | Webhooks firmados |
| D3 | Adaptador HL7 v2 / FHIR R4 |
| D4 | Firma embebida |
| D5 | SDK cliente |
| D6 | Impresora virtual real |
| E1 | SSO OpenID Connect |
| E2 | 2FA TOTP |
| E3 | Identificación del profesional con su tarjeta |
| E4 | Firma cualificada del profesional |
| E5 | PAdES B-LTA y renovación |
| F1 | Copias automáticas y restauración |
| F2 | Envío a SIEM |
| F3 | Derechos del interesado |
| F4 | Idiomas y accesibilidad |
| F5 | Firma remota por enlace |
| F6 | Modo ensayos clínicos |
| F7 | EIPD e informe jurídico |
