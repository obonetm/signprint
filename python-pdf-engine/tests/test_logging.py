"""B6: el log del motor no escribe datos del paciente ni tokens."""

import logging

from engine_logging import RedactingFilter, redact_text, resolve_log_level


def test_redacta_dni_nie_nhc_y_metadatos():
    text = redact_text('Paciente 12345678Z / X1234567L NHC 20810510 {"NOMBRE":"LUCIA"} 87654321X_GARCIA_NHC999')
    for pii in ("12345678Z", "X1234567L", "20810510", "LUCIA", "87654321X", "GARCIA"):
        assert pii not in text


def test_redacta_rutas_de_uploads_y_bearer():
    assert redact_text("/app/uploads/t1/a.pdf no existe") == "uploads/[REDACTED] no existe"
    assert "abc.def" not in redact_text("Authorization: Bearer abc.def")


def test_no_altera_textos_sin_datos_personales():
    assert redact_text("TSA_POLICY=fallback documento_id=doc-1") == "TSA_POLICY=fallback documento_id=doc-1"


def test_filtro_redacta_argumentos_y_trazas(caplog):
    log = logging.getLogger("pdf-engine.test")
    log.addFilter(RedactingFilter())
    with caplog.at_level(logging.INFO, logger="pdf-engine.test"):
        log.info("Documento de %s", "12345678Z")
        try:
            raise ValueError("DNI 11223344B")
        except ValueError:
            log.exception("fallo")
    assert "12345678Z" not in caplog.text
    assert "11223344B" not in caplog.text
    assert "[DNI]" in caplog.text


def test_nivel_por_log_level():
    assert resolve_log_level({}) == logging.INFO
    assert resolve_log_level({"LOG_LEVEL": "debug"}) == logging.DEBUG
    assert resolve_log_level({"LOG_LEVEL": "WARN"}) == logging.WARNING
    assert resolve_log_level({"LOG_LEVEL": "ruido"}) == logging.INFO
    assert resolve_log_level({"LOG_LEVEL": "silent"}) > logging.CRITICAL
