"""T-00.7b · Configuración del motor centralizada y validada (settings.py).

El motor no arranca si falta una variable obligatoria o alguna tiene un valor inválido, y el error enumera
todos los problemas a la vez sin mostrar nunca el valor de un secreto.
"""
import os
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from settings import (
    DEFAULT_TSA_POLICY,
    DEFAULT_TSA_URL,
    SettingsError,
    StartupSettings,
    load_settings,
    load_startup_settings,
    uses_dev_cert,
)

ENGINE_DIR = Path(__file__).resolve().parent.parent
GOOD_KEY = "clave-del-motor-de-pruebas-" + "x" * 16
DEV = {"ENVIRONMENT": "development"}


class TestStartupSettings:
    def test_valores_por_defecto_en_desarrollo(self):
        s = load_startup_settings(DEV)
        assert isinstance(s, StartupSettings)
        assert s.api.is_development and s.api.engine_api_key is None
        assert (s.default_cert.engine_cert_file, s.default_cert.engine_dev_cert, s.default_cert.uses_dev_cert) == ("", False, False)
        assert s.tsa_policy == DEFAULT_TSA_POLICY == "fallback"
        assert s.sealing == load_settings({})
        assert s.sealing.tsa_url == DEFAULT_TSA_URL == ""  # ADR-0002: sin TSA por defecto (DigiCert no es cualificada)
        assert s.sealing.pades_level == "B-LT"

    def test_configuracion_de_produccion_valida(self, tmp_path):
        key_file = tmp_path / "engine_api_key"
        key_file.write_text(GOOD_KEY + "\n")
        s = load_startup_settings({
            "ENVIRONMENT": "production", "ENGINE_API_KEY_FILE": str(key_file), "ENABLE_TSA": "true",
            "TSA_URL": "https://tsa.example", "TSA_POLICY": "STRICT", "PADES_LEVEL": "b-lta",
            "PADES_ALLOW_FETCHING": "false", "ENGINE_DEV_CERT": "false",
            "OTRA_VARIABLE_DEL_SISTEMA": "se ignora",
        })
        assert s.api.engine_api_key is not None and s.api.engine_api_key.get_secret_value() == GOOD_KEY
        assert (s.sealing.enable_tsa, s.sealing.tsa_url, s.sealing.pades_level, s.sealing.pades_allow_fetching) == (
            True, "https://tsa.example", "B-LTA", False)
        assert s.tsa_policy == "strict"

    def test_una_variable_vacia_equivale_a_no_definida(self):
        s = load_startup_settings({**DEV, "TSA_URL": "", "PADES_LEVEL": "  ", "TSA_POLICY": "", "ENABLE_TSA": " "})
        assert (s.sealing.tsa_url, s.sealing.pades_level, s.tsa_policy, s.sealing.enable_tsa) == (
            DEFAULT_TSA_URL, "B-LT", "fallback", False)

    def test_falta_la_clave_obligatoria_en_produccion(self):
        with pytest.raises(SettingsError, match="ENGINE_API_KEY no definida"):
            load_startup_settings({})  # ENVIRONMENT no definido = producción
        with pytest.raises(RuntimeError, match="ENGINE_API_KEY"):
            load_startup_settings({"ENVIRONMENT": "production", "ENGINE_API_KEY": "   "})

    def test_certificado_sin_contrasena_no_arranca(self):
        with pytest.raises(SettingsError, match="ENGINE_CERT_FILE requiere ENGINE_CERT_PASSWORD"):
            load_startup_settings({**DEV, "ENGINE_CERT_FILE": "/app/cert/clinica.p12"})

    @pytest.mark.parametrize("env,name", [
        ({"TSA_POLICY": "lenient"}, "TSA_POLICY"),
        ({"PADES_LEVEL": "B-XX"}, "PADES_LEVEL"),
        ({"ENABLE_TSA": "yes"}, "ENABLE_TSA"),
        ({"PADES_ALLOW_FETCHING": "1"}, "PADES_ALLOW_FETCHING"),
        ({"ENABLE_TSA": "true", "TSA_URL": "http://tsa.example"}, "TSA_URL"),
        ({"PADES_TRUST_ROOTS_FILE": "/no/existe.pem"}, "PADES_TRUST_ROOTS_FILE"),
    ])
    def test_un_valor_invalido_no_arranca(self, env, name):
        with pytest.raises(SettingsError, match=name):
            load_startup_settings({**DEV, **env})

    def test_todos_los_errores_se_informan_a_la_vez(self):
        with pytest.raises(SettingsError) as info:
            load_startup_settings({
                "ENVIRONMENT": "production", "ENGINE_CERT_FILE": "/app/cert/clinica.p12", "TSA_POLICY": "lenient",
                "PADES_LEVEL": "B-XX", "ENABLE_TSA": "true", "TSA_URL": "http://tsa.example",
            })
        msg = str(info.value)
        assert "(5 errores)" in msg
        for name in ("ENGINE_API_KEY", "ENGINE_CERT_PASSWORD", "TSA_POLICY", "PADES_LEVEL", "TSA_URL"):
            assert name in msg

    def test_los_secretos_no_aparecen_en_errores_ni_en_repr(self, tmp_path):
        corta = "secreto-corto-NO-MOSTRAR"
        with pytest.raises(SettingsError, match="demasiado corta") as info:
            load_startup_settings({"ENGINE_API_KEY": corta, "PADES_LEVEL": "B-XX"})
        assert corta not in str(info.value)

        password = "contrasena-del-p12-NO-MOSTRAR"
        s = load_startup_settings({
            "ENGINE_API_KEY": GOOD_KEY, "ENGINE_CERT_FILE": "/app/cert/clinica.p12", "ENGINE_CERT_PASSWORD": password,
        })
        for text in (repr(s), str(s), s.model_dump_json()):
            assert GOOD_KEY not in text and password not in text

    def test_un_archivo_de_secreto_ilegible_no_arranca(self, tmp_path):
        with pytest.raises(RuntimeError, match="ENGINE_API_KEY_FILE"):
            load_startup_settings({"ENGINE_API_KEY_FILE": str(tmp_path / "no-existe")})

    def test_la_contrasena_del_certificado_solo_se_lee_si_hay_certificado(self, tmp_path):
        # Como antes: sin ENGINE_CERT_FILE no se abre ENGINE_CERT_PASSWORD_FILE (compose siempre lo define)
        s = load_startup_settings({**DEV, "ENGINE_CERT_PASSWORD_FILE": str(tmp_path / "no-existe")})
        assert s.default_cert.engine_cert_password is None

    def test_la_configuracion_es_inmutable(self):
        s = load_startup_settings(DEV)
        with pytest.raises(ValidationError, match="frozen"):
            s.tsa_policy = "strict"
        with pytest.raises(ValidationError, match="frozen"):
            s.sealing.enable_tsa = True

    @pytest.mark.parametrize("env", [
        {"ENGINE_DEV_CERT": "true"},
        {"ENGINE_DEV_CERT": "TRUE", "ENGINE_CERT_FILE": "/app/cert/clinica.p12", "ENGINE_CERT_PASSWORD": "x"},
        {"ENGINE_DEV_CERT": "false"},
        {},
    ])
    def test_el_modelo_y_uses_dev_cert_aplican_la_misma_regla(self, env):
        assert load_startup_settings({**DEV, **env}).default_cert.uses_dev_cert is uses_dev_cert(env)


# ── El proceso del motor no arranca (import real de main.py en un proceso aparte) ──


def _import_main(env_overrides: dict) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("ENGINE_", "TSA_", "PADES_", "ENABLE_TSA"))}
    env.pop("ENVIRONMENT", None)
    env.update(env_overrides)
    # UTF-8 en los dos extremos: en Windows el hijo escribiría y el padre leería con la página de códigos local y
    # los mensajes con tildes («CRÍTICO») romperían la lectura (stderr quedaría en None)
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run(
        [sys.executable, "-c", "import main"], cwd=ENGINE_DIR, env=env, capture_output=True, text=True,
        encoding="utf-8", timeout=120, check=False,
    )


class TestEngineProcess:
    def test_sin_clave_en_produccion_el_motor_no_arranca(self):
        res = _import_main({"ENVIRONMENT": "production"})
        assert res.returncode != 0
        assert "SettingsError" in res.stderr and "ENGINE_API_KEY no definida" in res.stderr

    def test_con_un_valor_invalido_el_motor_no_arranca_y_lista_todos_los_errores(self):
        secreto = "clave-corta-NO-MOSTRAR"
        res = _import_main({"ENGINE_API_KEY": secreto, "PADES_LEVEL": "B-XX", "TSA_POLICY": "lenient"})
        assert res.returncode != 0
        assert "(3 errores)" in res.stderr
        assert "PADES_LEVEL" in res.stderr and "TSA_POLICY" in res.stderr and "ENGINE_API_KEY" in res.stderr
        assert secreto not in res.stderr

    def test_con_la_configuracion_valida_el_motor_arranca(self):
        res = _import_main({"ENVIRONMENT": "production", "ENGINE_API_KEY": GOOD_KEY, "TSA_POLICY": "strict"})
        assert res.returncode == 0, res.stderr
