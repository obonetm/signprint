#!/usr/bin/env python3
"""
Herramienta del custodio de la clave biométrica — ClinicSign (plan de evolución, A5).

Se usa en un equipo SIN RED, nunca en el servidor. La clave privada con la que se descifra el vector
biométrico de las firmas no existe entera en ningún sitio: se reparte en N partes (Shamir sobre GF(256))
y hacen falta al menos K (por defecto 2 de 3: DPO, IT y notario/custodio) para reconstruirla en memoria.

Comandos
  generate         Genera un par RSA-4096 (ADR-0001). Escribe la clave PÚBLICA (para importarla en el panel de IT)
                   y las N partes. La privada no se escribe nunca.
  split-existing   Reparte una privada existente (la del servidor anterior a A5) y escribe su pública.
  rotate           Genera una clave nueva (como generate) y su registro de rotación firmado: prueba de posesión de
                   la nueva y, con --previous-share, aval de la anterior (historial de claves encadenado).
  verify-rotation  Comprueba un registro de rotación (y el aval de la clave anterior si se da su pública).
  migrate-server-key  Todo el paso a custodia de la clave de un servidor anterior (T-01.1): reparte la privada,
                   comprueba las partes, deja en la carpeta de claves solo su pública y borra la privada.
  inspect          Sin partes: muestra el registro de evidencias de un PDF firmado y comprueba su integridad.
  decrypt          Con ≥ K partes: descifra el vector biométrico de un PDF firmado, comprueba que está ligado
                   a ese documento y que el resumen de evidencia corresponde a las muestras, exporta las
                   muestras (CSV/JSON) y escribe el acta de cadena de custodia.

Formatos compartidos con el servidor (no cambiar sin cambiar también backend/src/services/biometric-*.ts):
  keyId     = SHA-256 del SPKI DER de la clave pública, 16 primeros caracteres hex
  sobre     = base64(JSON{ v?, keyId, encryptedKey, iv, ciphertext, binding? }); RSA-OAEP-SHA256 + AES-256-GCM
  AAD (v2)  = forma canónica del binding (binding_aad)
"""
from __future__ import annotations

import argparse
import base64
import datetime as _dt
import hashlib
import json
import math
import os
import platform
import secrets
import statistics
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SHARE_HEADER = "CLINICSIGN-BIOMETRIC-ESCROW-SHARE 1"
BINDING_PREFIX = "CLINICSIGN-BIO-v2"
RSA_BITS = 4096  # ADR-0001; el backend no importa claves de menos de 4096 bits
SAMPLE_CHANNELS = ["t", "x", "y", "p", "tiltX", "tiltY", "altitude", "azimuth", "twist"]


class EscrowError(Exception):
    """Error para el custodio (mensaje en castellano, sin datos biométricos)."""


# ── GF(256) y Shamir ──────────────────────────────────────────────────────

def _build_tables() -> Tuple[List[int], List[int]]:
    exp = [0] * 512
    log = [0] * 256
    x = 1
    for i in range(255):
        exp[i] = x
        log[x] = i
        # x * 3 en GF(2^8) con el polinomio de AES (0x11b)
        x2 = ((x << 1) ^ 0x11B) & 0xFF if x & 0x80 else x << 1
        x = x2 ^ x
    for i in range(255, 512):
        exp[i] = exp[i - 255]
    return exp, log


_EXP, _LOG = _build_tables()


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _gf_div(a: int, b: int) -> int:
    if b == 0:
        raise ZeroDivisionError("división por cero en GF(256)")
    if a == 0:
        return 0
    return _EXP[(_LOG[a] - _LOG[b]) % 255]


def shamir_split(secret: bytes, total: int, threshold: int) -> List[Tuple[int, bytes]]:
    """Reparte `secret` en `total` partes; cualquier `threshold` de ellas lo reconstruyen."""
    if not 2 <= threshold <= total <= 255:
        raise EscrowError("Se necesita 2 ≤ umbral ≤ partes ≤ 255.")
    coeffs = [[byte] + [secrets.randbelow(256) for _ in range(threshold - 1)] for byte in secret]
    shares = []
    for x in range(1, total + 1):
        ys = bytearray()
        for poly in coeffs:
            y = 0
            for c in reversed(poly):  # Horner
                y = _gf_mul(y, x) ^ c
            ys.append(y)
        shares.append((x, bytes(ys)))
    return shares


def shamir_combine(shares: Sequence[Tuple[int, bytes]]) -> bytes:
    """Interpolación de Lagrange en x = 0."""
    if len({x for x, _ in shares}) != len(shares):
        raise EscrowError("Hay partes repetidas.")
    lengths = {len(ys) for _, ys in shares}
    if len(lengths) != 1:
        raise EscrowError("Las partes no tienen la misma longitud: no son de la misma clave.")
    out = bytearray()
    for i in range(lengths.pop()):
        acc = 0
        for j, (xj, yj) in enumerate(shares):
            num, den = 1, 1
            for m, (xm, _) in enumerate(shares):
                if m != j:
                    num = _gf_mul(num, xm)
                    den = _gf_mul(den, xm ^ xj)
            acc ^= _gf_mul(yj[i], _gf_div(num, den))
        out.append(acc)
    return bytes(out)


# ── Claves y partes ───────────────────────────────────────────────────────

def key_id(public_key: rsa.RSAPublicKey) -> str:
    der = public_key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return hashlib.sha256(der).hexdigest()[:16]


def public_pem(public_key: rsa.RSAPublicKey) -> str:
    return public_key.public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def _share_check(kid: str, index: int, data_b64: str) -> str:
    return hashlib.sha256(f"{kid}|{index}|{data_b64}".encode()).hexdigest()[:16]


def format_share(kid: str, label: str, index: int, threshold: int, total: int, data: bytes) -> str:
    data_b64 = base64.b64encode(data).decode()
    return "\n".join([
        SHARE_HEADER,
        f"key-id: {kid}",
        f"label: {label}",
        f"index: {index}",
        f"threshold: {threshold}",
        f"total: {total}",
        f"created: {_dt.datetime.now(_dt.timezone.utc).isoformat(timespec='seconds')}",
        f"data: {data_b64}",
        f"check: {_share_check(kid, index, data_b64)}",
        "",
    ])


def parse_share(text: str) -> Dict[str, Any]:
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip()]
    if not lines or lines[0] != SHARE_HEADER:
        raise EscrowError("No es una parte de custodia de ClinicSign.")
    fields: Dict[str, str] = {}
    for ln in lines[1:]:
        if ":" in ln:
            k, v = ln.split(":", 1)
            fields[k.strip()] = v.strip()
    try:
        share = {
            "key_id": fields["key-id"],
            "label": fields.get("label", ""),
            "index": int(fields["index"]),
            "threshold": int(fields["threshold"]),
            "total": int(fields["total"]),
            "data_b64": fields["data"],
            "check": fields["check"],
        }
    except (KeyError, ValueError) as exc:
        raise EscrowError(f"Parte incompleta: falta o es inválido {exc}.") from exc
    if _share_check(share["key_id"], share["index"], share["data_b64"]) != share["check"]:
        raise EscrowError(f"La parte {share['index']} está dañada o mal transcrita (no cuadra su comprobación).")
    share["data"] = base64.b64decode(share["data_b64"])
    return share


def write_key_material(private_key: rsa.RSAPrivateKey, out_dir: Path, label: str, total: int, threshold: int) -> Dict[str, Any]:
    """Escribe public.pem y las partes. La privada solo existe en memoria."""
    out_dir.mkdir(parents=True, exist_ok=True)
    kid = key_id(private_key.public_key())
    der = private_key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    shares = shamir_split(der, total, threshold)
    (out_dir / "public.pem").write_text(public_pem(private_key.public_key()), encoding="utf-8")
    files = []
    for index, data in shares:
        path = out_dir / f"parte-{index}-de-{total}-{kid}.txt"
        path.write_text(format_share(kid, label, index, threshold, total, data), encoding="utf-8")
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
        files.append(path)
    return {"key_id": kid, "public": out_dir / "public.pem", "shares": files}


ROTATION_FORMAT = "clinicsign-key-rotation"


def _sign(key: rsa.RSAPrivateKey, payload: bytes) -> str:
    sig = key.sign(payload, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.DIGEST_LENGTH),
                   hashes.SHA256())
    return base64.b64encode(sig).decode()


def _verify(public_key: rsa.RSAPublicKey, payload: bytes, sig_b64: str) -> bool:
    try:
        public_key.verify(base64.b64decode(sig_b64), payload,
                          padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.DIGEST_LENGTH),
                          hashes.SHA256())
        return True
    except Exception:  # noqa: BLE001 — firma inválida o mal codificada
        return False


def _rotation_payload(record: Dict[str, Any]) -> bytes:
    body = {k: record[k] for k in ("format", "version", "keyId", "publicKeyPem", "label", "createdAt", "previousKeyId")}
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def rotation_record(new_key: rsa.RSAPrivateKey, label: str, previous: Optional[rsa.RSAPrivateKey] = None) -> Dict[str, Any]:
    """T-01.4: registro firmado de una clave nueva para el historial de claves públicas.

    - `proofOfPossession`: firma con la clave NUEVA (quien la generó tiene su privada).
    - `previousKeySignature`: firma con la clave ANTERIOR, reconstruida con sus partes (encadena el historial:
      solo los custodios de la anterior pueden avalar la nueva).
    Firmas RSA-PSS/SHA-256 sobre el JSON canónico del registro sin las firmas.
    """
    record: Dict[str, Any] = {
        "format": ROTATION_FORMAT,
        "version": 1,
        "keyId": key_id(new_key.public_key()),
        "publicKeyPem": public_pem(new_key.public_key()),
        "label": label,
        "createdAt": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds"),
        "previousKeyId": key_id(previous.public_key()) if previous is not None else None,
    }
    payload = _rotation_payload(record)
    record["proofOfPossession"] = _sign(new_key, payload)
    if previous is not None:
        record["previousKeySignature"] = _sign(previous, payload)
    return record


def verify_rotation_record(record: Dict[str, Any], previous_public_pem: Optional[str] = None) -> List[str]:
    """Errores del registro (vacío si es correcto). Con `previous_public_pem` exige el aval de la clave anterior."""
    errors: List[str] = []
    try:
        public = serialization.load_pem_public_key(record["publicKeyPem"].encode())
        payload = _rotation_payload(record)
    except Exception as exc:  # noqa: BLE001
        return [f"registro ilegible: {exc}"]
    if not isinstance(public, rsa.RSAPublicKey) or key_id(public) != record.get("keyId"):
        errors.append("la clave pública no corresponde a keyId")
    elif not _verify(public, payload, record.get("proofOfPossession", "")):
        errors.append("la prueba de posesión de la clave nueva no es válida")
    if previous_public_pem is not None:
        previous = serialization.load_pem_public_key(previous_public_pem.encode())
        if not isinstance(previous, rsa.RSAPublicKey) or key_id(previous) != record.get("previousKeyId"):
            errors.append("la clave anterior no es la que indica previousKeyId")
        elif not _verify(previous, payload, record.get("previousKeySignature", "")):
            errors.append("falta o no es válido el aval de la clave anterior")
    return errors


SERVER_PRIVATE_FILE = "biometric_private.pem"
LEGACY_PUBLIC_FILE = "biometric_legacy_public.pem"


def migrate_server_key(keys_dir: Path, out_dir: Path, label: str, total: int, threshold: int) -> Dict[str, Any]:
    """T-01.1: pasa a custodia la privada que generó un servidor anterior, sin perder los vectores ya guardados.

    1. Reparte la privada (como `split-existing`) en `out_dir`.
    2. Comprueba que con `threshold` partes se reconstruye exactamente esa clave (antes de borrar nada).
    3. Deja en `keys_dir` solo su pública (`biometric_legacy_public.pem`) y borra la privada.
    """
    private_path = keys_dir / SERVER_PRIVATE_FILE
    legacy_path = keys_dir / LEGACY_PUBLIC_FILE
    if not private_path.is_file():
        raise EscrowError(f"No hay {SERVER_PRIVATE_FILE} en {keys_dir}: no hay nada que pasar a custodia.")
    if out_dir.resolve() == keys_dir.resolve() or keys_dir.resolve() in out_dir.resolve().parents:
        raise EscrowError("Las partes no pueden quedarse en la carpeta de claves del servidor: use otra carpeta --out.")
    key = serialization.load_pem_private_key(private_path.read_bytes(), password=None)
    if not isinstance(key, rsa.RSAPrivateKey):
        raise EscrowError("La clave no es RSA.")
    result = write_key_material(key, out_dir, label, total, threshold)
    recovered, kid, _ = recover_private_key([p.read_text(encoding="utf-8") for p in result["shares"][:threshold]])
    if kid != result["key_id"] or recovered.private_numbers() != key.private_numbers():
        raise EscrowError("Las partes no reconstruyen la clave: no se ha borrado nada.")
    del key, recovered
    public = public_pem(serialization.load_pem_public_key(result["public"].read_bytes()))
    if legacy_path.exists() and legacy_path.read_text(encoding="utf-8") != public:
        raise EscrowError(f"Ya existe {legacy_path} con otra clave: revíselo a mano, no se ha borrado nada.")
    legacy_path.write_text(public, encoding="utf-8")
    private_path.unlink()
    return result


def recover_private_key(share_texts: Sequence[str]) -> Tuple[rsa.RSAPrivateKey, str, List[int]]:
    """Reconstruye la privada con ≥ umbral partes y comprueba que es la de su key-id."""
    shares = [parse_share(t) for t in share_texts]
    kids = {s["key_id"] for s in shares}
    if len(kids) != 1:
        raise EscrowError("Las partes son de claves distintas.")
    kid = kids.pop()
    threshold = max(s["threshold"] for s in shares)
    if len(shares) < threshold:
        raise EscrowError(f"Faltan partes: hay {len(shares)} y el umbral es {threshold}.")
    secret = shamir_combine([(s["index"], s["data"]) for s in shares])
    try:
        key = serialization.load_der_private_key(secret, password=None)
    except ValueError as exc:
        raise EscrowError("Las partes no reconstruyen una clave válida (¿alguna es de otro reparto?).") from exc
    if not isinstance(key, rsa.RSAPrivateKey) or key_id(key.public_key()) != kid:
        raise EscrowError("La clave reconstruida no corresponde al key-id de las partes.")
    return key, kid, sorted(s["index"] for s in shares)


# ── Formato del servidor: binding, sobre y estadísticas ───────────────────

def js_number(value: Any) -> str:
    """Número tal como lo escribe JavaScript (String(n)) para valores habituales."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise EscrowError(f"Valor numérico inválido: {value!r}")
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return repr(value) if isinstance(value, float) else str(value)


def evidence_line(s: Dict[str, Any]) -> str:
    return "|".join([
        str(s["source"]),
        "+".join(sorted(str(p) for p in s["pointerTypes"])),
        js_number(s["sampleCount"]),
        "" if s.get("sampleRateHz") is None else js_number(s["sampleRateHz"]),
        "1" if s["pressureVaries"] else "0",
        "1" if s["tiltAvailable"] else "0",
    ])


def binding_aad(b: Dict[str, Any]) -> str:
    return "\n".join([
        BINDING_PREFIX,
        str(b["documentId"]),
        str(b["documentSha256"]),
        str(b["nonce"]),
        ",".join(b["signatureSha256"]),
        ";".join(evidence_line(e) for e in b.get("evidence", [])),
    ])


ENVELOPE_ALG = "RSA-OAEP-256+A256GCM"


def parse_envelope(envelope_b64: str) -> Dict[str, Any]:
    try:
        env = json.loads(base64.b64decode(envelope_b64))
    except (ValueError, json.JSONDecodeError) as exc:
        raise EscrowError("El sobre biométrico no es Base64/JSON válido.") from exc
    for field in ("encryptedKey", "iv", "ciphertext"):
        if not isinstance(env.get(field), str):
            raise EscrowError(f"El sobre biométrico no tiene {field}.")
    # ADR-0001 / T-01.2: sin `alg` (sobres anteriores) es RSA-OAEP-256+A256GCM, el único que se sabe descifrar
    if env.get("alg", ENVELOPE_ALG) != ENVELOPE_ALG:
        raise EscrowError(f"Algoritmo de sobre no soportado: {env.get('alg')!r}.")
    return env


def decrypt_envelope(env: Dict[str, Any], private_key: rsa.RSAPrivateKey) -> Dict[str, Any]:
    """Descifra; con binding (v2) la AAD debe cuadrar o falla la etiqueta GCM."""
    try:
        aes_key = private_key.decrypt(
            base64.b64decode(env["encryptedKey"]),
            padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
        )
        aad = binding_aad(env["binding"]).encode("utf-8") if env.get("binding") else None
        plain = AESGCM(aes_key).decrypt(base64.b64decode(env["iv"]), base64.b64decode(env["ciphertext"]), aad)
    except Exception as exc:  # noqa: BLE001 — cualquier fallo criptográfico se informa igual
        raise EscrowError("No se pudo descifrar: clave equivocada, sobre alterado o vinculación (AAD) manipulada.") from exc
    return json.loads(plain)


def _js_round(x: float, decimals: int) -> float:
    f = 10 ** decimals
    return math.floor(x * f + 0.5) / f


def compute_stats(strokes: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Réplica de computeStats (frontend-tablet/src/features/signatures/biometrics/capture.ts)."""
    samples = [s for st in strokes for s in st.get("samples", [])]
    intervals = []
    for st in strokes:
        ss = st.get("samples", [])
        for a, b in zip(ss, ss[1:]):
            dt = b[0] - a[0]
            if dt > 0:
                intervals.append(dt)
    median_interval = statistics.median(intervals) if len(intervals) >= 5 else None
    pressures = [s[3] for s in samples if s[3] > 0]
    distinct = {f"{p:.3f}" for p in pressures}
    pressure_varies = bool(pressures) and len(distinct) >= 3 and (max(pressures) - min(pressures)) > 0.05
    pointer_types: List[str] = []
    for st in strokes:
        if st.get("pointerType") not in pointer_types:
            pointer_types.append(st.get("pointerType"))
    return {
        "pointerTypes": pointer_types,
        "sampleCount": len(samples),
        "sampleRateHz": _js_round(1000 / median_interval, 1) if median_interval else None,
        "pressureVaries": pressure_varies,
        "tiltAvailable": any(s[4] != 0 or s[5] != 0 or s[6] is not None for s in samples),
    }


def compare_summary(recomputed: Dict[str, Any], declared: Dict[str, Any]) -> List[str]:
    """Diferencias entre las estadísticas recalculadas y el resumen que la tablet declaró (binding)."""
    diffs = []
    if sorted(recomputed["pointerTypes"]) != sorted(declared.get("pointerTypes", [])):
        diffs.append(f"tipos de puntero {recomputed['pointerTypes']} ≠ {declared.get('pointerTypes')}")
    if recomputed["sampleCount"] != declared.get("sampleCount"):
        diffs.append(f"muestras {recomputed['sampleCount']} ≠ {declared.get('sampleCount')}")
    a, b = recomputed["sampleRateHz"], declared.get("sampleRateHz")
    if (a is None) != (b is None) or (a is not None and abs(a - b) > 0.11):
        diffs.append(f"frecuencia {a} ≠ {b}")
    for key in ("pressureVaries", "tiltAvailable"):
        if recomputed[key] != declared.get(key):
            diffs.append(f"{key} {recomputed[key]} ≠ {declared.get(key)}")
    return diffs


# ── PDF firmado ───────────────────────────────────────────────────────────

def pdf_attachments(raw: bytes) -> Dict[str, bytes]:
    """Adjuntos del PDF por su clave en /Names /EmbeddedFiles (con pypdf, licencia BSD; ADR-0008)."""
    import io

    from pypdf import PdfReader  # solo para leer adjuntos; no se necesita para generar ni repartir claves
    from pypdf.generic import PdfObject

    reader = PdfReader(io.BytesIO(raw), strict=False)
    names = reader.trailer["/Root"].get("/Names")
    tree = names.get_object().get("/EmbeddedFiles") if names is not None else None
    found: Dict[str, bytes] = {}

    def walk(node: PdfObject) -> None:
        node = node.get_object()
        array = node.get("/Names")
        if array is not None:
            array = array.get_object()
            for i in range(0, len(array) - 1, 2):
                ef = array[i + 1].get_object().get("/EF")
                stream = (ef.get_object().get("/F") or ef.get_object().get("/UF")) if ef is not None else None
                if stream is not None:
                    found[str(array[i])] = stream.get_object().get_data()
        for kid in node.get("/Kids", []) or []:
            walk(kid)

    if tree is not None:
        walk(tree)
    return found


def read_signed_pdf(pdf_path: Path) -> Dict[str, Any]:
    raw = pdf_path.read_bytes()
    attachments = pdf_attachments(raw)
    envelope = attachments["biometric_data"].decode("utf-8") if "biometric_data" in attachments else None
    evidence_raw = attachments["evidence"].decode("utf-8") if "evidence" in attachments else None
    return {
        "pdf_sha256": hashlib.sha256(raw).hexdigest(),
        "envelope": envelope,
        "evidence_raw": evidence_raw,
        "evidence": json.loads(evidence_raw) if evidence_raw else None,
    }


# Cambios admitidos después del sello del documento: ninguno, o solo los de archivo PAdES B-LTA (DSS y sellos
# de tiempo de documento, también los de cada renovación). Cualquier otro cambio posterior es un FALLO.
_ALLOWED_AFTER_SEAL = ("NONE", "LTA_UPDATES")


def check_pades(pdf_path: Path) -> Tuple[str, str]:
    """(OK|FALLO|NO COMPROBADO, detalle). Comprueba integridad y cobertura; la confianza en el certificado no.

    Se valida el sello del documento (la primera firma /Sig) y cada sello de tiempo de archivo (/DocTimeStamp).
    Con B-LTA, o tras una renovación, la última firma del archivo es un /DocTimeStamp y la /Sig ya no cubre el
    archivo entero: es correcto siempre que lo añadido después sean solo actualizaciones de archivo (AUDITORIA ROB-2).
    """
    try:
        import logging
        from pyhanko.pdf_utils.reader import PdfFileReader
        from pyhanko.sign.validation import validate_pdf_signature, validate_pdf_timestamp
        from pyhanko_certvalidator import ValidationContext
    except ImportError:
        return "NO COMPROBADO", "pyhanko no está instalado"
    # Aquí no se evalúa la confianza en el certificado (p. ej. uno autofirmado de pruebas): sin esto pyHanko
    # vuelca una traza de error en consola aunque la integridad sea correcta
    for name in ("pyhanko", "pyhanko_certvalidator"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    name_of = lambda v: getattr(v, "name", str(v))  # noqa: E731
    try:
        with pdf_path.open("rb") as fh:
            sigs = PdfFileReader(fh).embedded_signatures
            seals = [s for s in sigs if s.sig_object_type == "/Sig"]
            stamps = [s for s in sigs if s.sig_object_type == "/DocTimeStamp"]
            if not seals:
                return "FALLO", "el PDF no tiene firma PAdES"

            status = validate_pdf_signature(seals[0])
            coverage = name_of(status.coverage)
            later = name_of(getattr(status, "modification_level", None))
            seal_ok = status.intact and (
                coverage == "ENTIRE_FILE" or (coverage == "ENTIRE_REVISION" and later in _ALLOWED_AFTER_SEAL)
            )
            detail = f"sello: intacto={status.intact}, cobertura={coverage}, cambios posteriores={later}"

            stamps_ok = True
            if stamps:
                context = ValidationContext(allow_fetching=False)
                intact = [validate_pdf_timestamp(s, validation_context=context).intact for s in stamps]
                stamps_ok = all(intact)
                detail += f"; sellos de archivo intactos: {sum(intact)}/{len(intact)}"
            return ("OK" if seal_ok and stamps_ok else "FALLO"), detail
    except Exception as exc:  # noqa: BLE001
        return "FALLO", f"no se pudo validar la firma: {exc}"


def consistency_checks(pdf: Dict[str, Any], env: Dict[str, Any]) -> List[Tuple[str, str, str]]:
    """Comprueba (sin descifrar) que el sobre y el registro de evidencias del PDF cuentan lo mismo."""
    checks: List[Tuple[str, str, str]] = []
    ev = pdf["evidence"] or {}
    binding = env.get("binding")
    envelope_sha = hashlib.sha256(pdf["envelope"].encode("utf-8")).hexdigest() if pdf["envelope"] else None

    declared = (ev.get("biometric") or {}).get("envelopeSha256")
    checks.append(("sobre = el citado en la hoja de evidencias", "OK" if declared and declared == envelope_sha else "FALLO",
                   f"{envelope_sha} / {declared}"))
    if not binding:
        checks.append(("vinculación al documento (sobre v2)", "FALLO", "sobre v1 sin vinculación"))
        return checks
    doc = ev.get("document") or {}
    checks.append(("documento del binding = documento del PDF", "OK" if binding.get("documentId") == doc.get("id") else "FALLO",
                   f"{binding.get('documentId')} / {doc.get('id')}"))
    checks.append(("PDF original del binding = el de la hoja", "OK" if binding.get("documentSha256") == doc.get("originalSha256") else "FALLO",
                   f"{binding.get('documentSha256')} / {doc.get('originalSha256')}"))
    images = [f.get("imageSha256") for f in ev.get("fields") or []]
    checks.append(("imágenes de firma del binding = las de la hoja", "OK" if binding.get("signatureSha256") == images else "FALLO",
                   f"{len(binding.get('signatureSha256') or [])} / {len(images)}"))
    return checks


# ── Comandos ──────────────────────────────────────────────────────────────

def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_decrypt(pdf_path: Path, share_paths: Sequence[Path], out_dir: Path, case: str, witnesses: Iterable[str]) -> Dict[str, Any]:
    """Descifra y comprueba. Devuelve el informe; escribe exportaciones y acta en out_dir."""
    started = _dt.datetime.now(_dt.timezone.utc)
    pdf = read_signed_pdf(pdf_path)
    if not pdf["envelope"]:
        raise EscrowError("El PDF no contiene vector biométrico (adjunto biometric_data).")
    env = parse_envelope(pdf["envelope"])
    key, kid, used = recover_private_key([p.read_text(encoding="utf-8") for p in share_paths])
    if env.get("keyId") and env["keyId"] != kid:
        raise EscrowError(f"El vector está cifrado con la clave {env['keyId']}, no con la de estas partes ({kid}).")

    checks: List[Tuple[str, str, str]] = []
    checks.append(("firma PAdES del PDF", *check_pades(pdf_path)))
    checks.extend(consistency_checks(pdf, env))
    record = decrypt_envelope(env, key)  # lanza si la AAD no cuadra
    del key
    checks.append(("descifrado con la vinculación como AAD", "OK", "etiqueta AES-GCM válida"))

    declared = (env.get("binding") or {}).get("evidence") or []
    fields = record.get("fields") or []
    if declared and len(declared) != len(fields):
        checks.append(("número de firmas del resumen = del registro", "FALLO", f"{len(declared)} / {len(fields)}"))
    for i, field in enumerate(fields):
        if i < len(declared):
            diffs = compare_summary(compute_stats(field.get("strokes") or []), declared[i])
            checks.append((f"firma {i + 1}: resumen de evidencia = muestras reales", "FALLO" if diffs else "OK", "; ".join(diffs) or "coincide"))

    out_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    outputs: List[Path] = []
    record_path = out_dir / "registro-biometrico.json"
    record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    outputs.append(record_path)
    for i, field in enumerate(fields):
        csv_path = out_dir / f"firma-{i + 1}-muestras.csv"
        channels = field.get("channels") or SAMPLE_CHANNELS
        rows = ["trazo,puntero," + ",".join(channels)]
        for n, stroke in enumerate(field.get("strokes") or [], start=1):
            for sample in stroke.get("samples", []):
                rows.append(f"{n},{stroke.get('pointerType')}," + ",".join("" if v is None else js_number(v) for v in sample))
        csv_path.write_text("\n".join(rows) + "\n", encoding="utf-8")
        outputs.append(csv_path)
    for path in outputs:
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass

    ok = all(status == "OK" for _, status, _ in checks)
    report = {
        "case": case,
        "started": started.isoformat(timespec="seconds"),
        "finished": _dt.datetime.now(_dt.timezone.utc).isoformat(timespec="seconds"),
        "station": platform.node(),
        "witnesses": list(witnesses),
        "pdf": {"file": pdf_path.name, "sha256": pdf["pdf_sha256"]},
        "document": (pdf["evidence"] or {}).get("document", {}).get("id"),
        "key": {"keyId": kid, "sharesUsed": used},
        "checks": [{"check": c, "status": s, "detail": d} for c, s, d in checks],
        "outputs": [{"file": p.name, "sha256": _sha256_file(p)} for p in outputs],
        "result": "CORRECTO" if ok else "CON INCIDENCIAS",
    }
    write_acta(out_dir, report)
    return report


def write_acta(out_dir: Path, report: Dict[str, Any]) -> None:
    lines = [
        "ACTA DE CADENA DE CUSTODIA — DESCIFRADO DE VECTOR BIOMÉTRICO",
        "ClinicSign · herramienta del custodio (A5)",
        "",
        f"Expediente / motivo: {report['case']}",
        f"Inicio (UTC): {report['started']}    Fin (UTC): {report['finished']}",
        f"Equipo: {report['station']}",
        f"Personas presentes: {', '.join(report['witnesses']) or '(no indicadas)'}",
        "",
        f"PDF: {report['pdf']['file']}  SHA-256 {report['pdf']['sha256']}",
        f"Documento: {report['document']}",
        f"Clave: {report['key']['keyId']}  partes usadas: {', '.join(str(i) for i in report['key']['sharesUsed'])}",
        "",
        "Comprobaciones:",
        *[f"  [{c['status']}] {c['check']} — {c['detail']}" for c in report["checks"]],
        "",
        "Archivos generados (contienen datos biométricos: categoría especial, RGPD art. 9):",
        *[f"  {o['file']}  SHA-256 {o['sha256']}" for o in report["outputs"]],
        "",
        f"Resultado: {report['result']}",
        "",
        "Firmas de los presentes:",
        "",
    ]
    # UTF-8 explícito: en Windows la codificación por defecto (cp1252) no admite «≠», «≤»…
    (out_dir / "acta-custodia.txt").write_text("\n".join(lines), encoding="utf-8")
    (out_dir / "acta-custodia.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


def run_inspect(pdf_path: Path) -> Dict[str, Any]:
    pdf = read_signed_pdf(pdf_path)
    info: Dict[str, Any] = {"pdf_sha256": pdf["pdf_sha256"], "evidence": pdf["evidence"], "pades": check_pades(pdf_path)}
    if pdf["envelope"]:
        env = parse_envelope(pdf["envelope"])
        info["keyId"] = env.get("keyId")
        info["binding"] = env.get("binding")
        info["checks"] = consistency_checks(pdf, env)
    return info


def main(argv: Optional[Sequence[str]] = None) -> int:
    # La consola de Windows redirigida usa cp1252: sin esto, un mensaje con «≤» o «≠» rompería la herramienta
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except (AttributeError, ValueError):
            pass
    parser =argparse.ArgumentParser(description="Herramienta del custodio de la clave biométrica (ClinicSign). Úsela sin red.")
    sub = parser.add_subparsers(dest="command", required=True)

    g = sub.add_parser("generate", help="genera un par de claves y lo reparte")
    g.add_argument("--label", required=True, help="nombre de la clave, p. ej. 'Cirugía 2026'")
    g.add_argument("--out", required=True, type=Path)
    g.add_argument("--shares", type=int, default=3)
    g.add_argument("--threshold", type=int, default=2)

    s = sub.add_parser("split-existing", help="reparte una clave privada existente (la del servidor)")
    s.add_argument("--private-key", required=True, type=Path)
    s.add_argument("--label", required=True)
    s.add_argument("--out", required=True, type=Path)
    s.add_argument("--shares", type=int, default=3)
    s.add_argument("--threshold", type=int, default=2)

    r = sub.add_parser("rotate", help="genera una clave nueva con su registro de rotación firmado (T-01.4)")
    r.add_argument("--label", required=True)
    r.add_argument("--out", required=True, type=Path)
    r.add_argument("--previous-share", type=Path, action="append", default=[],
                   help="parte de la clave ANTERIOR (repetir hasta el umbral) para que avale la nueva")
    r.add_argument("--shares", type=int, default=3)
    r.add_argument("--threshold", type=int, default=2)

    vr = sub.add_parser("verify-rotation", help="comprueba un registro de rotación")
    vr.add_argument("--record", required=True, type=Path)
    vr.add_argument("--previous-public", type=Path, help="public.pem de la clave anterior (exige su aval)")

    m = sub.add_parser("migrate-server-key",
                       help="pasa a custodia la clave privada que generó un servidor anterior (T-01.1)")
    m.add_argument("--keys-dir", required=True, type=Path,
                   help="carpeta de claves del servidor (KEYS_VOLUME_PATH, por defecto ./volumes/keys) o una copia")
    m.add_argument("--out", required=True, type=Path, help="carpeta para public.pem y las partes (fuera del servidor)")
    m.add_argument("--label", default="Servidor (anterior)")
    m.add_argument("--shares", type=int, default=3)
    m.add_argument("--threshold", type=int, default=2)

    i = sub.add_parser("inspect", help="muestra el registro de evidencias de un PDF firmado")
    i.add_argument("--pdf", required=True, type=Path)

    d = sub.add_parser("decrypt", help="descifra y comprueba el vector biométrico de un PDF firmado")
    d.add_argument("--pdf", required=True, type=Path)
    d.add_argument("--share", required=True, type=Path, action="append", help="una por parte (repetir)")
    d.add_argument("--out", required=True, type=Path)
    d.add_argument("--case", required=True, help="expediente, resolución o motivo del descifrado")
    d.add_argument("--witness", action="append", default=[], help="persona presente (repetir)")

    args = parser.parse_args(argv)
    try:
        if args.command == "generate":
            key = rsa.generate_private_key(public_exponent=65537, key_size=RSA_BITS)
            result = write_key_material(key, args.out, args.label, args.shares, args.threshold)
            del key
            _print_key_result(result, args)
            return 0
        if args.command == "split-existing":
            key = serialization.load_pem_private_key(args.private_key.read_bytes(), password=None)
            if not isinstance(key, rsa.RSAPrivateKey):
                raise EscrowError("La clave no es RSA.")
            result = write_key_material(key, args.out, args.label, args.shares, args.threshold)
            del key
            _print_key_result(result, args)
            print("Después: en el servidor deje solo la pública como biometric_legacy_public.pem y borre la privada "
                  "(con ella el backend no arranca). Importe en el panel de IT una clave nueva hecha con `generate` "
                  "(4096 bits).")
            return 0
        if args.command == "rotate":
            previous = None
            if args.previous_share:
                previous, _, _ = recover_private_key([p.read_text(encoding="utf-8") for p in args.previous_share])
            key = rsa.generate_private_key(public_exponent=65537, key_size=RSA_BITS)
            result = write_key_material(key, args.out, args.label, args.shares, args.threshold)
            record = rotation_record(key, args.label, previous)
            del key, previous
            record_path = args.out / f"rotacion-{record['keyId']}.json"
            record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
            _print_key_result(result, args)
            print(f"Registro de rotación firmado: {record_path} (consérvelo con el acta de la ceremonia). "
                  "Importe public.pem en el panel de IT.")
            return 0
        if args.command == "verify-rotation":
            record = json.loads(args.record.read_text(encoding="utf-8"))
            previous_pem = args.previous_public.read_text(encoding="utf-8") if args.previous_public else None
            errors = verify_rotation_record(record, previous_pem)
            print("CORRECTO" if not errors else "FALLO: " + "; ".join(errors))
            return 0 if not errors else 2
        if args.command == "migrate-server-key":
            result = migrate_server_key(args.keys_dir, args.out, args.label, args.shares, args.threshold)
            _print_key_result(result, args)
            print(f"Hecho: {args.keys_dir / LEGACY_PUBLIC_FILE} escrita y {SERVER_PRIVATE_FILE} borrada; el backend ya "
                  "puede arrancar. Borre también la privada de las copias de seguridad e importe en el panel de IT una "
                  "clave de custodia nueva hecha con `generate` (4096 bits).")
            return 0
        if args.command == "inspect":
            print(json.dumps(run_inspect(args.pdf), ensure_ascii=False, indent=2, default=str))
            return 0
        report = run_decrypt(args.pdf, args.share, args.out, args.case, args.witness)
        print(f"{report['result']}. Acta: {args.out / 'acta-custodia.txt'}")
        return 0 if report["result"] == "CORRECTO" else 2
    except EscrowError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


def _print_key_result(result: Dict[str, Any], args: argparse.Namespace) -> None:
    print(f"Clave {result['key_id']}: pública en {result['public']}")
    for path in result["shares"]:
        print(f"  parte → {path}")
    print(f"Entregue cada parte a un custodio distinto; hacen falta {args.threshold} de {args.shares} para descifrar. "
          "Borre las partes de este equipo cuando estén entregadas.")


if __name__ == "__main__":
    sys.exit(main())
