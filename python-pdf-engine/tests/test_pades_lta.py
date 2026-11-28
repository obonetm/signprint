"""E5 · PAdES B-LTA: información de validación (DSS) + sello de archivo, renovación y caída a B-T.

Usa la PKI de prueba compartida (tests/pki/, T-00.3): raíz → intermedia → sello y TSA."""
import datetime as dt
import io

import main
import pymupdf as fitz
import pytest
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign import signers
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext
from pyhanko_certvalidator.registry import SimpleCertificateStore


@pytest.fixture(scope="module")
def pki(shared_pki):
    return {
        "ca": shared_pki.asn1_cert("root-ca"),
        "tsa": shared_pki.cert("tsa"),
        "signer": shared_pki.signer("department-seal"),
        "stamper": shared_pki.timestamper(),
    }


@pytest.fixture
def lta_env(pki, pki_trust_roots_file, monkeypatch):
    monkeypatch.setenv("PADES_LEVEL", "B-LTA")
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    monkeypatch.setenv("PADES_TRUST_ROOTS_FILE", str(pki_trust_roots_file))
    monkeypatch.setattr(main, "build_timestamper", lambda: pki["stamper"])
    return pki


def _blank_pdf() -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), "Consentimiento de prueba")
    return doc.tobytes()


def _sig_kinds(pdf: bytes):
    return [s.sig_object_type for s in PdfFileReader(io.BytesIO(pdf)).embedded_signatures]


def test_b_lta_incluye_dss_y_sello_de_archivo(lta_env):
    report = {}
    out, status = main.seal_pdf_with_status(io.BytesIO(_blank_pdf()), lta_env["signer"], level_report=report)
    assert status == main.TIMESTAMP_STAMPED
    assert report["level"] == "B-LTA"
    assert b"/DSS" in out
    assert _sig_kinds(out) == ["/Sig", "/DocTimeStamp"]
    expected = lta_env["tsa"].not_valid_after_utc.replace(microsecond=0)
    assert dt.datetime.fromisoformat(report["archiveExpires"]) == expected

    sig = PdfFileReader(io.BytesIO(out)).embedded_signatures[0]
    status_v = validate_pdf_signature(sig, ValidationContext(trust_roots=[lta_env["ca"]]))
    assert status_v.intact and status_v.valid


def test_sin_cadena_de_confianza_de_la_tsa_cae_a_b_t(lta_env, monkeypatch):
    monkeypatch.delenv("PADES_TRUST_ROOTS_FILE")
    report = {}
    # Un firmante que no incluye su CA y una CA que no está en ninguna lista: la cadena no se puede validar
    orphan = signers.SimpleSigner(signing_cert=lta_env["signer"].signing_cert, signing_key=lta_env["signer"].signing_key, cert_registry=SimpleCertificateStore())
    out, _ = main.seal_pdf_with_status(io.BytesIO(_blank_pdf()), orphan, level_report=report)
    assert report["level"] == "B-T"
    assert "ltaError" in report
    assert _sig_kinds(out) == ["/Sig"]


def test_b_t_por_defecto(lta_env, monkeypatch):
    monkeypatch.setenv("PADES_LEVEL", "B-T")
    report = {}
    out, _ = main.seal_pdf_with_status(io.BytesIO(_blank_pdf()), lta_env["signer"], level_report=report)
    assert report["level"] == "B-T"
    assert b"/DSS" not in out


def test_renovacion_anade_un_sello_de_archivo_sin_tocar_lo_anterior(lta_env, test_client):
    sealed, _ = main.seal_pdf_with_status(io.BytesIO(_blank_pdf()), lta_env["signer"], level_report={})
    res = test_client.post("/api/pdf/renew-archive-timestamp", files={"file": ("d.pdf", sealed, "application/pdf")})
    assert res.status_code == 200, res.text
    renewed = res.content
    assert renewed[: len(sealed)] == sealed
    assert _sig_kinds(renewed) == ["/Sig", "/DocTimeStamp", "/DocTimeStamp"]
    assert res.headers["X-Pades-Level"] == "B-LTA"
    assert res.headers["X-Archive-Expires"]
    sig = PdfFileReader(io.BytesIO(renewed)).embedded_signatures[0]
    assert validate_pdf_signature(sig, ValidationContext(trust_roots=[lta_env["ca"]])).intact


def test_renovacion_sin_tsa_responde_409(test_client, monkeypatch):
    monkeypatch.setattr(main, "build_timestamper", lambda: None)
    res = test_client.post("/api/pdf/renew-archive-timestamp", files={"file": ("d.pdf", _blank_pdf(), "application/pdf")})
    assert res.status_code == 409
