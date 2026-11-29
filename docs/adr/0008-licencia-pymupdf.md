# ADR-0008: Licencia de PyMuPDF (AGPL-3.0): licencia comercial o sustitución

- **Estado:** aceptada
- **Fecha de la propuesta:** 2026-11-28
- **Fecha de la decisión:** 2026-11-29
- **Quién decide:** Dirección, con asesoría jurídica (licencias y modelo comercial). **Requiere validación humana; no es una decisión técnica.**
- **Tareas que bloquea:** todo el motor PDF (`python-pdf-engine/`). Hoy ninguna fila del backlog lo recoge como dependencia; ver discrepancias.
- **Depende de:** el informe de licencias de **T-00.5** (`docs/LICENCIAS.md`), ya hecho.

## Contexto y problema

El motor PDF usa PyMuPDF, publicado con licencia AGPL-3.0 (o licencia comercial de Artifex). El plan advierte: un producto comercial cerrado no puede seguir con AGPL sin licencia comercial. **Este ADR no es un dictamen jurídico**; la interpretación de la AGPL para este producto la debe dar un jurista.

Uso real en el repositorio (comprobado):

- Dependencia: `python-pdf-engine/requirements.txt:3` (`PyMuPDF==2.0`, versión real comprobada en T-00.5: instala PyMuPDF 2.0 con MuPDF 1.28.5 y arrastra `pymupdf-layout`, `pymupdf4llm` y `onnxruntime`, unos 190 MB que el motor no usa; ver `docs/LICENCIAS.md`, obonetm/signprint#5). El README la cita (líneas 27 y 36).
- Se importa en `python-pdf-engine/main.py` (11 apariciones de `fitz`), `python-pdf-engine/pdf_evidence.py` (12) y `python-pdf-engine/pdf_stamps.py` (17), y en las pruebas de `python-pdf-engine/tests/`.
- Operaciones que dependen de ella: apertura y composición de PDF (`fitz.open`), aplanado de firmas, inserción de texto e imágenes (`insert_text` en `main.py:744, 763`; `insert_image` en `pdf_stamps.py:121`), hoja de evidencias (`pdf_evidence.py`) y adjuntos.
- `pypdf`, `pikepdf` y `pypdfium2` **no** están en `requirements.txt`. La sustitución sería una reescritura de las tres piezas citadas.
- El sellado PAdES va con pyHanko (`requirements.txt:6`), que no es PyMuPDF.

## Factores de decisión

- Licencia aplicable al modo de distribución (on-premise instalado en el hospital: se entrega software al cliente) y al modelo comercial (cerrado o no).
- Coste de la licencia comercial de Artifex frente al esfuerzo de sustitución.
- Riesgo técnico de sustituir (renderizado y fidelidad de PDF; hay muchos tests en `python-pdf-engine/tests/` que sirven de red de seguridad).
- Licencias de las alternativas (a comprobar en T-00.5: pypdf BSD, pikepdf MPL-2.0 sobre qpdf, pypdfium2 Apache-2.0/BSD; **verificarlas**, no las doy por buenas).
- AGENTS.md prohíbe añadir licencias AGPL/GPL nuevas sin ADR.

## Opciones consideradas

### Opción A: licencia comercial de Artifex
- A favor: sin cambios de código; plazo corto.
- En contra: coste recurrente; dependencia de un proveedor; condiciones de redistribución a revisar en el contrato.

### Opción B: sustituir PyMuPDF por pypdf, pikepdf (aplanado) y pypdfium2 (renderizado)
- A favor: licencias permisivas; elimina el riesgo AGPL.
- En contra: reescritura de `main.py`, `pdf_evidence.py` y `pdf_stamps.py`, riesgo de regresión visual y de las firmas ya verificadas; retrasa otras tareas del motor (T-01.3, T-03.x).

## Recomendación del plan

Decidir con el informe de T-00.5. No hay recomendación cerrada entre A y B. Mientras tanto, el despliegue con pacientes reales con PyMuPDF sin licencia comercial es un riesgo legal que debe evaluar un jurista.

## Información que falta para decidir

- [ ] Informe de T-00.5 (`docs/LICENCIAS.md`): inventario de licencias y esfuerzo de cada salida. **Pendiente: T-00.5 no se ha ejecutado.**
- [ ] Presupuesto de la licencia comercial de Artifex y sus condiciones (Dirección).
- [ ] Dictamen jurídico: ¿afecta la AGPL a un producto instalado on-premise y cerrado?
- [ ] Estimación del esfuerzo de sustitución, hecha tras T-00.5.
- [ ] Confirmar la versión real de PyMuPDF fijada y comprobar si el motor se distribuye con la imagen Docker.

## Decisión

**Aceptada el 2026-11-29 por obonetm**.

1. **Se sustituye PyMuPDF por bibliotecas con licencias permisivas, sin dependencias comerciales:**
   - reportlab (BSD) para dibujar firmas, textos, QR, marcas de agua y páginas de evidencias;
   - pypdf (BSD-3) para fusionar el dibujo con cada página y leer y escribir los adjuntos;
   - pypdfium2 (Apache-2.0/BSD) solo en los tests, para extraer texto y renderizar.
2. **Antes de retirar PyMuPDF**, un test de paridad compara la salida nueva con la del motor actual en escenarios fijos. Diferencias esperadas y aceptadas: páginas giradas (hoy mal colocadas) y la raya «—» (hoy sale «·»).
3. Los PDF ya sellados siguen siendo legibles: pypdf lee sus adjuntos con los mismos bytes.
4. La comprobación de licencias de la CI debe fallar con licencias AGPL o GPL.

**Aplicada el 2026-11-29**: `python-pdf-engine/pdf_canvas.py` (reportlab + pypdf), la herramienta del custodio lee los adjuntos con pypdf y las excepciones de PyMuPDF se retiraron de `scripts/licenses/policy.json`. La comparación con el motor anterior dio páginas idénticas salvo las dos diferencias esperadas.

## Consecuencias

- Aceptar A: se adjunta la licencia a la documentación y se registra en `docs/LICENCIAS.md`; no cambia el código.
- Aceptar B: hay que crear tareas de migración del motor; deben ir antes de la fase 0 en lo posible, porque T-01.3 (adjunto bajo el sello) y T-03.x tocan el mismo código.
- Sin decisión: el motor sigue con AGPL, con el riesgo señalado.

## Referencias

- `python-pdf-engine/requirements.txt`, `python-pdf-engine/main.py`, `python-pdf-engine/pdf_evidence.py`, `python-pdf-engine/pdf_stamps.py`
- `README.md` (líneas 27 y 36)
- `docs/PLAN_REMEDIACION.md` (T-00.5, «Decisiones pendientes y riesgos»)
- Texto de la AGPL-3.0 y condiciones de Artifex (consulta externa, por una persona)
