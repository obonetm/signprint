"""Definición declarativa de la PKI de prueba de ClinicSign (SOLO PRUEBAS, SIN VALIDEZ LEGAL).

Todo lo que determina el contenido de los certificados está aquí y es fijo (nombres, números de serie, fechas,
extensiones, URL): con las mismas claves, el generador produce certificados idénticos byte a byte.

Jerarquía:

    root-ca ─┬─ intermediate-ca ─┬─ department-seal          (sello PAdES del departamento)
             │                   ├─ department-seal-revoked  (igual, pero revocado en el OCSP)
             │                   ├─ tls-server               (TLS de servidor: localhost, *.clinicsign.test)
             │                   ├─ tsa                      (TSA RFC 3161)
             │                   └─ ocsp-responder           (respondedor OCSP delegado de la intermedia)
             └─ agents-ca ─────── agent-client               (agente Windows de ejemplo, TLS de cliente)

Las URL de AIA (OCSP y caIssuers) apuntan al dominio reservado `pki.clinicsign.test` (RFC 6761): nunca se
resuelve fuera de los tests; services.PkiServices las redirige a un servidor local en 127.0.0.1.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from typing import Optional, Tuple

from cryptography import x509

# Aviso que llevan todos los certificados en O y que repiten el README y el manifiesto
TEST_ONLY_NOTICE = "ClinicSign PRUEBAS - SIN VALIDEZ LEGAL"

# Dominio reservado para pruebas (RFC 6761): las URL de AIA nunca salen del proceso de test
AIA_BASE_URL = "http://pki.clinicsign.test"

RSA_KEY_SIZE = 3072

_UTC = dt.timezone.utc
NOT_BEFORE = dt.datetime(2026, 1, 1, tzinfo=_UTC)
ROOT_NOT_AFTER = dt.datetime(2046, 1, 1, tzinfo=_UTC)
SUB_CA_NOT_AFTER = dt.datetime(2041, 1, 1, tzinfo=_UTC)
LEAF_NOT_AFTER = dt.datetime(2036, 1, 1, tzinfo=_UTC)

# Margen mínimo de vigencia: si un certificado caduca antes, el test de vigencia falla para que se
# regenere la PKI (nuevas fechas en este archivo) antes de que los demás tests empiecen a fallar.
MIN_REMAINING_VALIDITY = dt.timedelta(days=365)

# RFC 9336 (id-kp-documentSigning): uso extendido para firma de documentos
DOCUMENT_SIGNING_EKU = x509.ObjectIdentifier("1.3.6.1.5.5.7.3.36")


@dataclass(frozen=True)
class Revocation:
    revoked_at: dt.datetime
    reason: x509.ReasonFlags


@dataclass(frozen=True)
class EntitySpec:
    """Un certificado de la PKI. `profile` decide las extensiones (ver generator._extensions)."""

    name: str
    description: str
    common_name: str
    profile: str  # root-ca | sub-ca | seal | tls-server | tls-client | tsa | ocsp
    serial: int
    not_after: dt.datetime
    issuer: Optional[str] = None  # None = autofirmado (raíz)
    organizational_unit: Optional[str] = None
    dns_names: Tuple[str, ...] = ()
    ip_addresses: Tuple[str, ...] = ()
    revocation: Optional[Revocation] = None
    # Solo CA: quién firma las respuestas OCSP de los certificados que emite (None = la propia CA)
    ocsp_signer: Optional[str] = None

    @property
    def is_ca(self) -> bool:
        return self.profile in ("root-ca", "sub-ca")


ENTITIES: Tuple[EntitySpec, ...] = (
    EntitySpec(
        name="root-ca",
        description="CA raíz de pruebas (ancla de confianza de todos los tests)",
        common_name="ClinicSign Pruebas CA Raiz",
        profile="root-ca",
        serial=0x1001,
        not_after=ROOT_NOT_AFTER,
    ),
    EntitySpec(
        name="intermediate-ca",
        description="CA intermedia de pruebas: emite el sello, el TLS de servidor, la TSA y el respondedor OCSP",
        common_name="ClinicSign Pruebas CA Intermedia",
        profile="sub-ca",
        serial=0x2001,
        not_after=SUB_CA_NOT_AFTER,
        issuer="root-ca",
        ocsp_signer="ocsp-responder",
    ),
    EntitySpec(
        name="agents-ca",
        description="CA de agentes de pruebas: emite los certificados de cliente de los agentes Windows",
        common_name="ClinicSign Pruebas CA de Agentes",
        profile="sub-ca",
        serial=0x2002,
        not_after=SUB_CA_NOT_AFTER,
        issuer="root-ca",
    ),
    EntitySpec(
        name="department-seal",
        description="Certificado de sello de departamento (PAdES)",
        common_name="Sello Departamento de Pruebas",
        organizational_unit="Departamento de Pruebas",
        profile="seal",
        serial=0x3001,
        not_after=LEAF_NOT_AFTER,
        issuer="intermediate-ca",
    ),
    EntitySpec(
        name="department-seal-revoked",
        description="Certificado de sello de departamento REVOCADO (el OCSP responde 'revoked')",
        common_name="Sello Departamento de Pruebas (revocado)",
        organizational_unit="Departamento de Pruebas",
        profile="seal",
        serial=0x3002,
        not_after=LEAF_NOT_AFTER,
        issuer="intermediate-ca",
        revocation=Revocation(
            revoked_at=dt.datetime(2026, 6, 1, tzinfo=_UTC),
            reason=x509.ReasonFlags.key_compromise,
        ),
    ),
    EntitySpec(
        name="tls-server",
        description="Certificado TLS de servidor (localhost, clinicsign.test, *.clinicsign.test, 127.0.0.1, ::1)",
        common_name="localhost",
        profile="tls-server",
        serial=0x3003,
        not_after=LEAF_NOT_AFTER,
        issuer="intermediate-ca",
        dns_names=("localhost", "clinicsign.test", "*.clinicsign.test"),
        ip_addresses=("127.0.0.1", "::1"),
    ),
    EntitySpec(
        name="tsa",
        description="Unidad de sellado de tiempo RFC 3161 de pruebas",
        common_name="ClinicSign Pruebas TSA",
        profile="tsa",
        serial=0x3004,
        not_after=LEAF_NOT_AFTER,
        issuer="intermediate-ca",
    ),
    EntitySpec(
        name="ocsp-responder",
        description="Respondedor OCSP delegado (RFC 6960) para los certificados de la CA intermedia",
        common_name="ClinicSign Pruebas OCSP",
        profile="ocsp",
        serial=0x3005,
        not_after=LEAF_NOT_AFTER,
        issuer="intermediate-ca",
    ),
    EntitySpec(
        name="agent-client",
        description="Certificado de cliente de un agente Windows de ejemplo (PC-PRUEBAS-01)",
        common_name="Agente PC-PRUEBAS-01",
        organizational_unit="Agentes",
        profile="tls-client",
        serial=0x4001,
        not_after=LEAF_NOT_AFTER,
        issuer="agents-ca",
        dns_names=("pc-pruebas-01.clinicsign.test",),
    ),
)

BY_NAME = {e.name: e for e in ENTITIES}


def ocsp_url(issuer_name: str) -> str:
    return f"{AIA_BASE_URL}/ocsp/{issuer_name}"


def ca_issuers_url(issuer_name: str) -> str:
    return f"{AIA_BASE_URL}/certs/{issuer_name}.cer"


TSA_PATH = "/tsa"


def chain_names(name: str) -> Tuple[str, ...]:
    """Nombres desde el certificado hasta la raíz, ambos incluidos."""
    out = [name]
    current = BY_NAME[name]
    while current.issuer is not None:
        out.append(current.issuer)
        current = BY_NAME[current.issuer]
    return tuple(out)
