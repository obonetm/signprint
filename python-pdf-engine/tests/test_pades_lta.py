"""E5 · PAdES B-LTA: información de validación (DSS) + sello de archivo, renovación y caída a B-T."""
import datetime as dt
import io

import pymupdf as fitz
import pytest
from asn1crypto import keys as asn1_keys, x509 as asn1_x509
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign import signers
from pyhanko.sign.timestamps import DummyTimeStamper
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext
from pyhanko_certvalidator.registry import SimpleCertificateStore

import main

NOW = dt.datetime.now(dt.timezone.utc)


def _key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _cert(subject, issuer, pub, issuer_key, *, ca=False, eku=None, days=365):
    b = (x509.CertificateBuilder()
         .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, subject)]))
         .issuer_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, issuer)]))
         .public_key(pub).serial_number(x509.random_serial_number())
         .not_valid_before(NOW - dt.timedelta(days=1)).not_valid_after(NOW + dt.timedelta(days=days))
         .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True))
    if ca:
        b = b.add_extension(x509.KeyUsage(True, False, False, False, False, True, True, False, False), critical=True)
    else:
        b = b.add_extension(x509.KeyUsage(True, True, False, False, False, False, False, False, False), critical=True)
    if eku:
        b = b.add_extension(x509.ExtendedKeyUsage(eku), critical=True)
    return b.sign(issuer_key, hashes.SHA256())


def _asn1_cert(c):
    return asn1_x509.Certificate.load(c.public_bytes(serialization.Encoding.DER))


def _asn1_key(k):
    return asn1_keys.PrivateKeyInfo.load(k.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))


@pytest.fixture(scope="module")
def pki():
    ca_key = _key()
    ca = _cert("ClinicSign Test CA", "ClinicSign Test CA", ca_key.public_key(), ca_key, ca=True, days=3650)
    tsa_key = _key()
    tsa = _cert("ClinicSign Test TSA", "ClinicSign Test CA", tsa_key.public_key(), ca_key, eku=[ExtendedKeyUsageOID.TIME_STAMPING], days=200)
    sig_key = _key()
    sig = _cert("Hospital de Prueba (sello)", "ClinicSign Test CA", sig_key.public_key(), ca_key)
    store = SimpleCertificateStore.from_certs([_asn1_cert(ca)])
    signer = signers.SimpleSigner(signing_cert=_asn1_cert(sig), signing_key=_asn1_key(sig_key), cert_registry=store)
    stamper = DummyTimeStamper(tsa_cert=_asn1_cert(tsa), tsa_key=_asn1_key(tsa_key), certs_to_embed=SimpleCertificateStore.from_certs([_asn1_cert(ca)]))
    return {"ca": ca, "tsa": tsa, "signer": signer, "stamper": stamper}


@pytest.fixture
def lta_env(pki, tmp_path, monkeypatch):
    roots = tmp_path / "roots.pem"
    roots.write_bytes(pki["ca"].public_bytes(serialization.Encoding.PEM))
    monkeypatch.setenv("PADES_LEVEL", "B-LTA")
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    monkeypatch.setenv("PADES_TRUST_ROOTS_FILE", str(roots))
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
    status_v = validate_pdf_signature(sig, ValidationContext(trust_roots=[_asn1_cert(lta_env["ca"])]))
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
    assert validate_pdf_signature(sig, ValidationContext(trust_roots=[_asn1_cert(lta_env["ca"])])).intact


def test_renovacion_sin_tsa_responde_409(test_client, monkeypatch):
    monkeypatch.setattr(main, "build_timestamper", lambda: None)
    res = test_client.post("/api/pdf/renew-archive-timestamp", files={"file": ("d.pdf", _blank_pdf(), "application/pdf")})
    assert res.status_code == 409
