"""Documento de revocación del consentimiento (plan de evolución, B5)."""
from main import evidence_lines
from pdf_helpers import page_count, page_text

BODY = {
    "department": "Cirugía",
    "template": "Consentimiento anestesia",
    "signedAt": "26/11/2026 16:18",
    "csv": "JC2T-ZJ1W-BSXX-Q238",
    "sha256": "a" * 64,
    "fields": [{"label": "Firma de quien revoca", "x": 60, "y": 600, "width": 200, "height": 70}],
}


def test_genera_una_pagina_que_identifica_lo_revocado(test_client):
    response = test_client.post("/api/pdf/revocation-form", json=BODY)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert page_count(response.content) == 1
    text = page_text(response.content).replace("\r", " ").replace("\n", " ")
    for expected in ["REVOCACIÓN DEL CONSENTIMIENTO", "Cirugía", "Consentimiento anestesia", "26/11/2026 16:18",
                     "JC2T-ZJ1W-BSXX-Q238", "a" * 64, "8.5", "Firma de quien revoca"]:
        assert expected in text, expected


def test_rechaza_datos_no_validos(test_client):
    assert test_client.post("/api/pdf/revocation-form", json={**BODY, "sha256": "zz"}).status_code == 422
    assert test_client.post("/api/pdf/revocation-form", json={**BODY, "fields": [{**BODY["fields"][0], "x": 9999}]}).status_code == 422


def test_la_hoja_de_evidencias_de_la_revocacion_cita_el_original():
    ev = {"format": "clinicsign-evidence", "revokes": {"documentId": "doc-1", "csv": "JC2T-ZJ1W-BSXX-Q238", "template": "Anestesia",
                                                 "signedAt": "2026-11-26T15:18:00.000Z", "signedPdfSha256": "b" * 64}}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "Revocación del consentimiento (Ley 41/2002, art. 8.5)" in text
    assert "doc-1" in text and "JC2T-ZJ1W-BSXX-Q238" in text and "b" * 64 in text
    assert "Ese PDF no se modifica" in text
