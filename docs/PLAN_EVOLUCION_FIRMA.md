# Plan de evolución — lo mejor de SignuDoc y DELTA Signature en Clinical Print Sign

Fecha: 2026-11-26 · Complementa [PLAN_DE_TRABAJO.md](PLAN_DE_TRABAJO.md) (seguridad y puesta en producción), que sigue siendo prioritario: nada de este plan debe empezar antes de cerrar la **Fase 0** de aquel (probar lo hecho en Docker y en tablet real).

Mismas convenciones: **S** = media ronda · **M** = una ronda · **L** = dos o tres rondas. **Yo** = en el repositorio · **Tú** = tu infraestructura, compras, decisiones o pruebas en dispositivo real. Definición de hecho igual que en el plan de trabajo (cambio + tests de regresión + prueba real cuando aplique + documentación).

---

## 1. Principio rector: independencia del hardware

> **Requisito obligatorio:** el sistema funciona completo con tablets genéricas (iPad, Android, Windows) sin comprar ningún dispositivo dedicado. Los dispositivos específicos de biometría (pads USB, tablets con lápiz EMR) son un **complemento opcional** que eleva el nivel de evidencia, nunca un requisito.

Consecuencias de diseño:
- Una **capa de captura** con un contrato único: la plantilla, la firma, el sellado y la auditoría no saben qué dispositivo capturó el trazo.
- Cada captura declara **qué dispositivo la hizo y con qué calidad** (nivel de evidencia). La plantilla decide el nivel mínimo aceptable.
- Los conectores de fabricante (Wacom, signotec, Topaz…) son **módulos opcionales**: si no se instalan, no hay dependencia, licencia ni código de terceros en el despliegue.

---

## 2. Qué incorporamos de cada solución (y qué no)

| Origen | Se incorpora | Fase | Se descarta, y por qué |
|---|---|---|---|
| **SignuDoc** | Varios firmantes por documento con orden y roles en la plantilla | B | Alojamiento en Vercel/Neon/Resend: choca con el requisito on-premise |
| | Campos ricos (iniciales, fecha automática, nombre, número, desplegable, radio) obligatorios u opcionales por firmante | B | Firma solo por enlace de email como modo principal: aquí la firma es presencial; el enlace remoto queda como opción condicionada (F5) |
| | Rechazo con motivo (→ **denegación del consentimiento**) | B | Certificado autofirmado por defecto: ya rechazamos sellar sin certificado real y se mantiene |
| | Hoja de evidencias anexada al PDF y página de verificación | A | Envío masivo por CSV: poco útil en clínica (se puede añadir vía API) |
| | API REST v1 con OpenAPI, claves de API, webhooks firmados, firma embebida en otras webs | D | Interfaz solo en inglés |
| | PAdES B-LTA y firma avanzada/cualificada mediante proveedor CSC API v2 | E | |
| | SSO OpenID Connect, 2FA (TOTP), copias automáticas con restauración, envío de logs a SIEM, herramienta de derechos RGPD | E, F | |
| | Modo «Part 11» (significado de la firma, re-autenticación) para ensayos clínicos | F (opcional) | |
| **DELTA Signature** | Captura biométrica de calidad forense con pads dedicados (presión EMR, nº de serie, cifrado en el dispositivo) | C | Hardware propietario obligatorio y formatos cerrados |
| | Mostrar el documento en la pantalla del pad y obligar a recorrerlo antes de firmar | B, C | |
| | «Anywhere»: firmar en un móvil o tablet cualquiera (aquí: **móvil del paciente por QR**) | C | |
| | Integración con el HIS como producto (SDK, conectores) y modo «llaves en mano» | D | |
| | Perfiles de firma para automatizar flujos (ya existen como plantillas + reglas; se amplían) | B | |

---

## 3. Diagnóstico del estado actual (encontrado al revisar el código)

Antes de añadir funciones hay que corregir puntos que afectan al valor probatorio de lo que ya existe:

| # | Hallazgo | Dónde | Impacto | Se resuelve en |
|---|---|---|---|---|
| D1 | El vector biométrico **no está vinculado al documento**: el sobre cifrado no contiene el hash del PDF, el campo ni un nonce del servidor. Un vector válido podría trasplantarse a otro documento | [crypto.ts](../frontend-tablet/src/lib/crypto.ts), [biometric-key.service.ts](../backend/src/services/biometric-key.service.ts) | Alto: la firma avanzada (eIDAS art. 26.d) exige vinculación con los datos firmados | A2 |
| D2 | Captura pobre: sin `getCoalescedEvents()` (se pierden muestras intermedias), sin `pointerType` (no se distingue dedo de lápiz), tiempo relativo (`performance.now()`) sin época, coordenadas en píxeles CSS sin tamaño físico | [useBiometricCanvas.ts](../frontend-tablet/src/features/signatures/hooks/useBiometricCanvas.ts) | Medio: un perito calígrafo tiene menos datos y sin contexto del dispositivo | A1 |
| D3 | La clave privada biométrica se genera y vive en el mismo servidor: quien administra el servidor puede descifrar la biometría | [biometric-key.service.ts](../backend/src/services/biometric-key.service.ts) | Alto (RGPD art. 9 y peso probatorio): la práctica del sector es la custodia por un tercero (notario o custodio) | A5 |
| D4 | Un solo firmante por documento (quien lo reclama); el paciente no queda identificado como firmante | [signature.service.ts](../backend/src/services/signature.service.ts), [schema.prisma](../backend/prisma/schema.prisma) | Alto en clínica: consentimiento = paciente (o representante) + profesional | B1–B3 |
| D5 | Sin hoja de evidencias ni forma de verificar un PDF fuera del sistema | — | Medio | A4, A6 |
| D6 | Sin API ni webhooks; el agente vigila una carpeta y no instala una impresora virtual real | [agent.js](../windows-agent/agent.js) | Alto para hospitales grandes | D1–D6 |
| D7 | **Conservación de 4 años**: la Ley 41/2002 (art. 17.1) fija un mínimo de **5 años desde el alta** para la documentación clínica, y el consentimiento forma parte de la historia clínica | `RETENTION_YEARS` en [cron.service.ts](../backend/src/services/cron.service.ts) | Alto (legal) | Decisión 1 (DPO) |
| D8 | Si la clave biométrica cambia, las firmas offline cifradas con la anterior quedan rechazadas (422) | `validateEnvelope` | Medio: aparece en cuanto haya rotación (A5) | A5 |

---

## 4. Arquitectura objetivo de la captura

```
                   ┌─────────────────────────────────────────────────────────┐
                   │             Contrato único: CaptureProvider             │
                   │ capabilities() → perfil del dispositivo                  │
                   │ capture({documentHash, fieldId, signerRole, nonce})      │
                   │   → { imagen PNG, registro ISO/IEC 19794-7,             │
                   │       blob del fabricante (opcional), deviceInfo,       │
                   │       nivel de evidencia, vinculación }                 │
                   └────────────┬───────────┬───────────┬───────────┬────────┘
                                │           │           │           │
     Sin hardware dedicado ─────┤           │           │           │
   ┌────────────────────────────▼──┐  ┌─────▼────────┐ ┌▼──────────┐ ┌▼─────────────────┐
   │ P1 · Web Pointer (PWA)        │  │ P2 · WebHID  │ │ P3 · Puente│ │ P4 · Móvil por QR │
   │ iPad + Pencil, Android + S Pen│  │ pad USB en   │ │ local en el│ │ móvil del paciente│
   │ Surface + lápiz, o el dedo    │  │ PC con Chrome│ │ PC (agente)│ │ (sin instalar)    │
   │ POR DEFECTO                   │  │ /Edge        │ │ + SDK del  │ │                   │
   └───────────────────────────────┘  └──────────────┘ │ fabricante │ └───────────────────┘
                                                       └────────────┘
                                 Dispositivos dedicados (opcionales)
```

### 4.1 Niveles de evidencia

| Nivel | Captura | Datos | Uso típico (lo decide la plantilla) |
|---|---|---|---|
| **N1** | Dedo en tablet genérica o móvil | Trazo x/y/t; presión no fiable | Recepción de documentación, entregas, avisos |
| **N2** | Lápiz activo con presión en tablet genérica (Apple Pencil, S Pen, lápiz Wacom/AES de Windows) | x/y/t + presión + inclinación/acimut + frecuencia real de muestreo | Consentimientos informados habituales |
| **N3** | Dispositivo de biometría dedicado (pad USB o tablet EMR con SDK de fabricante) | Lo anterior + nº de serie + resolución/frecuencia certificadas + cifrado en el propio dispositivo | Consentimientos de alto riesgo (quirúrgico, anestesia, ensayos clínicos) |

- La plantilla define el **nivel mínimo por firmante** (p. ej. paciente ≥ N2, profesional ≥ N1 si además firma con certificado).
- Si el dispositivo no llega al mínimo: se bloquea o, si la plantilla lo permite, se firma con **justificación obligatoria** que queda en la auditoría y en la hoja de evidencias.
- El nivel se **mide, no se declara**: N2 exige que lleguen eventos `pointerType: "pen"` con presión variable; si el lápiz devuelve presión constante, la captura baja a N1.

### 4.2 Sobre biométrico v2 (vinculado al documento)

```
claim  → el servidor genera nonce (un solo uso, caduca con el bloqueo)
capture→ registro = { formato: "ISO19794-7:2021", muestras[], dispositivo{},
                      documentHash (SHA-256 del PDF original), fieldId, signerRole,
                      nonce, capturedAt (época UTC), nivel }
cifra  → AES-256-GCM con AAD = documentId | documentHash | fieldId | nonce
         clave AES envuelta con RSA-OAEP con la clave pública de CUSTODIA (A5)
firma  → el servidor comprueba nonce y AAD sin descifrar; el motor incrusta el sobre
         y su hash en el PDF ANTES del sello PAdES (el sello lo cubre)
```

### 4.3 Matriz de dispositivos (a validar en laboratorio, tarea C6)

| Tipo | Ejemplos | Conexión | Nivel esperado | Coste para el hospital |
|---|---|---|---|---|
| Tablet genérica, dedo | Cualquier iPad/Android/Windows | PWA | N1 | Ninguno |
| Tablet genérica con lápiz activo | iPad + Apple Pencil (Safari), Galaxy Tab S + S Pen (Chrome), Surface + lápiz | PWA | N2 | Ninguno si ya existen |
| Tablet con lápiz EMR dedicada a firma | Tablets Android con lápiz EMR (gama Samsung S Pen, gama Wacom Android) | PWA o envoltorio nativo opcional (C5) | N2 → N3 con SDK | Medio |
| Pad de firma USB | Wacom STU, signotec Sigma/Omega/Delta, Topaz (base de los pads DELTA), Evolis/Euronovate | WebHID (C2) o puente local (C3) en el PC de mostrador | N3 | Medio, opcional |
| Móvil del paciente | Su propio smartphone | QR → PWA en la red del hospital | N1 (N2 si tiene lápiz) | Ninguno |

---

## 5. Fases

### Fase A — Fundamentos de evidencia (prerrequisito de todo lo demás)

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| A1 | **Captura enriquecida en la PWA** (proveedor P1) | **Hecho en código** (2026-11-26, sin ejecutar: esta máquina no tiene Node): módulo puro [`biometrics/capture.ts`](../frontend-tablet/src/features/signatures/biometrics/capture.ts) con `getCoalescedEvents()`, `pointerType` por trazo, presión, `tiltX/Y`, `altitudeAngle/azimuthAngle`, `twist`; tiempo de cada muestra desde su propio `event.timeStamp` + época UTC del inicio; perfil del dispositivo (`devicePixelRatio`, pantalla, px/mm nominales); estadísticas medidas (frecuencia real por mediana, presión que varía de verdad, inclinación disponible); muestras como tuplas compactas (~50 B) con tope de 6000 por campo (`truncated`); rechazo de palma (`penOnly`, y tras ver un lápiz se ignoran los toques). El registro `cps-biometric-capture` v1 sustituye al array de puntos y se cifra igual (el servidor no cambia). Tests `biometric-capture.test.ts` (13). **Pendiente (Tú):** `npm test`, `tsc` y lint en `frontend-tablet/`, y firmar con lápiz y con dedo en una tablet real (Fase 0.4) | — | Yo | M |
| A2 | **Sobre biométrico v2** (corrige D1) | **Hecho en código** (2026-11-26, sin ejecutar: esta máquina no tiene Node). El reclamo genera un nonce de 32 bytes que solo recibe la tablet (`signNonce` en la respuesta); en la BD queda su hash (`Document.signNonceHash`, migración `20261126090000_document_sign_nonce`), que se borra al firmar, liberar, cancelar o liberar por cron. La tablet calcula el SHA-256 del PDF que muestra y de cada imagen de firma y cifra el registro con un `binding` {documento, hash del PDF, nonce, hashes de las firmas} **en claro y como AAD de AES-GCM** ([binding.ts](../frontend-tablet/src/features/signatures/biometrics/binding.ts) ↔ [biometric-binding.ts](../backend/src/services/biometric-binding.ts)). El servidor lo comprueba sin descifrar: 409 `SIGN_SESSION_MISMATCH` (nonce ajeno o reclamo renovado), 422 `DOCUMENT_HASH_MISMATCH`, 422 `BIOMETRIC_BINDING_MISMATCH` (otro documento u otras firmas), 422 `BIOMETRIC_BINDING_REQUIRED` (sobre v1 en un reclamo con nonce), 400 si el binding está mal formado; el OCC final exige el mismo hash de nonce (un solo uso). Documentos reclamados antes de A2 admiten v1. `DOCUMENT_SIGNED` indica «vinculado (v2)», «SIN vinculación (v1)» o «Sin vector», con el SHA-256 del sobre. `decrypt` usa la AAD: un binding alterado no descifra. La forma ISO/IEC 19794-7 binaria se deja para la herramienta del custodio (A5): el registro de A1 ya lleva los mismos canales. Tests: `a2-biometric-binding.test.ts` (13, jest) y `biometric-binding.test.ts` (5, Vitest). **Pendiente (Tú):** `npx prisma migrate deploy`, `npx jest` y `npm test`; firma real online y offline | A1 | Yo | M |
| A3 | **Niveles de evidencia y política por plantilla** | **Hecho en código** (2026-11-26, sin ejecutar). El servidor ya no puede leer el registro (va cifrado y, tras A5, ni siquiera tendrá la clave), así que la tablet envía un **resumen de cada captura** (fuente, tipos de puntero, nº de muestras, frecuencia medida, presión variable, inclinación) dentro del binding de A2, que es AAD: el servidor calcula el nivel con [`evidence-level.ts`](../backend/src/services/evidence-level.ts) (N2 = solo lápiz + presión variable + ≥ 20 muestras + ≥ 50 Hz; si no, N1; N3 reservado a la fase C) y el custodio puede comprobar al descifrar que el resumen corresponde a las muestras (verificación en A5). Plantilla: `minEvidenceLevel` y `allowEvidenceOverride` por campo de firma ([`evidence-policy.ts`](../backend/src/services/evidence-policy.ts)), validados al guardar (400). Firma: 422 `EVIDENCE_LEVEL_INSUFFICIENT` (no llega y no se puede justificar, o sin vector), 422 `EVIDENCE_JUSTIFICATION_REQUIRED` (se puede justificar: 10–500 caracteres, saneada); con justificación, evento `EVIDENCE_LEVEL_OVERRIDE` en la misma transacción. El nivel de cada firma queda en `Document.evidenceJson` (migración `20261126100000_document_evidence`, base de A4; la purga RGPD lo anonimiza) y en `DOCUMENT_SIGNED`. Tablet: el lienzo solo acepta lápiz si la firma exige N2+ sin justificación, etiqueta «Firmar con lápiz», aviso previo y diálogo de justificación; editor de plantillas con nivel mínimo por firma. Tests: `a3-evidence-level.test.ts` (20, jest) y `evidence-level.test.ts` (5, Vitest); A2 actualizado (el binding lleva `evidence`). **Pendiente (Tú):** ejecutar; decidir con la dirección médica el nivel de cada plantilla (decisión 8) | A1, A2 | Yo | M |
| A4 | **Hoja de evidencias** | **Hecho en código** (2026-11-26, sin ejecutar). El backend construye un registro `cps-evidence` ([evidence-sheet.ts](../backend/src/services/evidence-sheet.ts)): documento (id, SHA-256 del original, departamento, plantilla, PC de origen), hora del servidor, política de TSA, profesional responsable (nombre, código, rol), tablet, cada firma (página, nivel, mínimo, tipo de puntero, muestras, frecuencia, presión, SHA-256 de la imagen), justificación si la hubo, estado del vector biométrico (vinculado/v1/sin vector, SHA-256 del sobre, clave) y el **último eslabón de la cadena de auditoría** antes de firmar. **Sin datos del paciente.** El motor ([main.py](../python-pdf-engine/main.py), `append_evidence_pages`) lo muestra como «Hoja de evidencias de firma» al final (con el tamaño de la última página, varias páginas si no cabe, con el pie de auditoría) y lo incrusta tal cual como adjunto `evidence.json`, todo **antes** del sellado PAdES (el `/ByteRange` cubre el archivo entero). La hora de la TSA no puede ir en la hoja (se obtiene al sellar): va en la firma PAdES y su estado en la auditoría. `DOCUMENT_SIGNED` guarda ahora el **SHA-256 del PDF firmado** (ancla en los dos sentidos: el PDF cita la cadena y la cadena cita el PDF) y `Document.evidenceJson` el registro + huella + estado del sello. Los firmantes con rol (paciente, testigo…) llegan con B1. La serialización binaria ISO/IEC 19794-7 pasa a la herramienta del custodio (A5). Tests: `a4-evidence-sheet.test.ts` (4, jest) y `test_evidence.py` (11, pytest). **Pendiente (Tú):** ejecutar y revisar visualmente la hoja en un PDF real (acentos, cortes de línea) | A2 | Yo | M |
| A5 | **Custodia de la clave biométrica** (corrige D3 y D8) — **Hecho en código** (2026-11-26, sin ejecutar). Servidor: tabla `BiometricKey` (migración `20261126110000_biometric_escrow_keys`) con claves **públicas** por departamento; IT importa la suya en Integraciones → *Custodia de la clave biométrica* (`POST /api/settings/biometric-key`: rechaza privadas, no RSA y < 3072 bits; 409 si ya es la vigente; evento `BIOMETRIC_KEY_ROTATED`); `GET /api/crypto/public-key` entrega la de custodia o, si aún no hay, la del servidor (`custody: escrow/server`, 503 `BIOMETRIC_KEY_MISSING` si ninguna); la firma exige la clave vigente o una sustituida hace menos de `BIOMETRIC_KEY_GRACE_HOURS` (72 h) — 422 `BIOMETRIC_KEY_OBSOLETE`; el servidor solo descifra vectores de su propia clave antigua (409 `ESCROW_ONLY` para los de custodia); `BIOMETRIC_SERVER_KEY=false` impide generar la del servidor y `biometric_legacy_public.pem` conserva su pública tras pasarla a custodia. Herramienta [`tools/biometric-escrow`](../tools/biometric-escrow/README.md) (Python, offline): `generate`/`split-existing` (Shamir GF(256), 2 de 3, partes con comprobación; la privada nunca se escribe), `inspect` y `decrypt` (firma PAdES, sobre = el de la hoja, binding = hoja, descifrado con AAD, estadísticas recalculadas = resumen declarado; exporta JSON/CSV y `acta-custodia.txt/.json`; sale con 2 si hay incidencias). Exportación binaria ISO/IEC 19794-7 pendiente de validar contra la norma. Guía de IT con el procedimiento (instalación nueva, migración de la clave del servidor, rotación, descifrado, copias). Tests: `a5-biometric-custody.test.ts` (8, jest), `biometric-key.service.test.ts` reescrito (7), `test_escrow.py` (20, pytest); job de CI nuevo. **Pendiente (Tú):** ejecutar; elegir custodios (decisión 5); hacer la migración en el servidor real. Plan original: | Clave pública de custodia por departamento importable por IT; la privada se genera **fuera** del servidor (herramienta offline `biometric-escrow` con reparto Shamir 2 de 3: DPO, IT, notario/custodio) y el servidor solo guarda públicas. Varias claves activas a la vez (rotación sin romper la cola offline). Descifrado solo con la herramienta forense offline, con acta de cadena de custodia; la herramienta recalcula las estadísticas a partir de las muestras y comprueba que coinciden con el resumen de evidencia del binding (A3), y exporta las muestras en ISO/IEC 19794-7 para el perito. Migración: la clave actual se exporta a custodia y se borra del servidor | A2 | Yo (herramienta) / Tú (custodio, procedimiento) | L |
| A6 | **Verificación y CSV** — **Hecho en código** (2026-11-27). Cada firma genera un **CSV** aleatorio de 80 bits (`XXXX-XXXX-XXXX-XXXX`, base32 de Crockford; [verification.service.ts](../backend/src/services/verification.service.ts)) que el motor imprime en el pie de **todas** las páginas (también las de evidencias), con un **QR vectorial** de `VERIFY_BASE_URL` o `PUBLIC_BASE_URL` + `/verificar?csv=…` en la esquina inferior derecha (librería `segno`, sin dependencias), **antes** del sello PAdES; sin URL válida va solo el CSV. La hoja de evidencias recoge el CSV y la URL; `DOCUMENT_SIGNED` el CSV. Migración `20261127090000_document_verification`: `verificationCode` (único), `signedPdfSha256` y `sealJson` (titular, emisor, vigencia del certificado de sellado — cabecera `X-Seal-Info` del motor — y estado del sello de tiempo); **sobreviven a la purga RGPD** (no son datos personales). `GET /api/verify/:csv` **público** (sin sesión ni departamento; límite `VERIFY_RATE_LIMIT_MAX`/min por IP; normaliza minúsculas, espacios y O/0 I/L/1; 400 formato, 404 genérico también para documentos no firmados): estado (`VALID`/`PURGED`), departamento, plantilla, fecha, roles de los firmantes con su nivel, huella y sello; **sin nombres, documentos ni identificadores internos**. Página `/verificar` de la PWA (sin sesión, sin modo quiosco, sin Service Worker): consulta por CSV o desde el QR y compara el SHA-256 del PDF calculado **en el navegador** (Web Crypto; el archivo no se envía). Por defecto solo en la red interna; [`nginx-verify-public.conf.example`](../nginx-verify-public.conf.example) la publica con otro nombre exponiendo **solo** la página, sus estáticos y `GET /api/verify/`. Tests: `a6-verification.test.ts` (11, jest), `test_verification.py` (18, pytest), `verification.test.ts` (11, Vitest); probado de punta a punta en el navegador (firma → CSV y QR en todas las páginas → `/verificar` con el PDF original «Coincide» y uno alterado «No coincide»). **Pendiente (Tú):** decidir si se publica fuera (antes de firmar en producción: el QR queda en cada PDF) y probar la lectura del QR impreso. Plan original: Código Seguro de Verificación y QR en el pie de cada página; página `/verificar` (red interna) que calcula el hash **en el navegador** (el PDF no se sube) y muestra estado, firmantes y validez del sello; opción de publicarla solo por el proxy | A4 | Yo | M |

### Fase B — Varios firmantes y plantillas clínicas

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| B1 | **Modelo de firmantes** — **Hecho en código, acotado a una sesión de firma** (2026-11-26, sin ejecutar). Cada firma de la plantilla tiene `signerRole` (Paciente, Representante legal, Testigo, Intérprete, Profesional responsable; sin rol = paciente) y `signerOptional`; las firmas del mismo rol son un firmante ([signer-slots.ts](../backend/src/services/signer-slots.ts) ↔ [signers.ts](../frontend-tablet/src/features/signatures/signers.ts)). Las firmas viajan con `campoId`; el servidor exige cada firmante obligatorio completo (422 `SIGNATURE_MISSING`), rechaza campos desconocidos y exige la **identificación** de cada firmante distinto del profesional (nombre, DNI/NIE con letra de control, pasaporte u otro, cómo se comprobó, relación si es representante; 422 `SIGNER_IDENTITY_REQUIRED/INVALID`). El profesional es el de la sesión. Tabla `SignatureSlot` (migración `20261126120000_signature_slots`) con un registro por firmante; la hoja de evidencias lista los firmantes con el documento **enmascarado** (4 últimos); `DOCUMENT_SIGNED` lleva roles y método, sin nombres; la purga anonimiza. A3 alinea ahora la política por campo (firmantes opcionales sin firmar). Tablet: etiqueta de quién firma cada campo, firmantes opcionales, diálogo de identificación al confirmar (propone los datos del paciente extraídos del PDF). Editor de plantillas: rol y opcional por firma. Compatibilidad: plantillas sin roles y tablets antiguas firman sin identidad registrada (la hoja lo dice). Tests: `b1-signers.test.ts` (12, jest), `signers.test.ts` (5, Vitest), 1 en `test_evidence.py`; E2E de firma actualizado. **Fuera de B1 (pasan a B3/B4/B7):** estados `PARTIALLY_SIGNED` y `REJECTED`, firma en varias sesiones y OCC por firmante; dos firmantes del mismo rol (p. ej. dos testigos). Plan original: Tabla `SignatureSlot` (documento, rol, orden, obligatorio, estado, operador o identificación del paciente, dispositivo, nivel, hash del sobre, motivo de rechazo). Estados nuevos `PARTIALLY_SIGNED` y `REJECTED`; máquina de estados ampliada en [constants.ts](../backend/src/constants.ts) y su espejo del frontend; migración que convierte el firmante único actual en un slot. OCC por slot | A2 | Yo | L |
| B2 | **Plantillas con roles y campos ricos** — **Hecho en código** (2026-11-26, sin ejecutar). Tipos: firma, **iniciales** (trazo del firmante de su rol, cuentan como firma en B1/A3), texto, **número** (mín./máx.), **desplegable** (opciones), **fecha** (la pone el servidor, zona `DISPLAY_TIMEZONE`, por defecto Europe/Madrid), **nombre** (el servidor escribe el nombre del firmante de su rol según la identificación de B1, o el del profesional), casilla y **opción de grupo** (radio: una como mucho, obligatoria por grupo). Etiqueta y obligatorio por campo. **Seguridad nueva:** con plantilla, la posición y la página de cada valor salen de la plantilla, no de la tablet; el servidor valida cada valor por tipo (422 `FIELD_REQUIRED`/`FIELD_INVALID`/`SIGNATURE_FIELD_UNKNOWN`) antes de llamar al motor ([template-fields.ts](../backend/src/services/template-fields.ts) ↔ [fields.ts](../frontend-tablet/src/features/signatures/fields.ts)); la plantilla se valida al guardar (ids únicos, tipos, posición, página, opciones, grupos, límites). Tablet: render de cada tipo con validación previa. Editor: botones para los 9 tipos y panel de propiedades por campo. El motor no cambia (recibe firma/texto/casilla). Tests `b2-template-fields.test.ts` (16, jest) y `fields.test.ts` (5, Vitest); E2E de plantillas adaptado al formato real. **Fuera:** orden secuencial/paralelo de firmantes (tiene sentido con varias sesiones: B3/B7). Plan original: | Roles: Paciente, Representante legal, Testigo, Intérprete, Profesional responsable. Campos: firma, iniciales, fecha automática, nombre, texto, número, casilla, radio, desplegable; obligatorio/opcional y rol por campo; orden secuencial, paralelo o mixto. Editor visual ampliado ([TemplateEditor.tsx](../frontend-tablet/src/components/admin/TemplateEditor.tsx)); validación en el motor de que cada campo cae en su página | B1 | Yo | L |
| B3 | **Flujo de traspaso en la tablet** — **Hecho en código** (2026-11-27). Cada firmante distinto del profesional recibe la tablet: el profesional pulsa «Entregar la tablet», lo identifica (diálogo de B1, ahora al entregar) y ve **«Entregue la tablet a: <nombre>»** con el nombre del documento para comprobar persona y documento (R11). **Modo firmante bloqueado** a pantalla completa: sin cabecera, bandeja, cierre ni cierre de sesión; solo sus campos ([handoff.ts](../frontend-tablet/src/features/signatures/handoff.ts): firmas por `signerRole`, campos de valor por el nuevo `filledBy`, por defecto el profesional); los del resto se ven atenuados y bloqueados. «He terminado» exige sus firmas y sus valores obligatorios → «Devuelva la tablet» → **PIN del profesional** (el de su sesión; con PIN erróneo sigue bloqueada). La inactividad con la tablet en manos del firmante no libera el documento: pasa a «Devuelva la tablet». El profesional puede «Repetir» un turno (borra esas firmas). **Lectura obligatoria** por plantilla (`Template.requireFullRead`, migración `20261127100000_template_require_full_read`, casilla en el editor): las firmas del firmante se activan cuando ha tenido en pantalla todas las páginas. **Ampliar** (vista de lectura al 150/200/300 %) y **leer en voz alta** (Web Speech del dispositivo, por fragmentos; aviso si la página es una imagen escaneada). La tablet envía `handoff` (páginas vistas/totales, voz alta, ampliación, inicio y fin de cada turno); el servidor lo valida ([handoff.ts](../backend/src/services/handoff.ts): 422 `HANDOFF_INVALID`, y `FULL_READ_REQUIRED` sin consumir sellado si la plantilla exige lectura y no consta), lo pone en la hoja de evidencias por firmante y en `DOCUMENT_SIGNED`; tablets anteriores siguen firmando («sin traspaso registrado»). **Corregido de paso:** al cambiar de página se desmontaban los lienzos de las otras páginas y su firma se perdía; ahora todos quedan montados. Tests: `b3-handoff.test.ts` (20, jest), `handoff.test.ts` (10, Vitest), 1 en `test_evidence.py`; E2E de firma adaptado al traspaso; probado en el navegador (identificación → entrega → lectura de 2 páginas → firma y casilla → devolución → PIN erróneo y correcto → firma del profesional → hoja de evidencias). **Fuera de B3:** firma en varias sesiones/tablets (B7) y que el firmante pueda rechazar (B4). Plan original: Pantalla «Entregue la tablet a: Paciente», modo paciente bloqueado (sin navegación, sin bandeja), vuelta al profesional con PIN; campos de firmantes anteriores visibles y bloqueados; lectura obligatoria hasta el final si la plantilla lo pide; ampliación de texto y lectura en voz alta (Web Speech) para pacientes con baja visión | B1, B2 | Yo | L |
| B4 | **Denegación del consentimiento** — **Hecho en código** (2026-11-27), salvo el webhook (llegará con D2). Durante su turno (B3), el **paciente o su representante** pulsa «No doy mi consentimiento», puede escribir el motivo y elige **firmar su negativa** o **no firmar** (termina el turno). Si no quiere ni coger la tablet, el profesional usa **«Negativa verbal»** y, al enviar, debe escribir el motivo (≥ 10 caracteres) e identificarle. Con la negativa, la casilla «Acepto» y los demás campos de valor de esa persona se vacían y bloquean, el resto de firmantes (testigo, intérprete) deja de ser obligatorio y solo se exige la firma del profesional si la plantilla la tiene; el botón pasa a «Registrar la negativa». Servidor ([consent-decision.ts](../backend/src/services/consent-decision.ts)): `consentDecision` validado (422 `CONSENT_DECISION_INVALID`; `REJECTION_REASON_REQUIRED` sin firma ni motivo, sin consumir sellado), `resolveSigners`/`composeEngineElements` relajados solo en ese caso, `Document.consentDecision = 'REJECTED'` (migración `20261127110000_document_consent_decision`), evento **`CONSENT_REJECTED`** y mención en `DOCUMENT_SIGNED`, **sin el motivo** (puede contener datos de salud o creencias: va solo a la hoja de evidencias). Motor: franja roja superior y marca de agua diagonal «CONSENTIMIENTO DENEGADO» en cada página del documento (antes del sello) y apartado propio en la hoja de evidencias. `/verificar` muestra «Consentimiento denegado»; el listado de firmados, la etiqueta «Denegado». Tests: `b4-consent-rejected.test.ts` (13, jest), 3 en `test_evidence.py`, `consent.test.ts` (3) y `signature-sync.test.ts` (1, Vitest; cubre un fallo encontrado al probar: la tablet no reenviaba los campos nuevos). Probado en el navegador: negativa firmada y negativa verbal. Plan original: El paciente puede rechazar con motivo; el PDF se sella igualmente con la marca «DENEGADO» y la hoja de evidencias (la negativa también se documenta); evento `CONSENT_REJECTED` y webhook | B1, A4 | Yo | M |
| B5 | **Revocación posterior** (Ley 41/2002 art. 8.5) — **Hecho en código** (2026-11-27). La revocación es **un documento que el paciente firma**. Se inicia desde la tablet (botón **«Revocación»** del modo quiosco: se escribe el **CSV** de la copia del paciente) o desde el listado de firmados (**«Revocar»**). `POST /api/documents/revocations` (médico, enfermería, IT; [revocation.service.ts](../backend/src/services/revocation.service.ts)) comprueba que el original esté firmado, sea del departamento, no esté purgado, denegado (B4), ya revocado (409 `ALREADY_REVOKED`) ni tenga otra revocación pendiente (409 `REVOCATION_PENDING`). El motor genera un PDF de una página (`POST /api/pdf/revocation-form`) que identifica lo revocado (tipo, fecha, CSV y huella) con el texto del art. 8.5. Se le asigna la plantilla del sistema «Revocación del consentimiento (sistema)»: firma de quien revoca, motivo opcional que rellena el paciente, nombre, fecha y firma del profesional, en la misma disposición que dibuja el motor. Entra en la bandeja (`revokesDocumentId`) y se firma con el flujo normal: traspaso B3, sin la opción de denegar (422). Al firmarse, en la misma transacción, el original pasa a `revokedAt`/`revokedByDocumentId` (migración `20261127120000_document_revocation`); **su PDF sellado no cambia**. Auditoría en el original: `CONSENT_REVOCATION_REQUESTED` y `CONSENT_REVOKED`. La hoja de evidencias de la revocación cita el original. `/verificar`: el original dice «Consentimiento revocado el …» con el CSV de la revocación, y la revocación, qué documento revoca. El listado de firmados muestra «Revocado el …» y «Revocación». Tests: `b5-revocation.test.ts` (12, jest), `test_revocation.py` (3, pytest). Probado en el navegador: CSV → documento en la bandeja → firma del paciente con motivo → profesional → verificación del original. **Pendiente:** si revoca el representante, el documento solo prevé la firma de «quien revoca» (sin campo de relación). Plan original: Documento de revocación vinculado al consentimiento original; el original muestra «revocado el …» en la verificación (A6) sin modificar el PDF sellado | B4, A6 | Yo | M |
| B6 | **Caducidad y recordatorios por plantilla** — **Hecho en código** (2026-11-27, sin tests por decisión del usuario; solo `tsc` y lint). `Template.expirationHours` (1–720 h; vacío = 12 h, como antes; migración `20261127130000_template_expiration_hours`), campo «Caducidad (horas sin firmar)» en el editor de plantillas; el cron caduca cada documento según su plantilla y la auditoría indica las horas aplicadas. La tarjeta de la bandeja avisa «Caduca en …» cuando queda el 25 % del plazo (como mucho 2 h), en rojo los últimos 30 min, refrescándose cada minuto. **Probado** (2026-11-27, suites completas): backend 517 correctos (los 13 fallos conocidos solo de Windows), motor 127, tablet 96; los tests de caducidad existentes pasan sin cambios. Plan original: Sustituye las 12 h fijas de `PENDING_EXPIRATION_HOURS` por un valor de la plantilla; aviso en la bandeja antes de caducar | B2 | Yo | S |
| B7 | **Firma secuencial con sellos intermedios** (opcional) | Cada firmante cierra una revisión incremental (pyHanko) para que lo firmado no cambie mientras falta otro firmante; sello final con TSA. Alternativa por defecto: guardar las capturas cifradas y sellar una sola vez al completar | B1 | Yo | M |

### Fase C — Dispositivos dedicados y «Anywhere» (todo opcional)

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| C1 | **Registro y emparejamiento de dispositivos** | Inventario por departamento: tablets (ya tienen `tid`), pads (fabricante, modelo, nº de serie, capacidades), puestos con puente; emparejamiento pad ↔ puesto; baja y bloqueo; aparece en la hoja de evidencias | A3 | Yo | M |
| C2 | **Proveedor WebHID** (P2) | Pads USB conectados al PC del mostrador, desde Chrome/Edge sin instalar nada: lectura de puntos, presión y nº de serie, imagen de la zona de firma en la pantalla del pad. Primero Wacom STU (el fabricante publica un SDK JavaScript sobre WebHID: **verificar licencia**). Firefox/Safari no tienen WebHID → se ofrece P3 | C1 | Yo + Tú (pad de prueba) | L |
| C3 | **Puente local en el agente Windows** (P3) | El [agente](../windows-agent/agent.js) expone un WebSocket solo en `127.0.0.1` con emparejamiento por código, comprobación de origen y token de un solo uso; complementos por fabricante cargados solo si están instalados: Wacom Signature/STU SDK, signotec signoPAD-API, Topaz SigPlus. Muestra la página del documento en pads con pantalla color (estilo DELTA Signature Plus) y usa el cifrado del propio pad cuando existe. El navegador del PC usa la misma interfaz `CaptureProvider` | C1 | Yo + Tú (pads, licencias SDK) | L |
| C4 | **Puesto de firma de mostrador** | Vista de escritorio del frontend (admisiones): bandeja + documento en el monitor + «Firmar en pad» (P2 o P3). Misma plantilla, mismos slots, mismo sello | C2 o C3, B3 | Yo | M |
| C5 | **Envoltorio nativo Android** (opcional) | Capacitor/TWA de la misma PWA para tablets EMR, solo si se quiere N3 en tablet usando el SDK de tinta del fabricante; modo quiosco con Android Enterprise/Knox. Si el SDK no aporta más que la PWA (C6 lo dirá), se descarta | C6 | Yo | L |
| C6 | **Laboratorio y certificación interna** | Banco de pruebas con 1 dispositivo por fila de la matriz 4.3: frecuencia real, niveles de presión, latencia, fiabilidad de `pointerType`; informe que fija qué modelos se declaran N2/N3. Repetir con cada versión de iPadOS/Android/Chrome | A1 | Tú (dispositivos) + Yo (herramienta de medida) | M |
| C7 | **Firma en el móvil del paciente** (P4, «Anywhere») | La tablet o el PC muestra un QR con token de un solo uso (5 min, ligado a documento + slot + nonce); el móvil abre la PWA en modo «solo esta firma» dentro de la red del hospital; al terminar, el profesional confirma en su dispositivo. Requiere decidir la red (decisión 4) | B3, A2 | Yo / Tú (red) | M |

### Fase D — Integración (lo que hace a DELTA y a SignuDoc «productos»)

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| D1 | **API REST v1** | `/api/v1` versionada con especificación OpenAPI servida por cada instalación; claves de API por departamento con permisos (`documents:create`, `documents:read`, `webhooks:manage`), hash en BD, rotación, límite de peticiones, auditoría. Operaciones: crear documento (PDF + plantilla + firmantes + datos del paciente + `externalId`), estado, descargar firmado, cancelar, listar | B1 | Yo | L |
| D2 | **Webhooks firmados** | HMAC-SHA256 con marca de tiempo, reintentos con espera exponencial y cola persistente, registro de entregas visible para IT. Eventos: recibido, bloqueado, firmado parcial, completado, rechazado, caducado, cancelado. Solo a destinos de una lista permitida (respeta la política de salida de red de la guía de IT) | D1 | Yo | M |
| D3 | **Adaptador HL7 v2 / FHIR R4** | Salida: MDM^T02 por MLLP con el PDF y FHIR `DocumentReference` + `Consent` + `Provenance`. Entrada: datos demográficos del paciente desde el HIS (sustituye a las expresiones regulares de L6 cuando hay integración). Pensado para conectarse al motor de integración del hospital (Mirth/NextGen Connect, Rhapsody, Ensemble…) | D1 | Yo + Tú (HIS de prueba) | L |
| D4 | **Firma embebida** | Componente/iframe para aplicaciones web del HIS con lista de orígenes permitidos por departamento: requiere pasar `frame-ancestors 'none'` a una lista configurable en nginx sin debilitar el resto de la CSP (M6) | D1 | Yo | M |
| D5 | **SDK cliente** | Paquetes JavaScript/TypeScript y .NET generados desde la OpenAPI, con ejemplos (equivalente al SDK de DELTA) | D1 | Yo | M |
| D6 | **Impresora virtual real** | El instalador del agente crea una impresora «Clinical Print Sign» (controlador PDF + puerto a la carpeta vigilada), con opción de una impresora por plantilla para fijar la plantilla sin reglas; firma Authenticode (P4 del plan de trabajo) | — | Yo + Tú (Windows real) | M |

### Fase E — Identidad y firma de mayor nivel

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| E1 | **SSO OpenID Connect** | Entra ID / ADFS / Keycloak para IT, SuperAdmin y la consola de escritorio; grupos del directorio → roles; el PIN de quiosco sigue existiendo pero ligado al usuario del directorio | — | Yo + Tú (IdP) | L |
| E2 | **2FA TOTP** | Obligatoria para IT y SuperAdmin, con códigos de respaldo | — | Yo | M |
| E3 | **Identificación del profesional con su tarjeta** | Lectura NFC de la tarjeta identificativa (Web NFC en Android/Chrome) como alternativa al PIN; sin hardware nuevo si las tablets tienen NFC | E1 | Yo | M |
| E4 | **Firma cualificada del profesional** | Además del sello del departamento, el profesional firma con su certificado personal a través de un servicio de firma remota **CSC API v2** (prestador cualificado o HSM corporativo). Firma de aprobación antes del sello final | B1 | Yo + Tú (prestador) | L |
| E5 | **PAdES B-LTA y renovación** | Incluir información de validación (DSS/VRI) y sello de tiempo de archivo; tarea periódica que renueva el sello de archivo antes de que caduque el certificado de la TSA, para que los documentos sigan verificables durante todo el plazo de conservación | — | Yo | M |

### Fase F — Operación, cumplimiento y extras

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| F1 | **Copias automáticas y restauración** — **Hecho en código** (2026-11-27, sin probar en Linux: este PC no tiene bash ni Docker). `scripts/backup.sh` (BD en caliente con `VACUUM INTO` + PDF, cifrado AES-256/PBKDF2, MANIFEST.sha256, retención) y `--keys` (secretos, clave biométrica, certificado, licencia, .env) a otro destino; `scripts/restore.sh` con `--drill` (ensayo sin tocar nada: huellas + `integrity_check` + recuento) y `--yes` (aparta lo actual y restaura). Procedimiento en IT_DEPLOYMENT_GUIDE §3. **Pendiente:** primer ensayo real en el servidor. Plan original: | Copia diaria cifrada de BD + PDF a un segundo destino, separada de `secrets/` y claves; script de restauración y ensayo trimestral (cierra P5 del plan de trabajo) | — | Yo + Tú (destino) | M |
| F2 | **Envío a SIEM** | Auditoría y logs por syslog/JSON al SIEM del hospital, sin datos personales (la redacción de B6 ya existe) | — | Yo | S |
| F3 | **Derechos del interesado** | Exportar todos los documentos de un paciente (por NHC/DNI) para el derecho de acceso; la supresión queda bloqueada mientras dure la obligación legal de conservación, y el sistema lo explica | B1 | Yo | M |
| F4 | **Idiomas y accesibilidad** — **Hecho en código, alcance inicial** (2026-11-27, sin tests por decisión del usuario; `tsc` y lint). Las pantallas que ve el firmante (modo bloqueado de B3, «No doy mi consentimiento» de B4 y «Devuelva la tablet») están en **castellano, catalán e inglés** ([i18n.ts](../frontend-tablet/src/features/signatures/i18n.ts)), con selector de idioma en la cabecera del modo firmante; `lang` en el contenedor y el progreso de lectura con `aria-live`. Accesibilidad ya disponible desde B3: vista ampliada y lectura en voz alta. **Pendiente:** otros idiomas del centro, los mensajes de validación (siguen en castellano), la lectura en voz alta en el idioma del documento y una revisión WCAG 2.1 AA completa (contraste, foco). B5 cerrado también: el documento de revocación tiene un campo para el representante legal (nombre y relación). Plan original: | Pantallas del paciente en castellano, catalán, inglés y los idiomas más frecuentes del centro; WCAG 2.1 AA (contraste, tamaño, foco, lectura en voz alta) | B3 | Yo | M |
| F5 | **Firma remota por enlace** (condicionada) | Enlace de un solo uso por email/SMS con OTP para firmar desde casa (p. ej. preanestesia). Solo si se decide exponer el servicio fuera de la red y se reactiva el correo (decisiones 2 y 3) | D1, A2 | Yo + Tú | L |
| F6 | **Modo ensayos clínicos** (opcional) | Significado de la firma (autor, revisión, aprobación), re-autenticación en el momento de firmar, informe de validación del sistema | E1 | Yo | M |
| F7 | **EIPD e informe jurídico** | **Parte técnica hecha** (2026-11-26): [EIPD_FIRMA_BIOMETRICA.md](EIPD_FIRMA_BIOMETRICA.md) con la descripción sistemática del tratamiento (inventario de datos, dónde están, protección, acceso y conservación; flujo), necesidad y proporcionalidad, 15 riesgos con medidas implementadas y riesgo residual, y el análisis técnico de los cuatro requisitos del art. 26 de eIDAS con sus límites (el más importante: el sistema no registra la identificación del firmante → B1). Detectado: la tablet no informaba al interesado antes de firmar → **hecho** (2026-11-26, sin ejecutar): ajuste `signature_privacy_notice` (IT lo edita en Configuración → General; público para la tablet), aviso en la parte superior del editor con caché offline, y la hoja de evidencias copia el texto vigente, su SHA-256 y si la tablet confirmó haberlo mostrado (`match`/`different`/`not-reported`); tests `f7-privacy-notice.test.ts` (5), `privacy-notice.test.ts` (3) y 4 nuevos en `test_evidence.py`. Sigue pendiente la opción de firmar sin guardar la dinámica (si la asesoría la pide). **Pendiente (Tú):** DPO y asesoría deciden la calificación de la dinámica (art. 9), la base jurídica, el plazo de conservación, el texto informativo, los custodios y la valoración final; la asesoría emite el informe sobre el art. 26 | A2, A4, A5 | Tú (DPO, asesoría) + Yo (documentación técnica) | M |

### Fase G — Despliegue (decidido el 2026-11-26)

Modelo: **servidor central en Docker sobre una VM Linux del hospital**; en local solo lo que toca a cada equipo (agente Windows, futuro puente de pads, PWA). Se descarta el «software local por PC» (al estilo DELTA Desktop) porque la cola compartida, los bloqueos, la cadena de auditoría y la custodia de certificados y claves necesitan un único punto. La instalación nativa (`.exe`) sigue solo para demos.

| ID | Tarea | Qué incluye / criterio de aceptación | Depende de | Quién | Esfuerzo |
|---|---|---|---|---|---|
| G1 | **Appliance** | Imagen de VM (OVA para VMware/Proxmox y VHDX para Hyper-V) con Linux mínimo endurecido, Docker y el compose; asistente de primer arranque (red, TLS, `PUBLIC_BASE_URL`, credenciales iniciales, certificado de sellado); parches del sistema documentados | Fase 0.2 del plan de trabajo | Yo + Tú (hipervisor de prueba) | L |
| G2 | **PostgreSQL opcional** | `DATABASE_URL` de PostgreSQL como alternativa a SQLite (Prisma ya lo admite): migraciones probadas en ambos, servicio en el compose con volumen y copia propia, guía de migración de SQLite a PostgreSQL. Prerrequisito de alta disponibilidad | — | Yo | M |
| G3 | **Licencia en Docker/appliance** | Hoy Docker omite la comprobación de hardware (`IS_DOCKER=true`): ligar la licencia al identificador de la VM del appliance o a un servidor de licencias, sin dejar de pasar a solo lectura (B2) en lugar de parar | G1 | Yo | M |
| G4 | **Actualizaciones firmadas** | Imágenes versionadas y firmadas (cosign o equivalente), comprobación de firma antes de actualizar, copia previa automática, migraciones probadas y vuelta atrás documentada | F1 | Yo | M |

---

## 6. Orden recomendado

```
Plan de trabajo Fase 0 ─▶ A1 ─▶ A2 ─▶ A3 ─┬─▶ A4 ─▶ A6 ─▶ F7
                                          ├─▶ A5 (en paralelo; necesita al custodio)
                                          └─▶ B1 ─▶ B2 ─▶ B3 ─▶ B4 ─▶ B5
                                                  │
                                                  ├─▶ D1 ─▶ D2 ─▶ D3 / D4 / D5
                                                  ├─▶ C1 ─▶ C2 / C3 ─▶ C4
                                                  └─▶ E4 ─▶ E5
C6 (laboratorio) arranca con A1 y alimenta A3 y C2–C5 · D6, E1, E2, F1, F2 son independientes
```

| Hito | Contenido | Resultado para el negocio | Rondas aprox. |
|---|---|---|---|
| **H1 — Evidencia sólida** | A1–A6, F7 | Firma defendible como avanzada con tablets genéricas, sin hardware nuevo | 9–11 |
| **H2 — Consentimiento clínico completo** | B1–B6, F4 | Paciente + profesional + testigo/representante, denegación y revocación | 10–12 |
| **H3 — Integrable** | D1–D6 | Se vende como producto conectable al HIS, como DELTA | 10–12 |
| **H4 — Hardware dedicado opcional** | C1–C4, C6, C7 | Pads USB y móvil del paciente con el mismo flujo | 8–10 |
| **H5 — Identidad corporativa y firma cualificada** | E1–E5 | SSO, 2FA, firma cualificada del profesional, archivo a largo plazo | 9–11 |
| **H6 — Extras** | F1–F3, F5, F6, B7, C5 | Según demanda | 8–12 |
| **Transversal — Despliegue** | G1–G4 | Instalación «llave en mano» en el hipervisor del hospital; base para volumen alto | 6–8 |

Total aproximado: **55–70 rondas** mías, más compras de dispositivos de prueba, licencias de SDK y decisiones. H1 y H2 dan la mayor ventaja competitiva con el menor riesgo: **sin ningún hardware dedicado**.

---

## 7. Decisiones

Tomadas el 2026-11-26:

| # | Tema | Decisión | Efecto en el plan |
|---|---|---|---|
| 1 | Plazo de conservación (D7) | **5 años** | **Aplicado:** `RETENTION_YEARS` pasa a 5 por defecto (antes 4), contado desde la firma (desde la creación si no se firmó). Contarlo desde el alta requeriría la fecha de alta del HIS (D3) |
| 2 | Correo / SMS | Firma remota **solo** cuando el paciente prefiere pensarlo y firmar en casa en lugar de en la consulta. **Solo por email, sin SMS.** No prioritario | F5 se redefine como **«firma diferida en casa»**: desde la tablet el profesional marca «el paciente firmará en casa» y el sistema envía un enlace de un solo uso por email con código. Reactiva el correo (M8) solo para esto. Queda al final del plan |
| 3 | Exposición fuera de la red | Solo si se hace la firma desde casa. No prioritario | Ligada a F5: sin F5 no se publica nada fuera del hospital |
| 4 | Móvil del paciente en presencial | **No.** En presencial solo se firma en la tablet | **C7 descartada** |
| 5 | Custodio de la clave biométrica | **Interno** | Las 3 partes las guardan personas del centro (propuesta: DPO, IT y dirección). Falta nombrarlas y el procedimiento escrito (EIPD, R7) |
| 6 | Hardware de prueba | **Solo tablets genéricas**; nada de hardware específico de momento | **Fase C aplazada** (C1–C6). Sin dispositivos dedicados nadie alcanza N3: ninguna plantilla debe exigir N3 por ahora |
| 7 | Firma cualificada del profesional | **No se sabe** todavía | E4 queda bloqueada hasta conocer el prestador o HSM del hospital/consejería |
| 8 | Nivel mínimo por tipo de documento | **Tabla de plantillas con su nivel exigido** | Pendiente: preparar esa tabla (plantilla, firmas, nivel exigido, si admite justificación) para validarla con la dirección médica; se puede sacar del panel de plantillas |

Siguen abiertas: los nombres de los custodios (5), el prestador de firma cualificada (7) y los niveles concretos por plantilla (8).

## 8. Riesgos

| Riesgo | Mitigación |
|---|---|
| La presión de los navegadores varía entre versiones y fabricantes (falsos N2) | El nivel se mide en el servidor a partir de las muestras (A3); laboratorio C6 en cada versión mayor |
| Los SDK de fabricante tienen licencias restrictivas o solo Windows | Módulos opcionales fuera del núcleo (C3); WebHID primero (C2); la PWA siempre cubre el caso sin hardware |
| Varios firmantes complican la concurrencia y los estados | OCC por slot, máquina de estados con tests exhaustivos de transiciones (B1) antes de tocar la interfaz |
| Perder la custodia de la clave biométrica deja la biometría inutilizable | Reparto Shamir 2 de 3, ensayo de recuperación documentado, la imagen de la firma y el sello no dependen de esa clave |
| Abrir la red (C7, F5) amplía la superficie de ataque | Solo rutas de firma de un solo uso por el proxy, límites por IP, auditoría; nada se abre sin las decisiones 3 y 4 |
| La API y los webhooks exponen datos de pacientes a otros sistemas | Permisos por clave, lista de destinos permitidos, carga mínima en los eventos (como L4), auditoría de cada llamada |
| El alcance compite con el plan de seguridad pendiente | Este plan empieza solo tras la Fase 0 del plan de trabajo; H1 antes que cualquier función nueva |
