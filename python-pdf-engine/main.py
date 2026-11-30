"""
python-pdf-engine / main.py
============================
Microservicio FastAPI para la generación y aplanamiento de PDFs clínicos.
Recibe un PDF original y una lista de elementos a inyectar (texto, firma, checkbox),
los dibuja con reportlab y pypdf (pdf_canvas.py, ADR-0008), añade un sello de auditoría inmutable en cada página y
devuelve el PDF resultante como un stream de bytes.

Puerto: 8000
Endpoint principal: POST /api/pdf/flatten
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import logging
import os
import textwrap
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import pypdf
import reportlab
import uvicorn
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

# ── PyHanko (Firma PAdES) ──────────────────────────────────────────────────
from pyhanko.sign import signers
from pyhanko.sign.fields import SigFieldSpec, SigSeedSubFilter, append_signature_field
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.sign.timestamps import HTTPTimeStamper, TimeStamper, TimestampRequestError

import tsa_client
from engine_logging import configure_logging
from pdf_canvas import Box, PdfDocument, blank_pdf, read_attachments
from settings import (
    EngineSettings, build_default_signer, effective_api_key, load_settings, load_startup_settings, load_trust_roots,
    parse_tsa_policy, signer_certificates, find_test_pki_certificate,
)

# ── Logging ────────────────────────────────────────────────────────────────

configure_logging(os.environ)
logger = logging.getLogger("pdf-engine")

# ── Configuración (T-00.7b, ver settings.py) ────────────────────────────────
# Toda la configuración se valida aquí, al importar: si falta una variable obligatoria o alguna es inválida,
# el motor no arranca y el error enumera todos los problemas (INT-5: no se falla luego en cada petición).
SETTINGS = load_startup_settings(os.environ)

# ── Seguridad: clave de acceso y certificado por defecto ──
ENGINE_API_KEY = effective_api_key(SETTINGS.api)
# Sin certificado por defecto, el motor solo sella con el certificado del hospital que llega en cada petición (ADR-0019)
pades_signer = build_default_signer(SETTINGS.default_cert, production=not SETTINGS.api.is_development)
# SEC-9: el certificado por defecto es el autofirmado de pruebas. Se informa en /health y en X-Seal-Info.
DEV_CERT_ACTIVE = pades_signer is not None and SETTINGS.default_cert.uses_dev_cert
# Qué hacer si la TSA no responde: 'strict' (503) o 'fallback' (sellar sin sello de tiempo y avisar)
TSA_POLICY = SETTINGS.tsa_policy


def current_settings() -> EngineSettings:
    """Configuración de TSA y PAdES vigente (validada; las raíces de confianza se cachean por archivo)."""
    return load_settings(os.environ)


def require_engine_key(x_engine_key: Optional[str] = Header(default=None)) -> None:
    """Autenticación servidor-a-servidor: el backend envía X-Engine-Key. Comparación en tiempo constante."""
    if ENGINE_API_KEY is None:
        return  # solo desarrollo (effective_api_key ya avisó)
    if not x_engine_key or not hmac.compare_digest(x_engine_key.encode("utf-8"), ENGINE_API_KEY.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Clave del motor no válida o ausente.")


# ── App ────────────────────────────────────────────────────────────────────

app = FastAPI(
    title="PDF Engine – Plataforma de Firma Digital Clínica",
    description=(
        "Microservicio de inyección y aplanamiento de PDFs clínicos. "
        "Recibe el PDF original y una lista tipada de elementos (texto, firma, checkbox) "
        "y devuelve el PDF con todos los elementos incrustados y un sello de auditoría."
    ),
    version="1.0.0",
)

# Sin CORS: el motor solo lo llama el backend (servidor a servidor); ningún navegador debe poder usarlo.

# ── Dibujo y hoja de evidencias (módulos propios desde la fase 10a de la auditoría) ──

from pdf_stamps import (  # noqa: F401  (reexportados: los usan los endpoints y los tests)
    DrawElement, ElementType, TEMPLATE_CANVAS_WIDTH, decode_base64_image, get_scaled_coords, inject_checkbox,
    inject_firma, inject_texto, parse_verification, stamp_audit_footer, stamp_verification,
)
from pdf_evidence import (  # noqa: F401  (reexportados: los usan los endpoints y los tests)
    EVIDENCE_ATTACHMENT, EVIDENCE_MAX_BYTES, append_evidence_pages, consent_rejected, evidence_lines, parse_evidence,
    stamp_rejected,
)

# ── Sellado PAdES ──────────────────────────────────────────────────────────


def is_production() -> bool:
    """Cualquier ENVIRONMENT distinto de development (el valor por defecto es production)."""
    return not SETTINGS.api.is_development


def reject_test_pki_signer(signer: signers.SimpleSigner) -> None:
    """Issue #7: fuera de development no se sella ni se admite un certificado de la PKI de prueba de tests/pki,
    cuyas claves privadas son públicas (están en el repositorio)."""
    test_cert = find_test_pki_certificate(signer_certificates(signer)) if is_production() else None
    if test_cert:
        logger.error("Certificado de la PKI de prueba rechazado: %s", test_cert)
        raise HTTPException(
            status_code=422,
            detail="El certificado es de la PKI de pruebas del proyecto (sin validez legal y con claves públicas): no se admite en producción.",
        )


def resolve_signer(cert_file: Optional[UploadFile], cert_pass: Optional[str]) -> signers.SimpleSigner:
    """Certificado con el que sellar: el del hospital (SuperAdmin; llega en la petición, ADR-0019) o, si no, el del motor.
    Si no hay ninguno, se rechaza la petición: NUNCA se devuelve un PDF sin sello como si estuviera firmado."""
    if cert_file and cert_pass:
        try:
            cert_bytes = cert_file.file.read()
            department_signer = signers.SimpleSigner.load_pkcs12_data(cert_bytes, (), passphrase=cert_pass.encode("utf-8"))
        except Exception as e:
            logger.error("Error al cargar el certificado proporcionado: %s", e)
            raise HTTPException(status_code=400, detail=f"Contraseña o certificado inválido: {e}")
        reject_test_pki_signer(department_signer)
        return department_signer
    if cert_file or cert_pass:
        raise HTTPException(status_code=400, detail="Para usar un certificado propio deben enviarse el archivo y su contraseña.")
    if pades_signer is not None:
        return pades_signer
    logger.error("Petición rechazada: no hay certificado de sellado (ni del hospital ni del motor).")
    raise HTTPException(
        status_code=503,
        detail=(
            "No hay certificado de sellado configurado. Suba el certificado del hospital en SuperAdmin → Certificado de sello "
            "o configure ENGINE_CERT_FILE/ENGINE_CERT_PASSWORD en el motor (ENGINE_DEV_CERT=true solo para pruebas)."
        ),
    )


class FailoverTimeStamper(TimeStamper):
    """ADR-0002: varias TSA en orden de preferencia; si una no responde se pide a la siguiente.

    La petición RFC 3161 (con su nonce) la construye esta clase; cada HTTPTimeStamper solo la transporta.
    Si ninguna responde se lanza TimestampRequestError con el último error (is_tsa_failure lo reconoce)."""

    def __init__(self, urls: List[str], timeout: int = 5, stampers: Optional[List[TimeStamper]] = None) -> None:
        super().__init__()
        self.urls = list(urls)
        # ADR-0017: la TSA configurada en la pantalla llega con su autenticación (tsa_client.ConfiguredTsaClient)
        self._stampers = list(stampers) if stampers is not None else [
            HTTPTimeStamper(u, timeout=timeout, headers={"User-Agent": tsa_client.USER_AGENT}) for u in urls]
        self.used_url: Optional[str] = None

    async def async_request_tsa_response(self, req: Any) -> Any:
        last: Optional[BaseException] = None
        for url, stamper in zip(self.urls, self._stampers):
            try:
                response = await stamper.async_request_tsa_response(req)
                self.used_url = url
                return response
            except Exception as exc:  # noqa: BLE001 — se prueba la siguiente TSA
                logger.warning("La TSA %s no respondió: %s", url, exc)
                last = exc
        raise TimestampRequestError(f"Ninguna TSA respondió ({len(self.urls)} configuradas).") from last


def build_timestamper() -> Optional[FailoverTimeStamper]:
    """Cliente TSA en orden de preferencia (ADR-0002). Manda la TSA configurada en la pantalla, que llega en la
    petición con su autenticación (ADR-0017); si no llega, TSA_URLS del entorno (None si ENABLE_TSA=false).
    Las URL ya están validadas (solo HTTPS): las de la petición en tsa_client y las del entorno al arrancar."""
    request_config = tsa_client.current()
    if request_config is not None and request_config.tsas:
        try:
            stampers = [tsa_client.ConfiguredTsaClient(e, timeout=5) for e in request_config.tsas]
        except tsa_client.TsaConfigError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
        return FailoverTimeStamper([e.url for e in request_config.tsas], stampers=stampers)
    s = current_settings()
    if not s.enable_tsa or not s.tsa_url_list:
        return None
    return FailoverTimeStamper(s.tsa_url_list, timeout=5)


# Valores de la cabecera X-Timestamp-Status (el backend los traslada a la auditoría)
TIMESTAMP_STAMPED = "stamped"          # sello de tiempo de la TSA incluido
TIMESTAMP_UNAVAILABLE = "unavailable"  # TSA activada pero sin respuesta: sellado sin sello de tiempo (fallback)
TIMESTAMP_DISABLED = "disabled"        # sin TSA configurada (ni en la pantalla ni en ENABLE_TSA/TSA_URLS)

# Errores con código propio (application/problem+json en el detalle): el backend decide el estado del documento
TSA_UNAVAILABLE_TYPE = "/errors/tsa-unavailable"          # ADR-0010: PENDIENTE_SELLO_TIEMPO
SEAL_VALIDATION_TYPE = "/errors/seal-validation-failed"   # ADR-0010: ERROR_SELLADO


def problem(status: int, type_: str, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"type": type_, "code": code, "title": message, "message": message})


def is_tsa_failure(exc: BaseException) -> bool:
    """True si el error (o su causa) viene de la petición a la TSA y no del certificado ni del PDF."""
    seen = set()
    current: Optional[BaseException] = exc
    while current is not None and id(current) not in seen:
        if isinstance(current, TimestampRequestError):
            return True
        seen.add(id(current))
        current = current.__cause__ or current.__context__
    return False


TSA_CONFIG_DESCRIPTION = (
    "ADR-0017: TSA configurada en la pantalla de la instalación (JSON: tsas con url y autenticación, y "
    "trustRootsPem). Si no llega, ENABLE_TSA/TSA_URLS/PADES_TRUST_ROOTS_FILE del motor."
)


def parse_request_tsa(raw: Optional[str]) -> Optional[tsa_client.TsaRequestConfig]:
    """El campo `tsa_config` validado (422 si no es válido). Fuera de development no admite raíces de la PKI de
    prueba de tests/pki (issue #7)."""
    try:
        config = tsa_client.parse_config(raw)
        roots = tsa_client.parse_trust_roots(config.trustRootsPem) if config is not None else []
    except tsa_client.TsaConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    test_cert = find_test_pki_certificate(roots) if is_production() else None
    if test_cert:
        raise HTTPException(status_code=422, detail=f"Las raíces de la TSA contienen la PKI de pruebas del proyecto ({test_cert}): no se admite en producción.")
    return config


def effective_tsa_policy(requested: Optional[str]) -> str:
    """Política de la petición (el backend envía la suya) o, si no llega, la del motor. Un valor inválido es 422."""
    if requested is None or requested == "":
        return TSA_POLICY
    policy = parse_tsa_policy(requested)
    if policy is None:
        raise HTTPException(status_code=422, detail="tsa_policy debe ser 'strict' o 'fallback'.")
    return policy


# ── PAdES B-LT / B-LTA (T-03.1, E5) ──────────────────────────────────────────
# B-LT: firma con sello de tiempo de la TSA y la información de validación (cadenas, OCSP/CRL del sello y de la
# TSA) en el DSS del PDF. B-LTA: además, un sello de tiempo de documento (archivo) que se renueva antes de que
# caduque el de la TSA (/api/pdf/renew-archive-timestamp). Ninguno de los dos baja en silencio a B-T: si no se
# puede reunir la revocación, el sellado falla (antes se anunciaba un nivel que el PDF no tenía: H1, H2).
def pades_level() -> str:
    return current_settings().pades_level


def _load_extra_trust_roots() -> list:
    """Raíces de confianza adicionales (PEM o DER) para validar la cadena del sello y de la TSA:
    PADES_TRUST_ROOTS_FILE (se lee una vez por versión del archivo) más las confirmadas en la pantalla, que
    llegan en la petición (ADR-0017)."""
    path = current_settings().trust_roots_file
    roots = load_trust_roots(path) if path else []
    roots.extend(request_trust_roots())
    # Issue #7: el archivo puede cambiar con el motor en marcha (se relee por versión); el arranque ya lo comprueba
    test_cert = find_test_pki_certificate(roots) if is_production() else None
    if test_cert:
        raise RuntimeError(f"Las raíces de confianza contienen la PKI de prueba de tests/pki ({test_cert}): no se admite en producción.")
    return roots


def request_trust_roots() -> list:
    """Raíces de la TSA confirmadas en la pantalla (llegan en la petición; ya validadas por tsa_client)."""
    config = tsa_client.current()
    return tsa_client.parse_trust_roots(config.trustRootsPem) if config is not None else []


def trust_roots_configured() -> bool:
    """¿Hay raíces de confianza configuradas (archivo del entorno o pantalla)? Sin ninguna no se exige confianza."""
    config = tsa_client.current()
    return bool(current_settings().trust_roots_file) or bool(config is not None and config.trustRootsPem)


def build_validation_context(signer: Optional[signers.SimpleSigner] = None, extra_certs: Optional[list] = None,
                             revocation_mode: str = "hard-fail"):
    """Contexto para reunir y comprobar la información de validación: confía en PADES_TRUST_ROOTS_FILE y en la raíz
    de la cadena del sello; descarga OCSP/CRL salvo PADES_ALLOW_FETCHING=false. Revocación obligatoria
    ('hard-fail', T-03.1): sin respuesta OCSP/CRL de un certificado que la necesita, falla."""
    from pyhanko_certvalidator import ValidationContext
    other = list(extra_certs or [])
    roots = _load_extra_trust_roots()
    allow_fetching = current_settings().pades_allow_fetching
    if not allow_fetching and revocation_mode != "soft-fail":
        # Sin red (PADES_ALLOW_FETCHING=false) no se puede exigir OCSP/CRL: se reúne lo que haya y el informe lo
        # dice (revocation=not-fetched). Pendiente: CRL precargadas para instalaciones sin acceso a OCSP.
        revocation_mode = "soft-fail"
    if signer is not None:
        chain = [signer.signing_cert, *list(signer.cert_registry)]
        other.extend(chain)
        roots.extend(c for c in chain if c.self_signed in ("yes", "maybe"))
    return ValidationContext(
        trust_roots=roots or None,
        other_certs=other,
        allow_fetching=allow_fetching,
        revocation_mode=revocation_mode,
    )


def archive_expiry(pdf_bytes: bytes) -> Optional[str]:
    """Caducidad (ISO) del certificado de la TSA del último sello de tiempo: el de documento (B-LTA) o, si no hay,
    el de la firma (B-LT). Es la fecha antes de la que hay que ampliar el PDF (T-03.3)."""
    try:
        from pyhanko.pdf_utils.reader import PdfFileReader
        reader = PdfFileReader(io.BytesIO(pdf_bytes))
        sigs = reader.embedded_signatures
        doc_ts = [s for s in sigs if s.sig_object_type == "/DocTimeStamp"]
        if doc_ts:
            cert = doc_ts[-1].signer_cert
        else:
            from pyhanko.sign.validation import validate_pdf_signature
            seals = [s for s in sigs if s.sig_object_type == "/Sig"]
            ts = validate_pdf_signature(seals[0]).timestamp_validity if seals else None
            if ts is None:
                return None
            cert = ts.signing_cert
        return cert["tbs_certificate"]["validity"]["not_after"].native.isoformat()
    except Exception as exc:  # informativo: no debe impedir entregar el PDF
        logger.warning("No se pudo leer la caducidad del sello de tiempo: %s", exc)
        return None


# El uso de clave del certificado se comprueba al subirlo (/api/cert/validate: firma digital o no repudio); al
# sellar no se exige ninguno concreto (pyHanko pide «no repudio» por defecto, que muchos sellos no traen)
SEAL_KEY_USAGE: set = set()


def _sign(pdf_bytes: bytes, signer: signers.SimpleSigner, timestamper: Optional[TimeStamper], level: str,
          validation_context: Any = None) -> bytes:
    pdf_io = io.BytesIO(pdf_bytes)
    writer = IncrementalPdfFileWriter(pdf_io)
    append_signature_field(writer, SigFieldSpec("FirmaCriptografica"))
    with_validation = level in ("B-LT", "B-LTA")
    meta = signers.PdfSignatureMetadata(
        field_name="FirmaCriptografica",
        reason="Consentimiento Clínico Capturado",
        location="Plataforma Central",
        subfilter=SigSeedSubFilter.PADES,
        embed_validation_info=with_validation,
        use_pades_lta=level == "B-LTA",
        validation_context=validation_context if with_validation else None,
        signer_key_usage=SEAL_KEY_USAGE,
    )
    signers.sign_pdf(writer, signature_meta=meta, signer=signer, timestamper=timestamper, in_place=True)
    return pdf_io.getvalue()


def validate_sealed(pdf_bytes: bytes, signer: signers.SimpleSigner, level: str, expect_timestamp: bool) -> Dict[str, Any]:
    """T-03.4: autovalidación con pyHanko de lo que se acaba de sellar. Lanza 500 SEAL_VALIDATION_FAILED si el PDF
    no valida (firma, confianza, revocación, sello de tiempo o información de validación del nivel prometido)."""
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature
    from pyhanko.sign.validation.settings import KeyUsageConstraints

    reader = PdfFileReader(io.BytesIO(pdf_bytes))
    seals = [s for s in reader.embedded_signatures if s.sig_object_type == "/Sig"]
    problems: List[str] = []
    report: Dict[str, Any] = {"level": level}
    if not seals:
        problems.append("el PDF no tiene la firma del sello")
    else:
        status = validate_pdf_signature(seals[-1], signer_validation_context=build_validation_context(signer),
                                        key_usage_settings=KeyUsageConstraints(key_usage=SEAL_KEY_USAGE))
        report.update(intact=bool(status.intact), valid=bool(status.valid), trusted=bool(status.trusted),
                      timestamp=status.timestamp_validity is not None)
        if not (status.intact and status.valid):
            problems.append("la firma no es íntegra o no es válida")
        if not status.trusted:
            if trust_roots_configured():
                problems.append("la cadena del certificado de sello no es de confianza o está revocada")
            else:
                # Sin raíces configuradas no se puede exigir la confianza: se avisa (se confirman en la pantalla de
                # TSA o con PADES_TRUST_ROOTS_FILE)
                report["trust"] = "not-configured"
                logger.warning("Autovalidación: sin raíces de confianza configuradas no se comprueba la confianza del sello.")
        if expect_timestamp:
            ts = status.timestamp_validity
            if ts is None or not (ts.intact and ts.valid):
                problems.append("falta el sello de tiempo de la TSA o no es válido")
    if level in ("B-LT", "B-LTA"):
        report["dss"] = "/DSS" in reader.root
        if not report["dss"]:
            problems.append(f"el nivel {level} exige la información de validación (DSS) y no está")
    report["ok"] = not problems
    if problems:
        logger.error("Autovalidación del sellado fallida: %s", "; ".join(problems))
        raise problem(500, SEAL_VALIDATION_TYPE, "SEAL_VALIDATION_FAILED",
                      "El PDF sellado no supera la validación y no se entrega: " + "; ".join(problems) + ".")
    return report


def seal_pdf_with_status(
    pdf_io: io.BytesIO,
    signer: signers.SimpleSigner,
    use_tsa: bool = True,
    tsa_policy: Optional[str] = None,
    level_report: Optional[Dict[str, Any]] = None,
    self_validate: bool = True,
) -> Tuple[bytes, str]:
    """Aplica la firma PAdES al nivel configurado y la autovalida (T-03.4).

    Devuelve (pdf, estado del sello de tiempo). Si ninguna TSA responde: con política 'strict' → 503
    /errors/tsa-unavailable (el backend deja el documento pendiente de sello, ADR-0010); con 'fallback' (solo
    desarrollo y demo, ADR-0002) → se sella SIN sello de tiempo (B-B) y el estado es 'unavailable'.
    Los demás errores (certificado, PDF, revocación) nunca se enmascaran como fallo de la TSA."""
    policy = tsa_policy or TSA_POLICY
    original = pdf_io.getvalue()  # sign_pdf escribe en el buffer: copia para poder reintentar sin TSA
    timestamper = build_timestamper() if use_tsa else None
    status = TIMESTAMP_STAMPED if timestamper is not None else TIMESTAMP_DISABLED
    level = pades_level() if timestamper is not None else "B-B"
    report = level_report if level_report is not None else {}
    report["level"] = level
    try:
        try:
            context = build_validation_context(signer) if level in ("B-LT", "B-LTA") else None
            output = _sign(original, signer, timestamper, level, context)
        except Exception as exc:
            if timestamper is None or not is_tsa_failure(exc):
                raise
            if policy == "strict":
                logger.error("Ninguna TSA responde y la política es 'strict': no se sella. %s", exc)
                raise problem(503, TSA_UNAVAILABLE_TYPE, "TSA_UNAVAILABLE",
                              "El servicio de sellado de tiempo (TSA) no responde y la política del centro exige "
                              "sello de tiempo. El documento queda pendiente de sello.") from exc
            logger.warning("La TSA no responde: se sella SIN sello de tiempo (TSA_POLICY=fallback). %s", exc)
            level = "B-B"
            output = _sign(original, signer, None, level)
            status = TIMESTAMP_UNAVAILABLE
            report["level"] = level
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Error al aplicar la firma PAdES: %s", exc)
        raise HTTPException(status_code=500, detail=f"Error al sellar criptográficamente el PDF: {exc}") from exc

    if output is None or b"/ByteRange" not in output:
        logger.error("El PDF sellado no contiene /ByteRange: se descarta.")
        raise HTTPException(status_code=500, detail="El PDF resultante no contiene la firma criptográfica; se descarta.")
    used_url = getattr(timestamper, "used_url", None)
    if used_url:
        report["tsa"] = used_url
    if level in ("B-LT", "B-LTA") and not current_settings().pades_allow_fetching:
        report["revocation"] = "not-fetched"
    if self_validate:
        report["validation"] = validate_sealed(output, signer, level, expect_timestamp=status == TIMESTAMP_STAMPED)
    if level in ("B-LT", "B-LTA"):
        report["archiveExpires"] = archive_expiry(output)
    return output, status


def certificate_summary(cert: Any) -> Dict[str, Any]:
    """Titular, emisor, vigencia y nº de serie de un certificado X.509 (asn1crypto)."""
    validity = cert["tbs_certificate"]["validity"]
    return {
        "subject": cert.subject.human_friendly,
        "issuer": cert.issuer.human_friendly,
        "serial": format(cert.serial_number, "x"),
        "notBefore": validity["not_before"].native.isoformat(),
        "notAfter": validity["not_after"].native.isoformat(),
        "selfSigned": cert.self_signed in ("yes", "maybe"),
    }


def is_test_signer(signer: signers.SimpleSigner) -> bool:
    """¿Se va a sellar con el certificado autofirmado de pruebas del motor (ENGINE_DEV_CERT)?"""
    return DEV_CERT_ACTIVE and signer is pades_signer


def seal_info_header(signer: signers.SimpleSigner) -> str:
    """Resumen del certificado de sellado en Base64 (JSON UTF-8): las cabeceras HTTP solo admiten ASCII.
    `testCertificate` marca los PDF sellados con el certificado de pruebas (sin validez legal)."""
    try:
        summary = certificate_summary(signer.signing_cert)
    except Exception as exc:  # no debe impedir entregar un PDF ya sellado
        logger.warning("No se pudo resumir el certificado de sellado: %s", exc)
        return ""
    summary["testCertificate"] = is_test_signer(signer)
    return base64.b64encode(json.dumps(summary, ensure_ascii=False).encode("utf-8")).decode("ascii")


# ── Pasos del aplanamiento (AUDITORIA fase 10a: antes, todo dentro de flatten_pdf) ──

MAX_FILE_SIZE = 15 * 1024 * 1024


def parse_elements(elements: str) -> List[DrawElement]:
    """El campo `elements`: un array JSON de DrawElement; si no lo es, 422."""
    try:
        raw_elements = json.loads(elements)
        if not isinstance(raw_elements, list):
            raise ValueError("Se espera un array JSON.")
        return [DrawElement(**e) for e in raw_elements]
    except (json.JSONDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=422,
            detail=f"El campo 'elements' no es un JSON válido: {exc}",
        ) from exc


def read_pdf_upload(file: UploadFile) -> bytes:
    """Los bytes del PDF subido: 413 si supera MAX_FILE_SIZE, 422 si está vacío."""
    file.file.seek(0, 2)
    file_size = file.file.tell()
    file.file.seek(0)
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="Payload Too Large")
    pdf_bytes = file.file.read()
    if not pdf_bytes:
        raise HTTPException(status_code=422, detail="El archivo PDF está vacío.")
    return pdf_bytes


def check_pages(draw_elements: List[DrawElement], total_pages: int, document_id: str) -> None:
    """Todos los elementos tienen que caer en una página real. Ignorar en silencio un elemento (p. ej. una firma)
    produciría un documento sellado como firmado al que le falta contenido."""
    out_of_range = [(idx, el) for idx, el in enumerate(draw_elements) if el.pagina > total_pages]
    if not out_of_range:
        return
    detalle = "; ".join(f"elemento {idx} ({el.tipo.value}) apunta a la página {el.pagina}" for idx, el in out_of_range)
    logger.warning("Documento %s rechazado: %s (total páginas=%d)", document_id, detalle, total_pages)
    raise HTTPException(
        status_code=422,
        detail=(
            f"El documento tiene {total_pages} página(s) pero hay elementos fuera de rango: "
            f"{detalle}. La plantilla no coincide con el documento."
        ),
    )


def inject_elements(doc: PdfDocument, draw_elements: List[DrawElement]) -> None:
    """Dibuja cada elemento en su página; un fallo inesperado es un 500 que nombra el elemento."""
    for idx, element in enumerate(draw_elements):
        page = doc[element.pagina - 1]  # pagina >= 1 garantizado por el modelo
        try:
            if element.tipo == ElementType.firma:
                inject_firma(page, element)
            elif element.tipo == ElementType.texto:
                inject_texto(page, element)
            elif element.tipo == ElementType.checkbox:
                inject_checkbox(page, element)
        except HTTPException:
            raise
        except Exception as exc:
            logger.error("Error inyectando elemento %d (tipo=%s) en página %d: %s", idx, element.tipo, element.pagina, exc)
            raise HTTPException(
                status_code=500,
                detail=f"Error interno al procesar el elemento {idx} ({element.tipo}): {exc}",
            ) from exc


def stamp_pages(doc: PdfDocument, document_id: str, verification: Optional[Tuple[str, Optional[str]]]) -> None:
    """Pie de auditoría (y código de verificación, si lo hay) en TODAS las páginas, también las de evidencias."""
    timestamp_str = datetime.now(tz=timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    for page in doc:
        stamp_audit_footer(page, document_id=document_id, timestamp_str=timestamp_str)
        if verification is not None:
            stamp_verification(page, *verification)


def embed_attachment(doc: PdfDocument, name: str, data: bytes, filename: str, desc: str, what: str) -> None:
    """Adjunto que forma parte de la evidencia: si no se puede incrustar, la operación falla (nunca un PDF sin él)."""
    try:
        doc.add_attachment(name, data, filename=filename, desc=desc)
    except Exception as exc:
        logger.error("No se pudo adjuntar %s: %s", what, exc)
        raise HTTPException(status_code=500, detail=f"No se pudo incrustar {what} en el PDF: {exc}") from exc


def serialize_visual(doc: PdfDocument) -> io.BytesIO:
    """El PDF ya dibujado, compactado, listo para el sellado PAdES."""
    try:
        return io.BytesIO(doc.to_bytes())
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Error al serializar el PDF visual: {exc}") from exc


# ── Endpoint ───────────────────────────────────────────────────────────────


@app.post(
    "/api/pdf/flatten",
    dependencies=[Depends(require_engine_key)],
    summary="Aplanar PDF con elementos inyectados",
    description=(
        "Recibe el PDF base y una lista JSON de elementos a inyectar "
        "(texto, firma base64, checkbox). Devuelve el PDF resultante con un "
        "sello de auditoría inmutable en cada página."
    ),
    response_class=Response,
    responses={
        200: {
            "content": {"application/pdf": {}},
            "description": "PDF aplanado con elementos inyectados y sello de auditoría.",
        },
        422: {"description": "Validación fallida: elementos inválidos o PDF corrupto."},
        500: {"description": "Error interno al procesar el PDF."},
    },
)
def flatten_pdf(
    file: UploadFile = File(..., description="El PDF original del hospital."),
    elements: str = Form(
        ...,
        description=(
            "JSON array de objetos DrawElement. Ejemplo: "
            '[{"tipo":"texto","valor":"Dr. García","x":100,"y":200,"pagina":1}]'
        ),
    ),
    document_id: str = Form(
        default="UNKNOWN",
        description="ID del documento para el sello de auditoría.",
    ),
    cert_file: Optional[UploadFile] = File(None, description="Certificado .p12 para la firma digital."),
    cert_pass: Optional[str] = Form(None, description="Contraseña del certificado .p12."),
    encrypted_vector: Optional[str] = Form(None, description="Vector biométrico cifrado (Base64)."),
    tsa_policy: Optional[str] = Form(None, description="'strict' o 'fallback'; si no llega, TSA_POLICY del motor."),
    evidence_json: Optional[str] = Form(None, description="Registro de evidencias (clinicsign-evidence): hoja final + adjunto evidence.json."),
    verification_code: Optional[str] = Form(None, description="A6: código seguro de verificación (CSV) para el pie de cada página."),
    verification_url: Optional[str] = Form(None, description="A6: URL de la página de verificación (incluye el CSV); se imprime como QR."),
    tsa_config: Optional[str] = Form(None, description=TSA_CONFIG_DESCRIPTION),
) -> Response:
    """
    Pipeline de aplanamiento:

    1. Validar que el archivo sea un PDF.
    2. Parsear y validar el array de elementos con Pydantic.
    3. Abrir el PDF en memoria (pypdf).
    4. Para cada elemento, localizar la página y llamar al inyector correspondiente.
    5. Añadir el sello de auditoría en todas las páginas.
    6. Serializar el PDF resultante a bytes y devolverlo como stream.
    """

    # ── 1. Validar MIME del archivo ──────────────────────────────────
    if file.content_type not in ("application/pdf", "application/octet-stream"):
        raise HTTPException(
            status_code=422,
            detail=f"El archivo debe ser un PDF. Recibido: {file.content_type}",
        )

    # ── 2. Parsear elementos ─────────────────────────────────────────
    draw_elements = parse_elements(elements)
    logger.info("Procesando documento_id=%s | elementos=%d", document_id, len(draw_elements))

    # ── 2.5. Certificado de sellado (falla pronto si no hay ninguno) y política TSA ──
    signer = resolve_signer(cert_file, cert_pass)
    policy = effective_tsa_policy(tsa_policy)
    request_tsa = parse_request_tsa(tsa_config)
    evidence = parse_evidence(evidence_json)
    verification = parse_verification(verification_code, verification_url)

    # ── 3. Leer PDF en memoria ───────────────────────────────────────
    pdf_bytes = read_pdf_upload(file)

    try:
        doc = PdfDocument(pdf_bytes)
        check_pages(draw_elements, doc.page_count, document_id)
        inject_elements(doc, draw_elements)

        # B4: negativa del interesado → marca en cada página del documento
        if consent_rejected(evidence):
            for original_page in doc:
                stamp_rejected(original_page)

        # A4: hoja de evidencias al final
        evidence_pages = append_evidence_pages(doc, evidence) if evidence is not None else 0
        stamp_pages(doc, document_id, verification)

        if encrypted_vector:
            logger.info("Incrustando vector biométrico cifrado como adjunto (ISO 19794-7).")
            embed_attachment(doc, "biometric_data", encrypted_vector.encode("utf-8"), "biometric_data.b64",
                             "ISO 19794-7 Encrypted Biometric Signature Data", "el vector biométrico")
        # A4: registro de evidencias legible por máquina: los bytes recibidos, sin reserializar
        if evidence is not None:
            embed_attachment(doc, EVIDENCE_ATTACHMENT, evidence_json.encode("utf-8"), f"{EVIDENCE_ATTACHMENT}.json",
                             "Registro de evidencias de firma (ClinicSign)", "el registro de evidencias")

        visual_buffer = serialize_visual(doc)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=422,
            detail=f"No se pudo abrir el PDF. Puede estar corrupto: {exc}",
        ) from exc

    # ── 7. Sellado Criptográfico PAdES (pyHanko) ─────────────────────
    level: Dict[str, Any] = {}
    with tsa_client.using(request_tsa):
        output_bytes, timestamp_status = seal_pdf_with_status(visual_buffer, signer, tsa_policy=policy, level_report=level)

    logger.info(
        "PDF aplanado y sellado exitosamente | documento_id=%s | tamaño_output=%d bytes | sello de tiempo=%s",
        document_id,
        len(output_bytes),
        timestamp_status,
    )

    filename = f"signed_{document_id}.pdf"
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Timestamp-Status": timestamp_status,
            "X-Evidence-Pages": str(evidence_pages),
            # A6: con qué certificado se selló (lo muestra la página de verificación)
            "X-Seal-Info": seal_info_header(signer),
            # E5: nivel PAdES alcanzado y caducidad del sello de archivo (para renovarlo a tiempo)
            "X-Pades-Level": level.get("level", "B-B"),
            "X-Archive-Expires": level.get("archiveExpires") or "",
            # T-03.4: informe de la autovalidación (base64 de JSON); el backend lo guarda junto al documento
            "X-Seal-Validation": base64.b64encode(
                json.dumps({**level.get("validation", {}), "tsa": level.get("tsa"),
                            "revocation": level.get("revocation", "checked")}).encode("utf-8")).decode("ascii"),
        },
    )

@app.post(
    "/api/pdf/sign",
    dependencies=[Depends(require_engine_key)],
    summary="Sellar PDF criptográficamente",
    description="Recibe un PDF ya aplanado y le aplica firma PAdES + TSA. Rechaza la petición si no hay certificado.",
    response_class=Response,
)
def sign_only_pdf(
    file: UploadFile = File(...),
    cert_file: Optional[UploadFile] = File(None, description="Certificado .p12 para la firma digital."),
    cert_pass: Optional[str] = Form(None, description="Contraseña del certificado .p12."),
    tsa_policy: Optional[str] = Form(None, description="'strict' o 'fallback'; si no llega, TSA_POLICY del motor."),
    tsa_config: Optional[str] = Form(None, description=TSA_CONFIG_DESCRIPTION),
) -> Response:
    signer = resolve_signer(cert_file, cert_pass)
    policy = effective_tsa_policy(tsa_policy)
    request_tsa = parse_request_tsa(tsa_config)

    MAX_FILE_SIZE = 15 * 1024 * 1024
    file.file.seek(0, 2)
    file_size = file.file.tell()
    file.file.seek(0)
    if file_size > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="Payload Too Large")

    with tsa_client.using(request_tsa):
        output_bytes, timestamp_status = seal_pdf_with_status(io.BytesIO(file.file.read()), signer, tsa_policy=policy)
    return Response(
        content=output_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": 'attachment; filename="signed_document.pdf"',
            "X-Timestamp-Status": timestamp_status,
        },
    )


@app.post(
    "/api/pdf/renew-archive-timestamp",
    dependencies=[Depends(require_engine_key)],
    summary="Renovar el sello de tiempo de archivo (PAdES B-LTA)",
    description=(
        "Añade al PDF la información de validación actual y un nuevo sello de tiempo de documento, en una "
        "revisión incremental (las firmas anteriores no cambian). Requiere la TSA activa. También añade el sello "
        "posterior a un documento sellado sin TSA (ADR-0017): prueba que existía en esa fecha, no la hora de la firma."
    ),
    response_class=Response,
)
def renew_archive_timestamp(
    file: UploadFile = File(...),
    tsa_config: Optional[str] = Form(None, description=TSA_CONFIG_DESCRIPTION),
) -> Response:
    with tsa_client.using(parse_request_tsa(tsa_config)):
        return _renew_archive_timestamp(file)


def _renew_archive_timestamp(file: UploadFile) -> Response:
    from pyhanko.pdf_utils.reader import PdfFileReader

    timestamper = build_timestamper()
    if timestamper is None:
        raise HTTPException(status_code=409, detail="No hay TSA configurada (ni en la pantalla de la instalación ni en ENABLE_TSA/TSA_URLS): no se puede añadir el sello de tiempo.")
    data = file.file.read()
    if len(data) > 30 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Payload Too Large")
    try:
        reader = PdfFileReader(io.BytesIO(data))
        if not reader.embedded_signatures:
            raise HTTPException(status_code=422, detail="El PDF no tiene firmas: no hay nada que renovar.")
        extra = []
        for sig in reader.embedded_signatures:
            extra.extend(sig.other_embedded_certs)
            extra.append(sig.signer_cert)
        output = io.BytesIO()
        context = build_validation_context(extra_certs=extra)
        if any(s.sig_object_type == "/DocTimeStamp" for s in reader.embedded_signatures):
            signers.PdfTimeStamper(timestamper).update_archival_timestamp_chain(reader, context, in_place=False, output=output)
        else:
            # T-03.3: un B-LT aún no tiene sello de archivo: se le añade el primero, con la información de validación
            # actualizada en el DSS (pasa a B-LTA). Lo anterior no cambia: es una revisión incremental.
            writer = IncrementalPdfFileWriter(io.BytesIO(data))
            signers.PdfTimeStamper(timestamper).timestamp_pdf(
                writer, "sha256", validation_context=context, output=output, in_place=False)
        result = output.getvalue()
    except HTTPException:
        raise
    except Exception as exc:
        if is_tsa_failure(exc):
            raise HTTPException(status_code=503, detail="La TSA no responde: inténtelo más tarde.") from exc
        logger.error("No se pudo renovar el sello de archivo: %s", exc)
        raise HTTPException(status_code=500, detail=f"No se pudo renovar el sello de archivo: {exc}") from exc
    if len(result) <= len(data) or result[:len(data)] != data:
        raise HTTPException(status_code=500, detail="La renovación no produjo una revisión incremental válida; se descarta.")
    return Response(
        content=result,
        media_type="application/pdf",
        headers={"X-Pades-Level": "B-LTA", "X-Archive-Expires": archive_expiry(result) or ""},
    )


class TsaTestRequest(BaseModel):
    """«Probar conexión» de la pantalla de TSA (ADR-0017): una TSA y, si las hay, las raíces candidatas."""

    tsa: Dict[str, Any]
    trustRootsPem: List[str] = Field(default_factory=list, max_length=tsa_client.MAX_TRUST_ROOTS)


def _timestamp_token_certs(token: Any) -> Tuple[Any, List[Any]]:
    """(certificado de la TSA, demás certificados) de un token RFC 3161 (cms.ContentInfo)."""
    signed_data = token["content"]
    certs = [c.chosen for c in (signed_data["certificates"] or []) if c.name == "certificate"]
    sid = signed_data["signer_infos"][0]["sid"]
    tsa_cert = None
    for cert in certs:
        if sid.name == "issuer_and_serial_number":
            if cert.issuer == sid.chosen["issuer"] and cert.serial_number == sid.chosen["serial_number"].native:
                tsa_cert = cert
        elif cert.key_identifier == sid.chosen.native:
            tsa_cert = cert
    return tsa_cert, [c for c in certs if c is not tsa_cert]


async def _validate_tsa_path(tsa_cert: Any, others: List[Any], roots: List[Any]) -> Tuple[bool, List[Any], Optional[str]]:
    """¿La cadena del certificado de la TSA llega a una de las raíces? Devuelve (de confianza, cadena, motivo)."""
    from pyhanko_certvalidator import CertificateValidator, ValidationContext

    context = ValidationContext(trust_roots=roots, other_certs=others, allow_fetching=current_settings().pades_allow_fetching,
                                revocation_mode="soft-fail")
    validator = CertificateValidator(tsa_cert, intermediate_certs=others, validation_context=context)
    try:
        path = await validator.async_validate_usage(set(), extended_key_usage={"time_stamping"})
    except Exception as exc:  # noqa: BLE001 — el motivo se muestra a SuperAdmin
        return False, [], str(exc).split("\n")[0][:300]
    return True, list(path.iter_certs(include_root=True)), None


@app.post(
    "/api/tsa/test",
    dependencies=[Depends(require_engine_key)],
    summary="Probar una TSA configurada en la pantalla (ADR-0017)",
    description=(
        "Pide un sello de tiempo de prueba sobre un hash aleatorio con la URL y la autenticación indicadas, y "
        "devuelve el certificado de la TSA, su cadena y si llega a una raíz de confianza. No guarda nada."
    ),
)
def test_tsa(body: TsaTestRequest) -> Dict[str, Any]:
    import asyncio

    try:
        endpoint = tsa_client.parse_endpoint(body.tsa)
        roots = tsa_client.parse_trust_roots(body.trustRootsPem)
        client = tsa_client.ConfiguredTsaClient(endpoint, timeout=10)
    except tsa_client.TsaConfigError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    test_cert = find_test_pki_certificate(roots) if is_production() else None
    if test_cert:
        raise HTTPException(status_code=422, detail=f"Las raíces contienen la PKI de pruebas del proyecto ({test_cert}): no se admiten en producción.")

    digest = hashlib.sha256(os.urandom(32)).digest()
    try:
        token = asyncio.run(client.async_timestamp(digest, "sha256"))
    except Exception as exc:  # noqa: BLE001 — se informa a SuperAdmin sin detalles internos
        logger.warning("Prueba de TSA %s fallida: %s", endpoint.url, type(exc).__name__)
        return {"ok": False, "url": endpoint.url, "error": tsa_client.describe_failure(exc)}

    tst_info = token["content"]["encap_content_info"]["content"].parsed
    tsa_cert, others = _timestamp_token_certs(token)
    result: Dict[str, Any] = {"ok": True, "url": endpoint.url, "genTime": tst_info["gen_time"].native.isoformat()}
    if tsa_cert is None:
        result.update(ok=False, error="El sello no incluye el certificado de la TSA: no se puede comprobar su cadena.")
        return result
    result["tsaCertificate"] = tsa_client.certificate_info(tsa_cert)
    in_production = is_production()
    # Raíces candidatas: las que se probaron y las autofirmadas que trae la propia respuesta (se confirman a mano)
    known = {c.sha256 for c in roots}
    candidates = list(roots) + [c for c in others if c.self_signed in ("yes", "maybe") and c.sha256 not in known]
    trusted, chain, reason = (asyncio.run(_validate_tsa_path(tsa_cert, others, candidates))
                              if candidates else (False, [], "No hay ninguna raíz candidata: suba el certificado raíz del prestador."))
    result["trusted"] = trusted
    result["chain"] = [tsa_client.certificate_info(c) for c in chain]
    if trusted:
        root = chain[0]
        result["root"] = {**tsa_client.certificate_info(root), "pem": tsa_client.certificate_pem(root),
                          "testPki": find_test_pki_certificate([root]) is not None}
        if in_production and result["root"]["testPki"]:
            result.update(trusted=False, error="La raíz es de la PKI de pruebas del proyecto: no se admite en producción.")
            result.pop("root")
    else:
        result["reason"] = reason
    return result


# Cambios admitidos después del sello: ninguno, o solo los de archivo PAdES B-LTA (DSS y sellos de tiempo de
# documento). Cualquier otro (p. ej. un adjunto añadido después) deja los adjuntos fuera de lo sellado.
ALLOWED_AFTER_SEAL = ("NONE", "LTA_UPDATES")


def attachments_coverage(data: bytes) -> Dict[str, Any]:
    """T-01.3: ¿los adjuntos (vector biométrico, registro de evidencias) están bajo el sello PAdES del documento?

    Lo están si el sello (la primera firma /Sig) está intacto, cubre su revisión entera y después solo hay
    actualizaciones de archivo: los adjuntos se incrustan antes de sellar, así que van dentro de lo firmado.
    """
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation import validate_pdf_signature

    attachments = {name: hashlib.sha256(raw).hexdigest() for name, raw in read_attachments(data).items()}
    seals = [s for s in PdfFileReader(io.BytesIO(data)).embedded_signatures if s.sig_object_type == "/Sig"]
    if not seals:
        return {"sealed": False, "intact": False, "coverage": None, "laterChanges": None,
                "attachments": attachments, "attachmentsCovered": False}
    status = validate_pdf_signature(seals[0])
    name_of = lambda v: getattr(v, "name", None if v is None else str(v))  # noqa: E731
    coverage, later = name_of(status.coverage), name_of(getattr(status, "modification_level", None))
    covered = bool(status.intact) and (
        coverage == "ENTIRE_FILE" or (coverage == "ENTIRE_REVISION" and later in ALLOWED_AFTER_SEAL))
    return {"sealed": True, "intact": bool(status.intact), "coverage": coverage, "laterChanges": later,
            "attachments": attachments, "attachmentsCovered": covered}


@app.post(
    "/api/pdf/verify-attachments",
    dependencies=[Depends(require_engine_key)],
    summary="Comprobar que los adjuntos del PDF sellado están cubiertos por el sello PAdES (T-01.3)",
)
def verify_attachments(file: UploadFile = File(...)) -> Dict[str, Any]:
    data = read_pdf_upload(file)
    try:
        return attachments_coverage(data)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"No se pudo leer el PDF: {exc}") from exc


MAX_CERT_BYTES = 1 * 1024 * 1024


@app.post(
    "/api/pdf/validate-cert",
    dependencies=[Depends(require_engine_key)],
    summary="Validar un certificado PKCS#12 antes de guardarlo",
    description=(
        "Comprueba contraseña, clave privada, vigencia, uso de clave y que realmente puede firmar un PDF. "
        "No guarda nada. Devuelve el titular, el emisor y la caducidad."
    ),
)
def validate_cert(
    cert_file: UploadFile = File(..., description="Certificado .p12/.pfx"),
    cert_pass: str = Form(..., description="Contraseña del certificado"),
) -> dict:
    data = cert_file.file.read(MAX_CERT_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="El archivo del certificado está vacío.")
    if len(data) > MAX_CERT_BYTES:
        raise HTTPException(status_code=413, detail="El certificado es demasiado grande.")

    try:
        signer = signers.SimpleSigner.load_pkcs12_data(data, (), passphrase=cert_pass.encode("utf-8"))
    except Exception:
        # No se devuelve el detalle de la librería: no debe servir para sondear la contraseña
        raise HTTPException(status_code=400, detail="Contraseña incorrecta o archivo PKCS#12 inválido.")
    if signer is None:
        raise HTTPException(status_code=400, detail="El archivo no contiene una clave privada utilizable.")
    reject_test_pki_signer(signer)

    cert = signer.signing_cert
    validity = cert["tbs_certificate"]["validity"]
    not_before = validity["not_before"].native
    not_after = validity["not_after"].native
    now = datetime.now(tz=timezone.utc)
    if now < not_before:
        raise HTTPException(status_code=422, detail=f"El certificado aún no es válido (válido desde {not_before:%Y-%m-%d}).")
    if now > not_after:
        raise HTTPException(status_code=422, detail=f"El certificado caducó el {not_after:%Y-%m-%d}.")

    usage = cert.key_usage_value.native if cert.key_usage_value is not None else None
    if usage is not None and not ({"digital_signature", "non_repudiation"} & set(usage)):
        raise HTTPException(status_code=422, detail="El certificado no está habilitado para firmar (uso de clave).")

    # Prueba real: firmar un PDF en blanco (sin TSA) para descartar claves o algoritmos no soportados
    try:
        seal_pdf_with_status(io.BytesIO(blank_pdf()), signer, use_tsa=False, self_validate=False)
    except HTTPException:
        raise HTTPException(status_code=422, detail="La clave del certificado no permite firmar documentos PDF.")

    return {
        "subject": cert.subject.human_friendly,
        "issuer": cert.issuer.human_friendly,
        "not_before": not_before.isoformat(),
        "not_after": not_after.isoformat(),
        "days_remaining": (not_after - now).days,
        "self_signed": cert.self_signed in ("yes", "maybe"),
    }


# ── Documento de revocación (funcionalidad B5) ───────────────────────
# El backend pide un PDF de una página que identifica el consentimiento revocado (tipo, fecha, CSV y huella)
# con las cajas de los campos dibujadas donde la plantilla de revocación las coloca. Se firma después como
# cualquier otro documento: este endpoint solo genera el PDF sin firmar.


class RevocationField(BaseModel):
    label: str = Field(..., min_length=1, max_length=80)
    x: float = Field(..., ge=0, le=595)
    y: float = Field(..., ge=0, le=842)
    width: float = Field(..., gt=0, le=595)
    height: float = Field(..., gt=0, le=842)


class RevocationRequest(BaseModel):
    department: str = Field(..., min_length=1, max_length=200)
    template: Optional[str] = Field(None, max_length=200)
    signedAt: str = Field(..., min_length=1, max_length=60)
    csv: Optional[str] = Field(None, max_length=19)
    sha256: Optional[str] = Field(None, pattern=r"^[0-9a-f]{64}$")
    fields: List[RevocationField] = Field(default_factory=list, max_length=10)


REVOCATION_TEXT = (
    "De acuerdo con el artículo 8.5 de la Ley 41/2002, de autonomía del paciente, revoco libremente y por escrito "
    "el consentimiento que otorgué en el documento identificado arriba. Entiendo que la revocación tiene efecto "
    "desde este momento y que no afecta a lo ya realizado con anterioridad."
)


@app.post(
    "/api/pdf/revocation-form",
    dependencies=[Depends(require_engine_key)],
    summary="Generar el documento de revocación de un consentimiento (sin firmar)",
    response_class=Response,
)
def revocation_form(body: RevocationRequest) -> Response:
    doc = PdfDocument()
    page = doc.new_page(595, 842)
    margin = 60.0
    y = 70.0

    def line(text: str, size: float = 11.0, font: str = "helv", gap: float = 6.0, width_chars: int = 95) -> None:
        nonlocal y
        for chunk in textwrap.wrap(text, width=width_chars) or [""]:
            page.text(margin, y, chunk, size=size, font=font, color=(0.1, 0.1, 0.1))
            y += size + 3
        y += gap

    line("REVOCACIÓN DEL CONSENTIMIENTO INFORMADO", size=16, font="hebo", gap=14, width_chars=60)
    line(f"Departamento: {body.department}")
    line("Documento cuyo consentimiento se revoca:", font="hebo", gap=2)
    line(f"Tipo de documento: {body.template or 'sin plantilla'}", gap=2)
    line(f"Firmado el: {body.signedAt}", gap=2)
    if body.csv:
        line(f"Código seguro de verificación (CSV): {body.csv}", gap=2)
    if body.sha256:
        line(f"SHA-256 del documento firmado: {body.sha256}", size=8, gap=2, width_chars=120)
    y += 10
    line(REVOCATION_TEXT, gap=12, width_chars=92)

    for field in body.fields:
        rect = Box(field.x, field.y, field.x + field.width, field.y + field.height)
        page.rect_shape(rect, stroke=(0.6, 0.6, 0.6), width=0.6, dash=(3, 2))
        page.text(rect.x0, rect.y0 - 4, field.label, size=8, font="helv", color=(0.35, 0.35, 0.35))

    return Response(content=doc.to_bytes(), media_type="application/pdf")


# ── Health check ───────────────────────────────────────────────────────────


class TimestampHashRequest(BaseModel):
    sha256: str = Field(..., description="Hash SHA-256 (hexadecimal, 64 caracteres) que se sella")
    tsa_config: Optional[str] = Field(None, description=TSA_CONFIG_DESCRIPTION)


@app.post(
    "/api/pdf/timestamp",
    dependencies=[Depends(require_engine_key)],
    summary="Sello de tiempo RFC 3161 de un hash (anclas de la auditoría, ADR-0020)",
    description=(
        "Pide a la TSA configurada (la de la pantalla o la del entorno, con el mismo respaldo entre TSA que el sellado "
        "de documentos) un sello de tiempo sobre el hash indicado y devuelve el token completo (DER en base64) y su "
        "hora. 409 si no hay ninguna TSA configurada; 503 si ninguna responde."
    ),
)
def timestamp_hash(body: TimestampHashRequest) -> Dict[str, Any]:
    import asyncio
    import re

    if not re.fullmatch(r"[0-9a-f]{64}", body.sha256 or ""):
        raise HTTPException(status_code=422, detail="sha256 debe ser un hash SHA-256 en hexadecimal (64 caracteres en minúscula).")
    with tsa_client.using(parse_request_tsa(body.tsa_config)):
        stamper = build_timestamper()
        if stamper is None:
            raise problem(409, "/errors/tsa-disabled", "TSA_DISABLED", "No hay ninguna TSA configurada.")
        try:
            token = asyncio.run(stamper.async_timestamp(bytes.fromhex(body.sha256), "sha256"))
        except Exception as exc:  # noqa: BLE001 — se distingue la TSA caída de un error interno
            if is_tsa_failure(exc):
                raise problem(503, TSA_UNAVAILABLE_TYPE, "TSA_UNAVAILABLE", "Ninguna TSA respondió.") from None
            raise
    tst_info = token["content"]["encap_content_info"]["content"].parsed
    return {"token": base64.b64encode(token.dump()).decode("ascii"), "genTime": tst_info["gen_time"].native.isoformat()}

def _env_tsa_configured() -> bool:
    try:
        settings = current_settings()
    except Exception:  # noqa: BLE001 — /health no debe fallar por la configuración
        return False
    return bool(settings.enable_tsa and settings.tsa_url_list)


@app.get("/health", summary="Health check del servicio")
async def health_check() -> dict:
    return {
        "status": "ok",
        "service": "pdf-engine",
        # Bibliotecas PDF (ADR-0008). El backend lo muestra en el detalle de salud
        "pdf_library": f"pypdf {pypdf.__version__} + reportlab {reportlab.Version}",
        # SEC-9: el backend marca el servicio como degradado y avisa a IT mientras sea true
        "dev_cert": DEV_CERT_ACTIVE,
        # ADR-0017: hay TSA en el entorno del motor (ENABLE_TSA/TSA_URLS); la de la pantalla la conoce el backend
        "tsa_env": _env_tsa_configured(),
        "timestamp": datetime.now(tz=timezone.utc).isoformat(),
    }


# ── Entry point ────────────────────────────────────────────────────────────


if __name__ == "__main__":
    # Por defecto solo escucha en local; en Docker se publica únicamente en la red interna.
    uvicorn.run(
        "main:app",
        host=os.getenv("ENGINE_HOST", "127.0.0.1"),
        port=8000,
        log_level="info",
    )
