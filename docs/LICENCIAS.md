# Auditoría de licencias de las dependencias (T-00.5)

Fecha: 2026-11-28 · Estado: **borrador técnico pendiente de revisión humana** · Responsable de validar: asesoría jurídica y DPD

> Este informe es un inventario técnico y una estimación de esfuerzo. **No es un dictamen legal.** Las conclusiones sobre
> qué obligaciones nacen de cada licencia (sobre todo AGPL-3.0 al distribuir a hospitales) las debe confirmar asesoría
> jurídica. Los apartados marcados con **[VALIDAR]** requieren una decisión o confirmación de una persona.

> **Actualización del 2026-11-29: PyMuPDF retirado (ADR-0008, salida B).** El motor dibuja con reportlab (BSD) y pypdf
> (BSD-3), con Pillow (MIT-CMU) para leer las firmas PNG; la herramienta del custodio lee los adjuntos con pypdf; los tests
> usan pypdfium2 (Apache-2.0/BSD). Ya no hay copyleft fuerte en producción y la CI falla si vuelve a entrar. La sección 4
> se conserva como registro del análisis que llevó a la decisión.

## 1. Resumen ejecutivo

| Hallazgo | Componente | Gravedad | Acción |
| --- | --- | --- | --- |
| ~~**PyMuPDF (AGPL-3.0 o licencia comercial de Artifex)**~~ | `python-pdf-engine`, `tools/biometric-escrow` | Resuelto | Sustituido por reportlab y pypdf (ADR-0008, 2026-11-29) |
| ~~`pymupdf4llm` y `pymupdf_layout` 2.0 sin metadatos de licencia~~ | `python-pdf-engine`, `tools/biometric-escrow` | Resuelto | Se fueron con PyMuPDF |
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
| `frontend-tablet/` | npm (`--legacy-peer-deps`) | ídem | 63 | 250 |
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

## 4. PyMuPDF (AGPL-3.0): el hallazgo principal

### 4.1 Qué se instala realmente

`python-pdf-engine/requirements.txt:3` y `tools/biometric-escrow/requirements.txt:6` fijan `PyMuPDF==2.0`. Parecía un
error, pero **es una versión real**: en un venv limpio, `pip install PyMuPDF==2.0` instala

- `pymupdf 2.0` (módulos `pymupdf` y `fitz`), que empaqueta MuPDF 1.28.5 (`pymupdf.version` → `('2.0', '1.28.5', None)`),
  con metadatos `License: Dual Licensed - GNU AFFERO GPL 3.0 or Artifex Commercial License`.
- Y, **como dependencias obligatorias**, `pymupdf-layout 2.0` y `pymupdf4llm 2.0` (paquetes vacíos, solo existen para evitar un
  fallo de pip al actualizar desde 1.x, según su propio `METADATA`; el código de ambos ya va dentro de `pymupdf` 2.x), más
  `onnxruntime`, `numpy`, `networkx`, `psutil`, `pyyaml`, `tabulate`, `flatbuffers` y `protobuf`.

Consecuencias que no estaban en el plan:

1. PyMuPDF 2.x añade unos 116 MB de paquete y 74 MB de `onnxruntime` (modelos ONNX de análisis de maquetación) **que el
   motor no usa**: solo abre, dibuja y adjunta archivos (ver 4.3). Aumenta superficie de ataque, tamaño de imagen y
   dependencias que auditar sin aportar nada.
2. Los modelos `.onnx` del paquete (`pymupdf/layout/resources/onnx/`) llegan bajo la misma licencia dual del paquete
   (el `COPYING` solo dice «Dual Licensed - GNU AFFERO GPL 3.0 or Artifex Commercial License»). **[VALIDAR]** con Artifex
   si la licencia comercial los cubre.
3. `docs/SECURITY_AUDIT.md` (H8) menciona «PyMuPDF 2.0» como actualización de seguridad: coherente con lo anterior. Si se
   mantiene PyMuPDF, una alternativa menor es fijar la última 1.x (sin layout ni onnxruntime), pero **no cambia la licencia**.

### 4.2 Por qué importa **[VALIDAR]**

AGPL-3.0 es copyleft fuerte y, a diferencia de GPL, también se activa al ofrecer el software como servicio por red (§13).
El motor es un servicio HTTP (FastAPI) que ClinicSign entrega a cada hospital en una imagen Docker. En términos generales
(**lo debe confirmar asesoría jurídica**):

- Al entregar el motor al hospital se «transmite» la obra: habría que ofrecer a quien la recibe el código fuente
  correspondiente completo del motor (`main.py`, `pdf_*.py`...) bajo AGPL, y esa parte no podría quedar cerrada.
- El plan trata ClinicSign como producto comercial cerrado (`docs/PLAN_REMEDIACION.md:731`), lo que no encaja con AGPL
  sin licencia comercial.
- `tools/biometric-escrow` se entrega a los custodios y también depende de PyMuPDF (`escrow.py:331-334`).
- Que el backend Node hable con el motor solo por HTTP ayuda a argumentar que el backend no es obra derivada, pero no
  exime al propio motor.

### 4.3 Dónde se usa (inventario de usos, para estimar la sustitución)

Todos los usos usan `import pymupdf as fitz`. No hay ningún renderizado a imagen (`get_pixmap`) ni extracción de texto en el
código de producción: solo abrir, dibujar, adjuntar archivos y guardar.

| Archivo y línea | Función de PyMuPDF | Para qué | Sustituto propuesto |
| --- | --- | --- | --- |
| `python-pdf-engine/main.py:496` | `fitz.open(stream=...)`, `doc.page_count` (497) | Abrir el PDF subido y contar páginas | `pikepdf.open` o `pypdf.PdfReader` (`len(pages)`) |
| `main.py:371-389` + `pdf_stamps.py:95-107` | `page.rect` | Tamaño de página para escalar coordenadas desde la plantilla (origen arriba a la izquierda) | `mediabox`/`cropbox` y `/Rotate`; **hay que reimplementar la conversión de coordenadas** (el PDF tiene el origen abajo a la izquierda) |
| `pdf_stamps.py:110-124` | `page.insert_image(rect, stream=png)` | Estampar la firma manuscrita (PNG con transparencia) | `reportlab` (`drawImage`, `mask='auto'`) generando una página de superposición y `pypdf`/`pikepdf` para fusionarla; `Pillow` para el PNG |
| `pdf_stamps.py:127-149`, `182-...`, `281-...`; `pdf_evidence.py:101,291`; `main.py:744,763` | `page.insert_text(point, text, fontsize, fontname="helv"/"hebo"/"cour", color)` | Texto de campos, pie de auditoría, código CSV, hoja de evidencias, rótulos | `reportlab` con las fuentes base-14 (Helvetica, Helvetica-Bold, Courier). Atención a las tildes y la `ñ` (codificación WinAnsi) |
| `pdf_stamps.py:152-179`; `main.py:762`; `pdf_evidence.py:99-100` | `page.draw_rect`, `page.draw_line` (con opacidad y guiones) | Casillas, tics, recuadros de firma, banda de «rechazado» | `reportlab` (`rect`, `line`, `setDash`, `setFillAlpha`) |
| `pdf_stamps.py:237-261` | `page.new_shape()`, `shape.draw_rect`, `finish`, `commit` | Dibujar el QR del código de verificación, módulo a módulo | `reportlab` (mismo bucle con `canvas.rect`) o `reportlab.graphics.barcode.qr` |
| `pdf_stamps.py:276` | `fitz.get_text_length(text, fontname="cour", fontsize)` | Recortar el texto de la URL al ancho disponible | `reportlab.pdfbase.pdfmetrics.stringWidth` |
| `pdf_evidence.py:86-102` | `fitz.Font("helv")`, `fitz.TextWriter(opacity)`, `write_text(morph=Matrix(angle))` | Marca de agua diagonal semitransparente «rechazado» | `reportlab` (`saveState`, `translate`, `rotate`, `setFillAlpha`) |
| `pdf_evidence.py:261-291`; `main.py:736-737` | `doc.new_page(width, height)`, `fitz.paper_rect("a4")`, `doc[-1].rect` | Añadir las páginas de evidencias y crear el documento de revocación desde cero | `reportlab` genera las páginas y `pypdf`/`pikepdf` las añade; A4 = 595×842 pt |
| `main.py:404` (y tests) | `doc.embfile_add(name, data, filename, desc)` | **Incrustar el sobre biométrico cifrado y el registro de evidencias** | `pikepdf.AttachedFileSpec` (`pdf.attachments[...]`) o `pypdf.PdfWriter.add_attachment` |
| `main.py:414` | `doc.save(buf, garbage=4, deflate=True, clean=True)` | Serializar y compactar antes del sellado PAdES | `pikepdf.Pdf.save(compress_streams=True, object_stream_mode=...)` |
| `main.py:765-766` | `doc.tobytes(garbage=4, deflate=True)` | Documento de revocación | ídem |
| `main.py:682-685` | `fitz.open()`, `new_page()`, `write()` | PDF en blanco para la prueba de firma del certificado | `pikepdf.new()` + página vacía |
| `main.py:778` | `fitz.version[0]` | Campo `pymupdf_version` de `/health`, que el backend lee en `backend/src/services/health.service.ts:69` | Cambiar el campo (p. ej. `pdf_library`) **y** el backend y sus tests (`f5-b1-b2-health-license.test.ts`); es un contrato entre servicios |
| `tools/biometric-escrow/escrow.py:331-336` | `fitz.open(stream)`, `embfile_names`, `embfile_get` | Leer los adjuntos del PDF firmado | `pikepdf` (`pdf.attachments`) o `pypdf` (`reader.attachments`) |
| Tests (`python-pdf-engine/tests/*`, `tools/biometric-escrow/tests/*`; unas 20 llamadas) | `get_text`, `get_drawings`, `embfile_*`, `open`, `new_page` | Comprobar el PDF resultante | `pypdf` (texto y adjuntos); **`pypdfium2` para renderizar y comprobar visualmente** el QR y la posición de los elementos (`get_drawings` no tiene equivalente) |

Discrepancia con el plan: la orden menciona `pypdfium2` «para renderizado», pero el motor **no renderiza**. En producción
`pypdfium2` no haría falta; solo sería útil en los tests, para sustituir `get_drawings` y validar el aspecto visual. Y
`pypdf`/`pikepdf` **no dibujan texto ni formas**: hace falta una tercera dependencia para ello (`reportlab`, BSD, o
escribir los operadores de contenido PDF a mano con `pikepdf`, lo que no se recomienda).

Licencias de las alternativas (comprobadas instalándolas, 2026-11-28; **[VALIDAR]**):

| Paquete | Versión probada | Licencia | Observaciones |
| --- | --- | --- | --- |
| `pypdf` | 7.2.0 | BSD-3-Clause | Python puro |
| `pikepdf` | 10.18.3 | **MPL-2.0** (copyleft débil, por archivo) | Envoltorio de qpdf (Apache-2.0). Usado como biblioteca sin modificarla, MPL-2.0 no contagia el resto del código; confirmar |
| `pypdfium2` | 5.15.2 | BSD-3-Clause o Apache-2.0 (más las de PDFium y bibliotecas empaquetadas: FreeType, libpng, zlib, ICU, etc., todas permisivas según `licenses/BUILD_LICENSES`) | Solo para tests |
| `reportlab` | 5.1.2 | BSD | Arrastra `Pillow` (MIT-CMU, permisiva; habría que añadirla a la lista de permitidas) y `charset-normalizer` (MIT) |

### 4.4 Salida A: licencia comercial de Artifex

- **Qué es**: comprar la licencia comercial de MuPDF/PyMuPDF a Artifex, que permite distribuir sin las obligaciones de AGPL.
  El precio y las condiciones **no son públicos** (se piden por cotización) y dependen del modelo de distribución (número
  de despliegues, OEM, SaaS). No se estima aquí un importe.
- **Esfuerzo técnico: mínimo** (menos de 1 día): no cambia el código. Solo documentar la licencia adquirida (nº de contrato,
  alcance) y retirar la excepción de `scripts/licenses/policy.json`.
  Opcional y recomendable: fijar PyMuPDF en una 1.x para no arrastrar `onnxruntime` y los modelos de layout.
- **Esfuerzo no técnico**: negociación y contratación (semanas, en la práctica), y revisión del contrato por asesoría
  jurídica. Hay que confirmar que cubre: (1) la imagen Docker entregada a cada hospital, (2) `tools/biometric-escrow`
  entregado a los custodios, (3) los modelos ONNX de la 2.x, (4) a todos los clientes futuros, y (5) qué pasa si Artifex
  cambia las condiciones o el producto se vende.
- **Riesgos**: coste recurrente, dependencia de un proveedor, y que sin contrato firmado el uso en producción siga siendo
  bajo AGPL.
- **Ventaja**: cero riesgo técnico para las firmas PAdES ya validadas.

### 4.5 Salida B: sustituir PyMuPDF (pypdf/pikepdf + reportlab, y pypdfium2 en tests)

- **Alcance**: tres archivos de producción del motor (`main.py`, `pdf_stamps.py`, `pdf_evidence.py`, 1 383 líneas en
  total, de las que usan PyMuPDF alrededor de 15 funciones) más `escrow.py` y las pruebas (unas 20 llamadas en 9 archivos).
  El resto de la pila (FastAPI, pyHanko) no cambia.
- **Estimación** (criterio del redactor, a confirmar con quien la implemente; una persona senior, sin contar revisión):

| Tarea | Estimación |
| --- | --- |
| Capa de dibujo propia (`pdf_draw.py`: texto, formas, imagen, opacidad, rotación, QR) con `reportlab` + fusión de páginas, y conversión de coordenadas (origen, `/Rotate`, `cropbox`) | 3 a 4 días |
| Adjuntos (`embfile_*`), apertura y serialización, PDF en blanco, documento de revocación y hoja de evidencias | 2 días |
| `escrow.py` (lectura de adjuntos) y campo `pymupdf_version` de `/health` con su contrato en el backend | 0,5 días |
| Migrar las pruebas y reconstruir las que usan `get_drawings` con `pypdfium2` (renderizado) | 2 a 3 días |
| Regresión visual (comparar PDF antes/después) y revalidar la cadena PAdES (B-T/B-LT/B-LTA) y el adjunto cubierto por el sello (T-01.3) | 1 a 2 días |
| **Total** | **aprox. 8 a 12 días-persona (tamaño L: 3 o más sesiones de agente)** |

- **Riesgos**: (1) cambios sutiles de aspecto (fuentes, tildes, escala) en documentos con valor legal: exigir revisión
  visual humana; (2) los PDF subidos que ya traen firma o formularios: pikepdf (qpdf) es más tolerante que pypdf, pero la
  superposición debe hacerse en actualización incremental si hay firmas previas; (3) `pikepdf` es MPL-2.0, aceptable pero
  **[VALIDAR]**; (4) añadir `reportlab` y `Pillow` (dependencias nuevas; justificar en la PR, AGENTS.md); (5) tocar un
  contrato (`/health`) exige ADR.
- **Ventajas**: sin dependencia de Artifex, se eliminan unos 190 MB de `pymupdf` y `onnxruntime`, y toda la pila queda
  con licencias permisivas (más MPL-2.0 de `pikepdf` y `certifi`).
- **Dependencias del plan**: una tarea nueva en el motor PDF, con revisión humana; no empezar hasta que el ADR-0008
  esté `aceptado`.

### 4.6 Comparativa y recomendación a validar

| Criterio | A. Licencia comercial | B. Sustitución |
| --- | --- | --- |
| Esfuerzo técnico | < 1 día | 8 a 12 días-persona |
| Plazo | Depende de la negociación (semanas) | 2 a 3 semanas de calendario con revisión |
| Coste | Recurrente, por cotización | Solo el de desarrollo |
| Riesgo técnico en firmas | Ninguno | Medio (regresión visual y PAdES) |
| Dependencia de terceros | Sí | No |
| Licencias resultantes | Comerciales + permisivas | Permisivas + MPL-2.0 débil |

Recomendación del redactor (no vinculante, decide la dirección con asesoría jurídica): pedir cotización a Artifex ya, en
paralelo, para tener un precio real; mientras tanto no entregar el motor a ningún hospital en producción sin una de las
dos salidas resueltas. Si el precio o las condiciones no son aceptables, ejecutar la salida B.

**Decidido el 2026-11-29 (ADR-0008): salida B, aplicada.** PyMuPDF ya no está en ningún `requirements.txt` ni en la CI.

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
3. **MPL-2.0** (`certifi`, y `pikepdf` si se elige la salida B): obliga a ofrecer el código fuente de los archivos MPL
   que se modifiquen, no del resto del producto. Si no se modifican, la obligación es solo conservar el aviso.
4. ~~**Fuentes web** de `index.css` (sección 3.2)~~: resuelto, la tablet usa las fuentes del sistema.
5. **Imágenes Docker** (sección 2).
