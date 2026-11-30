"""
Configuración del motor PDF (T-00.7b): un único módulo declara, valida y documenta todas las variables de
entorno que lee el motor. `main.py` llama a `load_startup_settings()` al importarse: si falta una variable
obligatoria o alguna tiene un valor inválido, el motor NO arranca y el error enumera todos los problemas a la
vez (sin mostrar nunca el valor de un secreto).

Se usa pydantic (ya fijado en requirements.txt) con modelos que validan el `Mapping` del entorno; no se usa
pydantic-settings; cada variable se documenta también en .env.example.

| Variable | Por defecto | Regla |
| --- | --- | --- |
| `ENVIRONMENT` | `production` | Solo `development` (exacto) permite arrancar sin clave del motor y usar la PKI de prueba de `tests/pki` (issue #7) |
| `ENGINE_API_KEY` o `ENGINE_API_KEY_FILE` | — | Obligatoria salvo en desarrollo; al menos 32 caracteres |
| `ENGINE_CERT_FILE` | vacío | Certificado .p12 de la clínica; si está, exige contraseña y debe cargar |
| `ENGINE_CERT_PASSWORD` o `ENGINE_CERT_PASSWORD_FILE` | — | Obligatoria con `ENGINE_CERT_FILE` (solo se lee entonces) |
| `ENGINE_DEV_CERT` | `false` | Solo `true` (sin distinguir mayúsculas) activa el certificado de pruebas |
| `ENABLE_TSA` | `false` | `true` o `false` |
| `TSA_URLS` | vacío | TSA en orden de preferencia, separadas por comas (ADR-0002: dos cualificadas en producción); HTTPS; obligatoria si `ENABLE_TSA=true` |
| `TSA_URL` | vacío | Una sola TSA (compatibilidad); se usa si no hay `TSA_URLS` |
| `TSA_POLICY` | `strict` | `strict` o `fallback` (solo desarrollo y demo) |
| `PADES_LEVEL` | `B-LT` | `B-T`, `B-LT` o `B-LTA` (con TSA; sin TSA el nivel es B-B) |
| `PADES_ALLOW_FETCHING` | `true` | `true` o `false` |
| `PADES_TRUST_ROOTS_FILE` | vacío | Si está, debe contener certificados legibles (PEM o DER) |

ADR-0017: la TSA (con credenciales) y sus raíces se configuran normalmente en la pantalla de SuperAdmin y llegan en
cada petición (`tsa_config`, ver tsa_client.py). Si llegan, mandan sobre `ENABLE_TSA`/`TSA_URLS`; sus raíces se suman a
las de `PADES_TRUST_ROOTS_FILE`.

Fuera de este módulo, a propósito: `LOG_LEVEL` (engine_logging.py; se configura antes que nada para que los
avisos de la carga salgan ya redactados; un valor desconocido es `info`, como en el backend) y `ENGINE_HOST`
(solo al lanzar `python main.py`; en Docker escucha `uvicorn --host 0.0.0.0`).

Una variable vacía equivale a no definida. Los secretos se leen de la variable NAME o, si no existe, del
archivo NAME_FILE (Docker secrets).

Seguridad del sellado:

- Clave de acceso (ENGINE_API_KEY): sin ella cualquiera con acceso a la red podría hacer que el motor
  selle PDF arbitrarios con el certificado de la clínica. Es obligatoria salvo en desarrollo.
- Certificado de sellado por defecto: NUNCA hay certificado ni contraseña por defecto. Se configura con
  ENGINE_CERT_FILE + ENGINE_CERT_PASSWORD (certificado de la clínica) o, solo para pruebas y de forma
  explícita, ENGINE_DEV_CERT=true (certificado autofirmado generado en memoria con contraseña aleatoria).
  El certificado del hospital que sube SuperAdmin (ADR-0019) llega con cada petición y tiene preferencia.
"""

from __future__ import annotations

import datetime
import functools
import logging
import os
import secrets
from collections.abc import Mapping
from typing import Annotated, Any, Literal, TypeVar

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    SecretStr,
    TypeAdapter,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pyhanko.sign import signers

logger = logging.getLogger("pdf-engine")

MIN_API_KEY_LENGTH = 32

PADES_LEVELS = ("B-T", "B-LT", "B-LTA")
# ADR-0002: ya no hay TSA por defecto (DigiCert no es una TSA cualificada eIDAS); se configura en TSA_URLS
DEFAULT_TSA_URL = ""

# ── Política ante la caída de la TSA (L7) ──────────────────────────────────
# strict:   si la TSA no responde, no se sella (503) y el documento puede firmarse más tarde.
# fallback: se sella SIN sello de tiempo (la firma PAdES sigue siendo válida, pero la fecha la pone el
#           servidor, no un tercero de confianza) y la respuesta lo indica para que quede en la auditoría.
TSA_POLICIES = ("strict", "fallback")
# ADR-0002/0010: por defecto strict (sin TSA no se entrega); fallback solo en desarrollo y demo
DEFAULT_TSA_POLICY: Literal["strict", "fallback"] = "strict"


class SettingsError(RuntimeError):
    """Configuración del motor ausente o inválida: el motor no debe arrancar."""


class _UnnamedValueError(ValueError):
    """Error de un tipo de variable compartido: el mensaje no lleva el nombre y se le antepone al informar."""


# ── Lectura del entorno ────────────────────────────────────────────────────


def is_development(environ: Mapping[str, str]) -> bool:
    return _is_development_value(environ.get("ENVIRONMENT", "production"))


def _is_development_value(value: str) -> bool:
    return value == "development"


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


def _environ_input(environ: Mapping[str, str], *, api_key: bool = False, cert_password: bool = False) -> dict[str, Any]:
    """Copia del entorno con los secretos ya resueltos (variable o *_FILE). La contraseña del certificado solo
    se lee si hay ENGINE_CERT_FILE, como antes de T-00.7b."""
    data: dict[str, Any] = dict(environ)
    if api_key:
        data["ENGINE_API_KEY"] = read_secret(environ, "ENGINE_API_KEY")
    if cert_password and _text(environ.get("ENGINE_CERT_FILE")):
        data["ENGINE_CERT_PASSWORD"] = read_secret(environ, "ENGINE_CERT_PASSWORD")
    return data


def _drop_blank(data: Any) -> Any:
    """Una variable vacía (o solo espacios) equivale a no definida: se aplica su valor por defecto."""
    if not isinstance(data, Mapping):
        return data
    return {k: v for k, v in data.items() if not (isinstance(v, str) and not v.strip())}


# ── Tipos de variable (una regla por tipo, compartida por modelos y funciones) ──


def _text(value: Any) -> str:
    return (value or "").strip() if isinstance(value, str) or value is None else value


def _strict_bool(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    raw = value.strip().lower()
    if raw not in ("true", "false"):
        raise _UnnamedValueError(f"no válida ({raw!r}): use true o false.")
    return raw == "true"


def _lenient_true(value: Any) -> Any:
    """ENGINE_DEV_CERT: solo `true` lo activa; cualquier otro valor lo deja desactivado (comportamiento previo)."""
    if value is None:
        return False
    return value.lower() == "true" if isinstance(value, str) else value


def _pades_level(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    level = value.strip().upper()
    if level not in PADES_LEVELS:
        raise _UnnamedValueError(f"no válido ({level!r}): use {' o '.join(PADES_LEVELS)}.")
    return level


def parse_tsa_policy(value: str | None) -> str | None:
    """Normaliza una política; None si el valor no es válido."""
    normalized = (value or "").strip().lower()
    return normalized if normalized in TSA_POLICIES else None


def _secret(value: Any) -> Any:
    """Secreto ya resuelto por read_secret; vacío equivale a no definido. Nunca se incluye en un error."""
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


def _tsa_policy(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    policy = parse_tsa_policy(value)
    if policy is None:
        raise _UnnamedValueError(f"no válida ({value.strip()!r}): use {' o '.join(TSA_POLICIES)}.")
    return policy


EnvText = Annotated[str, BeforeValidator(_text)]
EnvBool = Annotated[bool, BeforeValidator(_strict_bool)]
EnvFlag = Annotated[bool, BeforeValidator(_lenient_true)]
PadesLevel = Annotated[Literal["B-T", "B-LT", "B-LTA"], BeforeValidator(_pades_level)]
TsaPolicy = Annotated[Literal["strict", "fallback"], BeforeValidator(_tsa_policy)]
EnvSecret = Annotated[SecretStr | None, BeforeValidator(_secret)]

_TSA_POLICY_ADAPTER = TypeAdapter(TsaPolicy)


# ── Errores legibles (sin valores de secretos) ─────────────────────────────

_SECTIONS = ("api", "default_cert", "sealing")


def _error_lines(exc: ValidationError, name: str | None = None) -> list:
    lines = []
    for err in exc.errors(include_url=False, include_input=False):
        ctx_error = (err.get("ctx") or {}).get("error")
        names = [str(part) for part in err["loc"] if part not in _SECTIONS]
        var = names[-1] if names else name
        if isinstance(ctx_error, ValueError):
            msg = str(ctx_error)
            lines.append(f"{var} {msg}" if var and isinstance(ctx_error, _UnnamedValueError) else msg)
        else:  # errores propios de pydantic (no deberían darse con valores de texto): sin el valor recibido
            lines.append(f"{var or 'Configuración'}: {err['msg']}")
    return lines


def _settings_error(exc: ValidationError, name: str | None = None) -> SettingsError:
    lines = _error_lines(exc, name)
    if len(lines) == 1:
        return SettingsError(lines[0])
    return SettingsError(
        f"Configuración del motor no válida ({len(lines)} errores):\n" + "\n".join(f"  - {line}" for line in lines)
    )


_M = TypeVar("_M", bound=BaseModel)


def _validate(model: type[_M], data: Mapping[str, Any]) -> _M:
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        raise _settings_error(exc) from None


# ── Modelos ────────────────────────────────────────────────────────────────


class _EnvModel(BaseModel):
    """Modelo que se valida directamente con el entorno (nombres de variable como alias)."""

    model_config = ConfigDict(frozen=True, extra="ignore")

    @model_validator(mode="before")
    @classmethod
    def _blank_is_unset(cls, data: Any) -> Any:
        return _drop_blank(data)


class ApiKeySettings(_EnvModel):
    """Clave compartida backend → motor (cabecera X-Engine-Key)."""

    environment: str = Field("production", validation_alias="ENVIRONMENT")
    engine_api_key: EnvSecret = Field(None, validation_alias="ENGINE_API_KEY")

    @property
    def is_development(self) -> bool:
        return _is_development_value(self.environment)

    @field_validator("engine_api_key")
    @classmethod
    def _min_length(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and len(value.get_secret_value()) < MIN_API_KEY_LENGTH:
            raise _UnnamedValueError(f"demasiado corta (mínimo {MIN_API_KEY_LENGTH} caracteres).")
        return value

    @model_validator(mode="after")
    def _required_outside_development(self) -> ApiKeySettings:
        if self.engine_api_key is None and not self.is_development:
            raise ValueError(
                "CRÍTICO: ENGINE_API_KEY no definida. Defínala (p. ej. `openssl rand -hex 32`) en el motor y en el backend."
            )
        return self


def _uses_dev_cert(cert_file: str, dev_cert: bool) -> bool:
    return not cert_file and dev_cert


class DefaultCertSettings(_EnvModel):
    """Certificado de sellado por defecto del motor (el de la clínica o, solo en pruebas, el autofirmado)."""

    engine_cert_file: EnvText = Field("", validation_alias="ENGINE_CERT_FILE")
    engine_cert_password: EnvSecret = Field(None, validation_alias="ENGINE_CERT_PASSWORD")
    engine_dev_cert: EnvFlag = Field(False, validation_alias="ENGINE_DEV_CERT")

    @property
    def uses_dev_cert(self) -> bool:
        return _uses_dev_cert(self.engine_cert_file, self.engine_dev_cert)

    @model_validator(mode="after")
    def _password_with_cert(self) -> DefaultCertSettings:
        if self.engine_cert_file and self.engine_cert_password is None:
            raise ValueError("ENGINE_CERT_FILE requiere ENGINE_CERT_PASSWORD.")
        return self


# ── Configuración de sellado: TSA y PAdES (AUDITORIA INT-5) ───────────────────
# Se valida al arrancar: un valor inválido aborta el motor en lugar de fallar en cada petición (TSA_URL sin
# https → 500) o degradarse sin avisar (PADES_LEVEL desconocido → B-T; raíces ilegibles → B-T con un aviso).


class EngineSettings(_EnvModel):
    """TSA y PAdES. Se valida al arrancar y se vuelve a leer en cada sellado (main.current_settings)."""

    enable_tsa: EnvBool = Field(False, validation_alias="ENABLE_TSA")
    tsa_url: EnvText = Field(DEFAULT_TSA_URL, validation_alias="TSA_URL")
    tsa_urls: EnvText = Field("", validation_alias="TSA_URLS", validate_default=True)
    pades_level: PadesLevel = Field("B-LT", validation_alias="PADES_LEVEL")
    pades_allow_fetching: EnvBool = Field(True, validation_alias="PADES_ALLOW_FETCHING")
    trust_roots_file: EnvText = Field("", validation_alias="PADES_TRUST_ROOTS_FILE")

    @field_validator("tsa_url")
    @classmethod
    def _https_tsa(cls, value: str, info: ValidationInfo) -> str:
        # Validador de campo (no de modelo) para que el error salga junto a los demás; enable_tsa se valida antes
        if info.data.get("enable_tsa") and value and not value.startswith("https://"):
            raise ValueError(f"TSA_URL debe usar HTTPS para evitar ataques Man-in-the-Middle ({value!r}).")
        return value

    @field_validator("tsa_urls")
    @classmethod
    def _https_tsa_list(cls, value: str, info: ValidationInfo) -> str:
        urls = [u.strip() for u in value.split(",") if u.strip()]
        if info.data.get("enable_tsa"):
            bad = [u for u in urls if not u.startswith("https://")]
            if bad:
                raise ValueError(f"TSA_URLS debe usar HTTPS para evitar ataques Man-in-the-Middle ({bad[0]!r}).")
            # Si TSA_URL ya dio error (no está en info.data) no se repite el aviso de que falta la TSA
            if not urls and "tsa_url" in info.data and not info.data.get("tsa_url"):
                raise ValueError("ENABLE_TSA=true exige TSA_URLS (ADR-0002: dos TSA cualificadas, principal y respaldo).")
        return ",".join(urls)

    @property
    def tsa_url_list(self) -> list[str]:
        """TSA en orden de preferencia: TSA_URLS o, si no hay, TSA_URL."""
        urls = [u for u in self.tsa_urls.split(",") if u]
        return urls or ([self.tsa_url] if self.tsa_url else [])

    @field_validator("trust_roots_file")
    @classmethod
    def _readable_roots(cls, value: str) -> str:
        if value:
            try:
                load_trust_roots(value)  # aborta ya si no existe o no se puede leer
            except RuntimeError as exc:
                raise ValueError(str(exc)) from exc
        return value


class StartupSettings(BaseModel):
    """Toda la configuración del motor, validada de una vez al arrancar (errores agrupados)."""

    model_config = ConfigDict(frozen=True)

    api: ApiKeySettings
    default_cert: DefaultCertSettings
    sealing: EngineSettings
    tsa_policy: TsaPolicy = Field(DEFAULT_TSA_POLICY, validation_alias="TSA_POLICY")

    @model_validator(mode="after")
    def _no_test_pki_roots_in_production(self) -> StartupSettings:
        """Issue #7: PADES_TRUST_ROOTS_FILE con la raíz de tests/pki validaría sellos falsificados con sus claves."""
        roots_file = self.sealing.trust_roots_file
        test_cert = find_test_pki_certificate(load_trust_roots(roots_file)) if roots_file and not self.api.is_development else None
        if test_cert:
            raise ValueError(
                f"PADES_TRUST_ROOTS_FILE contiene la PKI de prueba de tests/pki ({test_cert}): sus claves son públicas "
                "y no se admite fuera de ENVIRONMENT=development."
            )
        return self

    @model_validator(mode="before")
    @classmethod
    def _from_flat_environ(cls, data: Any) -> Any:
        """El entorno es plano: cada sección se valida con el mismo `Mapping`."""
        if not isinstance(data, Mapping):
            return data
        flat = _drop_blank(data)
        out: dict[str, Any] = {"api": flat, "default_cert": flat, "sealing": flat}
        if "TSA_POLICY" in flat:
            out["TSA_POLICY"] = flat["TSA_POLICY"]
        return out


# ── Carga ──────────────────────────────────────────────────────────────────


def load_startup_settings(environ: Mapping[str, str]) -> StartupSettings:
    """Configuración completa del motor. SettingsError (RuntimeError) con TODOS los problemas si alguna
    variable obligatoria falta o es inválida; RuntimeError si un *_FILE de secreto no se puede leer."""
    return _validate(StartupSettings, _environ_input(environ, api_key=True, cert_password=True))


def load_settings(environ: Mapping[str, str]) -> EngineSettings:
    """Configuración de TSA y PAdES, validada. RuntimeError si algún valor no es válido."""
    return _validate(EngineSettings, environ)


def load_api_key_settings(environ: Mapping[str, str]) -> ApiKeySettings:
    return _validate(ApiKeySettings, _environ_input(environ, api_key=True))


def load_default_cert_settings(environ: Mapping[str, str]) -> DefaultCertSettings:
    return _validate(DefaultCertSettings, _environ_input(environ, cert_password=True))


def effective_api_key(api: ApiKeySettings) -> str | None:
    """Clave del motor ya validada. None solo en desarrollo sin clave (autenticación desactivada)."""
    if api.engine_api_key is None:
        logger.warning("ENGINE_API_KEY no definida: autenticación DESACTIVADA (solo válido en desarrollo).")
        return None
    return api.engine_api_key.get_secret_value()


def resolve_api_key(environ: Mapping[str, str]) -> str | None:
    """Devuelve la clave del motor. None solo en desarrollo sin clave (autenticación desactivada)."""
    return effective_api_key(load_api_key_settings(environ))


def resolve_tsa_policy(environ: Mapping[str, str]) -> str:
    """TSA_POLICY del entorno (por defecto 'fallback'). Un valor desconocido es un error de despliegue y aborta."""
    raw = (environ.get("TSA_POLICY") or "").strip()
    if not raw:
        return DEFAULT_TSA_POLICY
    try:
        return _TSA_POLICY_ADAPTER.validate_python(raw)
    except ValidationError as exc:
        raise _settings_error(exc, "TSA_POLICY") from None


def uses_dev_cert(environ: Mapping[str, str]) -> bool:
    """¿El certificado por defecto del motor es el autofirmado de pruebas? (mismo orden que load_default_signer:
    ENGINE_CERT_FILE tiene prioridad). No aborta en producción, porque el modo demo de la instalación lo usa;
    en su lugar se avisa de forma visible: /health lo indica y cada PDF sellado así queda marcado (AUDITORIA SEC-9)."""
    return _uses_dev_cert(_text(environ.get("ENGINE_CERT_FILE")), _lenient_true(environ.get("ENGINE_DEV_CERT")))


# ── PKI de prueba de tests/pki (issue #7) ──────────────────────────────────
# Sus claves privadas están en el repositorio: cualquiera con acceso a él podría falsificar sellos, sellos de tiempo,
# respuestas OCSP o un TLS que validen con ellas. Fuera de ENVIRONMENT=development se rechaza cualquier certificado
# suyo. El certificado autofirmado de ENGINE_DEV_CERT no entra aquí: su clave es aleatoria y vive solo en memoria
# (SEC-9 permite el modo demo con avisos visibles). tests/test_test_pki_guard.py comprueba que estas dos señales
# siguen coincidiendo con el generador de tests/pki.
TEST_PKI_ORGANIZATION = "ClinicSign PRUEBAS - SIN VALIDEZ LEGAL"
TEST_PKI_ROOT_SHA256 = frozenset({"40d1308ed151aca5bc727371c12747d7e247b37fd2645029bc4e199e52cd0176"})


def _organizations(name: Any) -> list[str]:
    value = name.native.get("organization_name") if hasattr(name, "native") else None
    if value is None:
        return []
    return [value] if isinstance(value, str) else [str(v) for v in value]


def find_test_pki_certificate(certs: Any) -> str | None:
    """Sujeto del primer certificado (asn1crypto) que pertenece a la PKI de prueba de tests/pki, o None.
    Se reconoce por la organización del sujeto o del emisor y por la huella de su raíz."""
    for cert in certs:
        if cert.sha256.hex() in TEST_PKI_ROOT_SHA256 or TEST_PKI_ORGANIZATION in (
            _organizations(cert.subject) + _organizations(cert.issuer)
        ):
            return cert.subject.human_friendly
    return None


def signer_certificates(signer: signers.SimpleSigner) -> list:
    """Certificado de firma y el resto de la cadena que trae el PKCS#12."""
    return [signer.signing_cert, *list(signer.cert_registry or [])]


# ── Certificado de sellado por defecto ─────────────────────────────────────


def generate_dev_p12() -> tuple[bytes, str]:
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


def build_default_signer(cert: DefaultCertSettings, *, production: bool) -> signers.SimpleSigner | None:
    """Certificado de sellado por defecto del motor, o None si no hay (entonces solo sellan los certificados
    de departamento enviados en cada petición, y sin ninguno el motor se niega a devolver PDF sin sello).
    Con `production` (ENVIRONMENT distinto de development), un ENGINE_CERT_FILE de la PKI de prueba aborta."""
    if cert.engine_cert_file:
        if cert.engine_cert_password is None:  # DefaultCertSettings ya lo impide; no se confía en un assert
            raise RuntimeError("ENGINE_CERT_FILE requiere ENGINE_CERT_PASSWORD.")
        password = cert.engine_cert_password.get_secret_value()
        # Un certificado configurado que no carga es un error de despliegue: se aborta, no se degrada
        with open(cert.engine_cert_file, "rb") as fh:
            data = fh.read()
        try:
            signer = signers.SimpleSigner.load_pkcs12_data(data, (), passphrase=password.encode("utf-8"))
        except Exception as exc:
            raise RuntimeError(f"No se pudo cargar ENGINE_CERT_FILE ({cert.engine_cert_file}): {exc}") from exc
        if signer is None:
            raise RuntimeError(f"ENGINE_CERT_FILE ({cert.engine_cert_file}) no contiene una clave privada utilizable.")
        test_cert = find_test_pki_certificate(signer_certificates(signer)) if production else None
        if test_cert:
            raise RuntimeError(
                f"ENGINE_CERT_FILE ({cert.engine_cert_file}) es de la PKI de prueba de tests/pki ({test_cert}): "
                "sus claves son públicas y no se admiten fuera de ENVIRONMENT=development."
            )
        return signer

    if cert.uses_dev_cert:
        p12, password = generate_dev_p12()
        logger.warning("USANDO CERTIFICADO DE PRUEBAS autofirmado (ENGINE_DEV_CERT=true): los PDF NO tienen validez legal.")
        return signers.SimpleSigner.load_pkcs12_data(p12, (), passphrase=password.encode("utf-8"))

    logger.warning(
        "Sin certificado de sellado por defecto (ENGINE_CERT_FILE / ENGINE_DEV_CERT). "
        "Solo se podrá sellar con el certificado del hospital que se sube en SuperAdmin."
    )
    return None


def load_default_signer(environ: Mapping[str, str]) -> signers.SimpleSigner | None:
    """Como build_default_signer, leyendo y validando antes ENGINE_CERT_FILE, su contraseña y ENGINE_DEV_CERT."""
    return build_default_signer(load_default_cert_settings(environ), production=not is_development(environ))


# ── Raíces de confianza para B-LTA ─────────────────────────────────────────


def load_trust_roots(path: str) -> list:
    """Certificados (PEM o DER) de PADES_TRUST_ROOTS_FILE. Se leen una vez por versión del archivo."""
    try:
        mtime = os.stat(path).st_mtime_ns
    except OSError as exc:
        raise RuntimeError(f"No se puede leer PADES_TRUST_ROOTS_FILE ({path}): {exc}") from exc
    return list(_parse_trust_roots(path, mtime))


@functools.lru_cache(maxsize=8)
def _parse_trust_roots(path: str, _mtime: int) -> tuple:
    from asn1crypto import pem
    from asn1crypto import x509 as asn1_x509
    try:
        with open(path, "rb") as fh:
            data = fh.read()
        ders = [der for _, _, der in pem.unarmor(data, multiple=True)] if pem.detect(data) else [data]
        certs = tuple(asn1_x509.Certificate.load(der) for der in ders)
        for cert in certs:
            _ = cert.subject.human_friendly  # asn1crypto analiza de forma perezosa: se fuerza aquí
        if not certs:
            raise ValueError("el archivo no contiene certificados")
        return certs
    except Exception as exc:
        raise RuntimeError(f"PADES_TRUST_ROOTS_FILE ({path}) no contiene certificados válidos: {exc}") from exc
