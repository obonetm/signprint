"""
TSA configurada desde la pantalla de la instalación (ADR-0017).

El backend guarda la configuración de TSA (URL, autenticación y raíces de confianza confirmadas) cifrada en su base
de datos y la envía al motor en cada petición que sella, en el campo `tsa_config` (JSON). El motor no la guarda:
vive solo mientras dura la petición (`using()`), y si no llega, se usan las variables de entorno como hasta ahora
(`ENABLE_TSA`, `TSA_URLS`, `PADES_TRUST_ROOTS_FILE`).

Autenticación admitida ante cada TSA:

- `none`: sin credenciales.
- `basic`: usuario y contraseña (HTTP básica).
- `header`: una cabecera con un token (por ejemplo `Authorization: Bearer ...` o `X-Api-Key: ...`).
- `client_cert`: certificado de cliente PKCS#12 para TLS mutuo.

Los secretos son `SecretStr`: no salen en `repr`, en los logs ni en los errores de validación. El certificado de
cliente se carga en un archivo en memoria (`memfd`) con la clave cifrada con una contraseña aleatoria, porque
`ssl` solo carga certificados desde una ruta; nunca se escribe la clave en claro en disco.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import contextvars
import hashlib
import os
import re
import secrets
import ssl
import tempfile
from collections.abc import Iterator
from typing import Any, Literal, Optional

import aiohttp
import certifi
from asn1crypto import pem
from asn1crypto import x509 as asn1_x509
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError, field_validator, model_validator
from pyhanko.sign.timestamps import HTTPTimeStamper, TimeStamper

USER_AGENT = "ClinicSign-Engine/1.0"
MAX_TSAS = 5
MAX_TRUST_ROOTS = 10
MAX_ROOT_PEM_CHARS = 16 * 1024
# Un .p12 de cliente ocupa pocos KB; el límite evita que un JSON enorme llegue a cryptography
MAX_CLIENT_CERT_B64_CHARS = 64 * 1024
MAX_SECRET_CHARS = 4096

# RFC 9110: token de nombre de cabecera. Las cabeceras de la propia petición RFC 3161 no se pueden sustituir.
HEADER_NAME_RE = re.compile(r"^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$")
RESERVED_HEADERS = {"host", "content-type", "content-length", "transfer-encoding", "connection", "user-agent"}

AuthType = Literal["none", "basic", "header", "client_cert"]


class TsaConfigError(ValueError):
    """La configuración de TSA de la petición no es válida (el mensaje nunca incluye secretos)."""


class TsaEndpoint(BaseModel):
    """Una TSA de la lista, con su autenticación."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    url: str = Field(..., min_length=9, max_length=2048)
    auth: AuthType = "none"
    username: Optional[str] = Field(None, max_length=256)
    password: Optional[SecretStr] = Field(None, max_length=MAX_SECRET_CHARS)
    headerName: Optional[str] = None
    headerValue: Optional[SecretStr] = Field(None, max_length=MAX_SECRET_CHARS)
    clientCertP12: Optional[SecretStr] = Field(None, max_length=MAX_CLIENT_CERT_B64_CHARS)
    clientCertPassword: Optional[SecretStr] = Field(None, max_length=MAX_SECRET_CHARS)

    @field_validator("url")
    @classmethod
    def _https(cls, value: str) -> str:
        value = value.strip()
        if not value.lower().startswith("https://"):
            raise ValueError("la URL de la TSA debe usar HTTPS")
        if any(c.isspace() for c in value):
            raise ValueError("la URL de la TSA no puede contener espacios")
        return value

    @field_validator("headerName")
    @classmethod
    def _header_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if not HEADER_NAME_RE.match(value):
            raise ValueError("el nombre de la cabecera no es válido")
        if value.lower() in RESERVED_HEADERS:
            raise ValueError(f"la cabecera {value} no se puede usar para autenticar")
        return value

    @model_validator(mode="after")
    def _credentials_for_auth(self) -> "TsaEndpoint":
        def has(secret: Optional[SecretStr]) -> bool:
            return secret is not None and secret.get_secret_value() != ""

        if self.auth == "basic" and not (self.username and has(self.password)):
            raise ValueError("la autenticación básica necesita usuario y contraseña")
        if self.auth == "basic" and ":" in self.username:
            raise ValueError("el usuario de la autenticación básica no puede contener ':'")
        if self.auth == "header":
            if not self.headerName or not has(self.headerValue):
                raise ValueError("la autenticación por cabecera necesita el nombre y el valor de la cabecera")
            if any(c in self.headerValue.get_secret_value() for c in "\r\n"):
                raise ValueError("el valor de la cabecera no puede contener saltos de línea")
        if self.auth == "client_cert" and not has(self.clientCertP12):
            raise ValueError("la autenticación con certificado de cliente necesita el archivo .p12")
        return self


class TsaRequestConfig(BaseModel):
    """Configuración de TSA de una petición: TSA en orden de preferencia y raíces de confianza confirmadas."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    tsas: list[TsaEndpoint] = Field(default_factory=list, max_length=MAX_TSAS)
    trustRootsPem: list[str] = Field(default_factory=list, max_length=MAX_TRUST_ROOTS)

    @field_validator("trustRootsPem")
    @classmethod
    def _roots_size(cls, value: list[str]) -> list[str]:
        if any(len(v) > MAX_ROOT_PEM_CHARS for v in value):
            raise ValueError("un certificado raíz es demasiado grande")
        return value


def _validation_message(exc: ValidationError) -> str:
    """Errores de pydantic sin el valor recibido (podría ser una contraseña)."""
    parts = []
    for err in exc.errors(include_input=False, include_url=False):
        where = ".".join(str(p) for p in err.get("loc", ()))
        parts.append(f"{where}: {err.get('msg')}" if where else str(err.get("msg")))
    return "; ".join(parts)


def parse_config(raw: Optional[str]) -> Optional[TsaRequestConfig]:
    """El campo `tsa_config` de la petición, validado. None si no llega (se usa la configuración del entorno)."""
    if raw is None or raw.strip() == "":
        return None
    try:
        config = TsaRequestConfig.model_validate_json(raw)
    except ValidationError as exc:
        raise TsaConfigError(f"tsa_config no es válido: {_validation_message(exc)}") from None
    parse_trust_roots(config.trustRootsPem)  # falla pronto si una raíz no es un certificado
    return config


def parse_endpoint(data: Any) -> TsaEndpoint:
    try:
        return TsaEndpoint.model_validate(data)
    except ValidationError as exc:
        raise TsaConfigError(f"La configuración de la TSA no es válida: {_validation_message(exc)}") from None


def parse_trust_roots(pems: list[str]) -> list[asn1_x509.Certificate]:
    """Certificados (asn1crypto) de las raíces confirmadas, en PEM."""
    certs: list[asn1_x509.Certificate] = []
    for text in pems:
        data = text.encode("ascii", errors="strict") if text.isascii() else b""
        if not data or not pem.detect(data):
            raise TsaConfigError("Una raíz de confianza de la TSA no está en formato PEM.")
        try:
            for _, _, der in pem.unarmor(data, multiple=True):
                cert = asn1_x509.Certificate.load(der)
                _ = cert.subject.human_friendly  # asn1crypto analiza de forma perezosa: se fuerza aquí
                certs.append(cert)
        except Exception:
            raise TsaConfigError("Una raíz de confianza de la TSA no es un certificado válido.") from None
    return certs


# ── Configuración de la petición en curso ──────────────────────────────────

_CURRENT: contextvars.ContextVar[Optional[TsaRequestConfig]] = contextvars.ContextVar("tsa_request_config", default=None)


@contextlib.contextmanager
def using(config: Optional[TsaRequestConfig]) -> Iterator[None]:
    """Fija la configuración de TSA mientras se atiende la petición."""
    token = _CURRENT.set(config)
    try:
        yield
    finally:
        _CURRENT.reset(token)


def current() -> Optional[TsaRequestConfig]:
    return _CURRENT.get()


# ── TLS ────────────────────────────────────────────────────────────────────


def base_ssl_context() -> ssl.SSLContext:
    """Confianza para el HTTPS de la TSA: el bundle de certifi, igual que pyHanko por defecto.
    Los tests la sustituyen para confiar en la raíz de tests/pki."""
    return ssl.create_default_context(cafile=certifi.where())


@contextlib.contextmanager
def _in_memory_file(data: bytes) -> Iterator[str]:
    """Ruta a un archivo con `data` para `ssl`, que solo carga desde rutas. En Linux es un memfd (sin disco);
    en otros sistemas, un temporal con permisos 0600 que se borra enseguida."""
    if hasattr(os, "memfd_create"):
        fd = os.memfd_create("tsa-client-cert", 0)
        try:
            os.write(fd, data)
            yield f"/proc/self/fd/{fd}"
        finally:
            os.close(fd)
        return
    fd, path = tempfile.mkstemp(prefix="tsa-client-", suffix=".pem")
    try:
        os.write(fd, data)
        os.close(fd)
        yield path
    finally:
        with contextlib.suppress(OSError):
            os.unlink(path)


def client_ssl_context(p12_b64: str, password: str) -> ssl.SSLContext:
    """Contexto TLS con el certificado de cliente (.p12 en Base64) para TLS mutuo con la TSA."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.serialization import pkcs12

    try:
        p12 = base64.b64decode(p12_b64, validate=True)
        key, cert, extra = pkcs12.load_key_and_certificates(p12, password.encode("utf-8") if password else None)
    except Exception:
        raise TsaConfigError("El certificado de cliente de la TSA no se puede abrir: contraseña o archivo incorrectos.") from None
    if key is None or cert is None:
        raise TsaConfigError("El certificado de cliente de la TSA no contiene una clave privada.")
    ephemeral = secrets.token_bytes(32)
    blob = cert.public_bytes(serialization.Encoding.PEM)
    blob += b"".join(c.public_bytes(serialization.Encoding.PEM) for c in extra or [])
    blob += key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                              serialization.BestAvailableEncryption(ephemeral))
    context = base_ssl_context()
    try:
        with _in_memory_file(blob) as path:
            context.load_cert_chain(path, password=ephemeral)
    except ssl.SSLError:
        raise TsaConfigError("El certificado de cliente de la TSA no es utilizable para TLS.") from None
    return context


# ── Cliente de una TSA configurada ─────────────────────────────────────────


class ConfiguredTsaClient(TimeStamper):
    """Transporta la petición RFC 3161 a una TSA con su autenticación. La petición (con su nonce) la construye
    quien lo usa (`FailoverTimeStamper` del motor o `async_timestamp`), como el `HTTPTimeStamper` de pyHanko."""

    def __init__(self, endpoint: TsaEndpoint, timeout: int = 5) -> None:
        super().__init__()
        self.url = endpoint.url
        self.timeout = timeout
        self._headers = {"User-Agent": USER_AGENT}
        self._ssl: Optional[ssl.SSLContext] = None
        if endpoint.auth == "basic":
            # RFC 7617 con charset UTF-8 (el parámetro `auth` de aiohttp usa latin-1 y está obsoleto)
            password = endpoint.password.get_secret_value() if endpoint.password else ""
            credentials = f"{endpoint.username}:{password}".encode("utf-8")
            self._headers["Authorization"] = "Basic " + base64.b64encode(credentials).decode("ascii")
        elif endpoint.auth == "header":
            assert endpoint.headerName and endpoint.headerValue  # lo garantiza TsaEndpoint
            self._headers[endpoint.headerName] = endpoint.headerValue.get_secret_value()
        elif endpoint.auth == "client_cert":
            assert endpoint.clientCertP12  # lo garantiza TsaEndpoint
            password = endpoint.clientCertPassword.get_secret_value() if endpoint.clientCertPassword else ""
            self._ssl = client_ssl_context(endpoint.clientCertP12.get_secret_value(), password)

    def __repr__(self) -> str:  # sin credenciales
        return f"ConfiguredTsaClient(url={self.url!r})"

    async def async_request_tsa_response(self, req: Any) -> Any:
        # Una sesión por petición: una ClientSession pertenece al bucle de asyncio que la crea y sign_pdf abre el
        # suyo en cada llamada (asyncio.run).
        connector = aiohttp.TCPConnector(ssl=self._ssl or base_ssl_context(), force_close=True)
        async with aiohttp.ClientSession(connector=connector) as session:
            client = HTTPTimeStamper(self.url, https=True, timeout=self.timeout, headers=dict(self._headers),
                                     session=session)
            return await client.async_request_tsa_response(req)


# ── Prueba de conexión ─────────────────────────────────────────────────────


def describe_failure(exc: BaseException) -> str:
    """Motivo legible de un fallo al pedir el sello (sin credenciales ni detalles internos)."""
    seen = set()
    current_exc: Optional[BaseException] = exc
    while current_exc is not None and id(current_exc) not in seen:
        seen.add(id(current_exc))
        if isinstance(current_exc, aiohttp.ClientResponseError):
            if current_exc.status in (401, 403):
                return f"La TSA rechazó las credenciales (HTTP {current_exc.status})."
            return f"La TSA respondió con un error (HTTP {current_exc.status})."
        if isinstance(current_exc, (ssl.SSLError, aiohttp.ClientSSLError)):
            return "Error de TLS al conectar con la TSA (certificado del servidor no reconocido o certificado de cliente rechazado)."
        if isinstance(current_exc, (asyncio.TimeoutError, TimeoutError)):
            return "La TSA no respondió a tiempo."
        if isinstance(current_exc, aiohttp.ClientConnectionError):
            return "No se pudo conectar con la TSA (dirección o red)."
        if isinstance(current_exc, aiohttp.ContentTypeError):
            return "La respuesta no es un sello de tiempo RFC 3161 (¿es la URL correcta?)."
        current_exc = current_exc.__cause__ or current_exc.__context__
    return "La TSA no devolvió un sello de tiempo válido."


def certificate_info(cert: asn1_x509.Certificate) -> dict[str, Any]:
    """Datos que SuperAdmin ve para decidir si confía en un certificado (con la huella para cotejarla)."""
    validity = cert["tbs_certificate"]["validity"]
    return {
        "subject": cert.subject.human_friendly,
        "issuer": cert.issuer.human_friendly,
        "notBefore": validity["not_before"].native.isoformat(),
        "notAfter": validity["not_after"].native.isoformat(),
        "sha256": hashlib.sha256(cert.dump()).hexdigest(),
        "selfSigned": cert.self_signed in ("yes", "maybe"),
    }


def certificate_pem(cert: asn1_x509.Certificate) -> str:
    return pem.armor("CERTIFICATE", cert.dump()).decode("ascii")
