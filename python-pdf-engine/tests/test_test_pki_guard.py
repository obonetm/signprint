"""Issue #7: fuera de ENVIRONMENT=development el motor rechaza la PKI de prueba de tests/pki (sus claves son públicas).

El resto de los tests la usan con `allow_test_pki` (conftest); aquí se activa el motor de producción con
`production_engine` o se llama a settings con production=True.
"""
import io
import json
from pathlib import Path

import pytest
from asn1crypto import x509 as asn1_x509
from clinicsign_test_pki import spec
from fastapi import HTTPException
from pyhanko.sign import signers

import main
from settings import (
    DefaultCertSettings, TEST_PKI_ORGANIZATION, TEST_PKI_ROOT_SHA256, build_default_signer, generate_dev_p12,
    load_startup_settings, signer_certificates, find_test_pki_certificate,
)

GENERATED = Path(__file__).resolve().parents[2] / "tests" / "pki" / "generated"
PASSWORD = "clave-del-p12"


def _asn1(path: Path) -> asn1_x509.Certificate:
    from asn1crypto import pem
    data = path.read_bytes()
    return asn1_x509.Certificate.load(pem.unarmor(data)[2] if pem.detect(data) else data)


class _Upload:
    """Lo mínimo de UploadFile que usa resolve_signer."""
    def __init__(self, data: bytes) -> None:
        self.file = io.BytesIO(data)


# ── Las señales siguen coincidiendo con el generador de tests/pki ────────────────────────────────

def test_las_senales_coinciden_con_el_generador_de_tests_pki():
    assert TEST_PKI_ORGANIZATION == spec.TEST_ONLY_NOTICE
    root = _asn1(GENERATED / "certs" / "root-ca.pem")
    assert root.sha256.hex() in TEST_PKI_ROOT_SHA256


def test_reconoce_todos_los_certificados_de_tests_pki():
    manifest = json.loads((GENERATED / "manifest.json").read_text(encoding="utf-8"))
    for name, entity in manifest["entities"].items():
        cert = _asn1(GENERATED / entity["certificate"])
        assert find_test_pki_certificate([cert]), name


def test_no_confunde_el_certificado_de_desarrollo_del_motor():
    # ENGINE_DEV_CERT: clave aleatoria en memoria, permitido en producción con avisos (SEC-9)
    p12, password = generate_dev_p12()
    dev = signers.SimpleSigner.load_pkcs12_data(p12, (), passphrase=password.encode())
    assert find_test_pki_certificate(signer_certificates(dev)) is None


def test_reconoce_un_certificado_emitido_por_la_pki_de_prueba_aunque_el_sujeto_sea_otro(shared_pki):
    # El sello de departamento lleva la organización de prueba; aun sin ella, el emisor la delata
    seal = shared_pki.asn1_cert("department-seal")
    assert TEST_PKI_ORGANIZATION in seal.issuer.native["organization_name"]
    assert find_test_pki_certificate([seal])


# ── Certificado del departamento: al validarlo y al sellar ───────────────────────────────────────

def test_produccion_rechaza_validar_un_p12_de_tests_pki(test_client, shared_pki, production_engine):
    p12 = shared_pki.pkcs12("department-seal", PASSWORD)
    res = test_client.post(
        "/api/pdf/validate-cert",
        files={"cert_file": ("sello.p12", p12, "application/x-pkcs12")}, data={"cert_pass": PASSWORD},
    )
    assert res.status_code == 422
    assert "PKI de pruebas" in res.json()["detail"]


def test_en_desarrollo_se_puede_validar_un_p12_de_tests_pki(test_client, shared_pki):
    p12 = shared_pki.pkcs12("department-seal", PASSWORD)
    res = test_client.post(
        "/api/pdf/validate-cert",
        files={"cert_file": ("sello.p12", p12, "application/x-pkcs12")}, data={"cert_pass": PASSWORD},
    )
    assert res.status_code == 200, res.text


def test_produccion_no_sella_con_un_p12_de_tests_pki(shared_pki, production_engine):
    p12 = shared_pki.pkcs12("department-seal", PASSWORD)
    with pytest.raises(HTTPException) as exc:
        main.resolve_signer(_Upload(p12), PASSWORD)
    assert exc.value.status_code == 422


def test_produccion_sigue_sellando_con_otro_certificado(dev_p12, production_engine):
    p12, password = dev_p12
    assert main.resolve_signer(_Upload(p12), password) is not None


# ── Certificado por defecto (ENGINE_CERT_FILE) y raíces de confianza: al arrancar ───────────────

def test_produccion_no_arranca_con_engine_cert_file_de_tests_pki(shared_pki, tmp_path):
    path = tmp_path / "sello.p12"
    path.write_bytes(shared_pki.pkcs12("department-seal", PASSWORD))
    cert = DefaultCertSettings.model_validate({"ENGINE_CERT_FILE": str(path), "ENGINE_CERT_PASSWORD": PASSWORD})
    with pytest.raises(RuntimeError, match="PKI de prueba"):
        build_default_signer(cert, production=True)
    assert build_default_signer(cert, production=False) is not None


def _startup_env(**extra: str) -> dict[str, str]:
    return {"ENGINE_API_KEY": "k" * 40, **extra}


def test_produccion_no_arranca_con_las_raices_de_tests_pki(pki_trust_roots_file):
    with pytest.raises(RuntimeError, match="PKI de prueba"):
        load_startup_settings(_startup_env(PADES_TRUST_ROOTS_FILE=str(pki_trust_roots_file)))
    # ENVIRONMENT=production es el valor por defecto: se comprueba también explícito
    with pytest.raises(RuntimeError, match="PKI de prueba"):
        load_startup_settings(_startup_env(ENVIRONMENT="production", PADES_TRUST_ROOTS_FILE=str(pki_trust_roots_file)))


def test_en_desarrollo_arranca_con_las_raices_de_tests_pki(pki_trust_roots_file):
    settings = load_startup_settings(_startup_env(ENVIRONMENT="development", PADES_TRUST_ROOTS_FILE=str(pki_trust_roots_file)))
    assert settings.sealing.trust_roots_file == str(pki_trust_roots_file)


def test_produccion_rechaza_las_raices_de_tests_pki_si_cambian_con_el_motor_en_marcha(
    pki_trust_roots_file, monkeypatch, production_engine,
):
    monkeypatch.setenv("PADES_TRUST_ROOTS_FILE", str(pki_trust_roots_file))
    with pytest.raises(RuntimeError, match="PKI de prueba"):
        main._load_extra_trust_roots()
