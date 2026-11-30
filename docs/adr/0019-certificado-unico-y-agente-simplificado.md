# ADR-0019: Un único certificado de sello del hospital y un agente Windows sin certificado propio

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-30
- **Fecha de la decisión:** 2026-11-30
- **Quién decide:** Responsable del producto (obonetm).
- **Tareas que bloquea:** ninguna. Sustituye al ADR-0013 y al ADR-0014; modifica el punto 2 de la decisión del ADR-0003
  y deja sin objeto el actualizador del ADR-0005.

## Contexto y problema

Al repasar el proceso de firma, el responsable del producto pidió quitar complejidad que no corresponde al tipo de
solución:

1. **Certificado de sello.** El hospital tiene **un único certificado** para el sellado PAdES. Los departamentos
   organizan el trabajo (bandejas, usuarios, plantillas, auditoría), pero no son una frontera criptográfica: quien
   sella es el hospital. Sin embargo, el código permite subir un `.p12` por departamento desde el panel de IT
   (`backend/src/controllers/certificate.controller.ts`, que lo guarda como `uploads/certs/<tenantId>.p12`), lo
   adjunta en cada sellado (`backend/src/services/tsa.service.ts`) y revisa la caducidad departamento por departamento
   (`backend/src/services/certificate-expiry.service.ts`). Si no hay certificado de departamento, el motor usa el suyo
   (`ENGINE_CERT_FILE`).
2. **Agente Windows.** El agente solo recoge el PDF impreso y lo entrega en la bandeja de un departamento. La garantía
   legal la ponen después la firma del paciente, el sello del hospital y la TSA, y entre la llegada y la firma hay dos
   personas (el profesional que elige el documento y el paciente que lo lee). Aun así, el agente tenía: una CA propia
   (`scripts/agent-ca.sh`, `agent-ca.service.ts`), registro con código de un solo uso y certificado de cliente por PC
   (`agent.service.ts`, ADR-0013), mTLS en nginx (`/api/v1/agents/upload|manifest`), la clave del PC cifrada con DPAPI
   (ADR-0014), retirada programada de la clave del departamento (`AGENT_KEY_LEGACY_UNTIL`) y actualización automática
   con manifiesto firmado Ed25519 (`updater.js`, `agent-manifest.service.ts`). Casi nada de eso se ha probado en un
   Windows real (docs/GUIA_DESPLIEGUE_AGENTE.md).

## Factores de decisión

- Despliegue lean: lo que se pueda configurar, desde una pantalla del producto (como la TSA, ADR-0017).
- Proporcionalidad: el riesgo del transporte de entrada es basura en una bandeja, no una firma fraudulenta.
- Menos piezas que operar en el hospital: sin CA propia, sin renovaciones de certificados de PC, sin claves de
  publicación de actualizaciones.
- IT ya despliega software por GPO o Intune.

## Opciones consideradas

### Opción A: mantener lo construido (certificado por departamento, agente con mTLS y autoactualización)
- A favor: ya está escrito; revocación por PC; trazabilidad criptográfica del PC de origen.
- En contra: no corresponde al modelo (un certificado por hospital); muchas piezas sin probar y con coste de operación.

### Opción B: certificado único en el panel de SuperAdmin y agente con la clave del departamento
- A favor: un solo lugar para el certificado; el agente queda como un cliente HTTPS sencillo; se retira código.
- En contra: revocar un PC exige rotar la clave del departamento; el PC de origen sale de `originPc` (lo declara el
  agente), no de un certificado.

## Decisión

**Opción B**, aceptada por obonetm el 2026-11-30.

### 1. Un único certificado de sello del hospital, gestionado desde SuperAdmin

- SuperAdmin sube el `.p12`/`.pfx` en la pantalla **«Certificado de sello»**. Nada se guarda hasta que el motor lo
  valida (`/api/pdf/validate-cert`), igual que antes.
- Se guarda en `InstallationSetting` (clave `seal_certificate`, solo `app_superadmin` por RLS, ADR-0011): el `.p12` y
  su contraseña **cifrados** con `encryptString` (AES-GCM, `CRYPTO_SECRET`), cada uno con su contexto, y la ficha
  pública (sujeto, emisor, caducidad). No se escribe en disco, como el `.p12` de cliente de la TSA (ADR-0017).
- El backend lo adjunta en cada sellado. Si no hay certificado en la pantalla, el motor usa el suyo
  (`ENGINE_CERT_FILE`, o `ENGINE_DEV_CERT` en desarrollo), como hasta ahora.
- La subida por departamento se retira (`POST /api/certificate`). IT sigue viendo, en solo lectura, el estado y la
  caducidad del certificado del hospital (`GET /api/certificate`). El aviso de caducidad del cron revisa ese único
  certificado.
- La subida queda en la auditoría global con `CERTIFICATE_UPLOADED` (evento existente; no cambia el contrato).
- **Modifica el punto 2 del ADR-0003:** la contraseña del certificado ya no va como Docker secret, sino cifrada en la
  base de datos con `CRYPTO_SECRET` (que sí es un Docker secret). `ENGINE_CERT_PASSWORD` sigue siendo un secret para
  quien use el certificado del motor.
- No hay instalaciones en producción: no se migra nada. Los certificados por departamento y los agentes registrados
  solo existían en entornos de desarrollo.

### 2. Agente Windows simplificado

- El agente se autentica con **la clave del agente del departamento** (`X-Tenant-Id` + `X-Local-Agent-Token`), que IT
  genera y rota en el panel y que el servidor guarda con hash. Sobre HTTPS, con la CA del hospital si hace falta
  (`AGENT_CA_FILE`).
- Se retiran: la CA de agentes (Docker secrets `agent_ca_key`/`agent_ca_cert`), el registro con código, los
  certificados de cliente, mTLS en nginx, la clave con DPAPI, la lista y revocación de agentes en el panel, la alerta
  de 24 h sin conectar, `AGENT_KEY_LEGACY_UNTIL`, el manifiesto de actualización y el actualizador. Las tablas `Agent`
  y `AgentEnrollmentCode` se eliminan (migración `0009`, con su `down.sql`).
- **Sin actualización automática:** IT despliega cada versión nueva del MSI por GPO o Intune.
- **El MSI se mantiene** (servicio de Windows con WinSW e impresora bioPDF, ADR-0015), con las propiedades
  `SERVER_URL`, `TENANT_ID` y `AGENT_KEY` (oculta) en lugar de `ENROLLMENT_CODE`. `install.bat` sigue disponible.
  La firma Authenticode del MSI se mantiene opcional: solo si el hospital la exige (AppLocker/WDAC).
- Los eventos `AGENT_ENROLLMENT_CODE_CREATED`, `AGENT_ENROLLED` y `AGENT_REVOKED` **se conservan en el catálogo** de
  `docs/contracts/audit-event.schema.json` para que los registros antiguos sigan siendo válidos, pero ya no se emiten.
  Las rutas `/api/v1/agents/*` desaparecen del contrato de la API.

## Consecuencias

- Se retira código y configuración sin probar en Windows: menos superficie y menos tareas pendientes.
- Riesgo residual aceptado: quien obtenga la clave del agente de un departamento puede dejar PDF en sus bandejas. Se
  mitiga con HTTPS, la rotación de la clave desde el panel, el límite de peticiones y la auditoría
  (`DOCUMENT_RECEIVED` con el `originPc`). Revocar un PC concreto exige rotar la clave del departamento y
  reconfigurar sus PC.
- La clave del agente queda en `.env` junto al ejecutable, con ACL restringida por el instalador.
- Si un hospital exigiera identidad criptográfica por equipo, habría que reabrir la decisión con un ADR nuevo.
- Encaja con el ADR-0018 (el SuperAdmin es el IT del hospital): el certificado ya lo gestiona el SuperAdmin. Cuando se
  implemente el ADR-0018, la vista de solo lectura de IT y la clave del agente pasan al panel del SuperAdmin.

## Referencias

- ADR-0003, ADR-0005, ADR-0011, ADR-0013, ADR-0014, ADR-0015, ADR-0017, ADR-0018
- `backend/src/services/seal-certificate.service.ts`, `backend/src/controllers/seal-certificate.controller.ts`
- `windows-agent/agent.js`, `windows-agent/installer/`
- `backend/prisma/migrations/0009_remove_agent_certificates/`
