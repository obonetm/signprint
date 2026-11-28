"""Generador de la PKI de prueba (SOLO PRUEBAS). Usa únicamente `cryptography`.

Reproducibilidad: las claves RSA no se pueden derivar de forma determinista con `cryptography`, así que se
generan una vez (`--new-keys`) y se versionan en tests/pki/generated/keys/. A partir de ellas, los
certificados, cadenas y el manifiesto son deterministas (fechas, series y extensiones fijas en spec.py y firma
RSA PKCS#1 v1.5, que no usa aleatoriedad): regenerar con las mismas claves da archivos idénticos byte a byte.
`--check` lo comprueba sin escribir nada.
"""

from __future__ import annotations

import filecmp
import ipaddress
import json
import tempfile
from pathlib import Path
from typing import Dict, List, Optional

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import AuthorityInformationAccessOID, ExtendedKeyUsageOID, NameOID

from . import spec

DEFAULT_OUTPUT = Path(__file__).resolve().parent.parent / "generated"

# Archivos derivados de las claves: son los que compara --check (las claves no se regeneran)
DERIVED_DIRS = ("certs", "chains")
DERIVED_FILES = ("manifest.json", "trust-roots.pem")


def _name(entity: spec.EntitySpec) -> x509.Name:
    attrs = [
        x509.NameAttribute(NameOID.COUNTRY_NAME, "ES"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, spec.TEST_ONLY_NOTICE),
    ]
    if entity.organizational_unit:
        attrs.append(x509.NameAttribute(NameOID.ORGANIZATIONAL_UNIT_NAME, entity.organizational_unit))
    attrs.append(x509.NameAttribute(NameOID.COMMON_NAME, entity.common_name))
    return x509.Name(attrs)


def _key_usage(*, digital_signature: bool = False, content_commitment: bool = False,
               key_encipherment: bool = False, key_cert_sign: bool = False, crl_sign: bool = False) -> x509.KeyUsage:
    return x509.KeyUsage(
        digital_signature=digital_signature,
        content_commitment=content_commitment,
        key_encipherment=key_encipherment,
        data_encipherment=False,
        key_agreement=False,
        key_cert_sign=key_cert_sign,
        crl_sign=crl_sign,
        encipher_only=False,
        decipher_only=False,
    )


def _add_profile_extensions(builder: x509.CertificateBuilder, entity: spec.EntitySpec) -> x509.CertificateBuilder:
    """Extensiones según el perfil del certificado (RFC 5280, RFC 3161 §2.3, RFC 6960 §4.2.2.2)."""
    p = entity.profile
    if p == "root-ca":
        builder = builder.add_extension(x509.BasicConstraints(ca=True, path_length=1), critical=True)
        # digitalSignature: la raíz firma directamente las respuestas OCSP de las CA que emite
        return builder.add_extension(_key_usage(digital_signature=True, key_cert_sign=True, crl_sign=True), critical=True)
    if p == "sub-ca":
        builder = builder.add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        return builder.add_extension(_key_usage(digital_signature=True, key_cert_sign=True, crl_sign=True), critical=True)

    builder = builder.add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
    if p == "seal":
        builder = builder.add_extension(_key_usage(digital_signature=True, content_commitment=True), critical=True)
        return builder.add_extension(x509.ExtendedKeyUsage([spec.DOCUMENT_SIGNING_EKU]), critical=False)
    if p == "tsa":
        builder = builder.add_extension(_key_usage(digital_signature=True, content_commitment=True), critical=True)
        # RFC 3161 §2.3: la TSA tiene un único EKU, timeStamping, y debe ser crítico
        return builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.TIME_STAMPING]), critical=True)
    if p == "ocsp":
        builder = builder.add_extension(_key_usage(digital_signature=True), critical=True)
        builder = builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.OCSP_SIGNING]), critical=False)
        # RFC 6960 §4.2.2.2.1: el cliente no comprueba la revocación del propio respondedor
        return builder.add_extension(x509.OCSPNoCheck(), critical=False)
    if p == "tls-server":
        builder = builder.add_extension(_key_usage(digital_signature=True, key_encipherment=True), critical=True)
        return builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
    if p == "tls-client":
        builder = builder.add_extension(_key_usage(digital_signature=True), critical=True)
        return builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]), critical=False)
    raise ValueError(f"Perfil desconocido: {p}")


def _san(entity: spec.EntitySpec) -> Optional[x509.SubjectAlternativeName]:
    names: List[x509.GeneralName] = [x509.DNSName(d) for d in entity.dns_names]
    names += [x509.IPAddress(ipaddress.ip_address(ip)) for ip in entity.ip_addresses]
    return x509.SubjectAlternativeName(names) if names else None


def build_certificate(entity: spec.EntitySpec, key: rsa.RSAPrivateKey, issuer_key: rsa.RSAPrivateKey,
                      issuer_cert: Optional[x509.Certificate]) -> x509.Certificate:
    subject = _name(entity)
    issuer_name = issuer_cert.subject if issuer_cert is not None else subject
    builder = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer_name)
        .public_key(key.public_key())
        .serial_number(entity.serial)
        .not_valid_before(spec.NOT_BEFORE)
        .not_valid_after(entity.not_after)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
    )
    if issuer_cert is not None:
        builder = builder.add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(issuer_key.public_key()), critical=False
        )
    builder = _add_profile_extensions(builder, entity)
    san = _san(entity)
    if san is not None:
        builder = builder.add_extension(san, critical=False)
    if entity.issuer is not None:
        access = [x509.AccessDescription(AuthorityInformationAccessOID.CA_ISSUERS,
                                         x509.UniformResourceIdentifier(spec.ca_issuers_url(entity.issuer)))]
        if entity.profile != "ocsp":  # el respondedor lleva id-pkix-ocsp-nocheck: no se le consulta a sí mismo
            access.insert(0, x509.AccessDescription(AuthorityInformationAccessOID.OCSP,
                                                    x509.UniformResourceIdentifier(spec.ocsp_url(entity.issuer))))
        builder = builder.add_extension(x509.AuthorityInformationAccess(access), critical=False)
    # sha256WithRSAEncryption (PKCS#1 v1.5): firma determinista → certificado reproducible
    return builder.sign(issuer_key, hashes.SHA256())


def _pem(cert: x509.Certificate) -> bytes:
    return cert.public_bytes(serialization.Encoding.PEM)


def _load_or_create_keys(keys_dir: Path, new_keys: bool) -> Dict[str, rsa.RSAPrivateKey]:
    keys_dir.mkdir(parents=True, exist_ok=True)
    keys: Dict[str, rsa.RSAPrivateKey] = {}
    for entity in spec.ENTITIES:
        path = keys_dir / f"{entity.name}.key"
        if path.exists() and not new_keys:
            loaded = serialization.load_pem_private_key(path.read_bytes(), password=None)
            if not isinstance(loaded, rsa.RSAPrivateKey):
                raise ValueError(f"{path} no es una clave RSA")
            keys[entity.name] = loaded
            continue
        key = rsa.generate_private_key(public_exponent=65537, key_size=spec.RSA_KEY_SIZE)
        path.write_bytes(key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        ))
        keys[entity.name] = key
    return keys


def _manifest(certs: Dict[str, x509.Certificate]) -> dict:
    entities = {}
    for entity in spec.ENTITIES:
        cert = certs[entity.name]
        entities[entity.name] = {
            "description": entity.description,
            "profile": entity.profile,
            "subject": cert.subject.rfc4514_string(),
            "issuer": entity.issuer,
            "serialHex": format(entity.serial, "x"),
            "notBefore": cert.not_valid_before_utc.isoformat(),
            "notAfter": cert.not_valid_after_utc.isoformat(),
            "isCa": entity.is_ca,
            "certificate": f"certs/{entity.name}.pem",
            "privateKey": f"keys/{entity.name}.key",
            "chain": f"chains/{entity.name}.pem" if entity.issuer is not None else None,
            "ocspUrl": spec.ocsp_url(entity.issuer) if entity.issuer and entity.profile != "ocsp" else None,
            # Solo CA: quién firma las respuestas OCSP de lo que emite
            "ocspSigner": (entity.ocsp_signer or entity.name) if entity.is_ca else None,
            "revocation": None if entity.revocation is None else {
                "revokedAt": entity.revocation.revoked_at.isoformat(),
                "reason": entity.revocation.reason.value,
            },
        }
    return {
        "notice": f"{spec.TEST_ONLY_NOTICE}. Claves y certificados SOLO para tests; nunca en despliegues.",
        "generator": "python tests/pki/generate.py",
        "aiaBaseUrl": spec.AIA_BASE_URL,
        "tsaPath": spec.TSA_PATH,
        "trustRoots": "trust-roots.pem",
        "entities": entities,
    }


def generate(output: Path = DEFAULT_OUTPUT, *, new_keys: bool = False, keys_dir: Optional[Path] = None) -> None:
    """Escribe la PKI en `output`. Las claves se leen de `keys_dir` (por defecto output/keys)."""
    keys = _load_or_create_keys(keys_dir or output / "keys", new_keys)
    certs: Dict[str, x509.Certificate] = {}
    for entity in spec.ENTITIES:  # ENTITIES está en orden topológico (emisor antes que emitido)
        issuer_cert = certs[entity.issuer] if entity.issuer else None
        issuer_key = keys[entity.issuer] if entity.issuer else keys[entity.name]
        certs[entity.name] = build_certificate(entity, keys[entity.name], issuer_key, issuer_cert)

    (output / "certs").mkdir(parents=True, exist_ok=True)
    (output / "chains").mkdir(parents=True, exist_ok=True)
    for entity in spec.ENTITIES:
        (output / "certs" / f"{entity.name}.pem").write_bytes(_pem(certs[entity.name]))
        if entity.issuer is not None:
            # Cadena para TLS y firmantes: el certificado y sus CA intermedias, sin la raíz
            chain = [n for n in spec.chain_names(entity.name) if spec.BY_NAME[n].issuer is not None]
            (output / "chains" / f"{entity.name}.pem").write_bytes(b"".join(_pem(certs[n]) for n in chain))
    (output / "trust-roots.pem").write_bytes(_pem(certs["root-ca"]))
    (output / "manifest.json").write_text(
        json.dumps(_manifest(certs), indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8"
    )


def check(output: Path = DEFAULT_OUTPUT) -> List[str]:
    """Regenera en un directorio temporal con las claves versionadas y devuelve los archivos que difieren."""
    with tempfile.TemporaryDirectory() as tmp:
        fresh = Path(tmp)
        generate(fresh, keys_dir=output / "keys")
        drift: List[str] = []
        expected = [f for f in DERIVED_FILES]
        for d in DERIVED_DIRS:
            expected += [f"{d}/{p.name}" for p in sorted((fresh / d).iterdir())]
            present = {p.name for p in (output / d).iterdir()} if (output / d).exists() else set()
            drift += [f"{d}/{n} (sobra)" for n in sorted(present - {p.name for p in (fresh / d).iterdir()})]
        for rel in expected:
            if not (output / rel).exists() or not filecmp.cmp(fresh / rel, output / rel, shallow=False):
                drift.append(rel)
        return drift
