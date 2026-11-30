"""Hoja de evidencias de firma (funcionalidad A4)."""
import json
import re
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from main import EVIDENCE_MAX_BYTES, append_evidence_pages, evidence_lines, parse_evidence
from pdf_canvas import PdfDocument
from pdf_helpers import attachments, page_count, page_size, page_text

ORIGINAL_SHA = "a" * 64
IMAGE_SHA = "b" * 64
ENVELOPE_SHA = "c" * 64
CHAIN_HASH = "d" * 64

EVIDENCE = {
    "format": "clinicsign-evidence",
    "version": 1,
    "document": {"id": "doc-123", "originalSha256": ORIGINAL_SHA, "department": "Cirugía", "template": "Consentimiento", "originPc": "PC-ADM-01"},
    "serverTime": "2026-11-26T09:00:00.000Z",
    "tsaPolicy": "fallback",
    "professional": {"operatorId": "ENF-1", "name": "Ana Pérez", "role": "nurse"},
    "tablet": "TABLET-ABC",
    "fields": [{
        "field": 1, "page": 1, "level": "N1", "required": "N2", "imageSha256": IMAGE_SHA,
        "summary": {"source": "web-pointer", "pointerTypes": ["touch"], "sampleCount": 120, "sampleRateHz": 62.5, "pressureVaries": False, "tiltAvailable": False},
    }],
    "override": {"fields": [1], "reason": "El paciente no puede sujetar el lápiz"},
    "biometric": {"status": "bound", "envelopeSha256": ENVELOPE_SHA, "keyId": "k-123"},
    "auditChain": {"seq": 42, "hash": CHAIN_HASH},
}


# ── parse_evidence ─────────────────────────────────────────────────────────

def test_parse_evidence_sin_registro_devuelve_none():
    assert parse_evidence(None) is None
    assert parse_evidence("") is None


@pytest.mark.parametrize("raw", ["{roto", "[]", json.dumps({"format": "otro"})])
def test_parse_evidence_rechaza_registros_invalidos(raw):
    with pytest.raises(HTTPException) as exc:
        parse_evidence(raw)
    assert exc.value.status_code == 422


def test_parse_evidence_rechaza_registros_enormes():
    raw = json.dumps({"format": "clinicsign-evidence", "relleno": "x" * EVIDENCE_MAX_BYTES})
    with pytest.raises(HTTPException) as exc:
        parse_evidence(raw)
    assert exc.value.status_code == 413


# ── Contenido de la hoja ───────────────────────────────────────────────────

def test_la_hoja_recoge_hashes_nivel_justificacion_y_auditoria():
    text = "\n".join(t for _, t in evidence_lines(EVIDENCE))
    for expected in [
        "Hoja de evidencias de firma", "doc-123", ORIGINAL_SHA, IMAGE_SHA, ENVELOPE_SHA, CHAIN_HASH,
        "nivel N1 (mínimo exigido N2)", "dedo", "120 muestras a 62.5 Hz", "sin presión variable",
        "El paciente no puede sujetar el lápiz", "Ana Pérez (ENF-1, nurse)", "TABLET-ABC", "nº 42", "evidence.json",
    ]:
        assert expected in text, expected


def test_la_hoja_tolera_campos_ausentes():
    lines = evidence_lines({"format": "clinicsign-evidence"})
    text = "\n".join(t for _, t in lines)
    assert "El documento no contiene firmas manuscritas." in text
    assert "Sin vector biométrico." in text
    assert "Sin registros previos" in text
    assert "no tenía configurado el texto informativo" in text


def test_la_hoja_lista_los_firmantes_con_su_identificacion():
    ev = {**EVIDENCE, "signers": [
        {"order": 1, "roleLabel": "Paciente", "status": "SIGNED", "fields": [1], "name": "Ana García López",
         "idType": "DNI", "idNumberMasked": "*****678Z", "method": "DOCUMENTO", "evidenceLevel": "N2"},
        {"order": 2, "roleLabel": "Representante legal", "status": "SIGNED", "fields": [2], "name": "Luis García",
         "idType": "NINGUNO", "method": "CONOCIDO", "relation": "padre"},
        {"order": 3, "roleLabel": "Profesional responsable", "status": "SIGNED", "fields": [3], "name": "Ana Pérez",
         "method": "SESION", "operatorId": "ENF-1"},
        {"order": 4, "roleLabel": "Testigo", "status": "NOT_SIGNED", "fields": []},
    ]}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "1. Paciente: Ana García López · DNI *****678Z · identificado con el documento presentado · firma(s) 1 · nivel N2" in text
    assert "relación con el paciente: padre · conocido por el profesional" in text
    assert "3. Profesional responsable: Ana Pérez (ENF-1), autenticado con su sesión y PIN · firma(s) 3" in text
    assert "4. Testigo: firmante opcional, no firmó." in text


def test_la_hoja_recoge_el_traspaso_de_la_tablet():
    ev = {**EVIDENCE, "fullReadRequired": True, "signers": [
        {"order": 1, "roleLabel": "Paciente", "status": "SIGNED", "fields": [1], "name": "Ana García",
         "handoff": {"pagesRead": 3, "totalPages": 3, "readAllPages": True, "readAloud": True, "magnified": False,
                     "startedAt": "2026-11-27T09:00:00.000Z", "endedAt": "2026-11-27T09:04:00.000Z"}},
        {"order": 2, "roleLabel": "Testigo", "status": "SIGNED", "fields": [2], "name": "Luis", "handoff": None},
        {"order": 3, "roleLabel": "Profesional responsable", "status": "SIGNED", "fields": [3], "method": "SESION"},
    ]}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "tuvo en pantalla 3 de 3 páginas; usó la lectura en voz alta" in text
    assert "El profesional recuperó la tablet con su PIN." in text
    assert "Firmó sin traspaso registrado de la tablet." in text
    assert "exigía que cada firmante leyera todas las páginas" in text
    assert text.count("Tablet entregada") == 1  # el profesional no se traspasa


@pytest.mark.parametrize("signed,expected", [
    (True, "firma para dejar constancia de su negativa"),
    (False, "no ha querido firmar; el profesional responsable registra la negativa"),
])
def test_la_hoja_documenta_la_negativa(signed, expected):
    ev = {**EVIDENCE, "consent": {"decision": "REJECTED", "role": "PATIENT", "roleLabel": "Paciente",
                                  "reason": "Prefiere no recibir transfusiones", "signedByRejecter": signed}}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "CONSENTIMIENTO DENEGADO" in text
    assert expected in text
    assert "Motivo: Prefiere no recibir transfusiones" in text


def test_flatten_marca_cada_pagina_como_denegada(test_client, valid_pdf_bytes, dev_signer):
    ev = {**EVIDENCE, "consent": {"decision": "REJECTED", "role": "PATIENT", "roleLabel": "Paciente", "reason": "", "signedByRejecter": True}}
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, json.dumps(ev))
    assert response.status_code == 200
    out = response.content
    assert "CONSENTIMIENTO DENEGADO" in page_text(out, 0)   # el documento original lleva la marca
    assert page_count(out) >= 2


def test_sin_negativa_no_hay_marca(test_client, valid_pdf_bytes, dev_signer):
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, json.dumps(EVIDENCE))
    out = response.content
    assert "DENEGADO" not in "".join(page_text(out, i) for i in range(page_count(out)))


@pytest.mark.parametrize("status,expected", [
    ("match", "La tablet confirmó que mostró este texto"),
    ("different", "mostró una versión distinta"),
    ("not-reported", "no informó de qué texto mostró"),
])
def test_la_hoja_recoge_el_texto_informativo_y_si_se_mostro(status, expected):
    ev = {**EVIDENCE, "privacyNotice": {"text": "Responsable: Hospital de Prueba.", "sha256": "f" * 64, "shownOnTablet": status}}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "Información al interesado (RGPD art. 13)" in text
    assert "«Responsable: Hospital de Prueba.»" in text
    assert "f" * 64 in text
    assert expected in text


def test_append_evidence_pages_usa_el_tamano_de_la_ultima_pagina_y_pagina_si_no_cabe():
    doc = PdfDocument()
    doc.new_page(400, 300)  # página pequeña: la hoja ocupa varias
    added = append_evidence_pages(doc, EVIDENCE)
    assert added >= 2
    pdf = doc.to_bytes()
    assert page_count(pdf) == 1 + added
    assert all(page_size(pdf, i) == (400, 300) for i in range(page_count(pdf)))
    full = "".join(page_text(pdf, i) for i in range(1, page_count(pdf)))
    assert ORIGINAL_SHA in full.replace("\n", "")
    assert "Firma por debajo del nivel exigido" in full


# ── Endpoint: la hoja y el adjunto quedan dentro del PDF sellado ──────────

def _flatten(client, pdf_bytes, evidence_raw=None, vector=None):
    data = {"elements": "[]", "document_id": "doc-123"}
    if evidence_raw is not None:
        data["evidence_json"] = evidence_raw
    if vector is not None:
        data["encrypted_vector"] = vector
    return client.post("/api/pdf/flatten", files={"file": ("t.pdf", pdf_bytes, "application/pdf")}, data=data)


def test_flatten_anade_la_hoja_y_el_registro_evidence_json(test_client, valid_pdf_bytes, dev_signer):
    raw = json.dumps(EVIDENCE, ensure_ascii=False)
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, raw, vector="eyJ2IjoyfQ==")
    assert response.status_code == 200
    out = response.content
    added = int(response.headers["X-Evidence-Pages"])
    assert added >= 1
    assert page_count(out) == 1 + added
    assert "Hoja de evidencias de firma" in page_text(out, 1)
    # El pie de auditoría también va en las páginas de evidencias
    assert "Documento ID: doc-123" in page_text(out, page_count(out) - 1)
    # Adjunto: exactamente los bytes recibidos, junto al vector biométrico
    found = attachments(out)
    assert sorted(found) == ["biometric_data", "evidence"]
    assert found["evidence"] == raw.encode("utf-8")


def test_el_sello_pades_cubre_la_hoja_y_el_registro(test_client, valid_pdf_bytes, dev_signer):
    """La firma PAdES abarca todo el archivo salvo su propio hueco: hoja y adjunto quedan protegidos."""
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, json.dumps(EVIDENCE))
    pdf = response.content
    ranges = re.findall(rb"/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]", pdf)
    assert len(ranges) == 1
    start, len1, start2, len2 = (int(x) for x in ranges[0])
    assert start == 0
    assert start2 + len2 == len(pdf)
    # La hoja se escribió antes de la firma: está en la parte cubierta (antes del hueco de la firma)
    covered = pdf[:len1]
    assert b"evidence.json" in covered or b"evidence" in covered


def test_sin_registro_no_se_anade_hoja(test_client, valid_pdf_bytes, dev_signer):
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes)
    assert response.status_code == 200
    assert response.headers["X-Evidence-Pages"] == "0"
    out = response.content
    assert page_count(out) == 1
    assert attachments(out) == {}


def test_un_registro_invalido_no_produce_un_pdf(test_client, valid_pdf_bytes, dev_signer):
    with patch("main.pades_signer", dev_signer):
        response = _flatten(test_client, valid_pdf_bytes, json.dumps({"format": "otro"}))
    assert response.status_code == 422


def test_evidence_lines_muestra_la_categoria_del_profesional():
    # ADR-0018: todos los profesionales tienen el rol de firma; la hoja muestra su categoría
    ev = {**EVIDENCE, "professional": {"operatorId": "ENF-1", "name": "Ana Pérez", "role": "professional", "category": "Enfermero"}}
    text = "\n".join(t for _, t in evidence_lines(ev))
    assert "Profesional responsable: Ana Pérez (ENF-1, Enfermero)" in text
