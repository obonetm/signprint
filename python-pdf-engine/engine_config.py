"""
Configuración de seguridad del motor PDF:

- Clave de acceso (ENGINE_API_KEY): sin ella cualquiera con acceso a la red podría hacer que el motor
  selle PDF arbitrarios con el certificado de la clínica. Es obligatoria salvo en desarrollo.
- Certificado de sellado por defecto: NUNCA hay certificado ni contraseña por defecto. Se configura con
  ENGINE_CERT_FILE + ENGINE_CERT_PASSWORD (certificado de la clínica) o, solo para pruebas y de forma
  explícita, ENGINE_DEV_CERT=true (certificado autofirmado generado en memoria con contraseña aleatoria).
  Los departamentos pueden además subir su propio certificado (se envía con cada petición).
"""

from __future__ import annotations

import datetime
import functools
import logging
import os
import secrets
from dataclasses import dataclass
from typing import Mapping, Optional, Tuple

from pyhanko.sign import signers

logger = logging.getLogger("pdf-engine")

MIN_API_KEY_LENGTH = 32


def is_development(environ: Mapping[str, str]) -> bool:
    return environ.get("ENVIRONMENT", "production") == "development"


def read_secret(environ: Mapping[str, str], name: str) -> str:
    """Secreto desde la variable NAME o, si no existe, desde el archivo NAME_FILE (Docker secrets).
    Devuelve "" si no está definido. Un NAME_FILE ilegible es un error de despliegue y aborta."""
    direct = (environ.get(name) or "").strip()
    if direct:
        return direct
    file = (environ.get(f"{name}_FILE") or "").strip()
    if not file:
        return ""
    try:
        with open(file, encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError as exc:
        raise RuntimeError(f"No se pudo leer {name}_FILE ({file}): {exc}") from exc


def resolve_api_key(environ: Mapping[str, str]) -> Optional[str]:
    """Devuelve la clave del motor. None solo en desarrollo sin clave (autenticación desactivada)."""
    key = read_secret(environ, "ENGINE_API_KEY")
    if key:
        if len(key) < MIN_API_KEY_LENGTH:
            raise RuntimeError(f"ENGINE_API_KEY demasiado corta (mínimo {MIN_API_KEY_LENGTH} caracteres).")
        return key
    if is_development(environ):
        logger.warning("ENGINE_API_KEY no definida: autenticación DESACTIVADA (solo válido en desarrollo).")
        return None
    raise RuntimeError(
        "CRÍTICO: ENGINE_API_KEY no definida. Defínala (p. ej. `openssl rand -hex 32`) en el motor y en el backend."
    )


def generate_dev_p12() -> Tuple[bytes, str]:
    """Certificado autofirmado SOLO PARA PRUEBAS, con contraseña aleatoria, en memoria (no toca el disco)."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([
        x509.NameAttribute(NameOID.COUNTRY_NAME, "ES"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "CERTIFICADO DE PRUEBAS - SIN VALIDEZ LEGAL"),
        x509.NameAttribute(NameOID.COMMON_NAME, "Firma Clinica (pruebas)"),
    ])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name).public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now).not_valid_after(now + datetime.timedelta(days=30))
        .sign(key, hashes.SHA256())
    )
    password = secrets.token_urlsafe(24)
    p12 = pkcs12.serialize_key_and_certificates(
        name=b"dev", key=key, cert=cert, cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(password.encode()),
    )
    return p12, password


def uses_dev_cert(environ: Mapping[str, str]) -> bool:
    """¿El certificado por defecto del motor es el autofirmado de pruebas? (mismo orden que load_default_signer:
    ENGINE_CERT_FILE tiene prioridad). No aborta en producción, porque el modo demo de la instalación lo usa;
    en su lugar se avisa de forma visible: /health lo indica y cada PDF sellado así queda marcado (AUDITORIA SEC-9)."""
    return not (environ.get("ENGINE_CERT_FILE") or "").strip() and (environ.get("ENGINE_DEV_CERT") or "").lower() == "true"


def load_default_signer(environ: Mapping[str, str]) -> Optional[signers.SimpleSigner]:
    """Certificado de sellado por defecto del motor, o None si no hay (entonces solo sellan los certificados
    de departamento enviados en cada petición, y sin ninguno el motor se niega a devolver PDF sin sello)."""
    cert_file = (environ.get("ENGINE_CERT_FILE") or "").strip()
    if cert_file:
        password = read_secret(environ, "ENGINE_CERT_PASSWORD")
        if not password:
            raise RuntimeError("ENGINE_CERT_FILE requiere ENGINE_CERT_PASSWORD.")
        # Un certificado configurado que no carga es un error de despliegue: se aborta, no se degrada
        with open(cert_file, "rb") as fh:
            data = fh.read()
        try:
            signer = signers.SimpleSigner.load_pkcs12_data(data, (), passphrase=password.encode("utf-8"))
        except Exception as exc:
            raise RuntimeError(f"No se pudo cargar ENGINE_CERT_FILE ({cert_file}): {exc}") from exc
        if signer is None:
            raise RuntimeError(f"ENGINE_CERT_FILE ({cert_file}) no contiene una clave privada utilizable.")
        return signer

    if uses_dev_cert(environ):
        p12, password = generate_dev_p12()
        logger.warning("USANDO CERTIFICADO DE PRUEBAS autofirmado (ENGINE_DEV_CERT=true): los PDF NO tienen validez legal.")
        return signers.SimpleSigner.load_pkcs12_data(p12, (), passphrase=password.encode("utf-8"))

    logger.warning(
        "Sin certificado de sellado por defecto (ENGINE_CERT_FILE / ENGINE_DEV_CERT). "
        "Solo se podrá sellar con certificados de departamento."
    )
    return None


# ── Configuración de sellado: TSA y PAdES (AUDITORIA INT-5) ───────────────────
# Se valida al arrancar: un valor inválido aborta el motor en lugar de fallar en cada petición (TSA_URL sin
# https → 500) o degradarse sin avisar (PADES_LEVEL desconocido → B-T; raíces ilegibles → B-T con un aviso).

PADES_LEVELS = ("B-T", "B-LTA")
DEFAULT_TSA_URL = "https://timestamp.digicert.com"


@dataclass(frozen=True)
class EngineSettings:
    enable_tsa: bool
    tsa_url: str
    pades_level: str
    pades_allow_fetching: bool
    trust_roots_file: str


def _bool_env(environ: Mapping[str, str], name: str, default: bool) -> bool:
    raw = (environ.get(name) or "").strip().lower()
    if not raw:
        return default
    if raw not in ("true", "false"):
        raise RuntimeError(f"{name} no válida ({raw!r}): use true o false.")
    return raw == "true"


def load_settings(environ: Mapping[str, str]) -> EngineSettings:
    """Configuración de TSA y PAdES, validada. RuntimeError si algún valor no es válido."""
    enable_tsa = _bool_env(environ, "ENABLE_TSA", False)
    tsa_url = (environ.get("TSA_URL") or "").strip() or DEFAULT_TSA_URL
    if enable_tsa and not tsa_url.startswith("https://"):
        raise RuntimeError(f"TSA_URL debe usar HTTPS para evitar ataques Man-in-the-Middle ({tsa_url!r}).")
    level = (environ.get("PADES_LEVEL") or "").strip().upper() or "B-T"
    if level not in PADES_LEVELS:
        raise RuntimeError(f"PADES_LEVEL no válido ({level!r}): use {' o '.join(PADES_LEVELS)}.")
    roots_file = (environ.get("PADES_TRUST_ROOTS_FILE") or "").strip()
    if roots_file:
        load_trust_roots(roots_file)  # aborta ya si no existe o no se puede leer
    return EngineSettings(
        enable_tsa=enable_tsa,
        tsa_url=tsa_url,
        pades_level=level,
        pades_allow_fetching=_bool_env(environ, "PADES_ALLOW_FETCHING", True),
        trust_roots_file=roots_file,
    )


def load_trust_roots(path: str) -> list:
    """Certificados (PEM o DER) de PADES_TRUST_ROOTS_FILE. Se leen una vez por versión del archivo."""
    try:
        mtime = os.stat(path).st_mtime_ns
    except OSError as exc:
        raise RuntimeError(f"No se puede leer PADES_TRUST_ROOTS_FILE ({path}): {exc}") from exc
    return list(_parse_trust_roots(path, mtime))


@functools.lru_cache(maxsize=8)
def _parse_trust_roots(path: str, _mtime: int) -> tuple:
    from asn1crypto import pem, x509 as asn1_x509
    try:
        with open(path, "rb") as fh:
            data = fh.read()
        ders = [der for _, _, der in pem.unarmor(data, multiple=True)] if pem.detect(data) else [data]
        certs = tuple(asn1_x509.Certificate.load(der) for der in ders)
        for cert in certs:
            cert.subject.human_friendly  # asn1crypto analiza de forma perezosa: se fuerza aquí
        if not certs:
            raise ValueError("el archivo no contiene certificados")
        return certs
    except Exception as exc:
        raise RuntimeError(f"PADES_TRUST_ROOTS_FILE ({path}) no contiene certificados válidos: {exc}") from exc


# ── Política ante la caída de la TSA (L7) ──────────────────────────────────
# strict:   si la TSA no responde, no se sella (503) y el documento puede firmarse más tarde.
# fallback: se sella SIN sello de tiempo (la firma PAdES sigue siendo válida, pero la fecha la pone el
#           servidor, no un tercero de confianza) y la respuesta lo indica para que quede en la auditoría.
TSA_POLICIES = ("strict", "fallback")
DEFAULT_TSA_POLICY = "fallback"


def parse_tsa_policy(value: Optional[str]) -> Optional[str]:
    """Normaliza una política; None si el valor no es válido."""
    normalized = (value or "").strip().lower()
    return normalized if normalized in TSA_POLICIES else None


def resolve_tsa_policy(environ: Mapping[str, str]) -> str:
    """TSA_POLICY del entorno (por defecto 'fallback'). Un valor desconocido es un error de despliegue y aborta."""
    raw = (environ.get("TSA_POLICY") or "").strip()
    if not raw:
        return DEFAULT_TSA_POLICY
    policy = parse_tsa_policy(raw)
    if policy is None:
        raise RuntimeError(f"TSA_POLICY no válida ({raw!r}): use {' o '.join(TSA_POLICIES)}.")
    return policy
