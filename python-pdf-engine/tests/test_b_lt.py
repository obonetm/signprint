"""T-03.1, T-03.2a y T-03.4: B-LT por defecto, TSA de respaldo y autovalidación tras sellar."""
import io

import pytest
from fastapi import HTTPException
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.timestamps import TimestampRequestError

import main
from clinicsign_test_pki.services import PkiServices
from pdf_helpers import text_pdf


class _CaidaTsa:
    """TSA que no responde (la principal caída)."""

    async def async_request_tsa_response(self, req):
        raise TimestampRequestError("sin respuesta")


@pytest.fixture
def b_lt_env(pki_trust_roots_file, monkeypatch):
    monkeypatch.setenv("PADES_LEVEL", "B-LT")
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    monkeypatch.setenv("PADES_TRUST_ROOTS_FILE", str(pki_trust_roots_file))


def _failover(services, principal_caida: bool):
    stamper = main.FailoverTimeStamper(["https://principal.example/tsa", services.tsa_url])
    real = services.pyhanko_http_timestamper()
    stamper._stampers = [_CaidaTsa() if principal_caida else real, real]
    return stamper


def test_b_lt_por_defecto_con_dss_sin_sello_de_archivo_y_autovalidado(shared_pki, pki_seal_signer, b_lt_env, monkeypatch):
    with PkiServices(shared_pki, tls=True) as services:
        monkeypatch.setattr(main, "build_timestamper", lambda: _failover(services, principal_caida=False))
        report = {}
        out, status = main.seal_pdf_with_status(io.BytesIO(text_pdf("Consentimiento")), pki_seal_signer,
                                                tsa_policy="strict", level_report=report)
    assert status == main.TIMESTAMP_STAMPED
    assert report["level"] == "B-LT"
    assert b"/DSS" in out
    assert [s.sig_object_type for s in PdfFileReader(io.BytesIO(out)).embedded_signatures] == ["/Sig"]
    assert report["validation"]["ok"] and report["validation"]["timestamp"] and report["validation"]["dss"]
    assert report["archiveExpires"]  # caducidad del certificado de la TSA: cuándo ampliar a B-LTA (T-03.3)


def test_si_la_tsa_principal_no_responde_usa_la_de_respaldo(shared_pki, pki_seal_signer, b_lt_env, monkeypatch):
    with PkiServices(shared_pki, tls=True) as services:
        stamper = _failover(services, principal_caida=True)
        monkeypatch.setattr(main, "build_timestamper", lambda: stamper)
        report = {}
        _, status = main.seal_pdf_with_status(io.BytesIO(text_pdf("Consentimiento")), pki_seal_signer,
                                              tsa_policy="strict", level_report=report)
        backup_url = services.tsa_url
    assert status == main.TIMESTAMP_STAMPED
    assert report["tsa"] == backup_url


def test_si_ninguna_tsa_responde_503_tsa_unavailable(pki_seal_signer, b_lt_env, monkeypatch):
    stamper = main.FailoverTimeStamper(["https://a.example/tsa", "https://b.example/tsa"])
    stamper._stampers = [_CaidaTsa(), _CaidaTsa()]
    monkeypatch.setattr(main, "build_timestamper", lambda: stamper)
    with pytest.raises(HTTPException) as exc:
        main.seal_pdf_with_status(io.BytesIO(text_pdf("x")), pki_seal_signer, tsa_policy="strict")
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "TSA_UNAVAILABLE"


def test_un_pdf_que_no_valida_no_se_entrega(pki_seal_signer, b_lt_env, monkeypatch):
    """T-03.4: si la autovalidación falla, 500 SEAL_VALIDATION_FAILED (el backend lo deja en ERROR_SELLADO)."""
    monkeypatch.setattr(main, "build_timestamper", lambda: None)
    with pytest.raises(HTTPException) as exc:
        main.validate_sealed(text_pdf("sin firma"), pki_seal_signer, "B-LT", expect_timestamp=True)
    assert exc.value.status_code == 500
    assert exc.value.detail["code"] == "SEAL_VALIDATION_FAILED"
