# PKI de prueba compartida (tests/pki/)

> **SOLO PRUEBAS · SIN VALIDEZ LEGAL.** Todas las claves privadas de `generated/keys/` son públicas por estar
> en este repositorio. Nunca se usan fuera de los tests: ni en despliegues, ni en el modo demo, ni en
> `ENGINE_CERT_FILE`, ni en la CA interna real (PD-06). Todos los certificados llevan
> `O=ClinicSign PRUEBAS - SIN VALIDEZ LEGAL` y sus URL apuntan al dominio reservado `pki.clinicsign.test`
> (RFC 6761), que no existe fuera de los tests.

Una sola PKI para todos los tests (pytest del motor, jest del backend y, más adelante, agente y E2E), para que
nadie se fabrique la suya.

## Qué contiene

```
root-ca ─┬─ intermediate-ca ─┬─ department-seal          sello PAdES del departamento
         │                   ├─ department-seal-revoked  igual, pero el OCSP lo da por revocado
         │                   ├─ tls-server               TLS de servidor: localhost, clinicsign.test,
         │                   │                           *.clinicsign.test, 127.0.0.1, ::1
         │                   ├─ tsa                      TSA RFC 3161 (EKU timeStamping crítico)
         │                   └─ ocsp-responder           respondedor OCSP delegado (id-pkix-ocsp-nocheck)
         └─ agents-ca ─────── agent-client               certificado de cliente de un agente de ejemplo
```

- RSA 3072 y sha256WithRSAEncryption en todos. Vigencia fija: desde 2026-01-01; raíz hasta 2046, CA
  intermedia y de agentes hasta 2041, certificados finales hasta 2036.
- Los certificados no raíz llevan AIA: OCSP en `http://pki.clinicsign.test/ocsp/<ca>` y caIssuers en
  `http://pki.clinicsign.test/certs/<ca>.cer`. Las respuestas OCSP de la CA intermedia las firma
  `ocsp-responder`; las de la raíz y la CA de agentes, la propia CA.
- No hay CRL: la revocación se comprueba solo por OCSP.

## Archivos

| Ruta | Contenido |
| --- | --- |
| `generate.py` | Generador (CLI). Solo necesita `cryptography`. |
| `clinicsign_test_pki/spec.py` | Definición de la PKI: nombres, series, fechas, perfiles, revocaciones. |
| `clinicsign_test_pki/generator.py` | Construcción de certificados con `cryptography`. |
| `clinicsign_test_pki/loader.py` | `SharedPki`: lectura para pytest (cryptography, asn1crypto y pyHanko). |
| `clinicsign_test_pki/services.py` | TSA RFC 3161 y respondedor OCSP RFC 6960 locales (HTTP o HTTPS en 127.0.0.1). |
| `clinicsign_test_pki/pytest_plugin.py` | Fixtures de pytest. |
| `generated/manifest.json` | Índice de entidades: archivos, emisor, serie, vigencia, URL OCSP, revocación. |
| `generated/certs/<n>.pem` | Certificado de cada entidad. |
| `generated/chains/<n>.pem` | Certificado + CA intermedias, sin la raíz (para TLS y firmantes). |
| `generated/keys/<n>.key` | Clave privada PKCS#8 sin cifrar. **SOLO PRUEBAS.** |
| `generated/trust-roots.pem` | La raíz de prueba (única ancla de confianza). |

### Por qué se versionan las claves privadas

1. `cryptography` no puede derivar claves RSA de forma determinista y la TSA de pyHanko (`DummyTimeStamper`)
   solo admite RSA: sin versionar las claves, cada ejecución daría una PKI distinta.
2. Los tests de Node (jest) leen los mismos archivos y el job del backend en la CI no tiene Python con
   `cryptography`; además, PD-05 y PD-06 necesitarán en Node las claves de `tls-server` y `agents-ca`.

Con las claves fijas, todo lo demás es determinista: `python tests/pki/generate.py --check` regenera en un
directorio temporal y compara byte a byte, y el test `test_shared_pki.py` del motor hace lo mismo en la CI.

La raíz del repositorio ignora `*.pem` y `*.key`; `tests/pki/.gitignore` reincluye solo
`generated/{certs,chains}/*.pem`, `generated/keys/*.key` y `generated/trust-roots.pem`. Como eso dejaría entrar
en git cualquier clave copiada en `generated/keys/`, `--check` también marca como «(sobra)» todo archivo de
`generated/` que el generador no produce (en keys/, solo vale `<entidad de spec.py>.key`), y falla.

## Uso

### Regenerar

```bash
pip install -r python-pdf-engine/requirements.txt   # trae cryptography
python tests/pki/generate.py            # tras cambiar spec.py: mismos archivos de claves, certificados nuevos
python tests/pki/generate.py --check    # ¿lo versionado coincide con el generador?
python tests/pki/generate.py --new-keys # rotar TODAS las claves (solo si hace falta de verdad)
```

El test de vigencia falla cuando a algún certificado le queda menos de un año: entonces se mueven las fechas
de `spec.py`, se regenera y se hace commit.

### pytest (motor PDF)

`python-pdf-engine/tests/conftest.py` añade `tests/pki/` al `sys.path` y registra las fixtures:

| Fixture | Ámbito | Qué da |
| --- | --- | --- |
| `shared_pki` | sesión | `SharedPki`: `cert(n)`, `key(n)`, `asn1_cert(n)`, `chain(n)`, `signer(n)`, `pkcs12(n, pwd)`, `timestamper()`, `validation_context()` |
| `pki_services` | sesión | `PkiServices` (HTTP) en marcha: `tsa_url`, `url_for()`, `fetcher_backend()`, `pyhanko_http_timestamper()`, `timestamper_client()`, `fetch_ocsp(n)`, `post()`, `hits` |
| `pki_seal_signer` | sesión | firmante pyHanko de `department-seal` con su cadena |
| `pki_timestamper` | sesión | TSA en proceso (`DummyTimeStamper`) con el certificado `tsa` |
| `pki_trust_roots_file` | sesión | ruta de `trust-roots.pem` (p. ej. para `PADES_TRUST_ROOTS_FILE`) |

Validar con revocación por OCSP contra el respondedor local:

```python
vc = shared_pki.validation_context(allow_fetching=True, revocation_mode="hard-fail",
                                   fetcher_backend=pki_services.fetcher_backend())
```

`fetcher_backend()` reescribe las URL `http://pki.clinicsign.test/...` al servidor local y rechaza cualquier
otra: un test nunca consulta un OCSP real.

TSA por HTTPS (como exige el motor), con el mismo cliente que usa el motor: `with PkiServices(shared_pki,
tls=True) as s:` y `monkeypatch.setattr(main, "build_timestamper", s.pyhanko_http_timestamper)`. Devuelve un
`HTTPTimeStamper` de pyHanko que confía solo en la raíz de prueba mediante su parámetro público `session`
(pyHanko 0.38): una `LazySession` que crea `aiohttp.ClientSession(connector=aiohttp.TCPConnector(
ssl=ssl.create_default_context(cafile=...)))`. La sesión se crea perezosamente porque aiohttp 3.14 exige un
bucle de asyncio en marcha y `sign_pdf` abre el suyo con `asyncio.run`: pasar una `ClientSession` construida
fuera del bucle da `RuntimeError: no running event loop`. Sin `session`, `HTTPTimeStamper` confía en el bundle
de certifi (ni en el almacén del sistema ni en esta raíz). `PkiServices.stop()` cierra las sesiones.
`timestamper_client()` es un transporte alternativo con urllib (pyHanko arma y comprueba la petición).

Ejemplos completos en `python-pdf-engine/tests/test_shared_pki.py` y `test_pades_lta.py`.

### jest (backend)

`backend/src/__tests__/test-pki.ts`:

```ts
import { loadTestPki } from './test-pki';   // desde un test de backend/src/__tests__/
const pki = loadTestPki();
pki.certificate('department-seal');      // X509Certificate de node:crypto
pki.privateKey('tls-server');            // KeyObject
pki.tlsServerOptions();                  // { key, cert (con la intermedia), ca } para https.createServer
```

También `certificatePem`, `privateKeyPem`, `chainPem`, `chain`, `trustRootsPem`, `entity` (datos del
manifiesto) y `tlsClientOptions('agent-client')` para mTLS. La ruta se puede cambiar con
`CLINICSIGN_TEST_PKI_DIR`. Ejemplos en `backend/src/__tests__/test-pki.test.ts`.

## Servicios TSA y OCSP: por qué en proceso y no en Docker

`PkiServices` arranca un `ThreadingHTTPServer` de la biblioteca estándar en 127.0.0.1 (puerto libre) con:

- `POST /tsa` (`application/timestamp-query`): `DummyTimeStamper` de pyHanko firma el TSTInfo.
- `POST /ocsp/<ca>` (`application/ocsp-request`): respuesta construida y firmada con
  `cryptography.x509.ocsp` (good, revoked o unknown; nonce devuelto si la petición lo trae).
- `GET /certs/<ca>.cer`: el certificado DER de la CA (caIssuers).

Se eligió así frente a un `docker-compose.test.yml` porque la CI del motor no levanta Docker, arranca en
milisegundos, cada sesión de pytest tiene su propio puerto (sin colisiones entre ejecuciones en paralelo) y no
añade dependencias: pyHanko y cryptography ya están en `python-pdf-engine/requirements.txt`. pyHanko no trae
respondedor OCSP; certomancer sí, pero sería una dependencia nueva para lo que resuelven ~100 líneas sobre
`cryptography`.
