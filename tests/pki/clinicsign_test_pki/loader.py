"""Lectura de la PKI de prueba generada (tests/pki/generated/) para los tests de Python.

Lee los mismos archivos que el helper de Node (backend/src/__tests__/test-pki.ts): manifest.json, certs/,
keys/, chains/ y trust-roots.pem. pyHanko se importa solo dentro de los métodos que lo necesitan, para que el
generador funcione con `cryptography` a secas.
"""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from asn1crypto import keys as asn1_keys
from asn1crypto import x509 as asn1_x509
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12

if TYPE_CHECKING:  # solo para anotaciones: no obliga a tener pyHanko para generar
    from pyhanko.sign.signers import SimpleSigner
    from pyhanko.sign.timestamps import DummyTimeStamper
    from pyhanko_certvalidator import ValidationContext

GENERATED_DIR = Path(__file__).resolve().parent.parent / "generated"


@dataclass(frozen=True)
class RevocationInfo:
    revoked_at: dt.datetime
    reason: x509.ReasonFlags


class SharedPki:
    """La PKI de prueba en disco. Todas las claves y certificados son SOLO PARA TESTS."""

    def __init__(self, directory: Path = GENERATED_DIR) -> None:
        self.directory = Path(directory)
        manifest_path = self.directory / "manifest.json"
        if not manifest_path.exists():
            raise FileNotFoundError(
                f"No existe {manifest_path}. Genere la PKI de prueba con `python tests/pki/generate.py`."
            )
        self.manifest: Dict[str, Any] = json.loads(manifest_path.read_text(encoding="utf-8"))
        self._entities: Dict[str, Dict[str, Any]] = self.manifest["entities"]
        self._certs: Dict[str, x509.Certificate] = {}
        self._keys: Dict[str, rsa.RSAPrivateKey] = {}

    # ── Archivos ────────────────────────────────────────────────────────────
    @property
    def names(self) -> List[str]:
        return list(self._entities)

    def _entity(self, name: str) -> Dict[str, Any]:
        try:
            return self._entities[name]
        except KeyError:
            raise KeyError(f"La PKI de prueba no tiene la entidad '{name}' ({', '.join(self._entities)})") from None

    def cert_path(self, name: str) -> Path:
        return self.directory / self._entity(name)["certificate"]

    def key_path(self, name: str) -> Path:
        return self.directory / self._entity(name)["privateKey"]

    def chain_path(self, name: str) -> Path:
        chain = self._entity(name)["chain"]
        if chain is None:
            raise ValueError(f"'{name}' es la raíz: no tiene archivo de cadena")
        return self.directory / chain

    @property
    def trust_roots_path(self) -> Path:
        return self.directory / self.manifest["trustRoots"]

    # ── Objetos de cryptography ─────────────────────────────────────────────
    def cert(self, name: str) -> x509.Certificate:
        if name not in self._certs:
            self._certs[name] = x509.load_pem_x509_certificate(self.cert_path(name).read_bytes())
        return self._certs[name]

    def key(self, name: str) -> rsa.RSAPrivateKey:
        if name not in self._keys:
            key = serialization.load_pem_private_key(self.key_path(name).read_bytes(), password=None)
            if not isinstance(key, rsa.RSAPrivateKey):
                raise TypeError(f"La clave de '{name}' no es RSA")
            self._keys[name] = key
        return self._keys[name]

    def issuer_of(self, name: str) -> Optional[str]:
        issuer: Optional[str] = self._entity(name)["issuer"]
        return issuer

    def chain_names(self, name: str) -> List[str]:
        """Desde `name` hasta la raíz, ambos incluidos."""
        out = [name]
        while (issuer := self.issuer_of(out[-1])) is not None:
            out.append(issuer)
        return out

    def chain(self, name: str) -> List[x509.Certificate]:
        return [self.cert(n) for n in self.chain_names(name)]

    def issued_by(self, issuer: str) -> List[str]:
        return [n for n, e in self._entities.items() if e["issuer"] == issuer]

    def revocation(self, name: str) -> Optional[RevocationInfo]:
        info = self._entity(name)["revocation"]
        if info is None:
            return None
        return RevocationInfo(dt.datetime.fromisoformat(info["revokedAt"]), x509.ReasonFlags(info["reason"]))

    def ocsp_url(self, name: str) -> Optional[str]:
        url: Optional[str] = self._entity(name)["ocspUrl"]
        return url

    def pkcs12(self, name: str, password: str) -> bytes:
        """PKCS#12 en memoria (como lo sube un departamento): certificado, clave y cadena sin la raíz."""
        cas = self.chain(name)[1:-1]
        return pkcs12.serialize_key_and_certificates(
            name=name.encode(), key=self.key(name), cert=self.cert(name), cas=cas or None,
            encryption_algorithm=serialization.BestAvailableEncryption(password.encode()),
        )

    # ── Objetos de asn1crypto / pyHanko ─────────────────────────────────────
    def asn1_cert(self, name: str) -> asn1_x509.Certificate:
        return asn1_x509.Certificate.load(self.cert(name).public_bytes(serialization.Encoding.DER))

    def asn1_key(self, name: str) -> asn1_keys.PrivateKeyInfo:
        der = self.key(name).private_bytes(
            serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        return asn1_keys.PrivateKeyInfo.load(der)

    def signer(self, name: str = "department-seal") -> "SimpleSigner":
        """Firmante de pyHanko con su cadena (intermedias y raíz) en el registro de certificados."""
        from pyhanko.sign import signers
        from pyhanko_certvalidator.registry import SimpleCertificateStore

        registry = SimpleCertificateStore.from_certs([self.asn1_cert(n) for n in self.chain_names(name)[1:]])
        return signers.SimpleSigner(
            signing_cert=self.asn1_cert(name), signing_key=self.asn1_key(name), cert_registry=registry
        )

    def timestamper(self, fixed_dt: Optional[dt.datetime] = None) -> "DummyTimeStamper":
        """TSA RFC 3161 en proceso (pyHanko DummyTimeStamper) con el certificado `tsa` y su cadena."""
        from pyhanko.sign.timestamps import DummyTimeStamper
        from pyhanko_certvalidator.registry import SimpleCertificateStore

        chain = SimpleCertificateStore.from_certs([self.asn1_cert(n) for n in self.chain_names("tsa")[1:]])
        return DummyTimeStamper(
            tsa_cert=self.asn1_cert("tsa"), tsa_key=self.asn1_key("tsa"), certs_to_embed=chain, fixed_dt=fixed_dt
        )

    def validation_context(self, **kwargs: Any) -> "ValidationContext":
        """Contexto de pyHanko que confía SOLO en la raíz de prueba (y conoce las intermedias).

        Por defecto sin descargas; pase `fetcher_backend=services.fetcher_backend()` y
        `allow_fetching=True` para consultar el OCSP local."""
        from pyhanko_certvalidator import ValidationContext

        kwargs.setdefault("allow_fetching", False)
        other = [self.asn1_cert(n) for n, e in self._entities.items() if e["isCa"] and e["issuer"] is not None]
        return ValidationContext(trust_roots=[self.asn1_cert("root-ca")], other_certs=other, **kwargs)
