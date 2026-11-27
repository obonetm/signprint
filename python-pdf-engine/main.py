"""
python-pdf-engine / main.py
============================
Microservicio FastAPI para la generación y aplanamiento de PDFs clínicos.
Recibe un PDF original y una lista de elementos a inyectar (texto, firma, checkbox),
los aplica con PyMuPDF, añade un sello de auditoría inmutable en cada página y
devuelve el PDF resultante como un stream de bytes.

Puerto: 8000
Endpoint principal: POST /api/pdf/flatten
"""

from __future__ import annotations

import base64
import hmac
import io
import json
import logging
import math
import os
import re
import textwrap
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Optional, Tuple

import pymupdf as fitz  # PyMuPDF (la API `fitz` está obsoleta)
import segno  # códigos QR sin dependencias (A6)
import uvicorn
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

# ── PyHanko (Firma PAdES) ──────────────────────────────────────────────────
from pyhanko.sign import signers
from pyhanko.sign.fields import SigFieldSpec, SigSeedSubFilter, append_signature_field
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.sign.timestamps import HTTPTimeStamper, TimestampRequestError

from engine_logging import configure_logging
from engine_config import load_default_signer, parse_tsa_policy, resolve_api_key, resolve_tsa_policy, uses_dev_cert

# ── Logging ────────────────────────────────────────────────────────────────

configure_logging(os.environ)
logger = logging.getLogger("pdf-engine")

# ── Seguridad: clave de acceso y certificado por defecto (ver engine_config.py) ──
ENGINE_API_KEY = resolve_api_key(os.environ)
# Sin certificado por defecto, el motor solo sella con el certificado del departamento que llega en cada petición
pades_signer = load_default_signer(os.environ)
# SEC-9: el certificado por defecto es el autofirmado de pruebas. Se informa en /health y en X-Seal-Info.
DEV_CERT_ACTIVE = pades_signer is not None and uses_dev_cert(os.environ)
# Qué hacer si la TSA no responde: 'strict' (503) o 'fallback' (sellar sin sello de tiempo y avisar)
TSA_POLICY = resolve_tsa_policy(os.environ)


def require_engine_key(x_engine_key: Optional[str] = Header(default=None)) -> None:
    """Autenticación servidor-a-servidor: el backend envía X-Engine-Key. Comparación en tiempo constante."""
    if ENGINE_API_KEY is None:
        return  # solo desarrollo (resolve_api_key ya avisó)
    if not x_engine_key or not hmac.compare_digest(x_engine_key.encode("utf-8"), ENGINE_API_KEY.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Clave del motor no válida o ausente.")


# ── App ────────────────────────────────────────────────────────────────────

app = FastAPI(
    title="PDF Engine – Plataforma de Firma Digital Clínica",
    description=(
        "Microservicio de inyección y aplanamiento de PDFs clínicos. "
        "Recibe el PDF original y una lista tipada de elementos (texto, firma, checkbox) "
        "y devuelve el PDF con todos los elementos incrustados y un sello de auditoría."
    ),
    version="1.0.0",
)

# Sin CORS: el motor solo lo llama el backend (servidor a servidor); ningún navegador debe poder usarlo.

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


def get_scaled_coords(element: DrawElement, page: fitz.Page) -> tuple[float, float, float, float]:
    """
    El frontend (TemplateBuilder) genera las coordenadas relativas a un lienzo
    de 800 píxeles de ancho fijos. Tenemos que escalar esas coordenadas a los 
    puntos (pt) reales del documento PDF.
    """
    scale = page.rect.width / 800.0
    return (
        element.x * scale,
        element.y * scale,
        element.width * scale,
        element.height * scale
    )


def inject_firma(page: fitz.Page, element: DrawElement) -> None:
    """Inyecta una imagen de firma en el área especificada de la página."""
    try:
        image_bytes = decode_base64_image(element.valor)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"Firma inválida: {exc}") from exc

    x, y, w, h = get_scaled_coords(element, page)
    rect = fitz.Rect(x, y, x + w, y + h)

    # keep_proportion=False para que la firma llene exactamente el recuadro
    page.insert_image(rect, stream=image_bytes, keep_proportion=False)
    logger.debug(
        "Firma inyectada en página %d, rect=%s", element.pagina, rect
    )


def inject_texto(page: fitz.Page, element: DrawElement) -> None:
    """Inserta texto en las coordenadas especificadas."""
    x, y, w, h = get_scaled_coords(element, page)
    # PyMuPDF insert_text usa el punto como la línea base (bottom-left) de la fuente.
    # El frontend pasa la 'y' del top-left de la caja. Le sumamos la altura de la caja (o fontsize aproximado).
    scale = page.rect.width / 800.0
    fontsize = 12 * scale
    
    page.insert_text(
        (x, y + (h * 0.7)), # Ajuste para que caiga dentro de la caja visible
        element.valor,
        fontsize=fontsize,
        color=(0.05, 0.05, 0.05),  # casi negro
        fontname="helv",            # Helvetica embebida en PyMuPDF
    )
    # Sin el texto: puede contener datos del paciente (B6)
    logger.debug(
        "Texto de %d caracteres inyectado en página %d, pos=(%s, %s)",
        len(element.valor),
        element.pagina,
        element.x,
        element.y,
    )


def inject_checkbox(page: fitz.Page, element: DrawElement) -> None:
    """
    Dibuja un checkbox (cuadrado con borde) y, si el valor es truthy,
    un símbolo ✓ dentro del mismo.
    """
    x, y, w, h = get_scaled_coords(element, page)
    rect = fitz.Rect(x, y, x + w, y + h)

    # Dibujar el cuadrado del checkbox
    page.draw_rect(rect, color=CHECKBOX_BOX_COLOR, width=1.2)

    # Dibujar la marca (X) si el valor es verdadero
    is_checked = element.valor.lower() in ("true", "1", "yes", "sí", "si", "x")
    if is_checked:
        margin_x = w * 0.2
        margin_y = h * 0.2
        
        p1 = fitz.Point(x + margin_x, y + margin_y)
        p2 = fitz.Point(x + w - margin_x, y + h - margin_y)
        
        p3 = fitz.Point(x + w - margin_x, y + margin_y)
        p4 = fitz.Point(x + margin_x, y + h - margin_y)
        
        page.draw_line(p1, p2, color=CHECKBOX_TICK_COLOR, width=2.5)
        page.draw_line(p3, p4, color=CHECKBOX_TICK_COLOR, width=2.5)
    logger.debug(
        "Checkbox inyectado en página %d (checked=%s)", element.pagina, is_checked
    )


def stamp_audit_footer(page: fitz.Page, document_id: str, timestamp_str: str) -> None:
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

    page.insert_text(
        (AUDIT_MARGIN_X, page_height - AUDIT_MARGIN_Y),
        text,
        fontsize=AUDIT_FONT_SIZE,
        color=AUDIT_COLOR,
        fontname="cour",    # Courier — monoespaciado para aspecto de sello técnico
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


def draw_qr(page: fitz.Page, data: str, rect: fitz.Rect) -> None:
    """Dibuja un QR vectorial (fondo blanco + módulos negros) dentro de rect. Vectorial: nítido al imprimir."""
    qr = segno.make(data, error="m", micro=False)
    rows = [list(row) for row in qr.matrix]
    n = len(rows)
    module = rect.width / (n + 2 * QR_QUIET_MODULES)
    shape = page.new_shape()
    shape.draw_rect(rect)
    shape.finish(color=None, fill=(1, 1, 1), width=0)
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
            shape.draw_rect(fitz.Rect(origin_x + start * module, origin_y + r * module,
                                      origin_x + c * module, origin_y + (r + 1) * module))
    shape.finish(color=None, fill=(0, 0, 0), width=0)
    shape.commit()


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
        if fitz.get_text_length(text, fontname="cour", fontsize=VERIFY_FONT_SIZE) <= max_width:
            return text
    return base


def stamp_verification(page: fitz.Page, code: str, url: Optional[str]) -> None:
    """CSV en el pie (encima del pie de auditoría) y QR con la URL de verificación en la esquina inferior derecha."""
    width, height = page.rect.width, page.rect.height
    reserved = QR_SIZE + QR_MARGIN + 4.0 if url else 0.0
    text = verification_text(code, url, max_width=width - AUDIT_MARGIN_X - reserved)
    page.insert_text(
        (AUDIT_MARGIN_X, height - AUDIT_MARGIN_Y - VERIFY_LINE_GAP),
        text,
        fontsize=VERIFY_FONT_SIZE,
        color=AUDIT_COLOR,
        fontname="cour",
    )
    if url:
        draw_qr(page, url, fitz.Rect(width - QR_MARGIN - QR_SIZE, height - QR_BOTTOM_OFFSET - QR_SIZE,
                                     width - QR_MARGIN, height - QR_BOTTOM_OFFSET))


# ── Hoja de evidencias (plan de evolución, A4) ─────────────────────────────
# El backend envía un registro `cps-evidence` (evidence-sheet.ts). El motor lo muestra como páginas finales
# y lo incrusta tal cual como adjunto `evidence.json`, ANTES del sellado PAdES: el sello cubre ambos.

EVIDENCE_FORMAT = "cps-evidence"
EVIDENCE_MAX_BYTES = 64 * 1024
EVIDENCE_ATTACHMENT = "evidence"
EVIDENCE_MARGIN = 40.0
EVIDENCE_COLOR: tuple[float, float, float] = (0.1, 0.1, 0.1)
# estilo → (tamaño de letra, fuente, espacio tras el bloque, caracteres por línea en A4)
EVIDENCE_STYLES: Dict[str, Tuple[float, str, float, int]] = {
    "title": (15.0, "hebo", 8.0, 55),
    "h": (10.5, "hebo", 3.0, 80),
    "p": (8.5, "helv", 2.0, 105),
}

POINTER_TEXT = {"pen": "lápiz", "touch": "dedo", "mouse": "ratón", "unknown": "puntero desconocido"}
BIOMETRIC_TEXT = {
    "bound": "Vector biométrico cifrado y vinculado a este documento (sobre v2): documento, PDF original, sesión de firma e imágenes de firma.",
    "legacy": "Vector biométrico cifrado SIN vinculación al documento (sobre v1, documento abierto antes de la actualización).",
    "none": "Sin vector biométrico.",
}


ID_METHOD_TEXT = {
    "DOCUMENTO": "identificado con el documento presentado",
    "CONOCIDO": "conocido por el profesional",
    "SIN_VERIFICAR": "identidad declarada, sin verificar",
}

NOTICE_STATUS_TEXT = {
    "match": "La tablet confirmó que mostró este texto antes de la firma.",
    "different": "ATENCIÓN: la tablet mostró una versión distinta del texto (el departamento lo cambió mientras el documento estaba abierto).",
    "not-reported": "La tablet no informó de qué texto mostró.",
}


def parse_evidence(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    """Valida el registro de evidencias recibido. None si no llega; 413 si es demasiado grande; 422 si no es válido."""
    if raw is None or raw == "":
        return None
    if len(raw.encode("utf-8")) > EVIDENCE_MAX_BYTES:
        raise HTTPException(status_code=413, detail="El registro de evidencias es demasiado grande.")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"El registro de evidencias no es un JSON válido: {exc}") from exc
    if not isinstance(data, dict) or data.get("format") != EVIDENCE_FORMAT:
        raise HTTPException(status_code=422, detail="El registro de evidencias no tiene el formato esperado.")
    return data


def _txt(value: Any, default: str = "—") -> str:
    if value is None or value == "":
        return default
    return str(value)


def _dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


REJECTED_MARK = "CONSENTIMIENTO DENEGADO"
REJECTED_COLOR: tuple[float, float, float] = (0.80, 0.08, 0.08)


def consent_rejected(ev: Optional[Dict[str, Any]]) -> bool:
    """B4: el registro de evidencias dice que el interesado denegó el consentimiento."""
    return isinstance(ev, dict) and _dict(ev.get("consent")).get("decision") == "REJECTED"


def stamp_rejected(page: fitz.Page) -> None:
    """B4: marca de agua diagonal y franja superior «CONSENTIMIENTO DENEGADO» (antes del sello: queda cubierta)."""
    rect = page.rect
    font = fitz.Font("helv")
    # A lo largo de la diagonal (de abajo a la izquierda a arriba a la derecha), ocupando el 70 % sin salirse
    diagonal = math.hypot(rect.width, rect.height)
    angle = math.degrees(math.atan2(rect.height, rect.width))
    fontsize = 0.70 * diagonal / font.text_length(REJECTED_MARK, fontsize=1.0)
    width = font.text_length(REJECTED_MARK, fontsize=fontsize)
    center = fitz.Point(rect.width / 2, rect.height / 2)
    writer = fitz.TextWriter(rect, opacity=0.22, color=REJECTED_COLOR)
    writer.append(fitz.Point(center.x - width / 2, center.y + fontsize / 3), REJECTED_MARK, font=font, fontsize=fontsize)
    writer.write_text(page, morph=(center, fitz.Matrix(angle)))
    banner = fitz.Rect(0, 0, rect.width, 18)
    page.draw_rect(banner, color=None, fill=REJECTED_COLOR, fill_opacity=0.9, overlay=True)
    page.insert_text((8, 13), f"{REJECTED_MARK}: el interesado no otorga su consentimiento (ver hoja de evidencias)",
                     fontsize=8, fontname="hebo", color=(1, 1, 1))


def handoff_text(h: Any) -> str:
    """B3: cómo fue el turno de un firmante con la tablet bloqueada (lo declara la tablet)."""
    if not isinstance(h, dict):
        return "Firmó sin traspaso registrado de la tablet."

    def when(value: Any) -> str:
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            return _txt(value)

    text = (f"Tablet entregada en modo firmante (bloqueada) de {when(h.get('startedAt'))} a {when(h.get('endedAt'))} UTC; "
            f"tuvo en pantalla {_txt(h.get('pagesRead'))} de {_txt(h.get('totalPages'))} páginas")
    extras = []
    if h.get("readAloud"):
        extras.append("usó la lectura en voz alta")
    if h.get("magnified"):
        extras.append("usó la vista ampliada")
    if extras:
        text += "; " + " y ".join(extras)
    return text + ". El profesional recuperó la tablet con su PIN."


def evidence_lines(ev: Dict[str, Any]) -> List[Tuple[str, str]]:
    """Contenido de la hoja de evidencias como (estilo, texto). Tolerante a campos ausentes."""
    doc = _dict(ev.get("document"))
    prof = _dict(ev.get("professional"))
    bio = _dict(ev.get("biometric"))
    chain = ev.get("auditChain")
    override = ev.get("override")

    lines: List[Tuple[str, str]] = [
        ("title", "Hoja de evidencias de firma"),
        ("p", "Anexo generado por Clinical Print Sign antes del sellado. Forma parte del documento firmado: "
              "cualquier modificación de este anexo o del documento invalida la firma electrónica (PAdES)."),
        ("h", "Documento"),
        ("p", f"Identificador: {_txt(doc.get('id'))}"),
        ("p", f"Departamento: {_txt(doc.get('department'))}"),
        ("p", f"Plantilla: {_txt(doc.get('template'), 'sin plantilla')}"),
        ("p", f"Equipo de origen: {_txt(doc.get('originPc'))}"),
        ("p", f"SHA-256 del PDF original: {_txt(doc.get('originalSha256'))}"),
    ]
    consent = _dict(ev.get("consent"))
    if consent.get("decision") == "REJECTED":
        lines.append(("h", "CONSENTIMIENTO DENEGADO"))
        who = _txt(consent.get("roleLabel"), "El interesado")
        if consent.get("signedByRejecter"):
            lines.append(("p", f"{who} no otorga su consentimiento y firma para dejar constancia de su negativa."))
        else:
            lines.append(("p", f"{who} no otorga su consentimiento y no ha querido firmar; el profesional responsable "
                               "registra la negativa con su sesión y PIN."))
        lines.append(("p", f"Motivo: {_txt(consent.get('reason'), 'no indicado')}"))
        lines.append(("p", "El documento se conserva sellado para dejar constancia de la negativa (Ley 41/2002)."))
    revokes = _dict(ev.get("revokes"))
    if revokes.get("documentId"):
        lines.append(("h", "Revocación del consentimiento (Ley 41/2002, art. 8.5)"))
        lines.append(("p", f"Este documento revoca el consentimiento otorgado en el documento {_txt(revokes.get('documentId'))}"
                           f" ({_txt(revokes.get('template'), 'sin plantilla')}), firmado el {_txt(revokes.get('signedAt'))}, "
                           f"CSV {_txt(revokes.get('csv'), 'sin CSV')}."))
        lines.append(("p", f"SHA-256 del documento revocado: {_txt(revokes.get('signedPdfSha256'))}. Ese PDF no se modifica: "
                           "la revocación consta en el sistema y en su verificación."))
    verification = _dict(ev.get("verification"))
    if verification.get("code"):
        lines.append(("p", f"Código seguro de verificación (CSV): {verification.get('code')}"))
        if verification.get("url"):
            lines.append(("p", f"Verificación: {verification.get('url')} (el archivo se comprueba en el navegador, sin enviarlo)"))
    lines += [
        ("h", "Firma"),
        ("p", f"Hora del servidor (UTC): {_txt(ev.get('serverTime'))}"),
        ("p", f"Sello de tiempo: política «{_txt(ev.get('tsaPolicy'))}». El sello de tiempo de la TSA, si se obtuvo, "
              "está dentro de la firma PAdES de este PDF."),
        ("p", f"Profesional responsable: {_txt(prof.get('name'))} ({_txt(prof.get('operatorId'))}, {_txt(prof.get('role'))})"),
        ("p", f"Tableta: {_txt(ev.get('tablet'))}"),
        ("h", "Firmas manuscritas"),
    ]

    fields = ev.get("fields") if isinstance(ev.get("fields"), list) else []
    if not fields:
        lines.append(("p", "El documento no contiene firmas manuscritas."))
    for f in fields:
        f = _dict(f)
        summary = _dict(f.get("summary"))
        text = f"Firma {_txt(f.get('field'))} · página {_txt(f.get('page'))} · nivel {_txt(f.get('level'), 'sin datos biométricos')}"
        if f.get("required"):
            text += f" (mínimo exigido {f.get('required')})"
        if summary:
            pointers = summary.get("pointerTypes") if isinstance(summary.get("pointerTypes"), list) else []
            text += " · " + " y ".join(POINTER_TEXT.get(str(p), str(p)) for p in pointers)
            text += f" · {_txt(summary.get('sampleCount'))} muestras"
            if summary.get("sampleRateHz"):
                text += f" a {summary.get('sampleRateHz')} Hz"
            text += " · presión variable" if summary.get("pressureVaries") else " · sin presión variable"
        lines.append(("p", text))
        lines.append(("p", f"    SHA-256 de la imagen: {_txt(f.get('imageSha256'))}"))

    if isinstance(override, dict):
        firmas = ", ".join(str(x) for x in override.get("fields", []))
        lines.append(("h", "Firma por debajo del nivel exigido"))
        lines.append(("p", f"Firma(s) {firmas}. Justificación del profesional: {_txt(override.get('reason'))}"))

    signers = ev.get("signers") if isinstance(ev.get("signers"), list) else []
    if signers:
        lines.append(("h", "Firmantes"))
        for s in signers:
            s = _dict(s)
            label = _txt(s.get("roleLabel"), _txt(s.get("role")))
            if s.get("status") == "NOT_SIGNED":
                lines.append(("p", f"{_txt(s.get('order'))}. {label}: firmante opcional, no firmó."))
                continue
            fields = ", ".join(str(n) for n in s.get("fields", [])) if isinstance(s.get("fields"), list) else ""
            text = f"{_txt(s.get('order'))}. {label}: {_txt(s.get('name'), 'identidad no registrada')}"
            if s.get("method") == "SESION":
                text += f" ({_txt(s.get('operatorId'))}), autenticado con su sesión y PIN"
            else:
                if s.get("idType") and s.get("idType") != "NINGUNO":
                    text += f" · {s.get('idType')} {_txt(s.get('idNumberMasked'))}"
                if s.get("relation"):
                    text += f" · relación con el paciente: {s.get('relation')}"
                if s.get("method"):
                    text += f" · {ID_METHOD_TEXT.get(str(s.get('method')), str(s.get('method')))}"
            text += f" · firma(s) {fields}" if fields else ""
            if s.get("evidenceLevel"):
                text += f" · nivel {s.get('evidenceLevel')}"
            lines.append(("p", text))
            if "handoff" in s:
                lines.append(("p", "    " + handoff_text(s.get("handoff"))))
        if ev.get("fullReadRequired"):
            lines.append(("p", "La plantilla exigía que cada firmante leyera todas las páginas antes de poder firmar."))

    notice = _dict(ev.get("privacyNotice"))
    lines.append(("h", "Información al interesado (RGPD art. 13)"))
    if notice.get("text"):
        lines.append(("p", NOTICE_STATUS_TEXT.get(str(notice.get("shownOnTablet")), NOTICE_STATUS_TEXT["not-reported"])))
        lines.append(("p", f"Texto vigente al firmar (SHA-256 {_txt(notice.get('sha256'))}):"))
        lines.append(("p", f"«{notice.get('text')}»"))
    else:
        lines.append(("p", "El departamento no tenía configurado el texto informativo al firmar."))

    lines.append(("h", "Datos biométricos"))
    lines.append(("p", BIOMETRIC_TEXT.get(str(bio.get("status")), BIOMETRIC_TEXT["none"])))
    if bio.get("envelopeSha256"):
        lines.append(("p", f"SHA-256 del sobre cifrado: {bio.get('envelopeSha256')} (adjunto biometric_data)."))
    if bio.get("keyId"):
        lines.append(("p", f"Clave de cifrado: {bio.get('keyId')}. Solo el custodio de la clave privada puede descifrarlo."))

    lines.append(("h", "Registro de auditoría"))
    if isinstance(chain, dict):
        lines.append(("p", f"Último eslabón de la cadena del departamento antes de la firma: nº {_txt(chain.get('seq'))}, "
                           f"hash {_txt(chain.get('hash'))}."))
    else:
        lines.append(("p", "Sin registros previos en la cadena de auditoría del departamento."))
    lines.append(("p", "El evento DOCUMENT_SIGNED de la auditoría guarda el SHA-256 de este PDF firmado."))
    lines.append(("p", f"Registro legible por máquina: adjunto {EVIDENCE_ATTACHMENT}.json."))
    return lines


def append_evidence_pages(doc: fitz.Document, ev: Dict[str, Any]) -> int:
    """Añade la hoja de evidencias al final del documento (con el tamaño de la última página). Devuelve las páginas añadidas."""
    ref = doc[-1].rect if doc.page_count else fitz.paper_rect("a4")
    width, height = ref.width, ref.height
    usable = max(width - 2 * EVIDENCE_MARGIN, 100.0)
    bottom = height - 30.0  # deja sitio al pie de auditoría
    a4_usable = fitz.paper_rect("a4").width - 2 * EVIDENCE_MARGIN

    added = 0
    page: Optional[fitz.Page] = None
    y = 0.0

    def new_page() -> None:
        nonlocal page, y, added
        page = doc.new_page(width=width, height=height)
        added += 1
        y = EVIDENCE_MARGIN

    new_page()
    for kind, text in evidence_lines(ev):
        size, font, gap, chars = EVIDENCE_STYLES[kind]
        wrap = max(int(chars * usable / a4_usable), 20)
        chunks = textwrap.wrap(text, width=wrap, break_long_words=True, break_on_hyphens=False) or [""]
        if kind == "h":
            y += 6.0
        for chunk in chunks:
            if y + size > bottom:
                new_page()
            y += size + 1.5
            assert page is not None
            page.insert_text((EVIDENCE_MARGIN, y), chunk, fontsize=size, fontname=font, color=EVIDENCE_COLOR)
        y += gap
    return added


# ── Sellado PAdES ──────────────────────────────────────────────────────────


def resolve_signer(cert_file: Optional[UploadFile], cert_pass: Optional[str]) -> signers.SimpleSigner:
    """Certificado con el que sellar: el del departamento (llega en la petición) o, si no, el del motor.
    Si no hay ninguno, se rechaza la petición: NUNCA se devuelve un PDF sin sello como si estuviera firmado."""
    if cert_file and cert_pass:
        try:
            cert_bytes = cert_file.file.read()
            return signers.SimpleSigner.load_pkcs12_data(cert_bytes, (), passphrase=cert_pass.encode("utf-8"))
        except Exception as e:
            logger.error("Error al cargar el certificado proporcionado: %s", e)
            raise HTTPException(status_code=400, detail=f"Contraseña o certificado inválido: {e}")
    if cert_file or cert_pass:
        raise HTTPException(status_code=400, detail="Para usar un certificado propio deben enviarse el archivo y su contraseña.")
    if pades_signer is not None:
        return pades_signer
    logger.error("Petición rechazada: no hay certificado de sellado (ni del departamento ni del motor).")
    raise HTTPException(
        status_code=503,
        detail=(
            "No hay certificado de sellado configurado. Suba el certificado del departamento en el panel de IT "
            "o configure ENGINE_CERT_FILE/ENGINE_CERT_PASSWORD en el motor (ENGINE_DEV_CERT=true solo para pruebas)."
        ),
    )


def build_timestamper() -> Optional[HTTPTimeStamper]:
    """Cliente TSA opcional (entornos On-Premise aislados de Internet pueden desactivarlo)."""
    if os.getenv("ENABLE_TSA", "false").lower() != "true":
        return None
    tsa_url = os.getenv("TSA_URL", "https://timestamp.digicert.com")
    if not tsa_url.startswith("https://"):
        logger.error("TSA_URL insegura configurada: %s", tsa_url)
        raise HTTPException(
            status_code=500,
            detail="Configuración insegura: TSA_URL debe usar HTTPS para evitar ataques Man-in-the-Middle.",
        )
    return HTTPTimeStamper(tsa_url, timeout=5, headers={"User-Agent": "Clinical-Print-Sign-Engine/1.0"})


# Valores de la cabecera X-Timestamp-Status (el backend los traslada a la auditoría)
TIMESTAMP_STAMPED = "stamped"          # sello de tiempo de la TSA incluido
TIMESTAMP_UNAVAILABLE = "unavailable"  # TSA activada pero sin respuesta: sellado sin sello de tiempo (fallback)
TIMESTAMP_DISABLED = "disabled"        # TSA desactivada (ENABLE_TSA=false)


def is_tsa_failure(exc: BaseException) -> bool:
    """True si el error (o su causa) viene de la petición a la TSA y no del certificado ni del PDF."""
    seen = set()
    current: Optional[BaseException] = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, TimestampRequestError):
            return True
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return False


def effective_tsa_policy(requested: Optional[str]) -> str:
    """Política de la petición (el backend envía la suya) o, si no llega, la del motor. Un valor inválido es 422."""
    if requested is None or requested == "":
        return TSA_POLICY
    policy = parse_tsa_policy(requested)
    if policy is None:
        raise HTTPException(status_code=422, detail="tsa_policy debe ser 'strict' o 'fallback'.")
    return policy


# ── E5 · PAdES B-LTA ─────────────────────────────────────────────────────────
# Con PADES_LEVEL=B-LTA y la TSA activa, la firma incluye la información de validación (cadenas de
# certificados y, si se pueden obtener, OCSP/CRL) en el DSS del PDF y un sello de tiempo de archivo
# (documento). Así el PDF sigue siendo verificable cuando caduquen los certificados, renovando el sello
# de archivo antes de que caduque el de la TSA (/api/pdf/renew-archive-timestamp).
PADES_LEVELS = ("B-T", "B-LTA")


def pades_level() -> str:
    level = os.getenv("PADES_LEVEL", "B-T").strip().upper()
    return level if level in PADES_LEVELS else "B-T"


def _load_extra_trust_roots() -> list:
    """Raíces de confianza adicionales (PEM) para validar la cadena del sello y de la TSA: PADES_TRUST_ROOTS_FILE."""
    path = os.getenv("PADES_TRUST_ROOTS_FILE", "").strip()
    if not path:
        return []
    from asn1crypto import pem, x509 as asn1_x509
    roots = []
    with open(path, "rb") as fh:
        data = fh.read()
    if pem.detect(data):
        for _, _, der in pem.unarmor(data, multiple=True):
            roots.append(asn1_x509.Certificate.load(der))
    else:
        roots.append(asn1_x509.Certificate.load(data))
    return roots


def build_validation_context(signer: Optional[signers.SimpleSigner] = None, extra_certs: Optional[list] = None):
    """Contexto para recoger la información de validación: confía en la raíz de la cadena del sello y en
    PADES_TRUST_ROOTS_FILE; descarga OCSP/CRL salvo PADES_ALLOW_FETCHING=false; revocación 'soft-fail'."""
    from pyhanko_certvalidator import ValidationContext
    other = list(extra_certs or [])
    roots = _load_extra_trust_roots()
    if signer is not None:
        chain = [signer.signing_cert, *list(signer.cert_registry)]
        other.extend(chain)
        roots.extend(c for c in chain if c.self_signed in ("yes", "maybe"))
    return ValidationContext(
        trust_roots=roots or None,
        other_certs=other,
        allow_fetching=os.getenv("PADES_ALLOW_FETCHING", "true").lower() != "false",
        revocation_mode="soft-fail",
    )


def archive_expiry(pdf_bytes: bytes) -> Optional[str]:
    """Caducidad (ISO) del certificado de la TSA del último sello de tiempo de documento, o None."""
    try:
        from pyhanko.pdf_utils.reader import PdfFileReader
        reader = PdfFileReader(io.BytesIO(pdf_bytes))
        doc_ts = [s for s in reader.embedded_signatures if s.sig_object_type == "/DocTimeStamp"]
        if not doc_ts:
            return None
        cert = doc_ts[-1].signer_cert
        return cert["tbs_certificate"]["validity"]["not_after"].native.isoformat()
    except Exception as exc:  # informativo: no debe impedir entregar el PDF
        logger.warning("No se pudo leer la caducidad del sello de archivo: %s", exc)
        return None


def _sign(pdf_bytes: bytes, signer: signers.SimpleSigner, timestamper: Optional[HTTPTimeStamper], validation_context: Any = None) -> bytes:
    pdf_io = io.BytesIO(pdf_bytes)
    writer = IncrementalPdfFileWriter(pdf_io)
    append_signature_field(writer, SigFieldSpec("FirmaCriptografica"))
    lta = validation_context is not None and timestamper is not None
    meta = signers.PdfSignatureMetadata(
        field_name="FirmaCriptografica",
        reason="Consentimiento Clínico Capturado",
        location="Plataforma Central",
        subfilter=SigSeedSubFilter.PADES,
        embed_validation_info=lta,
        use_pades_lta=lta,
        validation_context=validation_context if lta else None,
    )
    signers.sign_pdf(writer, signature_meta=meta, signer=signer, timestamper=timestamper, in_place=True)
    return pdf_io.getvalue()


def seal_pdf_with_status(
    pdf_io: io.BytesIO,
    signer: signers.SimpleSigner,
    use_tsa: bool = True,
    tsa_policy: Optional[str] = None,
    level_report: Optional[Dict[str, Any]] = None,
) -> Tuple[bytes, str]:
    """Aplica la firma PAdES (+TSA opcional) y comprueba que el resultado la contiene.

    Devuelve (pdf, estado del sello de tiempo). Si la TSA no responde: con política 'strict' → 503 (no se
    devuelve nada); con 'fallback' → se vuelve a sellar SIN sello de tiempo y el estado es 'unavailable'.
    Los demás errores (certificado, PDF) nunca se enmascaran como fallo de la TSA."""
    policy = tsa_policy or TSA_POLICY
    original = pdf_io.getvalue()  # sign_pdf escribe en el buffer: copia para poder reintentar sin TSA
    timestamper = build_timestamper() if use_tsa else None
    status = TIMESTAMP_STAMPED if timestamper is not None else TIMESTAMP_DISABLED
    report = level_report if level_report is not None else {}
    report["level"] = "B-T" if timestamper is not None else "B-B"
    try:
        try:
            output = None
            # E5: primero B-LTA; si no se puede reunir la información de validación, B-T (y se informa)
            if timestamper is not None and pades_level() == "B-LTA":
                try:
                    output = _sign(original, signer, timestamper, build_validation_context(signer))
                    report["level"] = "B-LTA"
                except Exception as exc:
                    if is_tsa_failure(exc):
                        raise
                    logger.warning("No se pudo sellar en PAdES B-LTA; se sella en B-T. %s", exc)
                    report["ltaError"] = str(exc)[:200]
            if output is None:
                output = _sign(original, signer, timestamper)
        except Exception as exc:
            if timestamper is None or not is_tsa_failure(exc):
                raise
            if policy == "strict":
                logger.error("La TSA no responde y la política es 'strict': no se sella. %s", exc)
                raise HTTPException(
                    status_code=503,
                    detail=(
                        "El servicio de sellado de tiempo (TSA) no responde y la política del centro exige "
                        "sello de tiempo (TSA_POLICY=strict). Inténtelo más tarde."
                    ),
                ) from exc
            logger.warning("La TSA no responde: se sella SIN sello de tiempo (TSA_POLICY=fallback). %s", exc)
            output = _sign(original, signer, None)
            status = TIMESTAMP_UNAVAILABLE
            report["level"] = "B-B"
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Error al aplicar la firma PAdES: %s", exc)
        raise HTTPException(status_code=500, detail=f"Error al sellar criptográficamente el PDF: {exc}") from exc

    if output is None or b"/ByteRange" not in output:
        logger.error("El PDF sellado no contiene /ByteRange: se descarta.")
        raise HTTPException(status_code=500, detail="El PDF resultante no contiene la firma criptográfica; se descarta.")
    if report.get("level") == "B-LTA":
        report["archiveExpires"] = archive_expiry(output)
    return output, status


def certificate_summary(cert: Any) -> Dict[str, Any]:
    """Titular, emisor, vigencia y nº de serie de un certificado X.509 (asn1crypto)."""
    validity = cert["tbs_certificate"]["validity"]
    return {
        "subject": cert.subject.human_friendly,
        "issuer": cert.issuer.human_friendly,
        "serial": format(cert.serial_number, "x"),
        "notBefore": validity["not_before"].native.isoformat(),
        "notAfter": validity["not_after"].native.isoformat(),
        "selfSigned": cert.self_signed in ("yes", "maybe"),
    }


def is_test_signer(signer: signers.SimpleSigner) -> bool:
    """¿Se va a sellar con el certificado autofirmado de pruebas del motor (ENGINE_DEV_CERT)?"""
    return DEV_CERT_ACTIVE and signer is pades_signer


def seal_info_header(signer: signers.SimpleSigner) -> str:
    """Resumen del certificado de sellado en Base64 (JSON UTF-8): las cabeceras HTTP solo admiten ASCII.
    `testCertificate` marca los PDF sellados con el certificado de pruebas (sin validez legal)."""
    try:
        summary = certificate_summary(signer.signing_cert)
    except Exception as exc:  # no debe impedir entregar un PDF ya sellado
        logger.warning("No se pudo resumir el certificado de sellado: %s", exc)
        return ""
    summary["testCertificate"] = is_test_signer(signer)
    return base64.b64encode(json.dumps(summary, ensure_ascii=False).encode("utf-8")).decode("ascii")


def seal_pdf(pdf_io: io.BytesIO, signer: signers.SimpleSigner, use_tsa: bool = True) -> bytes:
    """Como seal_pdf_with_status, sin el estado del sello de tiempo."""
    return seal_pdf_with_status(pdf_io, signer, use_tsa=use_tsa)[0]


# ── Endpoint ───────────────────────────────────────────────────────────────


@app.post(
    "/api/pdf/flatten",
    dependencies=[Depends(require_engine_key)],
    summary="Aplanar PDF con elementos inyectados",
    description=(
        "Recibe el PDF base y una lista JSON de elementos a inyectar "
        "(texto, firma base64, checkbox). Devuelve el PDF resultante con un "
        "sello de auditoría inmutable en cada página."
    ),
    response_class=Response,
    responses={
        200: {
            "content": {"application/pdf": {}},
            "description": "PDF aplanado con elementos inyectados y sello de auditoría.",
        },
        422: {"description": "Validación fallida: elementos inválidos o PDF corrupto."},
        500: {"description": "Error interno al procesar el PDF."},
    },
)
def flatten_pdf(
    file: UploadFile = File(..., description="El PDF original del hospital."),
    elements: str = Form(
        ...,
        description=(
            "JSON array de objetos DrawElement. Ejemplo: "
            '[{"tipo":"texto","valor":"Dr. García","x":100,"y":200,"pagina":1}]'
        ),
    ),
    document_id: str = Form(
        default="UNKNOWN",
        description="ID del documento para el sello de auditoría.",
    ),
    cert_file: Optional[UploadFile] = File(None, description="Certificado .p12 para la firma digital."),
    cert_pass: Optional[str] = Form(None, description="Contraseña del certificado .p12."),
    encrypted_vector: Optional[str] = Form(None, description="Vector biométrico cifrado (Base64)."),
    tsa_policy: Optional[str] = Form(None, description="'strict' o 'fallback'; si no llega, TSA_POLICY del motor."),
    evidence_json: Optional[str] = Form(None, description="Registro de evidencias (cps-evidence): hoja final + adjunto evidence.json."),
    verification_code: Optional[str] = Form(None, description="A6: código seguro de verificación (CSV) para el pie de cada página."),
    verification_url: Optional[str] = Form(None, description="A6: URL de la página de verificación (incluye el CSV); se imprime como QR."),
) -> Response:
    """
    Pipeline de aplanamiento:

    1. Validar que el archivo sea un PDF.
    2. Parsear y validar el array de elementos con Pydantic.
    3. Abrir el PDF en memoria con PyMuPDF.
    4. Para cada elemento, localizar la página y llamar al inyector correspondiente.
    5. Añadir el sello de auditoría en todas las páginas.
    6. Serializar el PDF resultante a bytes y devolverlo como stream.
    """

    # ── 1. Validar MIME del archivo ──────────────────────────────────
    if file.content_type not in ("application/pdf", "application/octet-stream"):
        raise HTTPException(
            status_code=422,
            detail=f"El archivo debe ser un PDF. Recibido: {file.content_type}",
        )

    # ── 2. Parsear elementos ─────────────────────────────────────────
    try:
        raw_elements = json.loads(elements)
        if not isinstance(raw_elements, list):
            raise ValueError("Se espera un array JSON.")
        draw_elements: List[DrawElement] = [DrawElement(**e) for e in raw_elements]
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=422,
            detail=f"El campo 'elements' no es un JSON válido: {exc}",
        ) from exc

    logger.info(
        "Procesando documento_id=%s | elementos=%d",
        document_id,
        len(draw_elements),
    )

    # ── 2.5. Certificado de sellado (falla pronto si no hay ninguno) y política TSA ──
    signer = resolve_signer(cert_file, cert_pass)
    policy = effective_tsa_policy(tsa_policy)
    evidence = parse_evidence(evidence_json)
    verification = parse_verification(verification_code, verification_url)

    # ── 3. Leer PDF en memoria ───────────────────────────────────────
    MAX_FILE_SIZE = 15 * 1024 * 1024
    file.file.seek(0, 2)
    file_size = file.file.tell()
    file.file.seek(0)
    
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="Payload Too Large")

    pdf_bytes = file.file.read()
    if not pdf_bytes:
        raise HTTPException(status_code=422, detail="El archivo PDF está vacío.")

    try:
        with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
            total_pages = doc.page_count

            # ── 3.5. Validar que TODOS los elementos caen en una página real ──
            # Ignorar en silencio un elemento (p. ej. una firma) produciría un
            # documento sellado como firmado al que le falta contenido.
            out_of_range = [
                (idx, el) for idx, el in enumerate(draw_elements) if el.pagina > total_pages
            ]
            if out_of_range:
                detalle = "; ".join(
                    f"elemento {idx} ({el.tipo.value}) apunta a la página {el.pagina}"
                    for idx, el in out_of_range
                )
                logger.warning("Documento %s rechazado: %s (total páginas=%d)", document_id, detalle, total_pages)
                raise HTTPException(
                    status_code=422,
                    detail=(
                        f"El documento tiene {total_pages} página(s) pero hay elementos fuera de rango: "
                        f"{detalle}. La plantilla no coincide con el documento."
                    ),
                )

            # ── 4. Inyectar elementos ────────────────────────────────────────
            for idx, element in enumerate(draw_elements):
                page: fitz.Page = doc[element.pagina - 1]  # pagina >= 1 garantizado por el modelo

                try:
                    if element.tipo == ElementType.firma:
                        inject_firma(page, element)
                    elif element.tipo == ElementType.texto:
                        inject_texto(page, element)
                    elif element.tipo == ElementType.checkbox:
                        inject_checkbox(page, element)
                except HTTPException:
                    raise
                except Exception as exc:
                    logger.error(
                        "Error inyectando elemento %d (tipo=%s) en página %d: %s",
                        idx,
                        element.tipo,
                        element.pagina,
                        exc,
                    )
                    raise HTTPException(
                        status_code=500,
                        detail=f"Error interno al procesar el elemento {idx} ({element.tipo}): {exc}",
                    ) from exc

            # ── 4.4. B4: negativa del interesado → marca en cada página del documento ──
            if consent_rejected(evidence):
                for original_page in doc:
                    stamp_rejected(original_page)

            # ── 4.5. Hoja de evidencias al final (A4) ────────────────────────
            evidence_pages = append_evidence_pages(doc, evidence) if evidence is not None else 0

            # ── 5. Sello de auditoría en TODAS las páginas (también las de evidencias) ──
            timestamp_str = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

            for page_idx in range(doc.page_count):
                page = doc[page_idx]
                stamp_audit_footer(page, document_id=document_id, timestamp_str=timestamp_str)
                if verification is not None:
                    stamp_verification(page, *verification)

            # ── 5.5. Incrustar Vector Biométrico (Opcional) ──────────────────
            if encrypted_vector:
                # Es parte de la evidencia de la firma: si no se puede adjuntar, la operación falla
                # (antes se registraba un aviso y el PDF salía sin el vector, sin que nadie lo notara).
                try:
                    logger.info("Incrustando vector biométrico cifrado como adjunto (ISO 19794-7).")
                    doc.embfile_add(
                        "biometric_data",
                        encrypted_vector.encode("utf-8"),
                        filename="biometric_data.b64",
                        desc="ISO 19794-7 Encrypted Biometric Signature Data",
                    )
                except Exception as exc:
                    logger.error("No se pudo adjuntar el vector biométrico: %s", exc)
                    raise HTTPException(
                        status_code=500,
                        detail=f"No se pudo incrustar el vector biométrico en el PDF: {exc}",
                    ) from exc

            # ── 5.6. Registro de evidencias legible por máquina (A4): los bytes recibidos, sin reserializar ──
            if evidence is not None:
                try:
                    doc.embfile_add(
                        EVIDENCE_ATTACHMENT,
                        evidence_json.encode("utf-8"),
                        filename=f"{EVIDENCE_ATTACHMENT}.json",
                        desc="Registro de evidencias de firma (Clinical Print Sign)",
                    )
                except Exception as exc:
                    logger.error("No se pudo adjuntar el registro de evidencias: %s", exc)
                    raise HTTPException(
                        status_code=500,
                        detail=f"No se pudo incrustar el registro de evidencias en el PDF: {exc}",
                    ) from exc

            # ── 6. Serializar PDF aplanado visualmente (PyMuPDF) ─────────────
            try:
                visual_buffer = io.BytesIO()
                doc.save(
                    visual_buffer,
                    garbage=4,          # Máxima limpieza de objetos huérfanos
                    deflate=True,       # Comprimir streams para reducir tamaño
                    clean=True,         # Limpiar objetos internos
                )
                visual_buffer.seek(0)
            except Exception as exc:
                raise HTTPException(
                    status_code=500,
                    detail=f"Error al serializar el PDF visual: {exc}",
                ) from exc
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=422,
            detail=f"No se pudo abrir el PDF. Puede estar corrupto: {exc}",
        ) from exc

    # ── 7. Sellado Criptográfico PAdES (pyHanko) ─────────────────────
    level: Dict[str, Any] = {}
    output_bytes, timestamp_status = seal_pdf_with_status(visual_buffer, signer, tsa_policy=policy, level_report=level)

    logger.info(
        "PDF aplanado y sellado exitosamente | documento_id=%s | tamaño_output=%d bytes | sello de tiempo=%s",
        document_id,
        len(output_bytes),
        timestamp_status,
    )

    filename = f"signed_{document_id}.pdf"
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Document-Id": document_id,
            "X-Processed-At": timestamp_str,
            "X-Timestamp-Status": timestamp_status,
            "X-Evidence-Pages": str(evidence_pages),
            # A6: con qué certificado se selló (lo muestra la página de verificación)
            "X-Seal-Info": seal_info_header(signer),
            # E5: nivel PAdES alcanzado y caducidad del sello de archivo (para renovarlo a tiempo)
            "X-Pades-Level": level.get("level", "B-B"),
            "X-Archive-Expires": level.get("archiveExpires") or "",
        },
    )

@app.post(
    "/api/pdf/sign",
    dependencies=[Depends(require_engine_key)],
    summary="Sellar PDF criptográficamente",
    description="Recibe un PDF ya aplanado y le aplica firma PAdES + TSA. Rechaza la petición si no hay certificado.",
    response_class=Response,
)
def sign_only_pdf(
    file: UploadFile = File(...),
    cert_file: Optional[UploadFile] = File(None, description="Certificado .p12 para la firma digital."),
    cert_pass: Optional[str] = Form(None, description="Contraseña del certificado .p12."),
    tsa_policy: Optional[str] = Form(None, description="'strict' o 'fallback'; si no llega, TSA_POLICY del motor."),
) -> Response:
    signer = resolve_signer(cert_file, cert_pass)
    policy = effective_tsa_policy(tsa_policy)

    MAX_FILE_SIZE = 15 * 1024 * 1024
    file.file.seek(0, 2)
    file_size = file.file.tell()
    file.file.seek(0)
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="Payload Too Large")

    output_bytes, timestamp_status = seal_pdf_with_status(io.BytesIO(file.file.read()), signer, tsa_policy=policy)
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="signed_document.pdf"',
            "X-Timestamp-Status": timestamp_status,
        },
    )


@app.post(
    "/api/pdf/renew-archive-timestamp",
    dependencies=[Depends(require_engine_key)],
    summary="Renovar el sello de tiempo de archivo (PAdES B-LTA)",
    description=(
        "Añade al PDF la información de validación actual y un nuevo sello de tiempo de documento, en una "
        "revisión incremental (las firmas anteriores no cambian). Requiere la TSA activa."
    ),
    response_class=Response,
)
def renew_archive_timestamp(file: UploadFile = File(...)) -> Response:
    from pyhanko.pdf_utils.reader import PdfFileReader

    timestamper = build_timestamper()
    if timestamper is None:
        raise HTTPException(status_code=409, detail="La TSA está desactivada (ENABLE_TSA=false): no se puede renovar el sello de archivo.")
    data = file.file.read()
    if len(data) > 30 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Payload Too Large")
    try:
        reader = PdfFileReader(io.BytesIO(data))
        if not reader.embedded_signatures:
            raise HTTPException(status_code=422, detail="El PDF no tiene firmas: no hay nada que renovar.")
        extra = []
        for sig in reader.embedded_signatures:
            extra.extend(sig.other_embedded_certs)
            extra.append(sig.signer_cert)
        output = io.BytesIO()
        signers.PdfTimeStamper(timestamper).update_archival_timestamp_chain(
            reader, build_validation_context(extra_certs=extra), in_place=False, output=output,
        )
        result = output.getvalue()
    except HTTPException:
        raise
    except Exception as exc:
        if is_tsa_failure(exc):
            raise HTTPException(status_code=503, detail="La TSA no responde: inténtelo más tarde.") from exc
        logger.error("No se pudo renovar el sello de archivo: %s", exc)
        raise HTTPException(status_code=500, detail=f"No se pudo renovar el sello de archivo: {exc}") from exc
    if len(result) <= len(data) or result[:len(data)] != data:
        raise HTTPException(status_code=500, detail="La renovación no produjo una revisión incremental válida; se descarta.")
    return Response(
        content=result,
        media_type="application/pdf",
        headers={"X-Pades-Level": "B-LTA", "X-Archive-Expires": archive_expiry(result) or ""},
    )


MAX_CERT_BYTES = 1 * 1024 * 1024


@app.post(
    "/api/pdf/validate-cert",
    dependencies=[Depends(require_engine_key)],
    summary="Validar un certificado PKCS#12 antes de guardarlo",
    description=(
        "Comprueba contraseña, clave privada, vigencia, uso de clave y que realmente puede firmar un PDF. "
        "No guarda nada. Devuelve el titular, el emisor y la caducidad."
    ),
)
def validate_cert(
    cert_file: UploadFile = File(..., description="Certificado .p12/.pfx"),
    cert_pass: str = Form(..., description="Contraseña del certificado"),
) -> dict:
    data = cert_file.file.read(MAX_CERT_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="El archivo del certificado está vacío.")
    if len(data) > MAX_CERT_BYTES:
        raise HTTPException(status_code=413, detail="El certificado es demasiado grande.")

    try:
        signer = signers.SimpleSigner.load_pkcs12_data(data, (), passphrase=cert_pass.encode("utf-8"))
    except Exception:
        # No se devuelve el detalle de la librería: no debe servir para sondear la contraseña
        raise HTTPException(status_code=400, detail="Contraseña incorrecta o archivo PKCS#12 inválido.")
    if signer is None:
        raise HTTPException(status_code=400, detail="El archivo no contiene una clave privada utilizable.")

    cert = signer.signing_cert
    validity = cert["tbs_certificate"]["validity"]
    not_before = validity["not_before"].native
    not_after = validity["not_after"].native
    now = datetime.now(tz=timezone.utc)
    if now < not_before:
        raise HTTPException(status_code=422, detail=f"El certificado aún no es válido (válido desde {not_before:%Y-%m-%d}).")
    if now > not_after:
        raise HTTPException(status_code=422, detail=f"El certificado caducó el {not_after:%Y-%m-%d}.")

    usage = cert.key_usage_value.native if cert.key_usage_value is not None else None
    if usage is not None and not ({"digital_signature", "non_repudiation"} & set(usage)):
        raise HTTPException(status_code=422, detail="El certificado no está habilitado para firmar (uso de clave).")

    # Prueba real: firmar un PDF en blanco (sin TSA) para descartar claves o algoritmos no soportados
    try:
        probe = fitz.open()
        probe.new_page()
        seal_pdf(io.BytesIO(probe.write()), signer, use_tsa=False)
        probe.close()
    except HTTPException:
        raise HTTPException(status_code=422, detail="La clave del certificado no permite firmar documentos PDF.")

    return {
        "subject": cert.subject.human_friendly,
        "issuer": cert.issuer.human_friendly,
        "not_before": not_before.isoformat(),
        "not_after": not_after.isoformat(),
        "days_remaining": (not_after - now).days,
        "self_signed": cert.self_signed in ("yes", "maybe"),
    }


# ── Documento de revocación (plan de evolución, B5) ───────────────────────
# El backend pide un PDF de una página que identifica el consentimiento revocado (tipo, fecha, CSV y huella)
# con las cajas de los campos dibujadas donde la plantilla de revocación las coloca. Se firma después como
# cualquier otro documento: este endpoint solo genera el PDF sin firmar.


class RevocationField(BaseModel):
    label: str = Field(..., min_length=1, max_length=80)
    x: float = Field(..., ge=0, le=595)
    y: float = Field(..., ge=0, le=842)
    width: float = Field(..., gt=0, le=595)
    height: float = Field(..., gt=0, le=842)


class RevocationRequest(BaseModel):
    department: str = Field(..., min_length=1, max_length=200)
    template: Optional[str] = Field(None, max_length=200)
    signedAt: str = Field(..., min_length=1, max_length=60)
    csv: Optional[str] = Field(None, max_length=19)
    sha256: Optional[str] = Field(None, pattern=r"^[0-9a-f]{64}$")
    fields: List[RevocationField] = Field(default_factory=list, max_length=10)


REVOCATION_TEXT = (
    "De acuerdo con el artículo 8.5 de la Ley 41/2002, de autonomía del paciente, revoco libremente y por escrito "
    "el consentimiento que otorgué en el documento identificado arriba. Entiendo que la revocación tiene efecto "
    "desde este momento y que no afecta a lo ya realizado con anterioridad."
)


@app.post(
    "/api/pdf/revocation-form",
    dependencies=[Depends(require_engine_key)],
    summary="Generar el documento de revocación de un consentimiento (sin firmar)",
    response_class=Response,
)
def revocation_form(body: RevocationRequest) -> Response:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    margin = 60.0
    y = 70.0

    def line(text: str, size: float = 11.0, font: str = "helv", gap: float = 6.0, width_chars: int = 95) -> None:
        nonlocal y
        for chunk in textwrap.wrap(text, width=width_chars) or [""]:
            page.insert_text((margin, y), chunk, fontsize=size, fontname=font, color=(0.1, 0.1, 0.1))
            y += size + 3
        y += gap

    line("REVOCACIÓN DEL CONSENTIMIENTO INFORMADO", size=16, font="hebo", gap=14, width_chars=60)
    line(f"Departamento: {body.department}")
    line("Documento cuyo consentimiento se revoca:", font="hebo", gap=2)
    line(f"Tipo de documento: {body.template or 'sin plantilla'}", gap=2)
    line(f"Firmado el: {body.signedAt}", gap=2)
    if body.csv:
        line(f"Código seguro de verificación (CSV): {body.csv}", gap=2)
    if body.sha256:
        line(f"SHA-256 del documento firmado: {body.sha256}", size=8, gap=2, width_chars=120)
    y += 10
    line(REVOCATION_TEXT, gap=12, width_chars=92)

    for field in body.fields:
        rect = fitz.Rect(field.x, field.y, field.x + field.width, field.y + field.height)
        page.draw_rect(rect, color=(0.6, 0.6, 0.6), width=0.6, dashes="[3 2] 0")
        page.insert_text((rect.x0, rect.y0 - 4), field.label, fontsize=8, fontname="helv", color=(0.35, 0.35, 0.35))

    output = doc.tobytes(garbage=4, deflate=True)
    doc.close()
    return Response(content=output, media_type="application/pdf")


# ── Health check ───────────────────────────────────────────────────────────


@app.get("/health", summary="Health check del servicio")
async def health_check() -> dict:
    return {
        "status": "ok",
        "service": "pdf-engine",
        "pymupdf_version": fitz.version[0],
        # SEC-9: el backend marca el servicio como degradado y avisa a IT mientras sea true
        "dev_cert": DEV_CERT_ACTIVE,
        "timestamp": datetime.now(tz=timezone.utc).isoformat(),
    }


# ── Entry point ────────────────────────────────────────────────────────────


if __name__ == "__main__":
    # Por defecto solo escucha en local; en Docker se publica únicamente en la red interna.
    uvicorn.run(
        "main:app",
        host=os.getenv("ENGINE_HOST", "127.0.0.1"),
        port=8000,
        log_level="info",
    )
