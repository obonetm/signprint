"""
Logging del motor PDF (B6): nivel por LOG_LEVEL y redacción de datos personales.

Los mensajes y sus argumentos pasan por `RedactingFilter` antes de escribirse: DNI/NIE, NHC, la cadena
concatenada de metadatos del paciente (12345678Z_APELLIDO_NHC123), rutas dentro de `uploads/` y
tokens `Bearer`. El motor no registra nombres de archivo ni el texto que se estampa en el PDF.
"""

from __future__ import annotations

import logging
import re
from typing import Mapping

REDACTED = "[REDACTED]"

_NOT_ALNUM_BEFORE = r"(?<![A-Za-z0-9])"
_NOT_ALNUM_AFTER = r"(?![A-Za-z0-9])"
_PATTERNS = [
    (re.compile(r'("(?:DNI|NIE|NIF|NHC|APELLIDO1|APELLIDO2|NOMBRE|raw)"\s*:\s*)"[^"]*"', re.I), r'\1"' + REDACTED + '"'),
    (re.compile(r"(?:[A-Za-z]:)?[^\s'\"`()]*?uploads[\\/][^\s'\"`()]*"), "uploads/" + REDACTED),
    (re.compile(r"[A-Za-zÀ-ÿ0-9]+(?:_[A-Za-zÀ-ÿ0-9]+)*_NHC\d+"), REDACTED),
    (re.compile(_NOT_ALNUM_BEFORE + r"\d{8}[A-Za-z]" + _NOT_ALNUM_AFTER), "[DNI]"),
    (re.compile(_NOT_ALNUM_BEFORE + r"[XYZxyz]\d{7}[A-Za-z]" + _NOT_ALNUM_AFTER), "[DNI]"),
    (re.compile(_NOT_ALNUM_BEFORE + r"NHC[\s:]*\d+", re.I), "NHC" + REDACTED),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*"), r"\1" + REDACTED),
]

# Mismos nombres que el backend (docker-compose pasa la misma LOG_LEVEL a los dos servicios)
LEVELS = {
    "trace": logging.DEBUG, "debug": logging.DEBUG, "info": logging.INFO,
    "warn": logging.WARNING, "warning": logging.WARNING, "error": logging.ERROR,
    "fatal": logging.CRITICAL, "critical": logging.CRITICAL, "silent": logging.CRITICAL + 10,
}


def redact_text(text: str) -> str:
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    return text


class RedactingFilter(logging.Filter):
    """Sustituye el mensaje ya formateado (y la traza, si la hay) por su versión redactada."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = redact_text(record.getMessage())
        record.args = None
        if record.exc_info:
            record.exc_text = redact_text(logging.Formatter().formatException(record.exc_info))
            record.exc_info = None
        return True


def resolve_log_level(environ: Mapping[str, str]) -> int:
    return LEVELS.get(environ.get("LOG_LEVEL", "").strip().lower(), logging.INFO)


def configure_logging(environ: Mapping[str, str]) -> None:
    logging.basicConfig(
        level=resolve_log_level(environ),
        format="%(asctime)s [%(levelname)s] %(name)s – %(message)s",
        datefmt="%Y-%m-%dT%H:%M:%S",
    )
    redacting = RedactingFilter()
    for handler in logging.getLogger().handlers:
        if not any(isinstance(f, RedactingFilter) for f in handler.filters):
            handler.addFilter(redacting)
    # uvicorn usa sus propios manejadores: el filtro va en sus loggers
    for name in ("pdf-engine", "uvicorn", "uvicorn.error"):
        target = logging.getLogger(name)
        if not any(isinstance(f, RedactingFilter) for f in target.filters):
            target.addFilter(redacting)
