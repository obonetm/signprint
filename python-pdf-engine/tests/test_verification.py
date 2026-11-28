"""Código Seguro de Verificación y QR en el pie de cada página (plan de evolución, A6)."""
import base64
import json
import re
from unittest.mock import patch

import pymupdf as fitz
import pytest
from fastapi import HTTPException

from main import evidence_lines, parse_verification, stamp_audit_footer, stamp_verification

CODE = "7K3M-9QX2-H4RT-0VWZ"
URL = f"https://firma.hospital.local/verificar?csv={CODE}"


# ── parse_verification ─────────────────────────────────────────────────────

def test_sin_csv_no_hay_verificacion():
    assert parse_verification(None, None) is None
    assert parse_verification("", "") is None


def test_csv_y_url_validos():
    assert parse_verification(CODE, URL) == (CODE, URL)
    assert parse_verification(CODE, None) == (CODE, None)


@pytest.mark.parametrize("code,url", [
    ("7k3m-9qx2-h4rt-0vwz", None),                  # minúsculas
    ("7K3M9QX2H4RT0VWZ", None),                      # sin guiones
    ("7K3M-9QX2-H4RT-0VWI", None),                   # I no es base32 de Crockford
    (CODE, "javascript:alert(1)"),                   # esquema no http(s)
    (CODE, "https://otro.local/verificar"),          # la URL no lleva el CSV
    (CODE, f"https://a b/verificar?csv={CODE}"),     # espacios
    (CODE, "https://x/" + "a" * 300 + CODE),         # demasiado larga
    (None, URL),                                     # URL sin CSV
])
def test_rechaza_csv_o_url_no_validos(code, url):
    with pytest.raises(HTTPException) as exc:
        parse_verification(code, url)
    assert exc.value.status_code == 422


# ── Pie de página ──────────────────────────────────────────────────────────

def _qr_drawings(page: fitz.Page):
    """Rectángulos rellenos de negro dibujados en la esquina inferior derecha (módulos del QR)."""
    w, h = page.rect.width, page.rect.height
    return [d for d in page.get_drawings()
            if d.get("fill") == (0.0, 0.0, 0.0) and d["rect"].x0 > w - 60 and d["rect"].y1 > h - 80]


def test_el_qr_no_pisa_el_pie_de_auditoria():
    """El pie de auditoría ocupa todo el ancho: el QR va encima de él."""
    doc = fitz.open()
    page = doc.new_page()
    stamp_audit_footer(page, document_id="1b69f680-f051-4e16-985e-32120fa885e1", timestamp_str="2026-11-27 10:00:00")
    stamp_verification(page, CODE, URL)
    audit_line = next(l for b in page.get_text("dict")["blocks"] for l in b["lines"]
                      if "Documento ID" in "".join(s["text"] for s in l["spans"]))
    qr = fitz.Rect()
    for d in _qr_drawings(page):
        qr |= d["rect"]
    assert not qr.is_empty
    assert qr.y1 <= audit_line["bbox"][1], "el QR se superpone a la línea de auditoría"


def test_el_pie_lleva_el_csv_la_url_y_un_qr():
    doc = fitz.open()
    page = doc.new_page()  # A4
    stamp_verification(page, CODE, URL)
    text = page.get_text()
    assert f"CSV: {CODE}" in text
    assert "https://firma.hospital.local/verificar" in text
    assert _qr_drawings(page), "no se dibujó el QR"


def test_sin_url_solo_el_csv_y_sin_qr():
    doc = fitz.open()
    page = doc.new_page()
    stamp_verification(page, CODE, None)
    assert f"CSV: {CODE}" in page.get_text()
    assert not _qr_drawings(page)


def test_en_paginas_estrechas_la_url_no_pisa_el_qr():
    doc = fitz.open()
    page = doc.new_page(width=300, height=400)
    stamp_verification(page, CODE, URL)
    text = page.get_text()
    assert f"CSV: {CODE}" in text
    assert "hospital.local" not in text  # no cabe: se remite al QR
    assert "con el QR" in text or "con el código QR" in text
    # y la línea completa cabe a la izquierda del QR
    line = next(b for b in page.get_text("dict")["blocks"] if "CSV:" in "".join(s["text"] for l in b["lines"] for s in l["spans"]))
    assert line["bbox"][2] <= page.rect.width - 6 - 42


def test_la_hoja_de_evidencias_recoge_el_csv():
    text = "\n".join(t for _, t in evidence_lines({"format": "clinicsign-evidence", "verification": {"code": CODE, "url": URL}}))
    assert f"Código seguro de verificación (CSV): {CODE}" in text
    assert URL in text


# ── Endpoint ───────────────────────────────────────────────────────────────

def _flatten(client, pdf_bytes, **extra):
    data = {"elements": "[]", "document_id": "doc-123", **extra}
    return client.post("/api/pdf/flatten", files={"file": ("t.pdf", pdf_bytes, "application/pdf")}, data=data)


def test_flatten_imprime_el_csv_en_todas_las_paginas_antes_del_sello(test_client, valid_pdf_bytes, dev_signer):
    evidence = json.dumps({"format": "clinicsign-evidence", "verification": {"code": CODE, "url": URL}})
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, verification_code=CODE, verification_url=URL, evidence_json=evidence)
    assert response.status_code == 200
    out = fitz.open(stream=response.content, filetype="pdf")
    assert out.page_count >= 2  # original + hoja de evidencias
    for i in range(out.page_count):
        assert f"CSV: {CODE}" in out[i].get_text(), f"página {i + 1} sin CSV"
        assert _qr_drawings(out[i]), f"página {i + 1} sin QR"
    # Todo lo anterior queda cubierto por el sello: el ByteRange llega hasta el final del archivo
    start, len1, start2, len2 = (int(x) for x in re.findall(rb"/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)", response.content)[0])
    assert start == 0 and start2 + len2 == len(response.content)


def test_flatten_rechaza_un_csv_no_valido(test_client, valid_pdf_bytes, dev_signer):
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, verification_code="nope")
    assert response.status_code == 422


def test_flatten_informa_del_certificado_de_sellado(test_client, valid_pdf_bytes, dev_signer):
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes)
    info = json.loads(base64.b64decode(response.headers["X-Seal-Info"]).decode("utf-8"))
    assert set(info) == {"subject", "issuer", "serial", "notBefore", "notAfter", "selfSigned", "testCertificate"}
    assert info["subject"]
    assert info["notAfter"] > info["notBefore"]
    assert info["testCertificate"] is False


def _seal_info(response):
    return json.loads(base64.b64decode(response.headers["X-Seal-Info"]).decode("utf-8"))


def test_flatten_marca_los_pdf_sellados_con_el_certificado_de_pruebas(test_client, valid_pdf_bytes, dev_signer):
    """AUDITORIA SEC-9: con ENGINE_DEV_CERT activo, cada PDF sellado con ese certificado queda identificado."""
    with patch("main.pades_signer", dev_signer), patch("main.DEV_CERT_ACTIVE", True):
        response = _flatten(test_client, valid_pdf_bytes)
    assert response.status_code == 200
    assert _seal_info(response)["testCertificate"] is True


def test_el_certificado_del_departamento_no_se_marca_como_de_pruebas(test_client, valid_pdf_bytes, dev_signer, dev_p12):
    p12, password = dev_p12
    with patch("main.pades_signer", dev_signer), patch("main.DEV_CERT_ACTIVE", True):
        response = test_client.post(
            "/api/pdf/flatten",
            files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf"), "cert_file": ("t.p12", p12, "application/x-pkcs12")},
            data={"elements": "[]", "document_id": "DOC-1", "cert_pass": password},
        )
    assert response.status_code == 200
    assert _seal_info(response)["testCertificate"] is False


def test_health_informa_del_certificado_de_pruebas(anon_client, dev_signer):
    assert anon_client.get("/health").json()["dev_cert"] is False
    with patch("main.DEV_CERT_ACTIVE", True):
        assert anon_client.get("/health").json()["dev_cert"] is True
