# Auditoría de licencias de las dependencias (T-00.5)

Fecha: 2026-11-28 · Estado: **borrador técnico pendiente de revisión humana** · Responsable de validar: asesoría jurídica y DPD

> Este informe es un inventario técnico y una estimación de esfuerzo. **No es un dictamen legal.** Las conclusiones sobre
> qué obligaciones nacen de cada licencia (sobre todo AGPL-3.0 al distribuir a hospitales) las debe confirmar asesoría
> jurídica. Los apartados marcados con **[VALIDAR]** requieren una decisión o confirmación de una persona.

> **Actualización del 2026-11-29: PyMuPDF retirado (ADR-0008, salida B).** El motor dibuja con reportlab (BSD) y pypdf
> (BSD-3), con Pillow (MIT-CMU) para leer las firmas PNG; la herramienta del custodio lee los adjuntos con pypdf; los tests
> usan pypdfium2 (Apache-2.0/BSD). Ya no hay copyleft fuerte en producción y la CI falla si vuelve a entrar.

## 1. Resumen ejecutivo

| Hallazgo | Componente | Gravedad | Acción |
| --- | --- | --- | --- |
| `certifi` (MPL-2.0, copyleft débil) | `python-pdf-engine`, `tools/biometric-escrow` | Baja | Se redistribuye sin modificar; confirmar **[VALIDAR]** |
| `lightningcss` (MPL-2.0, copyleft débil) | `frontend-tablet`, solo desarrollo | Informativa | No se distribuye (herramienta de compilación) |
| `caniuse-lite` (CC-BY-4.0, datos) | `backend` y `frontend-tablet`, solo desarrollo | Informativa | No se distribuye |
| El propio producto no declara licencia | todos | Media | Ver sección 6 |

**Copyleft fuerte (GPL, AGPL, SSPL) en producción: ninguno desde el 2026-11-29** (antes, solo PyMuPDF). En dependencias de
desarrollo no hay copyleft fuerte.
**No hay LGPL ni EPL** en ningún inventario (producción o desarrollo) de los Node ni de los Python revisados.

## 2. Alcance y método

Componentes revisados (los que se distribuyen) y cómo se obtuvo cada inventario:

| Componente | Ecosistema | Herramienta | Dependencias de producción | De desarrollo |
| --- | --- | --- | --- | --- |
| `backend/` | npm | `license-checker-rseidelsohn` 4.3.0 | 147 | 520 |
| `frontend-tablet/` | npm | ídem | 63 | 250 |
| `windows-agent/` | npm | ídem | 72 | 113 |
| `python-pdf-engine/` | pip | `pip-licenses` 5.5.5 sobre `requirements.txt` instalado en un venv limpio | 55 | n/a (no hay requirements de desarrollo) |
| `tools/biometric-escrow/` | pip | ídem, sobre `requirements.txt` (sin `requirements-dev.txt`) | 32 | pytest (solo tests; sin copyleft) |
| `sdk/typescript/` | npm | revisión manual de `package.json` | 0 | 0 |
| `sdk/dotnet/ClinicSign.Client/` | NuGet | revisión manual del `.csproj` (sin `PackageReference`) | 0 | 0 |

Inventario completo, una fila por paquete: [`docs/licencias/inventario.csv`](licencias/inventario.csv) (columnas
componente, ámbito, paquete, versión, licencia, estado). Se regenera con `scripts/check-licenses.sh <componente> <ámbito> <csv>`.

Límites del método **[VALIDAR]**:

- Los inventarios se generaron en Linux x64 con Node 22 y Python 3.13 (la imagen del motor usa Python 3.11: ver
  `python-pdf-engine/Dockerfile:1`). Los paquetes opcionales de otra plataforma (por ejemplo, binarios de Windows o macOS
  de las herramientas de compilación) no aparecen. El ejecutable del agente se compila en Windows con `pkg`
  (`windows-agent/package.json`, script `build:exe`), que además **incrusta el runtime de Node.js (MIT)** en el `.exe`.
- Las herramientas leen los metadatos que declara cada paquete; no analizan el código ni los avisos incluidos. Un
  paquete puede declarar mal su licencia.
- No se han revisado las imágenes base de Docker (`python:3.11-slim`, `node:22-slim`, nginx) ni los paquetes del sistema
  que instalan los Dockerfile (`build-essential` en `python-pdf-engine/Dockerfile`; `openssl` y `cups-client` en
  `backend/Dockerfile`). Contienen software GPL/LGPL habitual de una distribución Linux. Si se entregan imágenes a los
  hospitales hay que revisarlas (SBOM de la imagen, p. ej. con `syft`).
- No se han revisado `e2e-tests/` ni los scripts (no se distribuyen al hospital).

## 3. Inventario resumido por componente y licencia

Las licencias compuestas (`A OR B`) se pueden cumplir con cualquiera de las dos; `A AND B` exige ambas.

### 3.1 `backend/`

| Ámbito | Licencia | Paquetes |
| --- | --- | --- |
| Producción (147) | MIT | 128 |
| | Apache-2.0 | 10 |
| | ISC | 5 |
| | BSD-3-Clause | 3 |
| | BSD-2-Clause | 1 |
| Desarrollo (520) | MIT 407, ISC 42, Apache-2.0 29, BSD-3-Clause 17, BSD-2-Clause 9, BlueOak-1.0.0 8, `(MIT OR CC0-1.0)` 2, Python-2.0 1 (`argparse`), CC-BY-4.0 1 (`caniuse-lite`, datos), `(MIT OR WTFPL)` 1, `(MIT AND Zlib)` 1, `(BSD-2-Clause OR MIT OR Apache-2.0)` 1, 0BSD 1 | |

### 3.2 `frontend-tablet/`

| Ámbito | Licencia | Paquetes |
| --- | --- | --- |
| Producción (63) | MIT | 58 |
| | Apache-2.0 (`pdfjs-dist`, `react-pdf` y otro) | 3 |
| | ISC | 1 |
| | 0BSD (`tslib`) | 1 |
| Desarrollo (250) | MIT 193, Apache-2.0 19, ISC 14, BSD-2-Clause 8, **MPL-2.0 6** (`lightningcss` y sus binarios nativos; copyleft débil), BSD-3-Clause 3, MIT-0 2, BlueOak-1.0.0 2, Python-2.0 1, CC-BY-4.0 1, CC0-1.0 1 | |

Nota (2026-11-29): la tablet ya no carga Inter ni JetBrains Mono desde `fonts.googleapis.com`: usa las fuentes del
sistema. No se distribuye ninguna fuente, así que no hay aviso OFL que incluir, y ninguna tablet contacta con Google.

### 3.3 `windows-agent/`

| Ámbito | Licencia | Paquetes |
| --- | --- | --- |
| Producción (72) | MIT | 69 |
| | ISC | 3 (más el propio agente, excluido del recuento) |
| Desarrollo (113) | MIT 82, ISC 13, Apache-2.0 10, BlueOak-1.0.0 4, BSD-3-Clause 2, `(MIT OR WTFPL)` 1, `(BSD-2-Clause OR MIT OR Apache-2.0)` 1, BSD-2-Clause 1 | |

**Impresora virtual (ADR-0015):** el agente usa **bioPDF** (versión comercial de Bullzip), que **no forma parte del
producto**: cada hospital compra su licencia y la instala su IT, junto con el Ghostscript que bioPDF necesita (licencia
GNU). ClinicSign no redistribuye ni bioPDF ni Ghostscript; el MSI del agente solo configura la cola si bioPDF ya está.

### 3.4 `python-pdf-engine/` (55 paquetes de producción, con las transitivas)

Recuento de `docs/licencias/inventario.csv` tras retirar PyMuPDF (ADR-0008).

| Licencia (como la declara el paquete) | Paquetes |
| --- | --- |
| MIT / MIT License / MIT-0 | 23 |
| BSD-3-Clause / 3-Clause BSD / BSD License | 14 |
| Apache-2.0 / Apache Software License | 9 |
| Combinaciones permisivas (`Apache-2.0 OR BSD-3-Clause`, `Apache-2.0 OR BSD-2-Clause`, `Apache-2.0 AND MIT`, `Apache ...; MIT ...`, `BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0`) | 5 |
| PSF-2.0 / Python Software Foundation License | 2 |
| MIT-CMU (`pillow`) | 1 |
| **MPL-2.0** (`certifi`) | 1 |

### 3.5 `tools/biometric-escrow/` (30 paquetes de producción)

Es un subconjunto del motor (mismas versiones: `cryptography`, `pypdf`, `pyhanko`, `pyhanko-certvalidator` y sus
transitivas; ver `tools/biometric-escrow/requirements.txt`). MIT 11, BSD 7, Apache 6, combinaciones permisivas 4, PSF 1
y `certifi` (MPL-2.0) 1: el único hallazgo es `certifi`.

### 3.5 bis SDK

`sdk/typescript` y `sdk/dotnet/ClinicSign.Client` no tienen dependencias externas (`sdk/typescript/package.json`, `ClinicSign.Client.csproj`),
y la CI falla si se añade alguna sin ampliar este chequeo. El SDK de TypeScript declara `"license": "UNLICENSED"` y el de .NET no
declara licencia: la licencia con la que se entregan a los integradores es una decisión comercial **[VALIDAR]**.

### 3.6 Herramientas externas de prueba que no son dependencias (T-00.9)

Las pruebas de carga de `e2e-tests/load/` usan **k6** (Grafana Labs), con licencia **AGPL-3.0**. No es una dependencia de ningún
paquete del repositorio (no está en ningún `package.json` ni `requirements.txt`), no se instala con el producto, no se incluye en
ninguna imagen Docker ni se entrega a los hospitales: quien lanza las pruebas lo obtiene por su cuenta (binario oficial o la
imagen `grafana/k6` de Docker, que `e2e-tests/load/run.sh` usa si no hay `k6` en el `PATH`). Los scripts de `e2e-tests/load/`
son código propio que k6 interpreta; no enlazan con k6 ni lo modifican. Por eso el chequeo de licencias de la CI (sección 5), que
solo mira dependencias de los paquetes, no lo incluye. **[VALIDAR]** que asesoría jurídica esté de acuerdo en que usar k6 como
herramienta interna, sin modificarlo ni distribuirlo, no genera obligaciones AGPL para el producto.

## 4. PyMuPDF (AGPL-3.0): resuelto

El motor y la herramienta del custodio usaban PyMuPDF (AGPL-3.0 o licencia comercial de Artifex). Se comparó comprar la
licencia comercial (salida A) con sustituirlo (salida B). **Decidido el 2026-11-29 (ADR-0008): salida B, aplicada.** El
motor dibuja con reportlab y pypdf, y la herramienta del custodio lee los adjuntos con pypdf. PyMuPDF ya no está en
ningún `requirements.txt` ni en la CI. El análisis completo está en el ADR-0008 y en el historial de git de este archivo.

## 5. Chequeo automático en la CI

- Job `licenses` en `.github/workflows/ci.yml`; lógica en `scripts/check-licenses.sh` y `scripts/licenses/check_licenses.py`;
  lista de permitidas y excepciones en `scripts/licenses/policy.json`.
- **Producción**: falla si algún paquete tiene una licencia que no esté en la lista de permitidas (MIT, MIT-0, ISC,
  BSD-2/3-Clause, 0BSD, Apache-2.0, Zlib, CC0-1.0, PSF-2.0, Python-2.0, BlueOak-1.0.0, Unlicense y, desde el ADR-0008,
  MIT-CMU por Pillow). En expresiones `OR` basta una alternativa permitida; en `AND` deben serlo todas. Una licencia
  desconocida falla.
- **Excepciones documentadas** (cada una ligada al paquete, al componente y al texto exacto de su licencia: si la licencia
  cambia, vuelve a fallar): solo `certifi` (MPL-2.0). Las de `pymupdf`, `pymupdf4llm` y `pymupdf_layout` se borraron al
  aplicar el ADR-0008.
- **Desarrollo**: falla solo con copyleft fuerte (GPL, AGPL, SSPL, EUPL, OSL, CPAL); el resto se avisa en el registro.
- **SDK**: falla si el SDK de TypeScript o el de .NET incorporan dependencias (aún no hay chequeo de licencias para ellas).
- Cambiar `policy.json` debe revisarlo asesoría jurídica **[VALIDAR]**.
- Las herramientas se fijan por versión (`license-checker-rseidelsohn@4.3.0`, `pip-licenses==5.5.5`) y se ejecutan con
  `npx` y `pip` dentro del job: no se añaden a ningún `package.json` ni `requirements.txt`.
- Ejecución local: `npm ci --ignore-scripts` en el componente y `scripts/check-licenses.sh backend producción`. Para Python,
  desde un venv con `requirements.txt` y `pip-licenses` instalados.

## 6. Otros puntos a decidir **[VALIDAR]**

1. **El repositorio no tiene archivo `LICENSE`** y ni `backend/package.json` ni `sdk/dotnet` declaran licencia
   (`backend/package.json` sin campo `license`, lo que `license-checker` muestra como `UNKNOWN`; `windows-agent/package.json`
   declara `ISC` y `sdk/typescript` `UNLICENSED`). Conviene una licencia propietaria coherente y declarada en todos.
2. **Avisos de terceros**: MIT, BSD, ISC y Apache-2.0 exigen conservar el aviso de copyright (Apache-2.0, además, el
   archivo `NOTICE`). Al distribuir el `.exe` del agente y la imagen del frontend (que empaqueta librerías en el JS) hay que
   incluir un fichero de avisos de terceros. Se puede generar con las mismas herramientas; pendiente como tarea.
3. **MPL-2.0** (`certifi`): obliga a ofrecer el código fuente de los archivos MPL
   que se modifiquen, no del resto del producto. Si no se modifican, la obligación es solo conservar el aviso.
4. **Imágenes Docker** (sección 2).
