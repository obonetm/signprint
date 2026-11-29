"""
Regresión de seguridad del motor PDF (auditoría H5 y H7).

H5: sin clave del motor cualquiera en la red podía sellar PDF arbitrarios con el certificado de la clínica
    (PoC P18: POST /api/pdf/flatten sin credenciales -> 200 con CORS "*").
H7: sin certificado el motor devolvía el PDF SIN sello con un 200, como si estuviera firmado.
"""
import json
from unittest.mock import patch

import pytest
from pyhanko.sign import signers

from settings import (
    generate_dev_p12, load_default_signer, load_settings, load_trust_roots, read_secret, resolve_api_key, uses_dev_cert,
)

ELEMENTS = json.dumps([{"tipo": "texto", "valor": "ok", "x": 10, "y": 10, "pagina": 1}])


def flatten(client, pdf, **extra):
    files = {"file": ("t.pdf", pdf, "application/pdf")}
    files.update(extra.pop("files", {}))
    return client.post("/api/pdf/flatten", files=files, data={"elements": ELEMENTS, "document_id": "D1", **extra.pop("data", {})}, **extra)


# ── H5: autenticación ──────────────────────────────────────────────────────

class TestEngineAuth:
    def test_flatten_sin_clave_es_401(self, anon_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer):
            assert flatten(anon_client, valid_pdf_bytes).status_code == 401

    def test_flatten_con_clave_incorrecta_es_401(self, anon_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer):
            res = flatten(anon_client, valid_pdf_bytes, headers={"X-Engine-Key": "x" * 40})
        assert res.status_code == 401

    def test_sign_sin_clave_es_401(self, anon_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer):
            res = anon_client.post("/api/pdf/sign", files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf")})
        assert res.status_code == 401

    def test_la_peticion_sin_clave_se_rechaza_antes_de_procesar_nada(self, anon_client):
        # Ni siquiera un cuerpo vacío llega a validarse: 401, no 422
        assert anon_client.post("/api/pdf/flatten").status_code == 401

    def test_con_la_clave_correcta_sella(self, test_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer):
            res = flatten(test_client, valid_pdf_bytes)
        assert res.status_code == 200
        assert b"/ByteRange" in res.content

    def test_health_sigue_abierto_para_los_healthchecks(self, anon_client):
        assert anon_client.get("/health").status_code == 200

    def test_no_hay_cors_ningun_origen_de_navegador_puede_usarlo(self, anon_client):
        res = anon_client.options(
            "/api/pdf/flatten",
            headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"},
        )
        assert "access-control-allow-origin" not in {k.lower() for k in res.headers}
        res = anon_client.get("/health", headers={"Origin": "http://evil.example"})
        assert "access-control-allow-origin" not in {k.lower() for k in res.headers}

    def test_el_servidor_escucha_solo_en_local_por_defecto(self):
        import inspect
        import main
        src = inspect.getsource(main)
        assert '"ENGINE_HOST", "127.0.0.1"' in src
        assert "reload=True" not in src


class TestApiKeyConfig:
    def test_produccion_sin_clave_no_arranca(self):
        with pytest.raises(RuntimeError, match="ENGINE_API_KEY"):
            resolve_api_key({"ENVIRONMENT": "production"})
        with pytest.raises(RuntimeError):
            resolve_api_key({})  # el valor por defecto de ENVIRONMENT es producción

    def test_clave_corta_se_rechaza(self):
        with pytest.raises(RuntimeError, match="corta"):
            resolve_api_key({"ENGINE_API_KEY": "corta"})

    def test_desarrollo_sin_clave_desactiva_la_autenticacion_con_aviso(self):
        assert resolve_api_key({"ENVIRONMENT": "development"}) is None

    def test_clave_valida(self):
        assert resolve_api_key({"ENGINE_API_KEY": "a" * 40}) == "a" * 40


# ── H7: sellado obligatorio ────────────────────────────────────────────────

class TestSealingRequired:
    def test_sin_certificado_flatten_devuelve_503_y_no_un_pdf_sin_sello(self, test_client, valid_pdf_bytes):
        with patch("main.pades_signer", None):
            res = flatten(test_client, valid_pdf_bytes)
        assert res.status_code == 503
        assert "certificado" in res.json()["detail"].lower()
        assert not res.content.startswith(b"%PDF")

    def test_sin_certificado_sign_devuelve_503(self, test_client, valid_pdf_bytes):
        with patch("main.pades_signer", None):
            res = test_client.post("/api/pdf/sign", files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf")})
        assert res.status_code == 503

    def test_con_certificado_de_departamento_sella_aunque_el_motor_no_tenga_uno(self, test_client, valid_pdf_bytes, dev_p12):
        p12, password = dev_p12
        with patch("main.pades_signer", None):
            res = flatten(test_client, valid_pdf_bytes,
                          files={"cert_file": ("t.p12", p12, "application/x-pkcs12")}, data={"cert_pass": password})
        assert res.status_code == 200
        assert b"/ByteRange" in res.content

    def test_certificado_o_contrasena_invalidos_son_400_nunca_se_cae_al_del_motor(self, test_client, valid_pdf_bytes, dev_signer, dev_p12):
        p12, _ = dev_p12
        with patch("main.pades_signer", dev_signer):
            mala = flatten(test_client, valid_pdf_bytes,
                           files={"cert_file": ("t.p12", p12, "application/x-pkcs12")}, data={"cert_pass": "incorrecta"})
            solo_pass = flatten(test_client, valid_pdf_bytes, data={"cert_pass": "algo"})
            solo_archivo = flatten(test_client, valid_pdf_bytes, files={"cert_file": ("t.p12", p12, "application/x-pkcs12")})
        assert mala.status_code == 400
        assert solo_pass.status_code == 400
        assert solo_archivo.status_code == 400

    def test_un_resultado_sin_firma_se_descarta(self, test_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer), patch("main.signers.sign_pdf", lambda *a, **k: None):
            res = flatten(test_client, valid_pdf_bytes)
        assert res.status_code == 500
        assert "firma criptográfica" in res.json()["detail"]


class TestEngineSettings:
    """AUDITORIA INT-5: TSA y PAdES se validan al arrancar; un valor inválido aborta en vez de fallar luego."""

    def test_valores_por_defecto(self):
        s = load_settings({})
        assert (s.enable_tsa, s.tsa_url, s.pades_level, s.pades_allow_fetching, s.trust_roots_file) == (
            False, "", "B-LT", True, "")

    def test_tsa_sin_https_aborta_solo_si_esta_activada(self):
        with pytest.raises(RuntimeError, match="HTTPS"):
            load_settings({"ENABLE_TSA": "true", "TSA_URL": "http://timestamp.digicert.com"})
        assert load_settings({"ENABLE_TSA": "false", "TSA_URL": "http://x"}).enable_tsa is False

    def test_tsa_urls_en_orden_y_obligatoria_con_la_tsa_activa(self):
        """ADR-0002: TSA principal y de respaldo; con ENABLE_TSA=true sin ninguna, el motor no arranca."""
        s = load_settings({"ENABLE_TSA": "true", "TSA_URLS": " https://a.example/tsa , https://b.example/tsa "})
        assert s.tsa_url_list == ["https://a.example/tsa", "https://b.example/tsa"]
        assert load_settings({"ENABLE_TSA": "true", "TSA_URL": "https://solo.example"}).tsa_url_list == ["https://solo.example"]
        with pytest.raises(RuntimeError, match="TSA_URLS"):
            load_settings({"ENABLE_TSA": "true"})
        with pytest.raises(RuntimeError, match="HTTPS"):
            load_settings({"ENABLE_TSA": "true", "TSA_URLS": "https://a.example,http://b.example"})

    @pytest.mark.parametrize("env,name", [
        ({"PADES_LEVEL": "B-XX"}, "PADES_LEVEL"),          # antes se convertía en B-T sin avisar
        ({"ENABLE_TSA": "si"}, "ENABLE_TSA"),
        ({"PADES_ALLOW_FETCHING": "no"}, "PADES_ALLOW_FETCHING"),
    ])
    def test_valores_no_validos_abortan(self, env, name):
        with pytest.raises(RuntimeError, match=name):
            load_settings(env)

    def test_raices_de_confianza_ilegibles_abortan_y_las_validas_se_cachean(self, tmp_path, dev_signer):
        with pytest.raises(RuntimeError, match="PADES_TRUST_ROOTS_FILE"):
            load_settings({"PADES_TRUST_ROOTS_FILE": str(tmp_path / "no-existe.pem")})
        basura = tmp_path / "basura.pem"
        basura.write_bytes(b"esto no es un certificado")
        with pytest.raises(RuntimeError, match="PADES_TRUST_ROOTS_FILE"):
            load_settings({"PADES_TRUST_ROOTS_FILE": str(basura)})
        buena = tmp_path / "raiz.der"
        buena.write_bytes(dev_signer.signing_cert.dump())
        assert load_settings({"PADES_TRUST_ROOTS_FILE": str(buena)}).trust_roots_file == str(buena)
        assert load_trust_roots(str(buena))[0] is load_trust_roots(str(buena))[0]  # misma versión: no se relee


class TestDefaultSigner:
    def test_sin_configuracion_no_hay_certificado_por_defecto(self):
        assert load_default_signer({}) is None

    def test_certificado_de_pruebas_solo_con_opt_in_explicito(self):
        assert load_default_signer({"ENGINE_DEV_CERT": "false"}) is None
        assert isinstance(load_default_signer({"ENGINE_DEV_CERT": "true"}), signers.SimpleSigner)

    def test_se_detecta_cuando_el_certificado_por_defecto_es_el_de_pruebas(self):
        """AUDITORIA SEC-9: no aborta (el modo demo lo usa) pero se informa; el de la clínica tiene prioridad."""
        assert uses_dev_cert({"ENGINE_DEV_CERT": "true"}) is True
        assert uses_dev_cert({"ENGINE_DEV_CERT": "TRUE", "ENVIRONMENT": "production"}) is True
        assert uses_dev_cert({"ENGINE_DEV_CERT": "false"}) is False
        assert uses_dev_cert({}) is False
        assert uses_dev_cert({"ENGINE_DEV_CERT": "true", "ENGINE_CERT_FILE": "/app/cert/clinica.p12"}) is False

    def test_el_certificado_de_pruebas_no_tiene_contrasena_conocida(self):
        p12, password = generate_dev_p12()
        assert password != "dev123"
        with pytest.raises(Exception):
            signers.SimpleSigner.load_pkcs12_data(p12, (), passphrase=b"dev123")
        # y cada generación usa una contraseña distinta
        assert generate_dev_p12()[1] != password

    def test_certificado_configurado_exige_contrasena(self):
        with pytest.raises(RuntimeError, match="ENGINE_CERT_PASSWORD"):
            load_default_signer({"ENGINE_CERT_FILE": "/no/importa.p12"})

    def test_certificado_configurado_que_no_carga_aborta_el_arranque(self, tmp_path):
        roto = tmp_path / "roto.p12"
        roto.write_bytes(b"no es un p12")
        with pytest.raises(Exception):
            load_default_signer({"ENGINE_CERT_FILE": str(roto), "ENGINE_CERT_PASSWORD": "x"})

    def test_certificado_de_la_clinica_se_carga(self, tmp_path):
        p12, password = generate_dev_p12()
        f = tmp_path / "clinica.p12"
        f.write_bytes(p12)
        assert isinstance(load_default_signer({"ENGINE_CERT_FILE": str(f), "ENGINE_CERT_PASSWORD": password}), signers.SimpleSigner)


# ── M11: secretos por archivo (Docker secrets) ──────────────────────────────

class TestFileSecrets:
    def test_lee_el_secreto_de_un_archivo_y_recorta_el_salto_de_linea(self, tmp_path):
        f = tmp_path / "engine_api_key"
        f.write_text("k" * 40 + "\n")
        assert read_secret({"ENGINE_API_KEY_FILE": str(f)}, "ENGINE_API_KEY") == "k" * 40

    def test_la_variable_de_entorno_tiene_prioridad(self, tmp_path):
        f = tmp_path / "k"
        f.write_text("desde-archivo")
        assert read_secret({"ENGINE_API_KEY": "desde-env", "ENGINE_API_KEY_FILE": str(f)}, "ENGINE_API_KEY") == "desde-env"

    def test_sin_definir_devuelve_cadena_vacia(self):
        assert read_secret({}, "ENGINE_API_KEY") == ""

    def test_un_archivo_ilegible_aborta(self, tmp_path):
        with pytest.raises(RuntimeError, match="ENGINE_API_KEY_FILE"):
            read_secret({"ENGINE_API_KEY_FILE": str(tmp_path / "no-existe")}, "ENGINE_API_KEY")

    def test_la_clave_del_motor_puede_venir_de_un_archivo_y_se_valida_igual(self, tmp_path):
        ok = tmp_path / "ok"
        ok.write_text("a" * 40)
        assert resolve_api_key({"ENGINE_API_KEY_FILE": str(ok)}) == "a" * 40
        corta = tmp_path / "corta"
        corta.write_text("corta")
        with pytest.raises(RuntimeError, match="corta"):
            resolve_api_key({"ENGINE_API_KEY_FILE": str(corta)})

    def test_archivo_vacio_en_produccion_equivale_a_clave_no_definida(self, tmp_path):
        vacio = tmp_path / "vacio"
        vacio.write_text("")
        with pytest.raises(RuntimeError, match="ENGINE_API_KEY"):
            resolve_api_key({"ENGINE_API_KEY_FILE": str(vacio), "ENVIRONMENT": "production"})

    def test_la_contrasena_del_certificado_puede_venir_de_un_archivo(self, tmp_path):
        p12, password = generate_dev_p12()
        cert = tmp_path / "clinica.p12"
        cert.write_bytes(p12)
        pw = tmp_path / "engine_cert_password"
        pw.write_text(password + "\n")
        signer = load_default_signer({"ENGINE_CERT_FILE": str(cert), "ENGINE_CERT_PASSWORD_FILE": str(pw)})
        assert isinstance(signer, signers.SimpleSigner)


# ── M1: validación de certificados antes de guardarlos ─────────────────────

def build_p12(password="clave-p12", days_before=1, days_after=365, key_usage="signing", with_key=True):
    """Genera un PKCS#12 de prueba con vigencia y uso de clave controlados."""
    import datetime as dt
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Hospital de Prueba")])
    now = dt.datetime.now(dt.timezone.utc)
    builder = (
        x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=days_before)).not_valid_after(now + dt.timedelta(days=days_after))
    )
    if key_usage == "signing":
        builder = builder.add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=True, key_encipherment=False, data_encipherment=False,
            key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
    elif key_usage == "encipher-only":
        builder = builder.add_extension(x509.KeyUsage(
            digital_signature=False, content_commitment=False, key_encipherment=True, data_encipherment=False,
            key_agreement=False, key_cert_sign=False, crl_sign=False, encipher_only=False, decipher_only=False), critical=True)
    cert = builder.sign(key, hashes.SHA256())
    return pkcs12.serialize_key_and_certificates(
        b"t", key if with_key else None, cert, None, serialization.BestAvailableEncryption(password.encode())
    ), password


class TestValidateCert:
    URL = "/api/pdf/validate-cert"

    def post(self, client, p12, password):
        return client.post(self.URL, files={"cert_file": ("c.p12", p12, "application/x-pkcs12")}, data={"cert_pass": password})

    def test_requiere_la_clave_del_motor(self, anon_client):
        p12, pw = build_p12()
        assert self.post(anon_client, p12, pw).status_code == 401

    def test_certificado_valido_devuelve_titular_y_caducidad(self, test_client):
        p12, pw = build_p12(days_after=100)
        res = self.post(test_client, p12, pw)
        assert res.status_code == 200
        body = res.json()
        assert "Hospital de Prueba" in body["subject"]
        assert 98 <= body["days_remaining"] <= 100
        assert body["self_signed"] is True
        assert "password" not in json.dumps(body).lower()

    def test_contrasena_incorrecta_es_400_sin_detalles_de_la_libreria(self, test_client):
        p12, _ = build_p12()
        res = self.post(test_client, p12, "otra")
        assert res.status_code == 400
        assert res.json()["detail"] == "Contraseña incorrecta o archivo PKCS#12 inválido."

    def test_archivo_que_no_es_p12_es_400(self, test_client):
        assert self.post(test_client, b"no soy un p12", "x").status_code == 400

    def test_archivo_vacio_es_400(self, test_client):
        assert self.post(test_client, b"", "x").status_code == 400

    def test_certificado_caducado_es_422(self, test_client):
        p12, pw = build_p12(days_before=400, days_after=-10)
        res = self.post(test_client, p12, pw)
        assert res.status_code == 422
        assert "caducó" in res.json()["detail"]

    def test_certificado_aun_no_vigente_es_422(self, test_client):
        p12, pw = build_p12(days_before=-10, days_after=100)
        res = self.post(test_client, p12, pw)
        assert res.status_code == 422
        assert "aún no es válido" in res.json()["detail"]

    def test_uso_de_clave_sin_firma_es_422(self, test_client):
        p12, pw = build_p12(key_usage="encipher-only")
        res = self.post(test_client, p12, pw)
        assert res.status_code == 422
        assert "uso de clave" in res.json()["detail"]

    def test_p12_sin_clave_privada_es_400(self, test_client):
        p12, pw = build_p12(with_key=False)
        assert self.post(test_client, p12, pw).status_code == 400

    def test_se_rechaza_un_archivo_enorme(self, test_client):
        res = self.post(test_client, b"\x30" * (1024 * 1024 + 10), "x")
        assert res.status_code == 413

    def test_el_certificado_validado_realmente_firma_un_pdf(self, test_client, valid_pdf_bytes):
        p12, pw = build_p12()
        assert self.post(test_client, p12, pw).status_code == 200
        res = test_client.post(
            "/api/pdf/flatten",
            files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf"), "cert_file": ("c.p12", p12, "application/x-pkcs12")},
            data={"elements": "[]", "cert_pass": pw, "document_id": "D"},
        )
        assert res.status_code == 200 and b"/ByteRange" in res.content
