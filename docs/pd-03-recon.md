# PD-03 · Reconocimiento de PAdES y TSA (T-03.0)

- **Fecha:** 2026-11-29
- **Tarea:** T-03.0 (`docs/PLAN_REMEDIACION.md:284`), agente `pdf-pades-python`, rama `pd-03/T-03.0`
- **Base:** `origin/main` en `8297b39`, actualizada después con `origin/main` en `23014fa` (el código del motor y los servicios citados no cambian; las líneas desplazadas de `config-schema.ts`, `docker-compose.yml`, la guía de IT y el plan están corregidas). Informe de solo lectura: no cambia código de producción.
- **Contexto ya decidido:** ADR-0002 aceptado (dos TSA cualificadas en `TSA_URLS`; si no responde ninguna, el
  documento queda «pendiente de sello» y se reintenta; en producción nunca se entrega sin sello; DigiCert no es
  cualificada). ADR-0003 aceptado (`.p12` cifrado como mínimo y HSM/PKCS#11 opcional con `SIGNER_BACKEND`).

Todas las referencias `archivo:línea` son de la rama tras fusionar `origin/main` (`23014fa`). Las de pyHanko son de las versiones fijadas en
`python-pdf-engine/requirements.txt` (pyHanko 0.38.0, pyhanko-certvalidator 0.33.0).

## Resumen

1. **El nivel por defecto es B-B, no B-T.** `ENABLE_TSA` vale `false` por defecto (`python-pdf-engine/settings.py:306`,
   `docker-compose.yml:138`, `.env.example:30`), y sin TSA el motor firma sin sello de tiempo
   (`python-pdf-engine/main.py:246-249`). Con `ENABLE_TSA=true` el nivel es B-T (`PADES_LEVEL=B-T`, el valor por
   defecto, `settings.py:308`) o B-LTA (`PADES_LEVEL=B-LTA`). **No hay B-LT**: `PADES_LEVEL` solo admite `B-T` y
   `B-LTA` (`settings.py:69`, `:191`), y si vale `B-LT` el motor no arranca (`settings.py:156-162`).
2. **La TSA es una sola URL** (`TSA_URL`, `settings.py:307`, por defecto DigiCert, que no es cualificada,
   `settings.py:70`), sin autenticación. El cliente es el `HTTPTimeStamper` de pyHanko con un tiempo de espera fijo de
   5 s y solo confía en el bundle de certifi (`main.py:134`).
3. **Si la TSA falla:** con `TSA_POLICY=fallback` (la predeterminada, `settings.py:77` y
   `backend/src/config-schema.ts:104`) el motor vuelve a firmar **sin sello de tiempo** (B-B) y lo indica en
   `X-Timestamp-Status: unavailable` (`main.py:277-280`). El backend guarda el documento como `COMPLETED` y lo audita
   como `TSA_UNAVAILABLE` (`backend/src/services/signature.service.ts:216-223`). Con `strict` el motor responde 503
   (`main.py:268-276`) y no se sella. No hay estado pendiente ni reintento automático en ninguno de los dos casos.
4. **El DSS solo se incrusta en B-LTA** (`main.py:218-226`). Su contenido depende de la red: con
   `PADES_ALLOW_FETCHING=false`, o sin acceso a los OCSP, el DSS lleva solo certificados y la revocación se omite sin
   error (`revocation_mode="soft-fail"`, `main.py:195`). Aun así, el motor anuncia `X-Pades-Level: B-LTA`. Se
   comprobó con los PDF de ejemplo (sección 5): ese PDF «B-LTA» no se puede validar sin red.
5. **Hallazgo grave (sección 6, H1):** con `PADES_LEVEL=B-LTA` y un certificado de sello **revocado**, el motor no
   rechaza el sellado. Captura el error de validación, sella en B-T y devuelve 200 (`main.py:258-264`). En B-T el
   estado de revocación del firmante no se consulta nunca.

## 1. Qué nivel PAdES produce hoy el motor

El sellado es `seal_pdf_with_status` (`main.py:232-293`), que llama a `_sign` (`main.py:214-229`). Todas las firmas
son PAdES con `SubFilter /ETSI.CAdES.detached` (`SigSeedSubFilter.PADES`, `main.py:223`), en el campo
`FirmaCriptografica` (`main.py:217`). En los PDF de ejemplo el resumen es SHA-384 con RSA (sección 5): lo elige pyHanko,
porque el motor no fija `md_algorithm`.

| Configuración | Nivel resultante | `X-Pades-Level` | Código |
| --- | --- | --- | --- |
| `ENABLE_TSA=false` (por defecto) | **B-B**: firma CAdES sin sello de tiempo ni DSS | `B-B` | `main.py:131-133` (sin cliente TSA), `:246-249` |
| `ENABLE_TSA=true`, `PADES_LEVEL=B-T` (por defecto) | **B-T**: sello de tiempo de firma (atributo `signature-time-stamp`), sin DSS | `B-T` | `main.py:249`, `:263-264` |
| `ENABLE_TSA=true`, `PADES_LEVEL=B-LTA` | **«B-LTA»**: sello de firma + DSS + `/DocTimeStamp` | `B-LTA` | `main.py:254-257`, `:218-226` |
| Igual, pero no se puede construir la ruta de validación (cadena no confiable, certificado revocado, etc.) | **B-T**, con aviso en el log y `ltaError` en el informe interno | `B-T` | `main.py:258-262` |
| TSA activada que no responde, `TSA_POLICY=fallback` | **B-B** (se vuelve a firmar sin TSA) | `B-B` | `main.py:277-280` |
| TSA activada que no responde, `TSA_POLICY=strict` | Nada: 503 | — | `main.py:268-276` |
| `PADES_LEVEL=B-LT` | El motor no arranca (`SettingsError`) | — | `settings.py:69`, `:156-162`, `:191` |

Detalles:

- **B-LT no existe como modo.** `embed_validation_info` y `use_pades_lta` van siempre juntos (`lta`, `main.py:218`,
  `:224-225`). Es decir, el DSS solo se añade junto con el sello de documento. La orden de T-03.1
  (`docs/PLAN_REMEDIACION.md:285`) pide justo lo contrario en la firma inicial: `embed_validation_info=True` y
  `use_pades_lta=False`.
- **El nivel anunciado no se comprueba.** `report["level"]` se fija según el camino de código seguido
  (`main.py:249`, `:257`, `:280`). Nadie verifica que el DSS lleve información de revocación. Con
  `revocation_mode="soft-fail"` (`main.py:195`), un OCSP inalcanzable no impide anunciar `B-LTA`. Según ETSI EN 319 142-1,
  B-LT exige el material de validación completo, revocación incluida, y B-LTA se construye sobre B-LT. Un DSS sin
  revocación no cumple ninguno de los dos. Se comprobó en red aislada: con `PADES_ALLOW_FETCHING=true` y ningún OCSP
  alcanzable, el motor selló en 1,0 s y anunció `B-LTA` sin ninguna respuesta OCSP.
- **Raíces de confianza al reunir la información de validación** (`build_validation_context`, `main.py:181-196`): las
  de `PADES_TRUST_ROOTS_FILE` (`main.py:186`) **más todo certificado autofirmado de la cadena del propio firmante**
  (`main.py:188-190`). Si un `.p12` de departamento incluye su raíz, esa raíz pasa a ser de confianza sin más
  comprobación.
- **`/api/pdf/sign` no informa del nivel.** No pasa `level_report` ni devuelve `X-Pades-Level` (`main.py:580-588`).
  El backend no lo usa: solo llama a `/api/pdf/flatten` (`backend/src/services/tsa.service.ts:193`), que sí lo
  devuelve (`main.py:552-553`).
- **El backend solo acepta tres niveles:** `B-B`, `B-T` y `B-LTA` (`tsa.service.ts:69`). Cualquier otro valor, como
  `B-LT`, se guarda como `null`. Los valores se guardan en `Document.padesLevel` y `archiveExpiresAt`
  (`signature.service.ts:394-395`).
- La única comprobación posterior al sellado es que el PDF contenga `/ByteRange` (`main.py:287-289`). El motor no
  valida lo que produce.

## 2. Cómo se configura la TSA

Toda la configuración del motor está en `python-pdf-engine/settings.py`. Se valida al arrancar (`main.py:51`) y los
campos de `EngineSettings` se vuelven a leer en cada sellado (`main.py:63-65`).

| Variable | Por defecto | Regla | Dónde |
| --- | --- | --- | --- |
| `ENABLE_TSA` | `false` | `true` o `false` | `settings.py:306`; compose `docker-compose.yml:138`; `.env.example:30` |
| `TSA_URL` | `https://timestamp.digicert.com` | Una sola URL; HTTPS obligatorio si `ENABLE_TSA=true` | `settings.py:70`, `:307`, `:312-318`; compose `:139`; `.env.example:31` |
| `TSA_POLICY` | `fallback` | `strict` o `fallback`; un valor desconocido impide arrancar | `settings.py:76-77`, `:179-185`, `:339`; se lee **una vez** al importar (`main.py:60`) |
| `PADES_LEVEL` | `B-T` | `B-T` o `B-LTA` | `settings.py:69`, `:156-162`, `:308`; compose `:152`; `.env.example:35` |
| `PADES_ALLOW_FETCHING` | `true` | Descarga de OCSP/CRL al reunir el DSS | `settings.py:309`; `main.py:194` |
| `PADES_TRUST_ROOTS_FILE` | vacío | PEM o DER legibles; se cachean por `mtime` | `settings.py:310`, `:320-328`, `:478-502` |

Cliente TSA (`build_timestamper`, `main.py:128-134`):

```python
return HTTPTimeStamper(s.tsa_url, timeout=5, headers={"User-Agent": "ClinicSign-Engine/1.0"})
```

- **Tiempo de espera fijo de 5 s** (`main.py:134`), sin variable. Es el mismo valor por defecto que trae pyHanko
  (`pyhanko/sign/timestamps/aiohttp_client.py:40`). T-00.9 midió el efecto: con una TSA de 6 s y `strict`, ninguna
  firma se sella (`docs/agents/rendimiento-base.md:79`, `:140`).
- **Confianza TLS:** el motor no pasa `session`, así que pyHanko crea una sesión aiohttp con
  `ssl.create_default_context(cafile=certifi.where())`
  (`pyhanko_certvalidator/fetchers/aiohttp_fetchers/util.py:15`). Solo se confía en certifi: ni en el almacén del
  sistema ni en una CA corporativa o del proxy del hospital. La TSA de prueba de `tests/pki` solo se puede usar
  sustituyendo el cliente (`tests/pki/README.md`, «TSA por HTTPS»), y así se hizo en este informe.
- **Sin autenticación.** `HTTPTimeStamper` admite `auth` (Basic) y una `session` propia, que permitiría un
  certificado de cliente (`aiohttp_client.py:36-44`). El motor no usa ninguna de las dos, y una TSA cualificada de
  pago suele exigir credenciales.
- **Sin respaldo.** Hay una URL y un solo intento. El sellado B-LTA hace dos peticiones a la misma TSA: el sello de
  firma y el sello de documento.
- **No se valida la cadena de la TSA al sellar en B-T.** `_sign` no recibe `validation_context` en B-T
  (`main.py:226`). pyHanko comprueba la respuesta (estado y nonce), pero no que el certificado de la TSA sea de
  confianza. En B-LTA sí se valida, y si falla se cae a B-T (`python-pdf-engine/tests/test_pades_lta.py:61-69`).
- **La documentación de IT se contradice con los valores por defecto.** `docs/IT_DEPLOYMENT_GUIDE.md:13` dice que el
  sistema usa «por defecto» una TSA externa. En realidad `ENABLE_TSA=false` y la sección de TSA de esa misma guía
  (`:246-251`) lo da por desactivado.

## 3. Qué pasa si la TSA falla

### Motor

- `is_tsa_failure` recorre la cadena de causas buscando `TimestampRequestError` (`main.py:143-152`). Así distingue un
  fallo de la TSA de un error del certificado o del PDF.
- La política sale de la petición (campo `tsa_policy`) o, si no llega, de `TSA_POLICY` del motor
  (`effective_tsa_policy`, `main.py:155-162`). El backend siempre la envía (`tsa.service.ts:153-154`), así que
  **manda la del backend**.
- En B-LTA, un fallo de la TSA no provoca la caída a B-T: se relanza (`main.py:259-260`) y se aplica la política.
- **`strict`:** responde 503 con el mensaje «El servicio de sellado de tiempo (TSA) no responde…» (`main.py:268-276`).
  **Ambigüedad:** el 503 también significa «no hay certificado de sellado» (`main.py:119-125`). El backend no puede
  distinguir los dos casos salvo por el texto (`tsa.service.ts:219-223`). El plan pide errores RFC 9457 con `type`
  estable (`/errors/tsa-unavailable`, `docs/PLAN_REMEDIACION.md:709`), y el motor devuelve el `detail` de FastAPI.
- **`fallback`:** vuelve a firmar el original sin TSA, con estado `unavailable` y nivel `B-B` (`main.py:277-280`).
- **Renovación del sello de archivo:** si la TSA está desactivada responde 409 (`main.py:604-606`). Si la TSA no
  responde, 503 (`main.py:626-627`).

### Backend (`backend/src/services/tsa.service.ts`)

- `DEFAULT_TSA_POLICY` sale de `DEFAULTS.TSA_POLICY = 'fallback'` (`tsa.service.ts:38`, `config-schema.ts:104`).
  `TSA_POLICY` se valida con zod (`config-schema.ts:169`): un valor no válido impide arrancar
  (`docs/IT_DEPLOYMENT_GUIDE.md:136`). `getTsaPolicy` trataría un valor desconocido como `strict`
  (`tsa.service.ts:74-82`).
- La política viaja en cada petición al motor y también en la hoja de evidencias (`tsa.service.ts:153-157`).
- Con un 503, el mensaje del motor llega a la tablet (`tsa.service.ts:219-223`). El error salta en la llamada al motor
  (`signature.service.ts:345`), antes de la transición `SIGN`, así que el documento no pasa a `COMPLETED`. No hay
  reintento automático. La guía de IT dice que el documento «queda disponible para reintentar»
  (`docs/IT_DEPLOYMENT_GUIDE.md:250`), y ese reintento es manual, desde la tablet.
- Defensa en profundidad: con `strict`, un PDF que llegue con `UNAVAILABLE` se rechaza con 503
  (`tsa.service.ts:236-239`).
- Con `fallback` se avisa en el log (`tsa.service.ts:240-242`), se añade la marca `[SIN SELLO DE TIEMPO…]` a
  `DOCUMENT_SIGNED` (`signature.service.ts:412`) y se escribe el evento `TSA_UNAVAILABLE` en la misma transacción
  (`signature.service.ts:216-223`). El SIEM lo recibe como `warning` (`backend/src/services/siem.service.ts:24`). La
  página `/verificar` de la tablet lo explica (`frontend-tablet/src/lib/verification.ts:82`).
- **No existe** el estado `PENDIENTE_SELLO_TIEMPO`, ni `SELLANDO` o `ERROR_SELLADO`
  (`backend/src/domain/documentState.ts:21-24`, `docs/PLAN_REMEDIACION.md:636`, `:647`).
- Tiempos: el backend espera al motor 15 s (`backend/src/lib/engine-client.ts:13`) y 60 s en la renovación
  (`engine-client.ts:17`). El motor espera a la TSA 5 s por intento.

Lo mismo se observó con los PDF de ejemplo (sección 5): con `fallback` y la TSA caída se obtiene
`X-Timestamp-Status: unavailable` y `X-Pades-Level: B-B`. Con `strict`, un 503 con el mensaje de la TSA.

## 4. ¿Se incrusta DSS?

**Solo con `PADES_LEVEL=B-LTA` y la TSA activa** (`main.py:218`, `:224-226`, `:254-256`). pyHanko reúne la
información de validación con el `ValidationContext` de `build_validation_context` (`main.py:181-196`), la escribe en
`/DSS` (con entradas `/VRI`) y añade un `/DocTimeStamp`. En B-B y B-T no hay DSS: los certificados de la cadena van
solo en el CMS.

| PDF de ejemplo | Firmas | DSS | ¿Valida sin red, solo con lo incrustado? |
| --- | --- | --- | --- |
| `b-b-fallback.pdf` | `/Sig` sin sello de tiempo | No | No (sin revocación) |
| `b-t.pdf` | `/Sig` con sello de firma | No | No (sin revocación) |
| `b-lta-sin-ocsp.pdf` (`PADES_ALLOW_FETCHING=false`) | `/Sig` + `/DocTimeStamp` | 4 certificados, **0 OCSP**, 0 CRL, 2 VRI | **No** |
| `b-lta-con-ocsp.pdf` (OCSP local alcanzable) | `/Sig` + `/DocTimeStamp` | 5 certificados (incluido el respondedor OCSP), **3 OCSP** (sello 0x3001, CA intermedia 0x2001, TSA 0x3004; todos `good`), 0 CRL, 2 VRI | **Sí** |

- **No hay CRL**: el motor no tiene ninguna opción para CRL precargadas, y la PKI de prueba no emite CRL
  (`tests/pki/README.md:29`).
- La información de revocación del propio `/DocTimeStamp` no se añade después de ese sello. Llega con la siguiente
  renovación, que actualiza el DSS y añade otro `/DocTimeStamp` (`main.py:614-621`, `update_archival_timestamp_chain`).
  La renovación usa como raíces solo `PADES_TRUST_ROOTS_FILE`, porque no recibe firmante (`main.py:186-190`, `:620`).
  Sin ese archivo, `trust_roots=None` (`main.py:192`) y pyhanko-certvalidator usa el almacén del sistema, opción ya
  obsoleta: pytest lo avisa con un `DeprecationWarning`.

## 5. Salida de `pyhanko sign validate --pretty-print`

### Cómo se obtuvo

- **PDF generados con el propio motor:** `POST /api/pdf/flatten` con `TestClient` de FastAPI sobre `main.app`, el
  certificado `department-seal` de `tests/pki` subido como `.p12` de departamento (como hace el backend) y la TSA
  local de `tests/pki` por **HTTPS** (`PkiServices(tls=True)`). Como el cliente del motor solo confía en certifi, se
  sustituyó `main.build_timestamper` por `PkiServices.pyhanko_http_timestamper`. Es el mismo `HTTPTimeStamper` de
  pyHanko, con una sesión que confía en la raíz de prueba (`tests/pki/README.md`). Para el caso «con OCSP», las URL de
  AIA `pki.clinicsign.test` se dirigieron al OCSP local con `PkiServices.fetcher_backend()`, inyectado en el
  `ValidationContext` que construye `build_validation_context`. El motor no permite configurarlo.
- El script, los PDF y el entorno virtual quedaron en el directorio temporal de la sesión. **No se versionan PDF,
  claves ni scripts**, y no se crearon claves: se usaron las de `tests/pki/generated/`.
- **Validación:** `pyhanko sign validate --pretty-print` (pyHanko 0.38.0, CLI `pyhanko-cli` 0.6.0, MIT, instalado
  solo en el entorno temporal) con `--trust tests/pki/generated/trust-roots.pem --trust-replace`. También
  `pyhanko sign adesverify --pretty-print`, que hace la validación AdES/LTA. Para que no saliera ninguna petición de
  la máquina, la CLI se ejecutó en un espacio de red aislado (`unshare -n -m`). Dentro de él, `pki.clinicsign.test`
  apunta a 127.0.0.1 (un `hosts` montado solo en ese espacio) y el OCSP/caIssuers de `tests/pki` escucha en el puerto
  80. No se llamó a ninguna TSA ni a ningún OCSP real.
- La CLI no imprime el nivel AdES. El nivel sale de la estructura del PDF (sección 4) y de la validación sin red.

Cabeceras devueltas por el motor:

| PDF | `X-Timestamp-Status` | `X-Pades-Level` | `X-Archive-Expires` |
| --- | --- | --- | --- |
| `b-t.pdf` | `stamped` | `B-T` | (vacío) |
| `b-lta-sin-ocsp.pdf` | `stamped` | `B-LTA` | `2036-01-01T00:00:00+00:00` |
| `b-lta-con-ocsp.pdf` | `stamped` | `B-LTA` | `2036-01-01T00:00:00+00:00` |
| `b-b-fallback.pdf` (TSA caída, `fallback`) | `unavailable` | `B-B` | (vacío) |
| TSA caída, `strict` | 503: «El servicio de sellado de tiempo (TSA) no responde y la política del centro exige sello de tiempo (TSA_POLICY=strict). Inténtelo más tarde.» | — | — |

### B-T (`PADES_LEVEL=B-T`), con el OCSP local alcanzable

```text
$ pyhanko sign validate --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-t.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signing time as reported by signer: 2026-11-29T01:39:52+00:00

Signature timestamp token: 2026-11-29T01:39:52.691944+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature covers the entire file.


Bottom line
-----------
The signature is judged VALID.
(código de salida: 0)
```

Sin red, el mismo PDF **no valida**, porque no lleva información de revocación incrustada:

```text
$ unshare -n pyhanko sign validate --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-t.pdf
pyhanko.sign.validation.generic_cms - WARNING - Validation error [cert context: Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES]: The path could not be validated because no revocation information could be found for intermediate certificate 1 Common Name: ClinicSign Pruebas CA Intermedia, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES
pyhanko.sign.validation.generic_cms - WARNING - Validation error [cert context: Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES]: The path could not be validated because no revocation information could be found for intermediate certificate 1 Common Name: ClinicSign Pruebas CA Intermedia, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is untrusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signing time as reported by signer: 2026-11-29T01:39:52+00:00

Signature timestamp token: 2026-11-29T01:39:52.691944+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is untrusted.


Modifications
-------------
The signature covers the entire file.


Bottom line
-----------
The signature is judged INVALID.


Error: Validation failed
(código de salida: 1)
```

### B-LTA (`PADES_LEVEL=B-LTA`, OCSP local alcanzable al sellar)

```text
$ pyhanko sign validate --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-lta-con-ocsp.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signing time as reported by signer: 2026-11-29T01:39:54+00:00

Signature timestamp token: 2026-11-29T01:39:54.947843+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature does not cover the entire file.
All modifications relate to signature maintenance, and they appear to be compatible with the current document modification policy.


Bottom line
-----------
The signature is judged VALID.
(código de salida: 0)
```

```text
$ pyhanko sign adesverify --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-lta-con-ocsp.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signature timestamp token: 2026-11-29T01:39:54.947843+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature does not cover the entire file.
All modifications relate to signature maintenance, and they appear to be compatible with the current document modification policy.


Bottom line
-----------
The signature is judged VALID.
--- stderr (avisos del registro de pyHanko) ---
2026-11-29 01:42:43,488 - pyhanko.sign.validation.generic_cms - WARNING - Validation error [cert context: Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES]: Failed to get control time for point-in-time validation for path with leaf Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES
(código de salida: 0)
```

### Validación sin red con solo lo incrustado (API de pyHanko)

Se cargó el DSS con `DocumentSecurityStore.read_dss(...).as_validation_context(...)`, con `allow_fetching=False`,
`revocation_mode="hard-fail"` y la raíz de prueba. Sin DSS, se usó un contexto con listas de OCSP y CRL vacías.

```text
b-b-fallback.pdf: sin DSS; firma intact=True valid=True trusted=False; sello de firma trusted=—
b-t.pdf: sin DSS; firma intact=True valid=True trusted=False; sello de firma trusted=False
b-lta-sin-ocsp.pdf: DSS; firma intact=True valid=True trusted=False; sello de firma trusted=False
b-lta-con-ocsp.pdf: DSS; firma intact=True valid=True trusted=True; sello de firma trusted=True
```

Solo el «B-LTA» sellado con el OCSP alcanzable tiene la propiedad LT. Los otros validan hoy porque el validador
consulta el OCSP en línea.

<details>
<summary>Resto de salidas: B-T con adesverify, B-LTA sin OCSP y B-B (fallback)</summary>

```text
$ pyhanko sign adesverify --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-t.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signature timestamp token: 2026-11-29T01:39:52.691944+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature covers the entire file.


Bottom line
-----------
The signature is judged VALID.
--- stderr (avisos del registro de pyHanko) ---
2026-11-29 01:42:41,957 - pyhanko.sign.validation.ades - WARNING - No document timestamps after signature; proceeding without past proof of existence
2026-11-29 01:42:42,042 - pyhanko.sign.validation.generic_cms - WARNING - Validation error [cert context: Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES]: Failed to get control time for point-in-time validation for path with leaf Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES
(código de salida: 0)
```

```text
$ pyhanko sign validate --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-lta-sin-ocsp.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signing time as reported by signer: 2026-11-29T01:39:53+00:00

Signature timestamp token: 2026-11-29T01:39:53.538951+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature does not cover the entire file.
All modifications relate to signature maintenance, and they appear to be compatible with the current document modification policy.


Bottom line
-----------
The signature is judged VALID.
(código de salida: 0)
```

```text
$ pyhanko sign adesverify --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-lta-sin-ocsp.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signature timestamp token: 2026-11-29T01:39:53.538951+00:00
The token is guaranteed to be newer than the signature.
This timestamp is backed by a time stamping authority.
The timestamp token is cryptographically sound.
TSA certificate subject: "Common Name: ClinicSign Pruebas TSA, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
TSA certificate SHA1 fingerprint: 9797e6389afbb7ea6bfc06774353ea2a442c6b5f
TSA certificate SHA256 fingerprint: b32f03e559aa1bd5b66455b5578341f6295367d2d2d9017a7df89fdbb5aee87b
TSA cert trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The TSA certificate is trusted.


Modifications
-------------
The signature does not cover the entire file.
All modifications relate to signature maintenance, and they appear to be compatible with the current document modification policy.


Bottom line
-----------
The signature is judged VALID.
--- stderr (avisos del registro de pyHanko) ---
2026-11-29 01:42:44,921 - pyhanko.sign.validation.generic_cms - WARNING - Validation error [cert context: Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES]: Failed to get control time for point-in-time validation for path with leaf Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES
(código de salida: 0)
```

```text
$ pyhanko sign validate --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-b-fallback.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
Signing time as reported by signer: 2026-11-29T01:39:55+00:00


Modifications
-------------
The signature covers the entire file.


Bottom line
-----------
The signature is judged VALID.
(código de salida: 0)
```

```text
$ pyhanko sign adesverify --pretty-print --trust tests/pki/generated/trust-roots.pem --trust-replace b-b-fallback.pdf
===========================
Field 1: FirmaCriptografica
===========================


Signer info
-----------
Certificate subject: "Common Name: Sello Departamento de Pruebas, Organizational Unit: Departamento de Pruebas, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
Certificate SHA1 fingerprint: 15eb684beae353e731d65d0488f7358560f140de
Certificate SHA256 fingerprint: 03ac0cf19721c727666e0d3711ed24c552ca9d89009def100bb29446c1fd6843
Trust anchor: "Common Name: ClinicSign Pruebas CA Raiz, Organization: ClinicSign PRUEBAS - SIN VALIDEZ LEGAL, Country: ES"
The signer's certificate is trusted.


Integrity
---------
The signature is cryptographically sound.

The digest algorithm used was 'sha384'.
The signature mechanism used was 'sha384_rsa'.


Signing time
------------
No available information about the signing time.


Modifications
-------------
The signature covers the entire file.


Bottom line
-----------
The signature is judged VALID.
--- stderr (avisos del registro de pyHanko) ---
2026-11-29 01:42:46,269 - pyhanko.sign.validation.ades - WARNING - No document timestamps after signature; proceeding without past proof of existence
(código de salida: 0)
```

</details>

## 6. Hallazgos adicionales

| # | Hallazgo | Evidencia | Afecta a |
| --- | --- | --- | --- |
| H1 | **Se sella con un certificado revocado.** En B-LTA el fallo de validación provoca la caída a B-T y la respuesta es 200 con `stamped`. En B-T la revocación del firmante no se consulta nunca. | `main.py:258-264`. Prueba con `department-seal-revoked` y el OCSP local: `stamped B-T`, `ltaError: The signer's certificate could not be validated` | T-03.1, T-03.4 |
| H2 | **`B-LTA` sin revocación.** Con `soft-fail`, o con `PADES_ALLOW_FETCHING=false`, se anuncia `B-LTA` aunque el DSS no tenga OCSP ni CRL. | `main.py:194-195`, `:257`; sección 4 | T-03.1, T-03.4, `/verificar` |
| H3 | Toda raíz autofirmada incluida en el `.p12` pasa a ser ancla de confianza. | `main.py:188-190` | T-03.1, T-03.4 |
| H4 | No hay B-LT, y `PADES_LEVEL=B-LT` impide arrancar el motor. El Anexo C pide `B-LT` en producción. | `settings.py:69`, `:191`; `docs/PLAN_REMEDIACION.md:724`, `:757` | T-03.1 |
| H5 | Una sola TSA, sin autenticación, solo certifi, 5 s fijos. DigiCert por defecto. | `main.py:134`; `settings.py:70`, `:307` | T-03.2a (ADR-0002) |
| H6 | El 503 es ambiguo: «TSA caída» y «sin certificado» comparten código. | `main.py:119-125`, `:270-276`; `tsa.service.ts:219-223` | T-03.2a, T-03.2b |
| H7 | Valores por defecto contrarios a ADR-0002 (`ENABLE_TSA=false`, `TSA_POLICY=fallback`, DigiCert), y una guía de IT que se contradice. | `settings.py:70`, `:77`, `:306`; `config-schema.ts:104`; `docker-compose.yml:71`, `:138-141`; `docs/IT_DEPLOYMENT_GUIDE.md:13` | T-03.2a, T-03.2b |
| H8 | **La prueba de integración con toxiproxy usa la TSA real de DigiCert**, contra AGENTS.md («Prohibido… llamar a servicios externos reales (TSA…) desde tests»). No se ejecuta en la CI. | `python-pdf-engine/docker-compose.test.yml:2`, `:34`, `:40`; `tests/integration/test_integration.py:15-16`; `.github/workflows/ci.yml:119-120` | T-03.2 (criterio de aceptación con toxiproxy) |
| H9 | `/api/pdf/sign` no devuelve `X-Pades-Level`. | `main.py:580-588` | T-03.1 |
| H10 | La renovación sobrescribe el PDF y solo conserva las huellas anteriores. Solo selecciona documentos con `padesLevel = 'B-LTA'`, y `archiveExpiresAt` solo se rellena en B-LTA. | `archive-renewal.service.ts:84-85`, `:90-112`, `:135`; `main.py:290-291` | T-03.3b |
| H11 | No hay CRL: ni opción en el motor ni CRL en la PKI de prueba. | `tests/pki/README.md:29` | T-03.1 |
| H12 | En B-T no se valida la cadena del certificado de la TSA al sellar. | `main.py:226` | T-03.4 |

## 7. Impacto en las órdenes de PD-03

No se editan las órdenes del plan (`docs/PLAN_REMEDIACION.md:284-293`, `:821-829`). Lo que sigue es lo que cada
tarea encontrará al empezar.

### T-03.1 · Sellado B-LT (`pdf-pades-python`)

- **Hecho:**
  - el camino B-LTA ya reúne la información de validación con un `ValidationContext` (`main.py:181-196`);
  - existen `PADES_LEVEL`, `PADES_ALLOW_FETCHING` y `PADES_TRUST_ROOTS_FILE`, validadas al arrancar (`settings.py:303-328`);
  - `tests/pki` ya da OCSP local y `fetcher_backend()` para pruebas sin red real;
  - `test_pades_lta.py` cubre DSS, sello de archivo y renovación.
- **Ajustar:**
  - añadir `B-LT` a `PADES_LEVEL` (`settings.py:69`, `:191`) con `embed_validation_info=True` y `use_pades_lta=False`,
    separando los dos indicadores, que hoy van atados a `lta` (`main.py:218-226`). `B-LT` debe ser el valor por
    defecto en producción (`docs/PLAN_REMEDIACION.md:724`);
  - en B-LT y B-LTA, revocación obligatoria (`hard-fail` o `require`, no `soft-fail`, `main.py:195`). Si no se reúne,
    error, no caída silenciosa a B-T (`main.py:258-262`). Si no, el nivel anunciado sigue siendo falso (H1, H2);
  - no confiar automáticamente en raíces autofirmadas del `.p12` (`main.py:188-190`); las raíces deben venir de la
    configuración;
  - permitir inyectar `fetchers` en `build_validation_context`, para las pruebas y para las CRL precargadas;
  - CRL desde `volumes/engine-cert/crl/`: en el contenedor es `/app/cert/crl` (`docker-compose.yml:161`, montado en
    solo lectura);
  - el backend solo reconoce `B-B`, `B-T` y `B-LTA` (`tsa.service.ts:69`): hace falta un cambio coordinado con
    `backend-node`, que queda fuera del ámbito de esta tarea;
  - **ADR-0002:** las raíces de confianza tienen que incluir las de las dos TSA cualificadas, y el DSS debe llevar la
    revocación del certificado de la TSA que haya sellado, sea la principal o la de respaldo.
- **Falta:**
  - CRL en `tests/pki` (spec y generador, con `generate.py --check`): hoy no existen;
  - `X-Pades-Level` en `/api/pdf/sign`;
  - presupuesto de tiempo: dos sellos de TSA más las descargas OCSP tienen que caber en los 15 s del backend
    (`engine-client.ts:13`);
  - criterio de aceptación: el PDF debe validar como B-LT **sin red** (la prueba de la sección 5 sirve de modelo).

### T-03.2a · Señal de TSA no disponible en el motor (`pdf-pades-python`)

- **Hecho:**
  - `X-Timestamp-Status` (`main.py:137-140`), `is_tsa_failure` (`main.py:143-152`) y el 503 con `strict`
    (`main.py:268-276`).
- **Ajustar (ADR-0002):**
  - `TSA_URLS` como lista ordenada, de al menos 2 en producción (`docs/PLAN_REMEDIACION.md:726`), en lugar de
    `TSA_URL` (`settings.py:307`), con paso a la siguiente si una falla;
  - quitar DigiCert como valor por defecto (`settings.py:70`, `docker-compose.yml:139`, `.env.example:31`);
  - `TSA_REQUIRED=true` en producción, lo que elimina el camino `fallback` (`main.py:277-280`). `fallback` queda solo
    para desarrollo y demo (ADR-0002, decisión 2);
  - una señal propia para «ninguna TSA responde», distinta del 503 por falta de certificado (`main.py:119-125`), por
    ejemplo `application/problem+json` con `type` `/errors/tsa-unavailable` (`docs/PLAN_REMEDIACION.md:709`);
  - credenciales por TSA (Basic, con `auth` de `HTTPTimeStamper`, o certificado de cliente con una `session` propia)
    como Docker secrets;
  - confianza TLS configurable, no solo certifi (`main.py:134`);
  - tiempo de espera configurable, y el número de TSA por su tiempo de espera debe caber en el tiempo de espera del
    backend.
- **Falta:**
  - estado de la TSA en `/health` (`main.py:776-785`) para la alerta a IT;
  - pruebas con dos TSA locales: hoy hay una TSA por `PkiServices`, pero se pueden levantar dos instancias.

### T-03.2b · Estado pendiente de sello y reintentos (`backend-node`, Esquema: Sí)

- **Hecho:**
  - lectura de `TSA_POLICY` (`config-schema.ts:104`, `:169`) y auditoría `TSA_UNAVAILABLE`
    (`signature.service.ts:216-223`);
  - aviso `warning` al SIEM (`siem.service.ts:24`);
  - un patrón de trabajo programado con cortes por fallos seguidos (`archive-renewal.service.ts:133-184`).
- **Ajustar (ADR-0002):**
  - `TSA_REQUIRED` sustituye a `TSA_POLICY` (`docs/PLAN_REMEDIACION.md:756`);
  - el estado `PENDIENTE_SELLO_TIEMPO` se añade en `documentState.ts`. Ese archivo dice que un estado nuevo exige un
    ADR (`documentState.ts:21-24`), y ADR-0009 lo deja para T-03.2b sin decidir el detalle
    (`docs/adr/0009-maquina-de-estados-estado-real.md:92-93`). **Hay que confirmar si basta ADR-0009 o hace falta un
    ADR nuevo antes de empezar**;
  - **diseño sin decidir:** hoy, con `strict`, no se guarda nada firmado (503 antes de `SIGN`). Para «firmado,
    pendiente de sello» hay dos opciones, y la elección es una decisión de diseño, posiblemente un ADR:
    - (a) conservar las entradas del aplanado (elementos, evidencias, vector biométrico cifrado) y repetir
      `/api/pdf/flatten` en cada reintento. Obliga a custodiar el vector entre intentos;
    - (b) sellar ya en B-B, sin entregarlo, y completar después con un sello de tiempo. ETSI EN 319 142-1 admite un
      sello de documento como sello del nivel T, pero la hora probada sería la del reintento. Habría que validarlo
      jurídicamente.
- **Falta:**
  - migración (una, reversible);
  - retroceso exponencial de 1 min a 1 h;
  - alerta a IT a los 30 min;
  - prueba de integración con toxiproxy que corte **la TSA local de `tests/pki`**, no DigiCert (H8).

### T-03.2c · Aviso de sello pendiente en la tablet (`frontend-pwa`)

- **Hecho:** solo el texto de `/verificar` para `UNAVAILABLE` (`frontend-tablet/src/lib/verification.ts:82`).
- **Ajustar:** en producción ya no habrá documentos sellados sin sello de tiempo (ADR-0002), así que ese texto queda
  para documentos antiguos y para demo.
- **Falta:** todo el aviso «firmado, pendiente de sello de tiempo» en el flujo de firma, cuando exista el estado de
  T-03.2b.

### T-03.3a · Endpoint de ampliación LTA (`pdf-pades-python`)

- **Hecho, casi entero:**
  - `POST /api/pdf/renew-archive-timestamp` (`main.py:591-636`) añade el DSS actualizado y un `/DocTimeStamp` con
    `update_archival_timestamp_chain`, comprueba que la revisión sea incremental (`main.py:630-631`) y devuelve
    `X-Archive-Expires`;
  - pruebas en `test_pades_lta.py:80-96`.
- **Ajustar:**
  - el nombre: el plan dice `POST /pdf/extend-lta` (`docs/PLAN_REMEDIACION.md:704`). Hay que decidir si se renombra
    o se crea un alias; el backend ya llama al nombre actual (`archive-renewal.service.ts:39`);
  - usar `TSA_URLS` con paso a la siguiente (ADR-0002);
  - hacer obligatorio `PADES_TRUST_ROOTS_FILE`, para no depender del almacén del sistema (`main.py:186`, `:192`);
  - revocación obligatoria al refrescar el DSS;
  - aceptar como entrada documentos B-LT, que todavía no tienen `/DocTimeStamp`;
  - la comprobación de tamaño se hace después de leer todo el archivo (`main.py:607-609`).
- **Falta:**
  - el criterio de aceptación pide un certificado de TSA de prueba **a punto de caducar**. El de `tests/pki` vale
    hasta 2036 (`X-Archive-Expires` de la sección 5), así que hace falta una entidad TSA de vida corta en
    `tests/pki/clinicsign_test_pki/spec.py`.

### T-03.3b · Trabajo diario de ampliación LTA (`backend-node`, Esquema: Sí)

- **Hecho:**
  - trabajo diario a las 4:30 (`backend/src/services/cron.service.ts:173-175`) con `PADES_RENEW_BEFORE_DAYS=180`
    (`config-schema.ts:90`, `:146`), los más urgentes primero (`archive-renewal.service.ts:133-184`);
  - auditoría `ARCHIVE_TIMESTAMP_RENEWED` (`archive-renewal.service.ts:98-104`);
  - comprobación de revisión incremental (`:76-79`) y de huella (`:56-59`).
- **Ajustar:**
  - «conservando las anteriores»: hoy se sobrescribe el archivo (`:90-112`) y solo se guardan las huellas
    anteriores (`:84-85`). Hacen falta versiones guardadas, con su esquema;
  - la selección solo toma `padesLevel = 'B-LTA'` (`:135`). Con B-LT por defecto, la primera ampliación de un B-LT
    también tiene que entrar, y para esos documentos `archiveExpiresAt` sería `null` (`main.py:290-291`): hay que
    tomar la caducidad del certificado de la TSA del **sello de firma**;
  - adaptar el endpoint si T-03.3a lo renombra.
- **Falta:** la prueba con una TSA a punto de caducar, de punta a punta.

### T-03.4 · Autovalidación tras sellar (`pdf-pades-python`)

- **Hecho:** nada más que `/ByteRange` (`main.py:287-289`) y la firma de prueba de `validate-cert`
  (`main.py:683-690`).
- **Ajustar:**
  - validar con pyHanko tras cada sellado o ampliación, con las raíces configuradas (H3), revocación obligatoria y
    nivel exigido (B-LT o B-LTA según `PADES_LEVEL`);
  - un certificado revocado tiene que dar error y no B-T (H1);
  - comprobar también la cadena de la TSA (H12) y, por ADR-0002, que la TSA sea una de las configuradas. pyHanko
    tiene comprobación de cualificación contra la EUTL (`--require-qualified` en la CLI), que no se puede usar con la
    PKI de prueba y debería ser configurable;
  - el estado `ERROR_SELLADO` lo pone el backend, con la misma cuestión de ADR que T-03.2b; el Anexo A pide «sellado
    y validado como B-LT» (`docs/PLAN_REMEDIACION.md:616`).
- **Falta:**
  - formato del informe JSON y su almacenamiento junto al documento (backend);
  - presupuesto de tiempo: validar añade descargas OCSP si no se reutiliza lo ya reunido.

### T-03.5 · Firma con HSM o PKCS#11 (`pdf-pades-python`, revisión H)

- **Hecho:**
  - `.p12` con la contraseña por Docker secret (`ENGINE_CERT_PASSWORD_FILE`, `settings.py:99-112`,
    `docker-compose.yml:148`);
  - `.p12` de departamento con la contraseña cifrada en la BD
    (`backend/src/controllers/certificate.controller.ts:59-63`).
  - Nada de PKCS#11.
- **Ajustar (ADR-0003):**
  - `SIGNER_BACKEND=p12|pkcs11`, con el PIN siempre como Docker secret (`PKCS11_PIN_FILE`,
    `docs/PLAN_REMEDIACION.md:728`);
  - los tipos están atados a `signers.SimpleSigner` (`main.py:104`, `:214`, `:232-234`; `settings.py:440`, `:470`)
    y hay que generalizarlos a `signers.Signer`;
  - `build_validation_context` usa `signer.cert_registry` (`main.py:188`), que `PKCS11Signer` también tiene;
  - hay que decidir cómo convive el HSM con el `.p12` por departamento que llega en cada petición (`main.py:107-110`,
    `tsa.service.ts:164-189`): ADR-0003 deja pendiente el número de departamentos y si cada uno tiene su clave;
  - aclarar «cifrado en reposo»: hoy `uploads/certs/<tenant>.p12` (`certificate.controller.ts:49`) solo lo protege
    su propia contraseña PKCS#12, guardada cifrada. La contraseña viaja en claro por la red interna en cada sellado
    (`tsa.service.ts:186`).
- **Falta:**
  - token simulado (SoftHSM) en las pruebas (ADR-0003, decisión 3), que es una dependencia nueva que hay que
    justificar en la PR (`python-pkcs11` a través de `pyhanko[pkcs11]`, y `softhsm2` en la CI);
  - concurrencia de sesiones del token con uvicorn.
