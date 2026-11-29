"""Dibujo sobre PDF con bibliotecas de licencia permisiva (ADR-0008): reportlab dibuja y pypdf fusiona y guarda.

Sustituye a PyMuPDF (AGPL-3.0). Las coordenadas son las de la página TAL COMO SE VE: origen en la esquina
superior izquierda del área visible (CropBox), eje y hacia abajo, en puntos, ya girada si la página tiene
/Rotate. Es lo que espera la tablet al colocar los campos (PyMuPDF dibujaba en el espacio sin girar y
descolocaba los campos de las páginas giradas).

Cada página acumula sus operaciones en una capa de reportlab que se fusiona encima del contenido original al
serializar (`PdfDocument.to_bytes`), con la transformación que corresponde a su CropBox y a su giro.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Dict, Iterator, List, Optional, Tuple

from pypdf import PageObject, PdfReader, PdfWriter, Transformation
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
    NumberObject,
    PdfObject,
    TextStringObject,
)
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas as rl_canvas

Color = Tuple[float, float, float]

# Nombres de fuente que usaba el motor (PyMuPDF) → fuentes estándar de PDF (no se incrustan; WinAnsi cubre
# el castellano, el catalán, «», · y —).
FONTS: Dict[str, str] = {"helv": "Helvetica", "hebo": "Helvetica-Bold", "cour": "Courier"}

A4: Tuple[float, float] = (595.0, 842.0)


def font_name(font: str) -> str:
    return FONTS.get(font, font)


def text_width(text: str, font: str, size: float) -> float:
    """Ancho del texto tal como se dibuja (métricas de la fuente estándar)."""
    return stringWidth(text, font_name(font), size)


@dataclass(frozen=True)
class Box:
    """Rectángulo en coordenadas visibles (y hacia abajo)."""

    x0: float
    y0: float
    x1: float
    y1: float

    @property
    def width(self) -> float:
        return self.x1 - self.x0

    @property
    def height(self) -> float:
        return self.y1 - self.y0


class PageCanvas:
    """Lienzo de una página: acumula operaciones en una capa de reportlab."""

    def __init__(self, width: float, height: float) -> None:
        self.width = width
        self.height = height
        self._buffer: Optional[io.BytesIO] = None
        self._canvas: Optional[rl_canvas.Canvas] = None

    @property
    def rect(self) -> Box:
        return Box(0.0, 0.0, self.width, self.height)

    # ── capa ──
    def _c(self) -> rl_canvas.Canvas:
        if self._canvas is None:
            self._buffer = io.BytesIO()
            self._canvas = rl_canvas.Canvas(self._buffer, pagesize=(self.width, self.height), pageCompression=1)
        return self._canvas

    def _y(self, y: float) -> float:
        return self.height - y

    def overlay_pdf(self) -> Optional[bytes]:
        if self._canvas is None or self._buffer is None:
            return None
        self._canvas.showPage()
        self._canvas.save()
        return self._buffer.getvalue()

    # ── operaciones ──
    def text(self, x: float, baseline: float, text: str, *, font: str = "helv", size: float = 11.0,
             color: Color = (0, 0, 0), opacity: float = 1.0) -> None:
        """Texto con la línea base en (x, baseline)."""
        c = self._c()
        c.saveState()
        c.setFillColorRGB(*color)
        if opacity < 1.0:
            c.setFillAlpha(opacity)
        c.setFont(font_name(font), size)
        c.drawString(x, self._y(baseline), text)
        c.restoreState()

    def rotated_text(self, cx: float, cy: float, angle: float, text: str, *, font: str, size: float,
                     color: Color, opacity: float = 1.0) -> None:
        """Texto centrado en (cx, cy) y girado `angle` grados en sentido antihorario (como se ve)."""
        c = self._c()
        c.saveState()
        c.setFillColorRGB(*color)
        if opacity < 1.0:
            c.setFillAlpha(opacity)
        c.setFont(font_name(font), size)
        c.translate(cx, self._y(cy))
        c.rotate(angle)
        c.drawString(-text_width(text, font, size) / 2, -size / 3, text)
        c.restoreState()

    def rect_shape(self, box: Box, *, stroke: Optional[Color] = None, fill: Optional[Color] = None,
                   width: float = 1.0, dash: Optional[Tuple[float, float]] = None, fill_opacity: float = 1.0) -> None:
        c = self._c()
        c.saveState()
        if stroke is not None:
            c.setStrokeColorRGB(*stroke)
            c.setLineWidth(width)
            if dash is not None:
                c.setDash(*dash)
        if fill is not None:
            c.setFillColorRGB(*fill)
            if fill_opacity < 1.0:
                c.setFillAlpha(fill_opacity)
        c.rect(box.x0, self._y(box.y1), box.width, box.height, stroke=int(stroke is not None), fill=int(fill is not None))
        c.restoreState()

    def fill_rects(self, boxes: List[Box], color: Color) -> None:
        """Muchos rectángulos rellenos en un solo trazado (módulos de un QR)."""
        c = self._c()
        c.saveState()
        c.setFillColorRGB(*color)
        path = c.beginPath()
        for b in boxes:
            path.rect(b.x0, self._y(b.y1), b.width, b.height)
        c.drawPath(path, stroke=0, fill=1)
        c.restoreState()

    def line(self, x0: float, y0: float, x1: float, y1: float, *, color: Color, width: float = 1.0) -> None:
        c = self._c()
        c.saveState()
        c.setStrokeColorRGB(*color)
        c.setLineWidth(width)
        c.line(x0, self._y(y0), x1, self._y(y1))
        c.restoreState()

    def image(self, box: Box, data: bytes) -> None:
        """Imagen (PNG o JPEG) estirada para llenar el recuadro, con su transparencia."""
        c = self._c()
        c.drawImage(ImageReader(io.BytesIO(data)), box.x0, self._y(box.y1), box.width, box.height,
                    mask="auto", preserveAspectRatio=False)


def _overlay_transform(cropbox: Tuple[float, float, float, float], rotation: int, vis_height: float) -> Transformation:
    """Lleva la capa (origen abajo a la izquierda de la vista girada, y hacia arriba) al espacio de la página."""
    cx0, cy0, cx1, cy1 = cropbox
    if rotation == 90:
        ctm = (0.0, 1.0, -1.0, 0.0, cx0 + vis_height, cy0)
    elif rotation == 180:
        ctm = (-1.0, 0.0, 0.0, -1.0, cx1, cy1)
    elif rotation == 270:
        ctm = (0.0, -1.0, 1.0, 0.0, cx0, cy1)
    else:
        ctm = (1.0, 0.0, 0.0, 1.0, cx0, cy0)
    return Transformation(ctm)


class PdfDocument:
    """PDF abierto para dibujar, añadir páginas y adjuntos, y serializar."""

    def __init__(self, data: Optional[bytes] = None) -> None:
        if data is None:
            self._writer = PdfWriter()
        else:
            reader = PdfReader(io.BytesIO(data), strict=False)
            if reader.is_encrypted:
                raise ValueError("El PDF está cifrado.")
            self._writer = PdfWriter(clone_from=reader)
        self._canvases: List[PageCanvas] = []
        for page in self._writer.pages:
            self._canvases.append(self._canvas_for(page))

    @staticmethod
    def _geometry(page: PageObject) -> Tuple[Tuple[float, float, float, float], int]:
        box = page.cropbox
        cropbox = (float(box.left), float(box.bottom), float(box.right), float(box.top))
        rotation = int(page.get("/Rotate", 0) or 0) % 360
        return cropbox, rotation

    def _canvas_for(self, page: PageObject) -> PageCanvas:
        (cx0, cy0, cx1, cy1), rotation = self._geometry(page)
        w, h = cx1 - cx0, cy1 - cy0
        return PageCanvas(h, w) if rotation in (90, 270) else PageCanvas(w, h)

    @property
    def page_count(self) -> int:
        return len(self._canvases)

    def __getitem__(self, index: int) -> PageCanvas:
        return self._canvases[index]

    def __iter__(self) -> Iterator[PageCanvas]:
        return iter(list(self._canvases))

    def new_page(self, width: float, height: float) -> PageCanvas:
        self._writer.add_blank_page(width=width, height=height)
        canvas = PageCanvas(width, height)
        self._canvases.append(canvas)
        return canvas

    # ── adjuntos (árbol /Names /EmbeddedFiles, con la clave `name` y el nombre de archivo `filename`) ──
    def add_attachment(self, name: str, data: bytes, filename: str, desc: str) -> None:
        writer = self._writer
        stream = DecodedStreamObject()
        stream.set_data(data)
        stream.update({
            NameObject("/Type"): NameObject("/EmbeddedFile"),
            NameObject("/Params"): DictionaryObject({NameObject("/Size"): NumberObject(len(data))}),
        })
        stream = stream.flate_encode()
        filespec = DictionaryObject({
            NameObject("/Type"): NameObject("/Filespec"),
            NameObject("/F"): TextStringObject(filename),
            NameObject("/UF"): TextStringObject(filename),
            NameObject("/Desc"): TextStringObject(desc),
            # T-01.3: los adjuntos son datos del propio documento (PDF/A-3 y PDF 2.0: /AFRelationship y /AF)
            NameObject("/AFRelationship"): NameObject("/Data"),
            # _add_object: pypdf no expone otra forma de registrar un objeto indirecto nuevo en el escritor
            NameObject("/EF"): DictionaryObject({NameObject("/F"): writer._add_object(stream)}),
        })
        root = writer.root_object
        if "/Names" not in root:
            root[NameObject("/Names")] = DictionaryObject()
        names_dict = root["/Names"].get_object()
        if "/EmbeddedFiles" not in names_dict:
            names_dict[NameObject("/EmbeddedFiles")] = DictionaryObject({NameObject("/Names"): ArrayObject()})
        tree = names_dict["/EmbeddedFiles"].get_object()
        if "/Kids" in tree:
            raise ValueError("Árbol de adjuntos con /Kids no admitido al escribir.")
        array = tree.setdefault(NameObject("/Names"), ArrayObject()).get_object()
        entries = {str(array[i]): array[i + 1] for i in range(0, len(array) - 1, 2)}
        if name in entries:
            raise ValueError(f"Ya existe un adjunto llamado {name!r}.")
        entries[name] = writer._add_object(filespec)
        if "/AF" not in root:
            root[NameObject("/AF")] = ArrayObject()
        root["/AF"].get_object().append(entries[name])
        array.clear()
        for key in sorted(entries):
            array.append(TextStringObject(key))
            array.append(entries[key])

    # ── serialización ──
    def to_bytes(self) -> bytes:
        for page, canvas in zip(self._writer.pages, self._canvases):
            overlay = canvas.overlay_pdf()
            if overlay is None:
                continue
            cropbox, rotation = self._geometry(page)
            layer = PdfReader(io.BytesIO(overlay)).pages[0]
            page.merge_transformed_page(layer, _overlay_transform(cropbox, rotation, canvas.height), over=True, expand=False)
        for page in self._writer.pages:
            page.compress_content_streams()
        self._writer.compress_identical_objects(remove_duplicates=True, remove_unreferenced=True)
        out = io.BytesIO()
        self._writer.write(out)
        return out.getvalue()


def read_attachments(data: bytes) -> Dict[str, bytes]:
    """Adjuntos del PDF por su clave en /Names /EmbeddedFiles (recorre /Kids)."""
    reader = PdfReader(io.BytesIO(data), strict=False)
    root = reader.trailer["/Root"]
    names = root.get("/Names")
    if names is None:
        return {}
    tree = names.get_object().get("/EmbeddedFiles")
    if tree is None:
        return {}
    found: Dict[str, bytes] = {}

    def walk(node: PdfObject) -> None:
        node = node.get_object()
        array = node.get("/Names")
        if array is not None:
            array = array.get_object()
            for i in range(0, len(array) - 1, 2):
                spec = array[i + 1].get_object()
                ef = spec.get("/EF")
                if ef is None:
                    continue
                ef = ef.get_object()
                stream = (ef.get("/F") or ef.get("/UF"))
                if stream is not None:
                    found[str(array[i])] = stream.get_object().get_data()
        for kid in node.get("/Kids", []) or []:
            walk(kid)

    walk(tree)
    return found


def blank_pdf(width: float = A4[0], height: float = A4[1]) -> bytes:
    """PDF de una página en blanco (prueba de firma del certificado)."""
    doc = PdfDocument()
    doc.new_page(width, height)
    return doc.to_bytes()
