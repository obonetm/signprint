"""AUDITORIA fase 10a: los pasos en que se dividió flatten_pdf, probados por separado.
El endpoint completo sigue cubierto por test_main.py, test_evidence.py y test_verification.py."""
import io
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from main import (
    MAX_FILE_SIZE, DrawElement, check_pages, embed_attachment, parse_elements, read_pdf_upload, stamp_pages,
)
from pdf_canvas import PdfDocument
from pdf_helpers import attachments, page_count, page_text


def _status(fn, *args):
    with pytest.raises(HTTPException) as exc:
        fn(*args)
    return exc.value.status_code


def test_parse_elements():
    els = parse_elements('[{"tipo":"texto","valor":"x","x":1,"y":2,"pagina":1}]')
    assert len(els) == 1 and els[0].valor == "x"
    assert _status(parse_elements, '{"tipo":"texto"}') == 422
    assert _status(parse_elements, "no-json") == 422


def test_read_pdf_upload():
    upload = lambda data: SimpleNamespace(file=io.BytesIO(data))  # noqa: E731
    assert read_pdf_upload(upload(b"%PDF-1.4")) == b"%PDF-1.4"
    assert _status(read_pdf_upload, upload(b"")) == 422
    assert _status(read_pdf_upload, upload(b"0" * (MAX_FILE_SIZE + 1))) == 413


def test_check_pages_rechaza_elementos_fuera_del_documento():
    el = DrawElement(tipo="texto", valor="x", x=1, y=1, pagina=3)
    check_pages([el], 3, "doc")
    with pytest.raises(HTTPException) as exc:
        check_pages([el], 2, "doc")
    assert exc.value.status_code == 422 and "página 3" in exc.value.detail


def test_stamp_pages_y_adjuntos():
    doc = PdfDocument()
    doc.new_page(595, 842)
    doc.new_page(595, 842)
    stamp_pages(doc, "DOC-1", None)
    embed_attachment(doc, "evidence", b"{}", "evidence.json", "desc", "el registro")
    with pytest.raises(HTTPException) as exc:
        embed_attachment(doc, "evidence", b"{}", "evidence.json", "desc", "el registro")  # nombre repetido
    assert exc.value.status_code == 500 and "el registro" in exc.value.detail
    pdf = doc.to_bytes()
    assert all("DOC-1" in page_text(pdf, i) for i in range(page_count(pdf)))
    assert attachments(pdf) == {"evidence": b"{}"}
