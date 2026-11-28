"""T-00.3 · PKI de prueba compartida (tests/pki/): reproducible, cadenas válidas, TSA y OCSP que responden, y un
PDF PAdES firmado con ella que valida con pyHanko (también sin red, solo con la información del DSS)."""

import asyncio
import datetime as dt
import hashlib
import io
import shutil
import socket
import ssl

import main
import pymupdf as fitz
import pytest
from asn1crypto import tsp
from clinicsign_test_pki import generator, spec
from clinicsign_test_pki.services import PkiServices
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.x509 import ocsp
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign import fields, signers
from pyhanko.sign.timestamps.common_utils import TimestampRequestError
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko.sign.validation.dss import DocumentSecurityStore
from pyhanko.sign.validation.generic_cms import validate_tst_signed_data
from pyhanko.sign.validation.status import TimestampSignatureStatus
from pyhanko_certvalidator import CertificateValidator

NOW = dt.datetime.now(dt.UTC)


def _blank_pdf() -> bytes:
    doc = fitz.open()
    doc.new_page().insert_text((72, 72), "Consentimiento de prueba (PKI compartida)")
    return doc.tobytes()


def _sign(pdf: bytes, signer, timestamper=None, validation_context=None) -> bytes:
    out = io.BytesIO(pdf)
    writer = IncrementalPdfFileWriter(out)
    fields.append_signature_field(writer, fields.SigFieldSpec("Firma"))
    meta = signers.PdfSignatureMetadata(
        field_name="Firma",
        subfilter=fields.SigSeedSubFilter.PADES,
        embed_validation_info=validation_context is not None,
        validation_context=validation_context,
    )
    signers.sign_pdf(writer, signature_meta=meta, signer=signer, timestamper=timestamper, in_place=True)
    return out.getvalue()


def _online_context(shared_pki, pki_services):
    """Raíz de prueba como única ancla y revocación obligatoria contra el OCSP local."""
    return shared_pki.validation_context(
        allow_fetching=True, revocation_mode="hard-fail", fetcher_backend=pki_services.fetcher_backend()
    )


# ── Generación reproducible ───────────────────────────────────────────────────


def test_lo_versionado_coincide_con_el_generador():
    assert generator.check() == []


def test_check_detecta_archivos_que_no_produce_el_generador(tmp_path):
    # tests/pki/.gitignore reincluye keys/*.key: una clave real dejada ahí entraría en git, así que check() la
    # marca como sobrante (y lo mismo con cualquier otro archivo de más en generated/)
    copy = tmp_path / "generated"
    shutil.copytree(generator.DEFAULT_OUTPUT, copy)
    (copy / "keys" / "clave-real.key").write_bytes(b"-----BEGIN PRIVATE KEY-----\n")
    (copy / "certs" / "otro.pem").write_bytes(b"-----BEGIN CERTIFICATE-----\n")
    (copy / "suelto.p12").write_bytes(b"\x30")
    (copy / "keys" / "tsa.key").unlink()
    before = sorted(p.relative_to(copy).as_posix() for p in copy.rglob("*"))

    drift = generator.check(copy)

    assert "keys/clave-real.key (sobra)" in drift
    assert "certs/otro.pem (sobra)" in drift
    assert "suelto.p12 (sobra)" in drift
    assert "keys/tsa.key (falta)" in drift
    assert "certs/tsa.pem" in drift  # con otra clave de la TSA, su certificado cambia
    # check() no escribe nada: no repone la clave que falta
    assert sorted(p.relative_to(copy).as_posix() for p in copy.rglob("*")) == before


def test_contiene_todas_las_entidades_de_la_orden(shared_pki):
    assert set(shared_pki.names) == {e.name for e in spec.ENTITIES}
    for required in ("root-ca", "intermediate-ca", "department-seal", "agents-ca", "tls-server", "tsa", "ocsp-responder"):
        assert required in shared_pki.names


def test_todos_los_certificados_estan_marcados_como_de_prueba(shared_pki):
    for name in shared_pki.names:
        org = shared_pki.cert(name).subject.get_attributes_for_oid(x509.NameOID.ORGANIZATION_NAME)[0].value
        assert "SIN VALIDEZ LEGAL" in org


def test_la_pki_no_caduca_en_el_proximo_ano(shared_pki):
    # Si falla: mueva las fechas de tests/pki/clinicsign_test_pki/spec.py y regenere (README de tests/pki)
    for name in shared_pki.names:
        cert = shared_pki.cert(name)
        assert cert.not_valid_before_utc <= NOW, name
        assert cert.not_valid_after_utc - NOW > spec.MIN_REMAINING_VALIDITY, name


def test_cada_clave_corresponde_a_su_certificado(shared_pki):
    for name in shared_pki.names:
        assert shared_pki.key(name).public_key().public_numbers() == shared_pki.cert(name).public_key().public_numbers()


# ── Cadenas ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("name", "key_usage", "eku"),
    [
        ("department-seal", {"non_repudiation"}, None),
        ("tsa", {"digital_signature"}, {"time_stamping"}),
        ("tls-server", {"digital_signature"}, {"server_auth"}),
        ("ocsp-responder", {"digital_signature"}, {"ocsp_signing"}),
        ("agent-client", {"digital_signature"}, {"client_auth"}),
    ],
)
def test_cadena_valida_hasta_la_raiz_de_prueba(shared_pki, name, key_usage, eku):
    validator = CertificateValidator(shared_pki.asn1_cert(name), validation_context=shared_pki.validation_context())
    path = asyncio.run(validator.async_validate_usage(key_usage, extended_key_usage=eku))
    expected = [shared_pki.asn1_cert(n).sha256 for n in reversed(shared_pki.chain_names(name))]
    assert [c.sha256 for c in path] == expected


def test_la_cadena_no_valida_sin_la_raiz_de_prueba(shared_pki):
    from pyhanko_certvalidator import ValidationContext
    from pyhanko_certvalidator.errors import PathBuildingError

    other = [shared_pki.asn1_cert(n) for n in ("intermediate-ca", "agents-ca")]
    context = ValidationContext(trust_roots=[], other_certs=other, allow_fetching=False)
    with pytest.raises(PathBuildingError):
        asyncio.run(CertificateValidator(shared_pki.asn1_cert("department-seal"), validation_context=context).async_validate_path())


def test_cadena_valida_con_revocacion_obligatoria_por_ocsp(shared_pki, pki_services):
    before = sum(v for k, v in pki_services.hits.items() if k.startswith("ocsp/"))
    validator = CertificateValidator(shared_pki.asn1_cert("department-seal"), validation_context=_online_context(shared_pki, pki_services))
    asyncio.run(validator.async_validate_usage({"non_repudiation"}))
    # Se consultaron el sello (a la intermedia) y la intermedia (a la raíz)
    assert sum(v for k, v in pki_services.hits.items() if k.startswith("ocsp/")) - before >= 2


def test_el_certificado_revocado_no_valida(shared_pki, pki_services):
    from pyhanko_certvalidator.errors import RevokedError

    validator = CertificateValidator(
        shared_pki.asn1_cert("department-seal-revoked"), validation_context=_online_context(shared_pki, pki_services)
    )
    with pytest.raises(RevokedError):
        asyncio.run(validator.async_validate_usage({"non_repudiation"}))


def test_tls_de_servidor_con_la_pki(shared_pki):
    with PkiServices(shared_pki, tls=True) as services:
        port = int(services.base_url.rsplit(":", 1)[1])
        context = ssl.create_default_context(cafile=str(shared_pki.trust_roots_path))
        for host in ("localhost", "127.0.0.1"):
            with socket.create_connection(("127.0.0.1", port), timeout=5) as raw, \
                    context.wrap_socket(raw, server_hostname=host) as tls:
                assert tls.version() in ("TLSv1.2", "TLSv1.3")
                peer = x509.load_der_x509_certificate(tls.getpeercert(binary_form=True))
                assert peer == shared_pki.cert("tls-server")


# ── TSA RFC 3161 ──────────────────────────────────────────────────────────────


def test_la_tsa_responde_por_http_con_un_sello_valido(shared_pki, pki_services):
    digest = hashlib.sha256(b"documento de prueba").digest()
    before = pki_services.hits["tsa"]
    token = asyncio.run(pki_services.pyhanko_http_timestamper().async_timestamp(digest, "sha256"))
    assert pki_services.hits["tsa"] == before + 1

    signed_data = token["content"]
    kwargs = asyncio.run(validate_tst_signed_data(signed_data, shared_pki.validation_context(), lambda _algo: digest))
    status = TimestampSignatureStatus(**kwargs)
    assert status.intact and status.valid and status.trusted
    tst_info = signed_data["encap_content_info"]["content"].parsed
    assert tst_info["message_imprint"]["hashed_message"].native == digest
    assert status.signing_cert.sha256 == shared_pki.asn1_cert("tsa").sha256


@pytest.mark.parametrize(
    ("body", "content_type", "expected"),
    [
        (b"no es DER", "application/timestamp-query", 400),
        (b"\x30\x00", "application/json", 415),
    ],
)
def test_la_tsa_rechaza_peticiones_no_validas(pki_services, body, content_type, expected):
    status, _, _ = pki_services.post(pki_services.tsa_url, body, content_type)
    assert status == expected


def test_el_sello_de_tiempo_incluye_la_cadena_de_la_tsa(pki_timestamper, shared_pki):
    req = tsp.TimeStampReq({
        "version": 1,
        "message_imprint": {"hash_algorithm": {"algorithm": "sha256"}, "hashed_message": b"\x00" * 32},
        "cert_req": True,
    })
    resp = pki_timestamper.request_tsa_response(req)
    assert resp["status"]["status"].native == "granted"
    embedded = {c.chosen.sha256 for c in resp["time_stamp_token"]["content"]["certificates"]}
    assert {shared_pki.asn1_cert(n).sha256 for n in ("tsa", "intermediate-ca", "root-ca")} <= embedded


# ── OCSP RFC 6960 ─────────────────────────────────────────────────────────────


def _verify_ocsp_signature(response: ocsp.OCSPResponse, signer_cert: x509.Certificate) -> None:
    signer_cert.public_key().verify(
        response.signature, response.tbs_response_bytes, padding.PKCS1v15(), response.signature_hash_algorithm
    )


@pytest.mark.parametrize("algorithm", [hashes.SHA1(), hashes.SHA256()])
def test_el_ocsp_responde_good_firmado_por_el_respondedor_delegado(shared_pki, pki_services, algorithm):
    nonce = b"nonce-de-prueba-1"
    response = pki_services.fetch_ocsp("department-seal", algorithm=algorithm, nonce=nonce)
    assert response.response_status == ocsp.OCSPResponseStatus.SUCCESSFUL
    assert response.certificate_status == ocsp.OCSPCertStatus.GOOD
    assert response.serial_number == shared_pki.cert("department-seal").serial_number
    assert response.certificates == [shared_pki.cert("ocsp-responder")]
    assert response.extensions.get_extension_for_class(x509.OCSPNonce).value.nonce == nonce
    assert response.this_update_utc <= NOW + dt.timedelta(minutes=1) < response.next_update_utc
    _verify_ocsp_signature(response, shared_pki.cert("ocsp-responder"))


def test_el_ocsp_responde_revoked_para_el_sello_revocado(shared_pki, pki_services):
    response = pki_services.fetch_ocsp("department-seal-revoked")
    revocation = shared_pki.revocation("department-seal-revoked")
    assert response.certificate_status == ocsp.OCSPCertStatus.REVOKED
    assert response.revocation_time_utc == revocation.revoked_at
    assert response.revocation_reason == x509.ReasonFlags.key_compromise


def test_la_raiz_firma_el_estado_de_sus_ca(shared_pki, pki_services):
    for name in ("intermediate-ca", "agents-ca"):
        response = pki_services.fetch_ocsp(name)
        assert response.certificate_status == ocsp.OCSPCertStatus.GOOD
        assert response.certificates == []
        _verify_ocsp_signature(response, shared_pki.cert("root-ca"))


def test_el_ocsp_de_la_ca_de_agentes_responde(shared_pki, pki_services):
    response = pki_services.fetch_ocsp("agent-client")
    assert response.certificate_status == ocsp.OCSPCertStatus.GOOD
    _verify_ocsp_signature(response, shared_pki.cert("agents-ca"))


def test_el_ocsp_responde_unknown_a_un_serie_que_no_emitio(shared_pki):
    from clinicsign_test_pki.services import OcspResponder
    from cryptography.hazmat.primitives import serialization

    issuer = shared_pki.asn1_cert("intermediate-ca")
    # Petición bien formada para la CA intermedia, pero con un número de serie que esta nunca emitió
    req = ocsp.OCSPRequestBuilder().add_certificate_by_hash(
        issuer.subject.sha1, issuer.public_key.sha1, 0xDEAD, hashes.SHA1()
    ).build()
    der = OcspResponder(shared_pki).respond("intermediate-ca", req.public_bytes(serialization.Encoding.DER))
    response = ocsp.load_der_ocsp_response(der)
    assert response.response_status == ocsp.OCSPResponseStatus.SUCCESSFUL
    assert response.certificate_status == ocsp.OCSPCertStatus.UNKNOWN


def test_el_ocsp_no_contesta_por_otra_ca_ni_peticiones_corruptas(shared_pki, pki_services):
    from cryptography.hazmat.primitives import serialization

    req = ocsp.OCSPRequestBuilder().add_certificate(
        shared_pki.cert("department-seal"), shared_pki.cert("intermediate-ca"), hashes.SHA1()
    ).build().public_bytes(serialization.Encoding.DER)
    wrong_ca = pki_services.url_for(spec.ocsp_url("agents-ca"))
    _, _, body = pki_services.post(wrong_ca, req, "application/ocsp-request")
    assert ocsp.load_der_ocsp_response(body).response_status == ocsp.OCSPResponseStatus.UNAUTHORIZED

    _, _, body = pki_services.post(pki_services.url_for(spec.ocsp_url("intermediate-ca")), b"basura", "application/ocsp-request")
    assert ocsp.load_der_ocsp_response(body).response_status == ocsp.OCSPResponseStatus.MALFORMED_REQUEST


def test_las_urls_ajenas_a_la_pki_de_prueba_se_rechazan(pki_services):
    with pytest.raises(ValueError):
        pki_services.url_for("http://ocsp.digicert.com/")


# ── PDF firmado con la PKI: valida con pyHanko ────────────────────────────────


def test_pdf_firmado_b_lt_valida_con_pyhanko_en_linea_y_sin_red(shared_pki, pki_services, pki_seal_signer):
    signed = _sign(
        _blank_pdf(), pki_seal_signer, timestamper=pki_services.pyhanko_http_timestamper(),
        validation_context=_online_context(shared_pki, pki_services),
    )
    sig = PdfFileReader(io.BytesIO(signed)).embedded_signatures[0]

    # En línea: cadena hasta la raíz de prueba y OCSP obligatorio contra el respondedor local
    online = validate_pdf_signature(sig, _online_context(shared_pki, pki_services))
    assert online.bottom_line, online.pretty_print_details()
    assert online.timestamp_validity is not None and online.timestamp_validity.trusted

    # Sin red: solo con los certificados y respuestas OCSP que se incrustaron en el DSS
    dss = DocumentSecurityStore.read_dss(PdfFileReader(io.BytesIO(signed)))
    assert len(dss.ocsps) >= 2
    offline_kwargs = {"trust_roots": [shared_pki.asn1_cert("root-ca")], "allow_fetching": False, "revocation_mode": "hard-fail"}
    offline = validate_pdf_signature(
        sig, dss.as_validation_context(offline_kwargs), ts_validation_context=dss.as_validation_context(offline_kwargs)
    )
    assert offline.bottom_line, offline.pretty_print_details()


def test_pdf_firmado_con_el_sello_revocado_no_valida(shared_pki, pki_services, pki_timestamper):
    signed = _sign(_blank_pdf(), shared_pki.signer("department-seal-revoked"), timestamper=pki_timestamper)
    sig = PdfFileReader(io.BytesIO(signed)).embedded_signatures[0]
    status = validate_pdf_signature(sig, _online_context(shared_pki, pki_services))
    assert status.intact
    assert status.revoked
    assert not status.bottom_line


def test_httptimestamper_sin_sesion_no_confia_en_la_raiz_de_prueba(shared_pki):
    # Sin `session`, HTTPTimeStamper usa el bundle de certifi: la confianza en la TSA local la da la sesión
    digest = hashlib.sha256(b"documento de prueba").digest()
    with PkiServices(shared_pki, tls=True) as services:
        client = main.HTTPTimeStamper(services.tsa_url, https=True, timeout=5)
        with pytest.raises(TimestampRequestError) as excinfo:
            asyncio.run(client.async_timestamp(digest, "sha256"))
        assert services.hits["tsa"] == 0
    chain = []
    exc: BaseException | None = excinfo.value
    while exc is not None:
        chain.append(exc)
        exc = exc.__cause__ or exc.__context__
    assert any(isinstance(e, ssl.SSLCertVerificationError) for e in chain), chain


def test_el_motor_sella_con_la_tsa_local_por_https(shared_pki, pki_seal_signer, monkeypatch):
    # TSA por HTTPS con el certificado tls-server de la PKI de prueba (el motor solo admite TSA en HTTPS), con el
    # mismo cliente que el motor: HTTPTimeStamper de pyHanko sobre aiohttp, confiando en la raíz de prueba por
    # medio de su parámetro `session`
    built = []

    def build_timestamper():
        built.append(services.pyhanko_http_timestamper())
        return built[-1]

    with PkiServices(shared_pki, tls=True) as services:
        monkeypatch.setenv("PADES_LEVEL", "B-T")
        monkeypatch.setattr(main, "build_timestamper", build_timestamper)
        out, status = main.seal_pdf_with_status(io.BytesIO(_blank_pdf()), pki_seal_signer, tsa_policy="strict")
        assert status == main.TIMESTAMP_STAMPED
        assert len(built) == 1 and type(built[0]) is main.HTTPTimeStamper
        assert built[0].url.startswith("https://")
        # pyHanko pide un sello de prueba para reservar el tamaño de la firma y después el definitivo
        assert services.hits["tsa"] >= 1

    sig = PdfFileReader(io.BytesIO(out)).embedded_signatures[0]
    result = validate_pdf_signature(sig, shared_pki.validation_context())
    assert result.intact and result.valid and result.trusted
    assert result.timestamp_validity is not None and result.timestamp_validity.trusted


def test_el_motor_acepta_el_pkcs12_del_sello_de_prueba(test_client, shared_pki):
    p12 = shared_pki.pkcs12("department-seal", "clave-de-prueba")
    res = test_client.post(
        "/api/pdf/validate-cert",
        files={"cert_file": ("sello.p12", p12, "application/x-pkcs12")},
        data={"cert_pass": "clave-de-prueba"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert "Sello Departamento de Pruebas" in body["subject"]
    assert "CA Intermedia" in body["issuer"]
    assert body["self_signed"] is False
