"""Dibujo en el PDF: campos de la plantilla, pie de auditoría y código de verificación con QR.

Separado de main.py (AUDITORIA fase 10a). main.py reexporta estos nombres."""

from __future__ import annotations

import base64
import logging
import re
import segno
from enum import Enum
from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator
from typing import Optional, Tuple

from pdf_canvas import Box, PageCanvas, text_width

logger = logging.getLogger("pdf-engine")

# ── Constantes de auditoría ────────────────────────────────────────────────

AUDIT_FONT_SIZE: float = 7.0
AUDIT_MARGIN_X: float = 10.0
AUDIT_MARGIN_Y: float = 10.0   # desde la esquina inferior izquierda
AUDIT_COLOR: tuple[float, float, float] = (0.45, 0.45, 0.45)  # gris medio

CHECKBOX_TICK_COLOR: tuple[float, float, float] = (0.10, 0.45, 0.87)  # azul brand
CHECKBOX_BOX_COLOR: tuple[float, float, float] = (0.10, 0.45, 0.87)

# ── Modelos Pydantic ───────────────────────────────────────────────────────


class ElementType(str, Enum):
    firma = "firma"
    texto = "texto"
    checkbox = "checkbox"


class DrawElement(BaseModel):
    """
    Un elemento a inyectar en el PDF.

    - tipo:   'firma' | 'texto' | 'checkbox'
    - valor:  Para 'firma': data URL base64 (data:image/png;base64,...).
              Para 'texto': el string a renderizar.
              Para 'checkbox': 'true' | 'false' | '1' | '0'.
    - x, y:   Coordenadas en puntos PDF desde la esquina superior izquierda.
    - width, height: Dimensiones de la región de destino (obligatorio para firma/checkbox).
    - pagina: Índice de página basado en 1.
    """

    tipo: ElementType
    valor: str = Field(..., min_length=1)
    x: float = Field(..., ge=0, le=5000)
    y: float = Field(..., ge=0, le=5000)
    width: float = Field(default=100.0, ge=1, le=5000)
    height: float = Field(default=40.0, ge=1, le=5000)
    pagina: int = Field(default=1, ge=1)

    @field_validator("valor")
    @classmethod
    def valor_not_empty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("El campo 'valor' no puede estar vacío.")
        return v


# ── Helpers ────────────────────────────────────────────────────────────────


def decode_base64_image(data_url: str) -> bytes:
    """
    Decodifica un data URL base64 de imagen.
    Acepta tanto 'data:image/png;base64,<datos>' como '<datos>' directamente.
    """
    if data_url.startswith("data:"):
        # Formato: data:<mimetype>;base64,<datos>
        try:
            header, encoded = data_url.split(",", 1)
        except ValueError as exc:
            raise ValueError("Formato de data URL inválido.") from exc
    else:
        encoded = data_url

    try:
        return base64.b64decode(encoded)
    except Exception as exc:
        raise ValueError(f"Error al decodificar base64: {exc}") from exc


# Ancho de referencia (px) de las coordenadas de los campos: el mismo que la tablet
# (frontend-tablet/src/features/signatures/geometry.ts). Contrato en shared/contract-vectors.json.
TEMPLATE_CANVAS_WIDTH = 800.0


def get_scaled_coords(element: DrawElement, page: PageCanvas) -> tuple[float, float, float, float]:
    """
    El frontend (TemplateBuilder) genera las coordenadas relativas a un lienzo
    de 800 píxeles de ancho fijos. Tenemos que escalar esas coordenadas a los 
    puntos (pt) reales del documento PDF.
    """
    scale = page.rect.width / TEMPLATE_CANVAS_WIDTH
    return (
        element.x * scale,
        element.y * scale,
        element.width * scale,
        element.height * scale
    )


def inject_firma(page: PageCanvas, element: DrawElement) -> None:
    """Inyecta una imagen de firma en el área especificada de la página."""
    try:
        image_bytes = decode_base64_image(element.valor)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Firma inválida: {exc}") from exc

    x, y, w, h = get_scaled_coords(element, page)
    rect = Box(x, y, x + w, y + h)

    # La firma llena exactamente el recuadro (sin conservar la proporción), con su transparencia
    try:
        page.image(rect, image_bytes)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Firma inválida: la imagen no se puede leer ({exc})") from exc
    logger.debug(
        "Firma inyectada en página %d, rect=%s", element.pagina, rect
    )


def inject_texto(page: PageCanvas, element: DrawElement) -> None:
    """Inserta texto en las coordenadas especificadas."""
    x, y, w, h = get_scaled_coords(element, page)
    # El texto se coloca por su línea base; el frontend pasa la 'y' de la esquina superior de la caja.
    scale = page.rect.width / TEMPLATE_CANVAS_WIDTH
    fontsize = 12 * scale

    page.text(
        x, y + (h * 0.7),  # ajuste para que caiga dentro de la caja visible
        element.valor,
        size=fontsize,
        color=(0.05, 0.05, 0.05),  # casi negro
        font="helv",               # Helvetica (fuente estándar de PDF)
    )
    # Sin el texto: puede contener datos del paciente (B6)
    logger.debug(
        "Texto de %d caracteres inyectado en página %d, pos=(%s, %s)",
        len(element.valor),
        element.pagina,
        element.x,
        element.y,
    )


def inject_checkbox(page: PageCanvas, element: DrawElement) -> None:
    """
    Dibuja un checkbox (cuadrado con borde) y, si el valor es truthy,
    un símbolo ✓ dentro del mismo.
    """
    x, y, w, h = get_scaled_coords(element, page)
    rect = Box(x, y, x + w, y + h)

    # Dibujar el cuadrado del checkbox
    page.rect_shape(rect, stroke=CHECKBOX_BOX_COLOR, width=1.2)

    # Dibujar la marca (X) si el valor es verdadero
    is_checked = element.valor.lower() in ("true", "1", "yes", "sí", "si", "x")
    if is_checked:
        margin_x = w * 0.2
        margin_y = h * 0.2
        
        page.line(x + margin_x, y + margin_y, x + w - margin_x, y + h - margin_y, color=CHECKBOX_TICK_COLOR, width=2.5)
        page.line(x + w - margin_x, y + margin_y, x + margin_x, y + h - margin_y, color=CHECKBOX_TICK_COLOR, width=2.5)
    logger.debug(
        "Checkbox inyectado en página %d (checked=%s)", element.pagina, is_checked
    )


def stamp_audit_footer(page: PageCanvas, document_id: str, timestamp_str: str) -> None:
    """
    Añade el sello de auditoría inmutable en la esquina inferior izquierda de la página.
    El texto incluye la fecha/hora UTC y el ID del documento.
    """
    page_height = page.rect.height
    text = (
        f"Generado y firmado el {timestamp_str} UTC  ·  "
        f"Documento ID: {document_id}  ·  "
        f"Plataforma de Firma Digital Clínica"
    )

    page.text(
        AUDIT_MARGIN_X, page_height - AUDIT_MARGIN_Y,
        text,
        size=AUDIT_FONT_SIZE,
        color=AUDIT_COLOR,
        font="cour",    # Courier — monoespaciado para aspecto de sello técnico
    )


# ── Código Seguro de Verificación (plan de evolución, A6) ──────────────────
# El backend genera el CSV (4 grupos de 4 caracteres en base32 de Crockford) y la URL de la página de
# verificación. El motor los imprime en el pie de TODAS las páginas, con un QR de la URL en la esquina
# inferior derecha, antes del sellado PAdES: el sello los cubre.

VERIFY_CODE_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$")
VERIFY_URL_MAX = 300
VERIFY_URL_RE = re.compile(r"^https?://[^\s\x00-\x1f\x7f]+$")
QR_SIZE: float = 42.0      # puntos (≈ 15 mm): legible con la cámara de un móvil una vez impreso
QR_MARGIN: float = 6.0
QR_QUIET_MODULES = 2       # margen blanco alrededor del QR, en módulos
VERIFY_FONT_SIZE: float = 7.0
VERIFY_LINE_GAP: float = 9.0  # la línea del CSV va justo encima del pie de auditoría
# El QR se apoya ENCIMA de la línea del pie de auditoría (que ocupa todo el ancho) y a la derecha de la del CSV
QR_BOTTOM_OFFSET: float = AUDIT_MARGIN_Y + AUDIT_FONT_SIZE + 3.0


def parse_verification(code: Optional[str], url: Optional[str]) -> Optional[Tuple[str, Optional[str]]]:
    """Valida el CSV y la URL de verificación. None si no llega CSV; 422 si no son válidos."""
    code = (code or "").strip()
    url = (url or "").strip()
    if not code:
        if url:
            raise HTTPException(status_code=422, detail="Se recibió una URL de verificación sin código CSV.")
        return None
    if not VERIFY_CODE_RE.match(code):
        raise HTTPException(status_code=422, detail="El código seguro de verificación no tiene el formato esperado.")
    if url:
        if len(url) > VERIFY_URL_MAX or not VERIFY_URL_RE.match(url) or code not in url:
            raise HTTPException(status_code=422, detail="La URL de verificación no es válida (http(s) y debe incluir el CSV).")
        return code, url
    return code, None


def draw_qr(page: PageCanvas, data: str, rect: Box) -> None:
    """Dibuja un QR vectorial (fondo blanco + módulos negros) dentro de rect. Vectorial: nítido al imprimir."""
    qr = segno.make(data, error="m", micro=False)
    rows = [list(row) for row in qr.matrix]
    n = len(rows)
    module = rect.width / (n + 2 * QR_QUIET_MODULES)
    page.rect_shape(rect, fill=(1, 1, 1))
    modules: list[Box] = []
    origin_x = rect.x0 + QR_QUIET_MODULES * module
    origin_y = rect.y0 + QR_QUIET_MODULES * module
    for r, row in enumerate(rows):
        c = 0
        while c < n:
            if not row[c]:
                c += 1
                continue
            start = c
            while c < n and row[c]:
                c += 1
            # un rectángulo por tramo horizontal de módulos oscuros (menos objetos que uno por módulo)
            modules.append(Box(origin_x + start * module, origin_y + r * module,
                               origin_x + c * module, origin_y + (r + 1) * module))
    page.fill_rects(modules, (0, 0, 0))


def verification_text(code: str, url: Optional[str], max_width: float) -> str:
    """Línea del pie: el CSV siempre; la URL (sin el parámetro) solo si cabe."""
    base = f"CSV: {code}"
    if url:
        shown = url.split("?", 1)[0]
        options = [f"{base}  ·  Verifique este documento en {shown} o con el código QR",
                   f"{base}  ·  Verifique este documento con el código QR",
                   f"{base}  ·  Verifique con el QR"]
    else:
        options = [f"{base}  ·  Verificable con este código en la página /verificar del servicio de firma",
                   f"{base}  ·  Verificable en /verificar"]
    for text in options:
        if text_width(text, "cour", VERIFY_FONT_SIZE) <= max_width:
            return text
    return base


def stamp_verification(page: PageCanvas, code: str, url: Optional[str]) -> None:
    """CSV en el pie (encima del pie de auditoría) y QR con la URL de verificación en la esquina inferior derecha."""
    width, height = page.rect.width, page.rect.height
    reserved = QR_SIZE + QR_MARGIN + 4.0 if url else 0.0
    text = verification_text(code, url, max_width=width - AUDIT_MARGIN_X - reserved)
    page.text(
        AUDIT_MARGIN_X, height - AUDIT_MARGIN_Y - VERIFY_LINE_GAP,
        text,
        size=VERIFY_FONT_SIZE,
        color=AUDIT_COLOR,
        font="cour",
    )
    if url:
        draw_qr(page, url, Box(width - QR_MARGIN - QR_SIZE, height - QR_BOTTOM_OFFSET - QR_SIZE,
                               width - QR_MARGIN, height - QR_BOTTOM_OFFSET))
