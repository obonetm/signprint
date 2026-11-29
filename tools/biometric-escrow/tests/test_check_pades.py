"""check_pades con PDF realmente sellados: B-T, B-LTA (con /DocTimeStamp) y manipulaciones (AUDITORIA ROB-2)."""
import datetime as dt
import io
import sys
from pathlib import Path

import pytest
from pypdf import PdfWriter
from pypdf.annotations import FreeText
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from asn1crypto import keys as asn1_keys, x509 as asn1_x509
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.sign import signers
from pyhanko.sign.fields import SigSeedSubFilter
from pyhanko.sign.timestamps import DummyTimeStamper
from pyhanko_certvalidator import ValidationContext
from pyhanko_certvalidator.registry import SimpleCertificateStore

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import escrow  # noqa: E402


def _key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _cert(cn, key, *, eku=None):
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
    now = dt.datetime.now(dt.timezone.utc)
    builder = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1)).not_valid_after(now + dt.timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
    )
    if eku:
        builder = builder.add_extension(x509.ExtendedKeyUsage(eku), critical=True)
    else:  # certificado de sello: pyHanko exige firma digital y no repudio al validar para B-LTA
        builder = builder.add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=True, key_encipherment=False, data_encipherment=False,
            key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False,
        ), critical=True)
    return builder.sign(key, hashes.SHA256())


def _asn1(cert, key):
    return (
        asn1_x509.Certificate.load(cert.public_bytes(serialization.Encoding.DER)),
        asn1_keys.PrivateKeyInfo.load(key.private_bytes(
            serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())),
    )


@pytest.fixture(scope="module")
def pki():
    seal_key, tsa_key = _key(), _key()
    seal_cert, seal_pk = _asn1(_cert("Sello de pruebas", seal_key), seal_key)
    tsa_cert, tsa_pk = _asn1(_cert("TSA de pruebas", tsa_key, eku=[ExtendedKeyUsageOID.TIME_STAMPING]), tsa_key)
    return {
        "signer": signers.SimpleSigner(signing_cert=seal_cert, signing_key=seal_pk,
                                       cert_registry=SimpleCertificateStore.from_certs([seal_cert])),
        "stamper": DummyTimeStamper(tsa_cert=tsa_cert, tsa_key=tsa_pk),
        "context": ValidationContext(trust_roots=[seal_cert, tsa_cert], allow_fetching=False),
    }


def _blank_pdf() -> bytes:
    """Una página A4 con el texto «Consentimiento informado» (Helvetica, contenido sin comprimir)."""
    writer = PdfWriter()
    page = writer.add_blank_page(width=595, height=842)
    font = DictionaryObject({NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
                             NameObject("/BaseFont"): NameObject("/Helvetica")})
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})})
    content = DecodedStreamObject()
    content.set_data(b"BT /F1 11 Tf 72 770 Td (Consentimiento informado) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(content)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _seal(pki, pdf: bytes, *, lta: bool) -> bytes:
    meta = signers.PdfSignatureMetadata(
        field_name="Sello", subfilter=SigSeedSubFilter.PADES, md_algorithm="sha256",
        **({"use_pades_lta": True, "embed_validation_info": True, "validation_context": pki["context"]} if lta else {}),
    )
    out = signers.sign_pdf(IncrementalPdfFileWriter(io.BytesIO(pdf)), meta, signer=pki["signer"],
                           timestamper=pki["stamper"])
    return out.getvalue()


def _check(tmp_path, pdf: bytes):
    path = tmp_path / "sellado.pdf"
    path.write_bytes(pdf)
    return escrow.check_pades(path)


def test_pdf_sellado_b_t_es_ok(pki, tmp_path):
    result, detail = _check(tmp_path, _seal(pki, _blank_pdf(), lta=False))
    assert result == "OK", detail


def test_pdf_b_lta_con_sello_de_archivo_es_ok(pki, tmp_path):
    """Antes daba FALLO: validaba la última firma (un /DocTimeStamp) y exigía que la /Sig cubriera todo el archivo."""
    result, detail = _check(tmp_path, _seal(pki, _blank_pdf(), lta=True))
    assert result == "OK", detail
    assert "sellos de archivo intactos: 1/1" in detail


def test_contenido_manipulado_es_fallo(pki, tmp_path):
    sealed = bytearray(_seal(pki, _blank_pdf(), lta=False))
    pos = sealed.find(b"Consentimiento")
    if pos < 0:  # el texto va comprimido: se altera un byte del principio del archivo (dentro del rango firmado)
        pos = 20
    sealed[pos] ^= 0x01
    result, _ = _check(tmp_path, bytes(sealed))
    assert result == "FALLO"


def test_cambio_posterior_que_no_es_de_archivo_es_fallo(pki, tmp_path):
    """Una revisión incremental con contenido nuevo (aquí, una anotación) después del sello no se admite."""
    path = tmp_path / "modificado.pdf"
    path.write_bytes(_seal(pki, _blank_pdf(), lta=False))
    writer = PdfWriter(io.BytesIO(path.read_bytes()), incremental=True)  # en modo incremental el origen es el primer argumento
    writer.add_annotation(page_number=0, annotation=FreeText(text="añadido después de sellar", rect=(100, 700, 300, 740)))
    with path.open("wb") as fh:
        writer.write(fh)
    result, detail = escrow.check_pades(path)
    assert result == "FALLO", detail


def test_pdf_sin_firma_es_fallo(tmp_path):
    assert _check(tmp_path, _blank_pdf())[0] == "FALLO"
