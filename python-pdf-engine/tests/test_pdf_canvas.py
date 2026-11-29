"""pdf_canvas: dibujo con reportlab + pypdf (ADR-0008, sustituye a PyMuPDF)."""
import io

import pypdfium2 as pdfium
import pytest
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas

from main import DrawElement, inject_texto
from pdf_canvas import Box, PdfDocument, blank_pdf, read_attachments, text_width
from pdf_helpers import page_size, page_text


def _source(width=595, height=842, rotate=0, cropbox=None) -> bytes:
    """PDF de una página en blanco, opcionalmente girado (/Rotate) o con CropBox desplazado."""
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(width, height))
    c.showPage()
    c.save()
    writer = PdfWriter(clone_from=PdfReader(io.BytesIO(buf.getvalue())))
    page = writer.pages[0]
    if rotate:
        page.rotate(rotate)
    if cropbox:
        page.cropbox.lower_left = cropbox[:2]
        page.cropbox.upper_right = cropbox[2:]
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _pixel(pdf: bytes, x: float, y: float):
    """Color del píxel en coordenadas visibles (origen arriba a la izquierda), tal como lo ve un lector."""
    image = pdfium.PdfDocument(pdf)[0].render(scale=1).to_pil().convert("RGB")
    return image.getpixel((int(x), int(y)))


@pytest.mark.parametrize("rotate", [0, 90, 180, 270])
@pytest.mark.parametrize("cropbox", [None, (20, 40, 580, 800)])
def test_dibuja_en_las_coordenadas_visibles_aunque_la_pagina_este_girada_o_recortada(rotate, cropbox):
    """La tablet coloca los campos sobre la página tal como se ve. PyMuPDF dibujaba en el espacio sin girar y
    descolocaba las firmas de las páginas giradas; aquí el recuadro cae donde se ve, con cualquier giro y CropBox."""
    doc = PdfDocument(_source(rotate=rotate, cropbox=cropbox))
    page = doc[0]
    expected = (560, 760) if cropbox else (595, 842)
    if rotate in (90, 270):
        expected = expected[::-1]
    assert (page.width, page.height) == expected
    page.rect_shape(Box(100, 60, 180, 100), fill=(0, 0, 0))
    pdf = doc.to_bytes()
    assert page_size(pdf) == pytest.approx(expected) or page_size(pdf) == pytest.approx(expected[::-1])
    assert _pixel(pdf, 140, 80) == (0, 0, 0)          # dentro del recuadro
    assert _pixel(pdf, 140, 140) == (255, 255, 255)   # debajo, fuera del recuadro
    assert _pixel(pdf, 220, 80) == (255, 255, 255)    # a la derecha, fuera del recuadro


def test_el_texto_del_campo_se_escala_al_ancho_visible_de_la_pagina_girada():
    doc = PdfDocument(_source(rotate=90))
    page = doc[0]
    inject_texto(page, DrawElement(tipo="texto", valor="Paciente: José Núñez", x=100, y=100, width=300, height=30))
    pdf = doc.to_bytes()
    assert "Paciente: José Núñez" in page_text(pdf)


def test_escribe_la_raya_y_los_caracteres_del_castellano_y_el_catalan():
    """PyMuPDF con Helvetica escribía «—» como «·»: la hoja de evidencias usa la raya para «sin dato»."""
    doc = PdfDocument()
    doc.new_page(595, 842).text(40, 100, "Plantilla: — · Núria Pellicer l·l «ç» ñ")
    assert "Plantilla: — · Núria Pellicer l·l «ç» ñ" in page_text(doc.to_bytes())


def test_mide_el_texto_igual_que_lo_dibuja():
    """La línea del CSV decide si cabe la URL por el ancho medido: con acentos no puede quedarse corto."""
    assert text_width("Verifique este documento", "cour", 10) == pytest.approx(24 * 6.0)  # Courier: 0,6 em
    assert text_width("ÁÉÍÓÚ ñ", "cour", 10) == pytest.approx(7 * 6.0)


def test_adjuntos_con_clave_y_nombre_de_archivo_propios_y_sin_repetir():
    doc = PdfDocument(blank_pdf())
    doc.add_attachment("evidence", b'{"a":1}', "evidence.json", "Registro")
    doc.add_attachment("biometric_data", b"abc", "biometric_data.b64", "Vector")
    with pytest.raises(ValueError):
        doc.add_attachment("evidence", b"{}", "evidence.json", "Registro")
    pdf = doc.to_bytes()
    assert read_attachments(pdf) == {"evidence": b'{"a":1}', "biometric_data": b"abc"}
    names = PdfReader(io.BytesIO(pdf)).trailer["/Root"]["/Names"]["/EmbeddedFiles"]["/Names"]
    spec = names[names.index("evidence") + 1].get_object()
    assert (spec["/F"], spec["/Desc"]) == ("evidence.json", "Registro")


def test_rechaza_un_pdf_cifrado():
    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    writer.encrypt("secreto")
    out = io.BytesIO()
    writer.write(out)
    with pytest.raises(ValueError):
        PdfDocument(out.getvalue())
