# PD-01 · Reconocimiento de la custodia biométrica (T-01.0)

2026-11-29 · agente `pdf-pades-python` · rama `pd-01/T-01.0` desde `origin/main` (8297b39)

Este informe responde a la orden de T-01.0 de `docs/PLAN_REMEDIACION.md` (PD-01, línea 194). No cambia código. Parte de la tabla «Estado real del código» del plan (línea 15) y del ADR-0001 **aceptado** (`docs/adr/0001-algoritmo-sobre-biometrico.md`, sección «Decisión»), y comprueba cada afirmación en el código. Todas las referencias son `archivo:línea` sobre el commit 8297b39.

Ámbito recorrido: `backend/`, `python-pdf-engine/`, `tools/biometric-escrow/` y, porque es quien cifra, `frontend-tablet/`. También los archivos de despliegue y de copia que tocan `volumes/keys`.

## Resumen

| Pregunta de la orden | Respuesta corta |
| --- | --- |
| ¿Qué clave hay en el servidor? | **Ambas, según la configuración.** Las claves de custodia por departamento son **solo públicas** (tabla `BiometricKey`). Además, el backend tiene una «clave del servidor» anterior a A5: si `BIOMETRIC_SERVER_KEY` no es `false` (y por defecto es `true`) y no hay ninguna en el volumen, **genera una privada RSA-3072 y la guarda** en `volumes/keys/biometric_private.pem`; si existe, la carga en memoria y puede descifrar con ella. Si solo queda `biometric_legacy_public.pem`, solo tiene la pública. El motor Python no tiene ninguna clave biométrica. |
| ¿Qué algoritmo usa el frontend para cifrar? | Cifrado híbrido con WebCrypto: **AES-256-GCM** (clave aleatoria por firma, IV de 12 bytes) para el vector y **RSA-OAEP con SHA-256** para envolver la clave AES con la pública que sirve el backend. La tablet no comprueba el tamaño de la clave ni ninguna firma del custodio. |
| ¿Qué se incrusta en el PDF? | El sobre tal como llega (la cadena `base64(JSON)`), como archivo adjunto `biometric_data` (`biometric_data.b64`), y el registro de evidencias como adjunto `evidence` (`evidence.json`), **antes** del sello PAdES. Comprobado: el sello cubre el adjunto y alterarlo rompe la firma. No llevan `/AFRelationship` ni hay `/AF` en el catálogo. |
| ¿Existe AAD ligado al documento? | **Sí, en el sobre v2**: la AAD de GCM es la forma canónica del `binding` (`CLINICSIGN-BIO-v2`, una línea por campo: id del documento, SHA-256 del PDF original, nonce del reclamo, SHA-256 de cada imagen de firma y resumen de captura). **No** incluye `keyId` ni algoritmo. El sobre v1 (sin AAD) se sigue produciendo en la tablet y aceptando en el servidor si el documento se reclamó sin nonce. |

## 1. Qué clave hay en el servidor

### 1.1 Backend: `backend/src/services/biometric-key.service.ts`

- Nombres de archivo en el volumen: `biometric_private.pem` (línea 31) y `biometric_legacy_public.pem` (línea 32).
- `MIN_RSA_BITS = 3072` (línea 36). Se usa para generar la clave del servidor (línea 96) y como mínimo al importar claves de custodia (líneas 184-187).
- El servicio guarda la privada en memoria en `privateKey` (línea 78).
- `init()` (líneas 85-114):
  - crea el directorio con permisos 0700 (línea 88, `ensurePrivateDirSync`);
  - **genera** un par RSA de `MIN_RSA_BITS` y escribe la privada PKCS#8 en `biometric_private.pem` con modo 0600 y `flag: 'wx'`. Lo hace si no existe la privada ni la pública heredada y `generationAllowed` es verdadero (líneas 94-101);
  - si existe `biometric_private.pem`, la **carga** (`createPrivateKey`, línea 105), deriva la pública y su `keyId` (líneas 106-107) y solo **avisa** en el log (línea 108). El arranque sigue;
  - si solo existe `biometric_legacy_public.pem`, carga la pública (líneas 109-112).
- `decrypt()` (líneas 263-284): descifra con la privada del servidor (`crypto.privateDecrypt` RSA-OAEP/SHA-256, líneas 273-276; AES-256-GCM con la AAD del binding, líneas 277-283). Devuelve `ESCROW_ONLY` (409) si el sobre es de otra clave (líneas 269-271). **Ninguna ruta HTTP lo llama**: solo lo usan tests (§ 1.4).
- `hasServerPrivateKey()` (líneas 121-124) y `describe()`, que expone `serverKey.privateKeyOnServer` al panel de IT (línea 223).
- Claves de custodia, que son solo públicas:
  - `importEscrowKey()` rechaza cualquier PEM que contenga `PRIVATE KEY` (líneas 175-177) y las claves que no son RSA o tienen menos de `MIN_RSA_BITS` (líneas 184-187). Calcula el `keyId` (línea 188), retira la clave anterior y registra `BIOMETRIC_KEY_ROTATED` en la auditoría (líneas 193-208);
  - `getPublicKey()` sirve la de custodia vigente o, si no hay, la del servidor (líneas 131-140);
  - `assertKeyAccepted()` acepta la vigente o una retirada dentro de `BIOMETRIC_KEY_GRACE_HOURS` (líneas 146-165). Un sobre sin `keyId` se atribuye a la clave del servidor (línea 148).
- `keyIdOf()`: los 16 primeros caracteres hex del SHA-256 del SPKI DER (líneas 65-69).

### 1.2 Configuración y despliegue

- `backend/src/config-schema.ts:86`: valor por defecto `BIOMETRIC_SERVER_KEY: true`. `:279`: `biometricKeysDir` vale `BIOMETRIC_KEYS_DIR` o, si no está, `~/.clinicsign/keys`. `:281`: la generación solo se desactiva con el literal `false`.
- `docker-compose.yml:57-60`: `BIOMETRIC_KEYS_DIR=/app/secrets` y `BIOMETRIC_SERVER_KEY=${BIOMETRIC_SERVER_KEY:-true}`. `:101-103`: el volumen `${KEYS_VOLUME_PATH:-./volumes/keys}:/app/secrets` del backend, comentado como «Clave privada biométrica».
- `.env.example:19` (`KEYS_VOLUME_PATH=./volumes/keys`) y `:120-121` (`BIOMETRIC_SERVER_KEY=true`), generados desde `backend/src/config-env-example.ts:46`, `:71`, `:173`.
- `setup-install.sh:60`, `:142`, `:176`, `:181` y `:185` crean el volumen y le dan permisos 700 «clave privada del cifrado biométrico».
- `scripts/backup.sh:10`, `:45` y `:88` copian el volumen de claves en el modo `--keys`. `scripts/restore.sh:29` y `:100` lo restauran.
- `README.md:65` pide copiar `volumes/keys` como «clave privada biométrica». `README.md:26` lo dibuja en el diagrama.
- `docs/IT_DEPLOYMENT_GUIDE.md:75-90` (sección «Custodia de la clave biométrica») explica cómo pasar a custodia: `split-existing`, dejar solo `biometric_legacy_public.pem` y fijar `BIOMETRIC_SERVER_KEY=false`.
- Panel de IT: `frontend-tablet/src/components/admin/BiometricCustodySettings.tsx:19` y `:87` muestran el aviso de privada en el servidor.

### 1.3 Base de datos

- `backend/prisma/schema.prisma:326-342`: el modelo `BiometricKey` (`keyId`, `publicPem`, `label`, `status` ACTIVE/RETIRED, `retiredAt`). Solo guarda públicas, no lleva firma del custodio ni `activeFrom`.
- `backend/prisma/schema.prisma:166-167`: `Document.encryptedVector` guarda el sobre. `backend/src/services/signature.service.ts:399` lo escribe. `backend/src/services/cron.service.ts:217` lo sustituye por `[GDPR_PURGED]` al purgar.

### 1.4 Tests que dependen de la privada del servidor

Estos tests usan `BiometricKeyService.decrypt()` o la generación de la clave del servidor. T-01.1 tiene que **sustituirlos por equivalentes**, no borrarlos (AGENTS.md, «Prohibido»):

- `backend/src/services/__tests__/biometric-key.service.test.ts:45`, `:66`, `:73`;
- `backend/src/__tests__/security/a2-biometric-binding.test.ts:94` y `:102`: el custodio descifra y el binding alterado falla;
- `backend/src/__tests__/security/a5-biometric-custody.test.ts:119` y `:126`: custodia `server` y `ESCROW_ONLY`.

### 1.5 Motor Python

`python-pdf-engine/` no tiene ninguna clave biométrica ni ninguna función de descifrado. Las búsquedas de `decrypt`, `privat` y `biometric` solo encuentran:
- el reenvío del vector como adjunto opaco (§ 3);
- `settings.py:410-418`: el certificado de **sello** de pruebas en memoria (`generate_dev_p12`, RSA-2048, no es biometría).

### 1.6 Herramienta de custodia

`tools/biometric-escrow/escrow.py` es el único código que reconstruye y usa una privada biométrica, y lo hace fuera del servidor:
- `recover_private_key`: líneas 202-219;
- `decrypt_envelope`: líneas 266-277.

## 2. Qué algoritmo usa el frontend para cifrar

Archivo: `frontend-tablet/src/lib/crypto.ts`.

- La tablet pide la pública con `GET /api/crypto/public-key` (línea 44), servida por `backend/src/routes/crypto.routes.ts:11-21`. La guarda en `localStorage` con la clave `biometric_public_key` (líneas 17 y 49-50) para cifrar sin conexión.
- Importa la clave SPKI como `{ name: 'RSA-OAEP', hash: 'SHA-256' }` (líneas 89-95). **No comprueba `modulusLength`** ni ninguna firma del custodio.
- Por cada firma genera una clave AES-GCM de 256 bits (líneas 111-115) y un IV aleatorio de 12 bytes (línea 116).
- Cifra con AES-GCM y, si hay binding, con `additionalData = bindingAad(binding)` (líneas 118-121).
- Envuelve la clave AES cruda con RSA-OAEP (líneas 122-123).
- El sobre resultante es `{ v: 2?, keyId, encryptedKey, iv, ciphertext, binding? }` en base64 estándar (líneas 125-134).
- **Sin binding produce un sobre v1** (líneas 100, 120, 126 y 131). Eso ocurre cuando el documento no trae `signNonce` o falta el hash del PDF: `frontend-tablet/src/features/signatures/signaturePayload.ts:88` y `frontend-tablet/src/features/signatures/services/SignatureSyncService.ts:47`.
- El registro cifrado lleva dentro también el binding (`SignatureSyncService.ts:61`).
- La cola offline guarda el sobre ya cifrado (`frontend-tablet/src/lib/db.ts:23`, `SignatureSyncService.ts:106-120`).
- El comentario de cabecera `crypto.ts:8` («Solo el servidor, con su clave privada, puede descifrarlo») está **desfasado** desde A5.
- Tests (Vitest): `frontend-tablet/src/__tests__/crypto.test.ts` y `biometric-binding.test.ts` (líneas 80 y 96: v2 con AAD y v1 sin binding). Usan claves de **2048 bits** (`crypto.test.ts:29`, `biometric-binding.test.ts:23`).

Esto coincide con la opción A del ADR-0001 salvo en el tamaño: hoy cifra con la clave que le dé el servidor, de 3072 bits o más.

## 3. Qué se incrusta en el PDF

### 3.1 Cómo llega el sobre al motor

1. El backend valida el sobre sin descifrarlo:
   - forma y tamaño: `backend/src/modules/documents/document.service.ts:117-119` y `backend/src/services/biometric-key.service.ts:229-261`;
   - clave y binding: `backend/src/services/signature.service.ts:109-134`.
2. El backend lo manda al motor tal cual, en el campo `encrypted_vector` (`backend/src/services/tsa.service.ts:150-152`).
3. El backend envía también `evidence_json` (`tsa.service.ts:155-158`). Ese registro lleva `biometric.status`, `biometric.envelopeSha256` (SHA-256 de la cadena base64 del sobre) y `biometric.keyId` (`signature.service.ts:330-334`).

### 3.2 Qué hace el motor (`python-pdf-engine/main.py`, `flatten_pdf`, líneas 446-555)

- Recibe `encrypted_vector` (línea 461).
- Lo incrusta con PyMuPDF (`embed_attachment` → `doc.embfile_add`, líneas 404-410):
  - nombre `biometric_data`;
  - archivo `biometric_data.b64`;
  - descripción «ISO 19794-7 Encrypted Biometric Signature Data»;
  - contenido: los bytes UTF-8 de la cadena base64 (líneas 512-515).
- Si falla, la firma falla con 500 (líneas 408-410).
- Incrusta el registro de evidencias como `evidence` / `evidence.json` (líneas 517-519).
- Después serializa (línea 521) y **sella** con pyHanko (línea 532). El orden es: adjuntos, luego sello.
- La hoja de evidencias cita el adjunto y el `keyId`: `python-pdf-engine/pdf_evidence.py:243-248`.
- Ni `embfile_add` ni el código añaden `/AFRelationship` o `/AF`.
- `/api/pdf/sign` (líneas 557-588) solo sella un PDF ya aplanado y no adjunta nada.

### 3.3 Comprobación empírica

Ejecuté una sonda fuera del repositorio, en el scratchpad de la sesión, con las versiones exactas de `python-pdf-engine/requirements.txt`. Llama a `POST /api/pdf/flatten` con `TestClient` y el certificado de pruebas de `generate_dev_p12`, y valida con pyHanko usando ese certificado como raíz de confianza. Resultado:

| Comprobación | Resultado |
| --- | --- |
| Adjuntos | `biometric_data`: `/F` y `/UF` = `biometric_data.b64`, `/AFRelationship` = ninguno, `/Subtype` = ninguno. `/AF` en el catálogo: no. |
| Firma | intacta, válida, cobertura `ENTIRE_FILE`, nivel B-B (sin TSA en la sonda) |
| Posición | el flujo del adjunto está dentro del primer tramo del `/ByteRange` |
| Alteración | cambiar un byte del flujo del adjunto deja la firma **no intacta** |

### 3.4 Lectura en la herramienta de custodia y tests

- La herramienta lee el adjunto por su nombre `biometric_data` (`tools/biometric-escrow/escrow.py:336`).
- `check_pades()` comprueba la integridad y la cobertura del sello. Admite después solo actualizaciones de archivo B-LTA (líneas 346-394).
- Tests que existen:
  - `python-pdf-engine/tests/test_main.py:201-217`: el adjunto existe con los bytes recibidos;
  - `python-pdf-engine/tests/test_main.py:220-230`: un fallo al adjuntar da 500;
  - `python-pdf-engine/tests/test_evidence.py:198-210`: el `/ByteRange` empieza en 0 y llega al final del archivo. Es una heurística: no altera el adjunto;
  - `tools/biometric-escrow/tests/test_check_pades.py:103-110`: altera un byte cualquiera, no el adjunto.
- **No hay ningún test que altere el adjunto biométrico y compruebe que la firma deja de validar**, ni ningún endpoint de verificación de cobertura en el motor. Los endpoints son los de `main.py:427`, `:557`, `:591`, `:642`, `:732` y `:776`.

## 4. AAD ligada al documento

### 4.1 Forma canónica

`backend/src/services/biometric-binding.ts:38-47` y su réplica en `frontend-tablet/src/features/signatures/biometrics/binding.ts:25-34` y `tools/biometric-escrow/escrow.py:244-252`. Es una línea por campo, unidas con `\n`:
1. `CLINICSIGN-BIO-v2` (prefijo, `biometric-binding.ts:19`);
2. `documentId`;
3. `documentSha256`: SHA-256 del PDF original descargado;
4. `nonce`: 32 bytes en base64url, de un solo uso, emitido al reclamar;
5. `signatureSha256` unidos con `,`;
6. `evidence` (resumen de captura de cada firma) unidos con `;`.

Los tres lados se prueban con los mismos vectores (`shared/contract-vectors.json`, clave `bindingAad`). En la herramienta: `tools/biometric-escrow/tests/test_shared_contract.py:24-26`.

### 4.2 Comprobaciones

- El servidor comprueba el binding **sin descifrar**, contra su propio estado (`biometric-binding.ts:104-119`):
  - otro documento da `BIOMETRIC_BINDING_MISMATCH`;
  - un nonce que no es el del reclamo da `SIGN_SESSION_MISMATCH`;
  - un PDF distinto da `DOCUMENT_HASH_MISMATCH` (líneas 111-113; lo prueba `backend/src/__tests__/security/a2-biometric-binding.test.ts:125-130`);
  - otras imágenes de firma dan `BIOMETRIC_BINDING_MISMATCH`.
- El SHA-256 del original lo calcula el servidor desde el archivo en disco (`signature.service.ts:95-102`, `biometric-binding.ts:68-72`).
- Quien descifra comprueba la AAD criptográficamente:
  - backend: `biometric-key.service.ts:281`;
  - custodio: `escrow.py:273-274`. Además, `consistency_checks` (líneas 397-421) compara el binding con la hoja de evidencias.

### 4.3 Qué no está en la AAD

- No están el `keyId`, el algoritmo ni la versión del documento. El plan pedía `documentId|pdfSha256|keyId` (T-01.2, línea 198) y el Anexo B pedía `documentId, documentVersion, pdfSha256` + `keyId` (líneas 668-682).
- Por el ADR-0001 manda la forma actual. Que falte el `keyId` no permite descifrar con otra clave: solo la privada que corresponde desenvuelve `encryptedKey`, y el servidor y el custodio comprueban el `keyId` aparte (`biometric-key.service.ts:146-165`, `escrow.py:435-436`).

### 4.4 Sobre v1, sin AAD

- El servidor lo sigue aceptando, sin binding, si el documento no tiene `signNonceHash` (`signature.service.ts:117-133`). Si tiene nonce, lo rechaza con `BIOMETRIC_BINDING_REQUIRED` (líneas 126-131).
- La auditoría y la hoja de evidencias lo distinguen:
  - `signature.service.ts:32-38`;
  - `pdf_evidence.py:32-36`.
- `validateEnvelope` admite un v2 sin `keyId` (`biometric-key.service.ts:249`). El contrato vigente sí lo exige (`docs/contracts/biometric-envelope-v2.schema.json`, `required`).

## 5. Otros hallazgos relevantes para PD-01

1. **La pública que usa la tablet no está autenticada por el custodio.**
   - La tablet cifra con lo que devuelve `GET /api/crypto/public-key` (`crypto.ts:43-55`). Un servidor comprometido puede servir su propia pública para las firmas nuevas.
   - La `custodianSignature` del plan solo protege si **la tablet la verifica contra una clave del custodio fijada fuera del servidor**: en la compilación, por MDM o por configuración de la tablet. Hoy no existe ni la firma ni esa verificación.
2. **Shamir está implementado a mano** sobre GF(256) (`tools/biometric-escrow/escrow.py:53-122`). AGENTS.md prohíbe la criptografía propia. Tiene tests (`tools/biometric-escrow/tests/test_escrow.py:30-49`), pero la decisión (mantenerlo con revisión externa o usar una librería auditada) es de `security-reviewer` y de una persona, no de este informe.
3. **«Borrar la privada de memoria».** En Python, `del key` (`escrow.py:442`, `:571`, `:579`) no pone a cero la memoria. Tampoco se limpian los bytes DER (`escrow.py:187`) ni el secreto reconstruido (`escrow.py:212`). La guía de la ceremonia debe decirlo con honestidad: equipo aislado, apagado al terminar y sin intercambio en disco, en lugar de prometer un borrado que no se puede garantizar.
4. **Documentación desfasada respecto al ADR-0001 aceptado.**
   - `docs/contracts/futuro/biometric-envelope-anexo-b.schema.json` (`description`), `docs/contracts/biometric-envelope-v2.schema.json` (`description`) y `docs/contracts/README.md:13` dicen que el ADR-0001 está «en propuesta».
   - El Anexo B del plan (líneas 653-682) describe un sobre que el ADR descarta.
5. Los tests de la herramienta de custodia pasan en la línea base: `python -m pytest tests -q` en `tools/biometric-escrow/` da 35 passed (2026-11-29).

## Impacto en las órdenes de PD-01

Para el orquestador. No edito el plan. Para cada tarea: qué parte de la orden ya está hecha, qué hay que ajustar para respetar el ADR-0001 y qué falta.

### T-01.1 Eliminar la privada del servidor (`backend-node`)

- **Ya hecho:**
  - las claves de custodia por departamento son solo públicas (`schema.prisma:326-342`);
  - la importación rechaza las privadas (`biometric-key.service.ts:175-177`);
  - el modo custodia funciona con `BIOMETRIC_SERVER_KEY=false` (`biometric-key.service.ts:94-113`);
  - el motor Python no tiene nada que eliminar (§ 1.5).
- **Ajustar:**
  - **Origen de las públicas.** La orden pide un Docker secret global `biometric_public_keys` con `{keyId, publicKey, activeFrom, custodianSignature}`. El código tiene públicas **por departamento** en la BD, importadas desde el panel de IT y auditadas (`biometric-key.service.ts:171-209`). Hay que decidir si el secret sustituye a la tabla, la alimenta o convive con ella. Afecta al multi-tenant y a la UI de IT. Recomiendo una decisión humana antes de empezar.
  - **Formato del `keyId`.** El del ADR es el hash SPKI de 16 hex, no `bio-AAAA-MM`.
  - **Tamaño mínimo.** `MIN_RSA_BITS` sube a **4096** (`biometric-key.service.ts:36`). Esta tarea o T-01.2b. Hay que decidir qué pasa con las claves ACTIVE de 3072 ya importadas: el control solo actúa al importar (líneas 184-187).
  - **Criterio de aceptación con `grep`.** El «`grep` de "private" sin resultados» choca con la propia orden: el arranque debe detectar la privada y la importación debe rechazarla, y ambas cosas contienen «private». Propongo reformularlo: «sin `privateDecrypt`, `createPrivateKey` ni `generateKeyPair*` en `backend/src` fuera de tests».
- **Falta:**
  - Quitar la generación (líneas 94-101), la carga (103-108), `privateKey` (78), `decrypt()` (263-284), `hasServerPrivateKey()` (121-124) y `serverKey.privateKeyOnServer` (223, y la UI `BiometricCustodySettings.tsx:19`, `:87`).
  - Quitar `BIOMETRIC_SERVER_KEY` (`config-schema.ts:86`, `:141`, `:281`; `docker-compose.yml:60`; `.env.example:120-121`; `config-env-example.ts:173`).
  - Convertir el aviso de la línea 108 en un **fallo de arranque** que remita a `docs/IT_DEPLOYMENT_GUIDE.md`, con test.
  - Conservar la pública heredada (`biometric_legacy_public.pem`), que todavía usan `assertKeyAccepted` (líneas 148 y 155) y los sobres v1.
  - Reescribir sin la privada del servidor los tests de § 1.4: descifrado con un helper de test o en la herramienta de custodia.
  - La guía de migración (`split-existing`) tiene que estar publicada antes de que el backend se niegue a arrancar, o las instalaciones antiguas quedan paradas.
  - **Autenticación de la pública ante la tablet** (§ 5.1): definir quién verifica `custodianSignature` y con qué clave fijada. Sin eso, la firma de la pública no aporta seguridad.

### T-01.2a Sobre v2 en la tablet (`frontend-pwa`, Opus)

- **Ya hecho:**
  - AES-256-GCM con clave e IV aleatorios;
  - envoltura RSA-OAEP-SHA256 (`crypto.ts:89-123`);
  - sobre v2 con `keyId` y binding como AAD (`crypto.ts:118-131`, `binding.ts:25-34`);
  - Vitest de cifrado y de la AAD compartida (`crypto.test.ts`, `biometric-binding.test.ts`, `shared-contract.test.ts`).
- **Ajustar** (ADR-0001, punto 3): la orden de T-01.2 debe describir el formato **actual** y no el de la orden:
  - se mantienen `encryptBiometricData(data, binding)`, `{v:2, keyId, encryptedKey, iv, ciphertext, binding}`, base64 estándar y la AAD `CLINICSIGN-BIO-v2` por líneas;
  - se descartan `encryptBiometric(vector, {documentId, pdfSha256, keyId})`, `wrappedKey`/`aad`, base64url y `documentId|pdfSha256|keyId`.
  - Lo único que se añade es el **campo de algoritmo** (punto 2). Valor propuesto: `alg: "RSA-OAEP-256+A256GCM"`, que ya figura en el enum del Anexo B; el valor exacto lo fija el ADR o el contrato. Hay dos decisiones:
    - que el lector trate un v2 sin `alg` como RSA-OAEP-256+A256GCM, porque los sobres guardados no lo llevan;
    - si `alg` entra en la AAD. Recomiendo **no** meterlo: cambiaría la forma canónica que el ADR fija, y un `alg` falso solo hace fallar el descifrado.
  - Tanto `alg` como la regla de compatibilidad exigen actualizar `docs/contracts/biometric-envelope-v2.schema.json` (hoy `additionalProperties: false`) y sus ejemplos. Esto lo ampara el ADR-0001.
  - El Anexo B y `docs/contracts/futuro/biometric-envelope-anexo-b.schema.json` deben corregirse o retirarse (§ 5.4). Lo hace el orquestador o esta tarea, según decida.
  - **4096 bits en la tablet:** comprobar `publicKey.algorithm.modulusLength >= 4096` tras `importKey` y rechazar si no. Los tests pasan a usar claves de 4096 (`crypto.test.ts:29`, `biometric-binding.test.ts:23`).
- **Falta:**
  - Decidir si la tablet deja de **producir** v1 (`crypto.ts:100`, `:126`; `SignatureSyncService.ts:47`; test `biometric-binding.test.ts:96`). La orden dice «mantén la lectura de v1», no su emisión.
  - Verificar la firma del custodio sobre la pública, si T-01.1 la define (§ 5.1).
  - Corregir el comentario `crypto.ts:8`.
  - La prueba en tablet real de RSA-OAEP 4096 sigue pendiente (ADR-0001, «Siguen pendientes»).

### T-01.2b Validación del sobre v2 en backend (`backend-node`)

- **Ya hecho:**
  - validación de forma sin descifrar (`biometric-key.service.ts:229-261`, `biometric-binding.ts:75-88`);
  - **rechazo por hash distinto** del PDF (`biometric-binding.ts:111-113`, test `a2-biometric-binding.test.ts:125-130`), por documento, nonce o imágenes distintos;
  - aceptación por `keyId` con periodo de gracia (`biometric-key.service.ts:146-165`);
  - la parte de la orden «el backend rechaza sobres cuyo pdfSha256 no coincida» ya está cumplida con `documentSha256`.
- **Ajustar:**
  - validar `alg` (enum del contrato; sin `alg` = RSA-OAEP-256+A256GCM);
  - `MIN_RSA_BITS` a 4096, si no lo hizo T-01.1;
  - exigir `keyId` en v2, como el contrato (`biometric-key.service.ts:249`);
  - definir la política de v1: hoy se acepta para documentos sin nonce (`signature.service.ts:126-133`). Decidir si se cierra con fecha o con configuración.
- **Falta:**
  - El criterio de T-01.2 «test de la herramienta de custodia que descifra un sobre v2 y falla con AAD alterado» **no existe** en `tools/biometric-escrow/tests/test_escrow.py`: hay prueba con otra clave (líneas 181-186), pero no con el binding alterado. Hoy solo lo cubre el backend con `decrypt()` (`a2-biometric-binding.test.ts:97-103`), que T-01.1 elimina. Conviene asignarlo explícitamente a T-01.2b o a T-01.4.

### T-01.3 Incrustar el sobre bajo el sello (`pdf-pades-python`)

- **Ya hecho:**
  - el sobre se incrusta como adjunto **antes** del sello PAdES y queda cubierto (`main.py:512-515`, `:521`, `:532`; sonda de § 3.3);
  - `check_pades` de la herramienta verifica la cobertura (`escrow.py:351-394`).
- **Ajustar:**
  - **Nombre y contenido del adjunto.** La orden dice `biometric-envelope.json`; hoy es `biometric_data` / `biometric_data.b64`, con la cadena base64 del sobre. Cambiar el nombre o el contenido (JSON en lugar de base64) afecta a:
    - la lectura del custodio (`escrow.py:336`), que debe seguir leyendo los PDF ya firmados;
    - la hoja de evidencias (`pdf_evidence.py:246`);
    - `envelopeSha256`, calculado sobre la cadena base64 (`signature.service.ts:332`) y comprobado por el custodio.
    Recomiendo conservar los bytes tal cual. Si se renombra, la lectura debe aceptar los dos nombres. El cambio de nombre lo decide el orquestador o una persona.
  - **`AFRelationship=Data`.** PyMuPDF no lo pone. `pyhanko.pdf_utils.embed.embed_file` con `FileSpec(af_relationship=...)` sí lo pone y además añade la entrada a `/AF` del catálogo, pero sube la versión del PDF a 2.0. Hay que valorar el efecto en visores y en PDF/A antes de elegir entre pyHanko y edición de bajo nivel con PyMuPDF.
- **Falta:**
  - el endpoint de verificación que confirme que el adjunto está dentro del rango firmado;
  - el test pytest que altera **el adjunto** y comprueba con pyHanko que la firma deja de validar (§ 3.4).

### T-01.4 Herramienta y guía de ceremonia de claves (`pdf-pades-python`)

- **Ya hecho:**
  - `generate` reparte 2 de 3 y escribe solo `public.pem` y las partes (`escrow.py:183-199`, `:543-547`, `:568-573`);
  - `split-existing` para la clave del servidor (`:549-554`, `:574-583`);
  - `decrypt` con acta (`:427-519`, `:559-564`);
  - tests de reconstrucción con 2 de 3 y de fallo con 1 (`test_escrow.py:30-49`, `:52-70`). Ese criterio de aceptación ya se cumple.
- **Ajustar:**
  - `RSA_BITS` de 3072 a **4096** (`escrow.py:45`, docstring `:10`, generación `:569`; el comentario del test `test_escrow.py:24`);
  - la orden dice `decrypt --acta`, pero la CLI real es `decrypt --case ... --witness ...` y el acta se genera siempre. Hay que adaptar la orden a la CLI o añadir un alias;
  - «borra la privada de memoria» debe formularse como limitación documentada (§ 5.3);
  - Shamir propio frente a AGENTS.md (§ 5.2): pendiente de revisión.
- **Falta:**
  - exportar la pública **firmada por el custodio**: hoy no hay `custodianSignature`, y depende del diseño de T-01.1;
  - el comando `rotate`: hoy la rotación es importar otra pública en el panel de IT (`biometric-key.service.ts:171-209`). Hay que definir qué añade `rotate` en la herramienta: nueva clave y entrada firmada en el historial;
  - `docs/CEREMONIA_CLAVES.md`, que no existe, con lo que pide el plan («De las tareas documentales»).

### T-01.5 Copias y documentación (`docs-compliance`)

- **Ya hecho:** solo la guía de IT explica el paso a custodia (`docs/IT_DEPLOYMENT_GUIDE.md:75-90`).
- **Ajustar:** el historial de claves públicas ya se respalda con la BD (`BiometricKey`). Si T-01.1 lo pasa a un Docker secret, el que hay que respaldar es ese archivo. La pública heredada también se conserva.
- **Falta:** quitar `volumes/keys` y la «clave privada biométrica» de:
  - `README.md:26`, `:65`;
  - `docker-compose.yml:57-62`, `:101-103`;
  - `setup-install.sh:60`, `:142`, `:176`, `:181`, `:185`;
  - `scripts/backup.sh:10`, `:45`, `:88` y `scripts/restore.sh:29`, `:100`;
  - `.env.example:19`, `:120-123` y `backend/src/config-env-example.ts:46`, `:71`, `:173`;
  - `docs/IT_DEPLOYMENT_GUIDE.md:83-86`, `:187`.

  Además, añadir `BIOMETRIC_PUBLIC_KEYS_FILE` al Anexo C (plan, línea 723) si T-01.1 lo adopta, y mantener un procedimiento de migración para las instalaciones que todavía tienen `biometric_private.pem`.
