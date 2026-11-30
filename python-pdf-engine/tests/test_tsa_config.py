"""ADR-0017 (T-03.7a): TSA configurada en la pantalla, con autenticación y raíces que llegan en cada petición.

Todas las pruebas usan la TSA local de tests/pki (PkiServices), nunca una real."""
import io
import json
import ssl

import pytest
from fastapi import HTTPException
from pyhanko.pdf_utils.reader import PdfFileReader

import main
import tsa_client
from clinicsign_test_pki.services import PkiServices
from pdf_helpers import text_pdf

CLIENT_P12_PASSWORD = "clave-del-p12-de-cliente"


@pytest.fixture
def trust_test_tls(shared_pki, monkeypatch):
    """El HTTPS de la TSA local lo firma la raíz de prueba: el cliente confía en ella (en producción, certifi)."""
    monkeypatch.setattr(tsa_client, "base_ssl_context",
                        lambda: ssl.create_default_context(cafile=str(shared_pki.trust_roots_path)))


@pytest.fixture
def b_lt_without_env_roots(monkeypatch):
    """B-LT sin TSA ni raíces en el entorno: todo llega en la petición."""
    monkeypatch.setenv("PADES_LEVEL", "B-LT")
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    monkeypatch.delenv("PADES_TRUST_ROOTS_FILE", raising=False)
    monkeypatch.delenv("ENABLE_TSA", raising=False)
    monkeypatch.delenv("TSA_URLS", raising=False)


def _root_pem(shared_pki) -> str:
    return shared_pki.trust_roots_path.read_text()


def _config(tsa: dict, roots=None) -> tsa_client.TsaRequestConfig:
    return tsa_client.TsaRequestConfig.model_validate({"tsas": [tsa], "trustRootsPem": roots or []})


def _seal(signer, config, policy="strict"):
    report = {}
    with tsa_client.using(config):
        out, status = main.seal_pdf_with_status(io.BytesIO(text_pdf("Consentimiento")), signer,
                                                tsa_policy=policy, level_report=report)
    return out, status, report


# ── Validación de la configuración ─────────────────────────────────────────


@pytest.mark.parametrize("tsa, motivo", [
    ({"url": "http://tsa.example/tsr"}, "HTTPS"),
    ({"url": "https://tsa.example/tsr", "auth": "basic", "username": "u"}, "usuario y contraseña"),
    ({"url": "https://tsa.example/tsr", "auth": "header", "headerName": "Host", "headerValue": "x"}, "Host"),
    ({"url": "https://tsa.example/tsr", "auth": "header", "headerName": "X-Api-Key", "headerValue": "a\r\nb"}, "saltos"),
    ({"url": "https://tsa.example/tsr", "auth": "client_cert"}, ".p12"),
    ({"url": "https://tsa.example/tsr", "auth": "kerberos"}, "auth"),
])
def test_configuracion_invalida_es_un_error_claro(tsa, motivo):
    with pytest.raises(tsa_client.TsaConfigError, match=motivo):
        tsa_client.parse_config(json.dumps({"tsas": [tsa]}))


def test_los_errores_y_el_repr_no_muestran_secretos():
    raw = json.dumps({"tsas": [{"url": "http://tsa.example", "auth": "basic", "username": "u",
                                "password": "secreto-no-debe-salir"}]})
    with pytest.raises(tsa_client.TsaConfigError) as exc:
        tsa_client.parse_config(raw)
    assert "secreto-no-debe-salir" not in str(exc.value)
    endpoint = tsa_client.TsaEndpoint(url="https://tsa.example", auth="basic", username="u",
                                      password="secreto-no-debe-salir")
    assert "secreto-no-debe-salir" not in repr(endpoint)
    assert "secreto-no-debe-salir" not in repr(tsa_client.ConfiguredTsaClient(endpoint))


def test_una_raiz_que_no_es_pem_se_rechaza():
    with pytest.raises(tsa_client.TsaConfigError, match="PEM"):
        tsa_client.parse_config(json.dumps({"tsas": [], "trustRootsPem": ["no es un certificado"]}))


def test_sin_tsa_config_se_usa_el_entorno(monkeypatch):
    monkeypatch.setenv("ENABLE_TSA", "false")
    with tsa_client.using(None):
        assert main.build_timestamper() is None


# ── Autenticación ante la TSA ──────────────────────────────────────────────


def test_autenticacion_basica(shared_pki, pki_seal_signer, trust_test_tls, b_lt_without_env_roots):
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("hospital", "c0ntraseña")) as services:
        config = _config({"url": services.tsa_url, "auth": "basic", "username": "hospital", "password": "c0ntraseña"},
                         [_root_pem(shared_pki)])
        _, status, report = _seal(pki_seal_signer, config)
        assert services.hits["tsa"] >= 1  # pyHanko pide además un sello de prueba para calcular el tamaño
    assert status == main.TIMESTAMP_STAMPED
    assert report["level"] == "B-LT"
    assert report["validation"]["trusted"] and report["validation"]["timestamp"]


def test_credenciales_incorrectas_dejan_el_documento_pendiente(shared_pki, pki_seal_signer, trust_test_tls,
                                                               b_lt_without_env_roots):
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("hospital", "buena")) as services:
        config = _config({"url": services.tsa_url, "auth": "basic", "username": "hospital", "password": "mala"})
        with pytest.raises(HTTPException) as exc:
            _seal(pki_seal_signer, config)
        assert services.hits["tsa-unauthorized"] == 1
    assert exc.value.status_code == 503
    assert exc.value.detail["code"] == "TSA_UNAVAILABLE"


def test_autenticacion_con_cabecera(shared_pki, pki_seal_signer, trust_test_tls, b_lt_without_env_roots):
    with PkiServices(shared_pki, tls=True, tsa_header=("X-Api-Key", "token-de-prueba")) as services:
        config = _config({"url": services.tsa_url, "auth": "header", "headerName": "X-Api-Key",
                          "headerValue": "token-de-prueba"}, [_root_pem(shared_pki)])
        _, status, _ = _seal(pki_seal_signer, config)
    assert status == main.TIMESTAMP_STAMPED


def _client_cert_tsa(shared_pki, url: str, password: str = CLIENT_P12_PASSWORD) -> dict:
    import base64
    p12 = shared_pki.pkcs12("agent-client", CLIENT_P12_PASSWORD)
    return {"url": url, "auth": "client_cert", "clientCertP12": base64.b64encode(p12).decode(),
            "clientCertPassword": password}


def test_autenticacion_con_certificado_de_cliente(shared_pki, pki_seal_signer, trust_test_tls, b_lt_without_env_roots):
    with PkiServices(shared_pki, tls=True, require_client_cert=True) as services:
        config = _config(_client_cert_tsa(shared_pki, services.tsa_url), [_root_pem(shared_pki)])
        _, status, _ = _seal(pki_seal_signer, config)
        # Sin certificado de cliente, el TLS no se completa: la TSA no responde
        with pytest.raises(HTTPException) as exc:
            _seal(pki_seal_signer, _config({"url": services.tsa_url}))
    assert status == main.TIMESTAMP_STAMPED
    assert exc.value.detail["code"] == "TSA_UNAVAILABLE"


def test_contrasena_del_p12_de_cliente_incorrecta_es_422(shared_pki, pki_seal_signer, b_lt_without_env_roots):
    config = _config(_client_cert_tsa(shared_pki, "https://tsa.example/tsr", password="otra"))
    with pytest.raises(HTTPException) as exc:
        _seal(pki_seal_signer, config)
    assert exc.value.status_code == 422
    assert "certificado de cliente" in exc.value.detail


def test_respaldo_con_autenticacion_distinta(shared_pki, pki_seal_signer, trust_test_tls, b_lt_without_env_roots):
    """La principal rechaza las credenciales y la de respaldo (otro prestador, otra autenticación) sella."""
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("u", "buena")) as principal, \
            PkiServices(shared_pki, tls=True, tsa_header=("Authorization", "Bearer abc")) as respaldo:
        config = tsa_client.TsaRequestConfig.model_validate({"tsas": [
            {"url": principal.tsa_url, "auth": "basic", "username": "u", "password": "mala"},
            {"url": respaldo.tsa_url, "auth": "header", "headerName": "Authorization", "headerValue": "Bearer abc"},
        ]})
        _, status, report = _seal(pki_seal_signer, config)
        assert report["tsa"] == respaldo.tsa_url
    assert status == main.TIMESTAMP_STAMPED


# ── Raíces de confianza de la petición ─────────────────────────────────────


def test_las_raices_de_la_peticion_cuentan_como_configuradas(shared_pki, b_lt_without_env_roots):
    """Con raíces confirmadas en la pantalla, la autovalidación exige la confianza (como con PADES_TRUST_ROOTS_FILE)."""
    with tsa_client.using(None):
        assert main.trust_roots_configured() is False
    with tsa_client.using(_config({"url": "https://tsa.example/tsr"}, [_root_pem(shared_pki)])):
        assert main.trust_roots_configured() is True
        assert [c.sha256 for c in main.request_trust_roots()] == [shared_pki.asn1_cert("root-ca").sha256]


def test_raices_de_la_pki_de_prueba_rechazadas_en_produccion(shared_pki, production_engine):
    raw = json.dumps({"tsas": [], "trustRootsPem": [_root_pem(shared_pki)]})
    with pytest.raises(HTTPException) as exc:
        main.parse_request_tsa(raw)
    assert exc.value.status_code == 422


# ── Endpoints ──────────────────────────────────────────────────────────────


def test_sign_con_tsa_config(shared_pki, test_client, dev_p12, trust_test_tls, b_lt_without_env_roots, monkeypatch):
    monkeypatch.setenv("PADES_LEVEL", "B-T")
    p12, password = dev_p12
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("u", "p")) as services:
        config = {"tsas": [{"url": services.tsa_url, "auth": "basic", "username": "u", "password": "p"}]}
        res = test_client.post("/api/pdf/sign",
                               files={"file": ("a.pdf", text_pdf("x"), "application/pdf"),
                                      "cert_file": ("c.p12", p12, "application/x-pkcs12")},
                               data={"cert_pass": password, "tsa_policy": "strict", "tsa_config": json.dumps(config)})
    assert res.status_code == 200, res.text
    assert res.headers["X-Timestamp-Status"] == main.TIMESTAMP_STAMPED


def test_tsa_config_invalido_es_422(test_client, dev_p12):
    p12, password = dev_p12
    res = test_client.post("/api/pdf/sign",
                           files={"file": ("a.pdf", text_pdf("x"), "application/pdf"),
                                  "cert_file": ("c.p12", p12, "application/x-pkcs12")},
                           data={"cert_pass": password, "tsa_config": json.dumps({"tsas": [{"url": "http://tsa.example"}]})})
    assert res.status_code == 422
    assert "HTTPS" in res.json()["detail"]


def test_sello_posterior_de_un_documento_sellado_sin_tsa(shared_pki, pki_seal_signer, test_client, trust_test_tls,
                                                         b_lt_without_env_roots):
    """ADR-0017: un documento sellado sin TSA recibe después un sello de tiempo de documento con la TSA de la
    pantalla (renew-archive-timestamp); sin TSA configurada, 409."""
    with tsa_client.using(None):
        sin_sello, status = main.seal_pdf_with_status(io.BytesIO(text_pdf("x")), pki_seal_signer)
    assert status == main.TIMESTAMP_DISABLED
    res = test_client.post("/api/pdf/renew-archive-timestamp", files={"file": ("a.pdf", sin_sello, "application/pdf")})
    assert res.status_code == 409
    with PkiServices(shared_pki, tls=True) as services:
        config = {"tsas": [{"url": services.tsa_url}], "trustRootsPem": [_root_pem(shared_pki)]}
        res = test_client.post("/api/pdf/renew-archive-timestamp",
                               files={"file": ("a.pdf", sin_sello, "application/pdf")},
                               data={"tsa_config": json.dumps(config)})
    assert res.status_code == 200, res.text
    kinds = [s.sig_object_type for s in PdfFileReader(io.BytesIO(res.content)).embedded_signatures]
    assert kinds == ["/Sig", "/DocTimeStamp"]
    assert res.content.startswith(sin_sello)  # revisión incremental: lo firmado no cambia


def test_probar_conexion_ofrece_la_raiz_para_confirmarla(shared_pki, test_client, trust_test_tls, monkeypatch):
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("u", "p")) as services:
        tsa = {"url": services.tsa_url, "auth": "basic", "username": "u", "password": "p"}
        res = test_client.post("/api/tsa/test", json={"tsa": tsa})
    body = res.json()
    assert res.status_code == 200 and body["ok"], body
    assert body["tsaCertificate"]["subject"] == shared_pki.asn1_cert("tsa").subject.human_friendly
    # La respuesta trae la raíz autofirmada: se ofrece para confirmarla, con su huella
    assert body["trusted"] is True
    root = shared_pki.asn1_cert("root-ca")
    assert body["root"]["sha256"] == root.sha256.hex()
    assert "BEGIN CERTIFICATE" in body["root"]["pem"]
    assert body["chain"][0]["sha256"] == root.sha256.hex()


def test_probar_conexion_con_credenciales_malas(shared_pki, test_client, trust_test_tls):
    with PkiServices(shared_pki, tls=True, tsa_basic_auth=("u", "p")) as services:
        tsa = {"url": services.tsa_url, "auth": "basic", "username": "u", "password": "secreto-malo"}
        res = test_client.post("/api/tsa/test", json={"tsa": tsa})
    body = res.json()
    assert res.status_code == 200
    assert body["ok"] is False
    assert "401" in body["error"]
    assert "secreto-malo" not in res.text


def test_probar_conexion_con_raiz_que_no_corresponde(shared_pki, test_client, trust_test_tls, monkeypatch):
    """Una raíz subida que no es la de la TSA no cierra la cadena; la raíz que trae la respuesta se sigue
    ofreciendo para confirmarla (la pantalla nunca la guarda sin que SuperAdmin la confirme)."""
    from cryptography.hazmat.primitives import serialization
    otra = shared_pki.cert("agents-ca").public_bytes(serialization.Encoding.PEM).decode()
    monkeypatch.setenv("PADES_ALLOW_FETCHING", "false")
    with PkiServices(shared_pki, tls=True) as services:
        res = test_client.post("/api/tsa/test", json={"tsa": {"url": services.tsa_url}, "trustRootsPem": [otra]})
    body = res.json()
    assert body["ok"] is True
    # La raíz real llega en la respuesta y se ofrece como candidata: la cadena se cierra con ella
    assert body["root"]["sha256"] == shared_pki.asn1_cert("root-ca").sha256.hex()


def test_probar_conexion_exige_clave_del_motor(anon_client):
    res = anon_client.post("/api/tsa/test", json={"tsa": {"url": "https://tsa.example"}})
    assert res.status_code == 401


def test_health_informa_de_la_tsa_del_entorno(test_client, monkeypatch):
    """ADR-0017: el backend avisa a IT si no hay TSA ni en la pantalla ni en el entorno del motor."""
    monkeypatch.setenv("ENABLE_TSA", "false")
    assert test_client.get("/health").json()["tsa_env"] is False
    monkeypatch.setenv("ENABLE_TSA", "true")
    monkeypatch.setenv("TSA_URLS", "https://tsa.example/tsr")
    assert test_client.get("/health").json()["tsa_env"] is True


# ── ADR-0020: sello de tiempo de un hash (anclas de la auditoría) ──────────────


def test_sello_de_un_hash_devuelve_el_token_completo(shared_pki, trust_test_tls, b_lt_without_env_roots):
    import base64
    import hashlib
    from asn1crypto import cms

    digest = hashlib.sha256(b"ancla de prueba").hexdigest()
    with PkiServices(shared_pki, tls=True) as services:
        config = json.dumps({"tsas": [{"url": services.tsa_url}], "trustRootsPem": [_root_pem(shared_pki)]})
        result = main.timestamp_hash(main.TimestampHashRequest(sha256=digest, tsa_config=config))
    token = cms.ContentInfo.load(base64.b64decode(result["token"]))
    imprint = token["content"]["encap_content_info"]["content"].parsed["message_imprint"]
    assert imprint["hashed_message"].native.hex() == digest
    assert result["genTime"]


def test_sello_de_un_hash_sin_tsa_es_409_y_con_un_hash_no_valido_422(b_lt_without_env_roots):
    with pytest.raises(HTTPException) as no_tsa:
        main.timestamp_hash(main.TimestampHashRequest(sha256="a" * 64))
    assert no_tsa.value.status_code == 409
    with pytest.raises(HTTPException) as bad:
        main.timestamp_hash(main.TimestampHashRequest(sha256="no-es-un-hash"))
    assert bad.value.status_code == 422
