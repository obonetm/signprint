"""T-01.3: el sobre biométrico y el registro de evidencias van adjuntos como datos del documento
(/AFRelationship /Data, /AF) y bajo el sello PAdES: alterar el adjunto invalida la firma."""
import io
import json
from unittest.mock import patch

from pypdf import PdfReader

from main import attachments_coverage

VECTOR = "eyJ2IjoyLCJhbGciOiJSU0EtT0FFUC0yNTYrQTI1NkdDTSJ9"
EVIDENCE = json.dumps({"format": "clinicsign-evidence", "document": {"id": "doc-1"}})


def _sealed(client, pdf_bytes, signer) -> bytes:
    with patch("main.pades_signer", signer):
        response = client.post(
            "/api/pdf/flatten",
            files={"file": ("t.pdf", pdf_bytes, "application/pdf")},
            data={"elements": "[]", "document_id": "doc-1", "encrypted_vector": VECTOR, "evidence_json": EVIDENCE},
        )
    assert response.status_code == 200
    return response.content


def test_los_adjuntos_son_datos_del_documento(test_client, valid_pdf_bytes, dev_signer):
    pdf = _sealed(test_client, valid_pdf_bytes, dev_signer)
    root = PdfReader(io.BytesIO(pdf)).trailer["/Root"]
    specs = [ref.get_object() for ref in root["/AF"]]
    assert sorted(str(s["/F"]) for s in specs) == ["biometric_data.b64", "evidence.json"]
    assert all(s["/AFRelationship"] == "/Data" for s in specs)


def test_los_adjuntos_quedan_bajo_el_sello(test_client, valid_pdf_bytes, dev_signer):
    report = attachments_coverage(_sealed(test_client, valid_pdf_bytes, dev_signer))
    assert report["sealed"] and report["intact"] and report["attachmentsCovered"]
    assert sorted(report["attachments"]) == ["biometric_data", "evidence"]


def test_alterar_el_adjunto_invalida_la_firma(test_client, valid_pdf_bytes, dev_signer):
    pdf = bytearray(_sealed(test_client, valid_pdf_bytes, dev_signer))
    # El adjunto va comprimido: se altera un byte de su flujo (dentro del rango firmado)
    reader = PdfReader(io.BytesIO(bytes(pdf)))
    names = reader.trailer["/Root"]["/Names"]["/EmbeddedFiles"]["/Names"]
    stream_ref = names[names.index("biometric_data") + 1].get_object()["/EF"]["/F"].indirect_reference
    marker = f"{stream_ref.idnum} {stream_ref.generation} obj".encode()
    start = pdf.index(b"stream", pdf.index(marker)) + len(b"stream\r\n")
    pdf[start + 2] ^= 0x01
    report = attachments_coverage(bytes(pdf))
    assert not report["attachmentsCovered"]
    assert not report["intact"]


def test_endpoint_de_verificacion(test_client, valid_pdf_bytes, dev_signer):
    pdf = _sealed(test_client, valid_pdf_bytes, dev_signer)
    response = test_client.post("/api/pdf/verify-attachments", files={"file": ("s.pdf", pdf, "application/pdf")})
    assert response.status_code == 200
    assert response.json()["attachmentsCovered"] is True
