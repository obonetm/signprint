"""Lectura de los PDF que produce el motor, solo para los tests (ADR-0008: sustituye a PyMuPDF).

pypdfium2 (Apache-2.0/BSD) extrae el texto y los objetos de dibujo; los adjuntos se leen con pdf_canvas.
Coordenadas devueltas: origen arriba a la izquierda y eje y hacia abajo, como las de la tablet y el motor.
"""
from __future__ import annotations

import ctypes
from typing import Dict, List, Tuple

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c

from pdf_canvas import PdfDocument, read_attachments

Rect = Tuple[float, float, float, float]  # x0, y0 (arriba), x1, y1 (abajo)


def page_count(pdf: bytes) -> int:
    return len(pdfium.PdfDocument(pdf))


def page_size(pdf: bytes, index: int = 0) -> Tuple[float, float]:
    return pdfium.PdfDocument(pdf)[index].get_size()


def page_text(pdf: bytes, index: int = 0) -> str:
    return pdfium.PdfDocument(pdf)[index].get_textpage().get_text_bounded()


def all_text(pdf: bytes) -> str:
    return "\n".join(page_text(pdf, i) for i in range(page_count(pdf)))


def text_rects(pdf: bytes, index: int = 0) -> List[Tuple[str, Rect]]:
    """Segmentos de texto (aprox. una línea cada uno) con su rectángulo."""
    page = pdfium.PdfDocument(pdf)[index]
    height = page.get_height()
    textpage = page.get_textpage()
    out: List[Tuple[str, Rect]] = []
    for i in range(textpage.count_rects()):
        left, bottom, right, top = textpage.get_rect(i)
        out.append((textpage.get_text_bounded(left, bottom, right, top), (left, height - top, right, height - bottom)))
    return out


def filled_paths(pdf: bytes, index: int = 0, color: Tuple[int, int, int] = (0, 0, 0)) -> List[Rect]:
    """Rectángulos envolventes de los trazados rellenos de un color (p. ej. los módulos negros del QR)."""
    page = pdfium.PdfDocument(pdf)[index]
    height = page.get_height()
    found: List[Rect] = []
    for obj in page.get_objects(filter=[pdfium_c.FPDF_PAGEOBJ_PATH], max_depth=4):
        fill_mode, stroke = ctypes.c_int(), ctypes.c_int()
        pdfium_c.FPDFPath_GetDrawMode(obj.raw, ctypes.byref(fill_mode), ctypes.byref(stroke))
        if fill_mode.value == 0:
            continue
        r, g, b, a = (ctypes.c_uint() for _ in range(4))
        pdfium_c.FPDFPageObj_GetFillColor(obj.raw, ctypes.byref(r), ctypes.byref(g), ctypes.byref(b), ctypes.byref(a))
        if (r.value, g.value, b.value) != color:
            continue
        left, bottom, right, top = obj.get_bounds()
        found.append((left, height - top, right, height - bottom))
    return found


def union(rects: List[Rect]) -> Rect:
    return (min(r[0] for r in rects), min(r[1] for r in rects), max(r[2] for r in rects), max(r[3] for r in rects))


def attachments(pdf: bytes) -> Dict[str, bytes]:
    return read_attachments(pdf)


def text_pdf(text: str, width: float = 595, height: float = 842) -> bytes:
    """PDF de una página con un texto (para sellar en los tests)."""
    doc = PdfDocument()
    doc.new_page(width, height).text(72, 72, text)
    return doc.to_bytes()
