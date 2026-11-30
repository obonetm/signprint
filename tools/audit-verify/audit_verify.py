#!/usr/bin/env python3
"""Verificador de la auditoría de ClinicSign fuera del servidor (ADR-0020, PD-08 · T-08.5).

Lee la exportación verificable (GET /api/audit/export.json, del SuperAdmin) y comprueba, sin conexión con el servidor:

1. La cadena de eventos: cada `hash` es el SHA-256 de sus campos canónicos más el anterior, y no faltan posiciones.
   Detecta registros alterados, borrados e intercalados.
2. Las anclas: cada una es la raíz Merkle (RFC 6962) de su tramo, están encadenadas y cubren la cadena sin huecos.
   Una cadena rehecha entera (recadenado) deja de coincidir con las anclas.
3. El sello de tiempo de cada ancla (RFC 3161): que sella exactamente el hash del ancla y, con --raices-tsa, que lo
   firmó una TSA de confianza. Avisa si el sello es muy posterior al ancla (pudo sellarse después de rehacerla).
4. Opcional, --anclas-externas: que las anclas copiadas fuera del servidor (SIEM, syslog o una exportación anterior)
   están en la exportación. Es lo que impide que quien controla el servidor rehaga también las anclas.

Uso:  python audit_verify.py auditoria.json [--raices-tsa raices.pem] [--anclas-externas siem.log]
Sale con 0 si todo es correcto, 1 si algo falla y 2 si no puede leer los archivos.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import datetime as dt
import hashlib
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

EXPORT_FORMAT = "clinicsign-audit-export"
EXPORT_VERSION = 1
ANCHOR_FORMAT = "CLINICSIGN-ANCHOR-v1"
GENESIS_HASH = "0" * 64
HEX64 = re.compile(r"^[0-9a-f]{64}$")
# Un sello pedido más tarde que esto respecto al ancla es sospechoso (la TSA pudo estar caída, pero no tanto)
MAX_STAMP_DELAY = dt.timedelta(hours=24)


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    info: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


# ── Mismos cálculos que el backend (audit.service.ts y audit-anchor.service.ts) ─────────────────────────────────


def event_hash(e: dict[str, Any]) -> str:
    """SHA-256 del registro: array JSON compacto como JSON.stringify (computeAuditHash en el backend)."""
    canonical = json.dumps(
        ["v1", e["id"], e["tenantId"], e["chainSeq"], e["eventType"], e["operatorId"], e.get("documentId"),
         e["timestamp"], e["description"], e["prevHash"]],
        ensure_ascii=False, separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def merkle_tree_hash(leaves: list[bytes]) -> bytes:
    """Merkle Tree Hash de RFC 6962 (§2.1)."""
    if not leaves:
        raise ValueError("Merkle: hace falta al menos una hoja.")
    if len(leaves) == 1:
        return hashlib.sha256(b"\x00" + leaves[0]).digest()
    k = 1
    while k * 2 < len(leaves):
        k *= 2
    return hashlib.sha256(b"\x01" + merkle_tree_hash(leaves[:k]) + merkle_tree_hash(leaves[k:])).digest()


def anchor_hash(a: dict[str, Any]) -> str:
    canonical = "\n".join([ANCHOR_FORMAT, a["tenantId"], str(a["fromSeq"]), str(a["toSeq"]), a["merkleRoot"],
                           a["prevAnchorHash"], a["createdAt"]])
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def parse_iso(value: str) -> dt.datetime:
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))


# ── Comprobaciones ──────────────────────────────────────────────────────────────────────────────────────────


def check_events(events: list[dict[str, Any]], report: Report) -> dict[int, str]:
    """Cadena de eventos. Devuelve chainSeq → hash de los que se pudieron leer."""
    hashes: dict[int, str] = {}
    prev_hash = GENESIS_HASH
    expected_seq = 1
    for e in events:
        seq = e.get("chainSeq")
        if seq != expected_seq:
            report.errors.append(f"Falta el evento nº {expected_seq} (le sigue el nº {seq}): se ha borrado un registro.")
            expected_seq = seq if isinstance(seq, int) else expected_seq
        if e.get("prevHash") != prev_hash:
            report.errors.append(f"Evento nº {seq}: no enlaza con el anterior (registro borrado o intercalado).")
        if event_hash(e) != e.get("hash"):
            report.errors.append(f"Evento nº {seq} ({e.get('eventType')}): su contenido no coincide con su hash (registro alterado).")
        hashes[seq] = e.get("hash", "")
        prev_hash = e.get("hash", "")
        expected_seq += 1
    if events:
        report.info.append(f"Cadena de eventos: {len(events)} registros (nº 1 a {events[-1].get('chainSeq')}).")
    return hashes


def check_anchors(anchors: list[dict[str, Any]], hashes: dict[int, str], report: Report) -> None:
    prev = GENESIS_HASH
    next_from = 1
    for a in anchors:
        label = f"Ancla {a.get('fromSeq')}-{a.get('toSeq')}"
        if a.get("prevAnchorHash") != prev:
            report.errors.append(f"{label}: no enlaza con el ancla anterior (ancla borrada o rehecha).")
        if anchor_hash(a) != a.get("anchorHash"):
            report.errors.append(f"{label}: su contenido no coincide con su hash (ancla alterada).")
        if a.get("fromSeq") != next_from:
            report.errors.append(f"{label}: no empieza donde acabó la anterior (nº {next_from}).")
        try:
            leaves = [bytes.fromhex(hashes[s]) for s in range(a["fromSeq"], a["toSeq"] + 1)]
            if merkle_tree_hash(leaves).hex() != a.get("merkleRoot"):
                report.errors.append(f"{label}: los eventos no coinciden con la raíz Merkle anclada (eventos alterados o cadena rehecha).")
        except (KeyError, ValueError):
            report.errors.append(f"{label}: faltan eventos de su tramo en la exportación.")
        prev = a.get("anchorHash", "")
        next_from = (a.get("toSeq") or 0) + 1
    if anchors:
        report.info.append(f"Anclas: {len(anchors)}, cubren los eventos 1 a {anchors[-1].get('toSeq')}.")
        last = max(hashes) if hashes else 0
        if next_from <= last:
            report.info.append(f"Los eventos {next_from} a {last} aún no están anclados (se anclan cada hora).")
    else:
        report.warnings.append("La exportación no tiene anclas: la cadena solo se comprueba contra sí misma.")


TstValidator = Callable[[Any, Any, Callable[[str], bytes]], Any]


def _default_tst_validator() -> TstValidator:
    from pyhanko.sign.validation.generic_cms import validate_tst_signed_data
    return validate_tst_signed_data


def check_timestamps(anchors: list[dict[str, Any]], roots_pem: Optional[bytes], report: Report,
                     validator: Optional[TstValidator] = None) -> None:
    from asn1crypto import cms, pem, x509 as asn1_x509

    stamped = [a for a in anchors if a.get("timestampStatus") == "STAMPED" and a.get("timestampToken")]
    unstamped = len(anchors) - len(stamped)
    if unstamped:
        report.warnings.append(f"{unstamped} ancla(s) sin sello de tiempo (TSA caída o sin configurar).")
    if not stamped:
        return
    context = None
    if roots_pem:
        from pyhanko_certvalidator import ValidationContext
        roots = [asn1_x509.Certificate.load(der) for _, _, der in pem.unarmor(roots_pem, multiple=True)]
        context = ValidationContext(trust_roots=roots, allow_fetching=False, revocation_mode="soft-fail")
    else:
        report.warnings.append("Sin --raices-tsa: se comprueba que cada sello está íntegro, no quién lo firmó.")
    validate = validator or _default_tst_validator()

    for a in stamped:
        label = f"Ancla {a.get('fromSeq')}-{a.get('toSeq')}"
        try:
            token = cms.ContentInfo.load(base64.b64decode(a["timestampToken"]))
            signed_data = token["content"]
            imprint = bytes.fromhex(a["anchorHash"])
            status = asyncio.run(validate(signed_data, context, lambda alg: imprint))
        except Exception as exc:  # noqa: BLE001 — un token ilegible es un fallo de esa ancla, no del programa
            report.errors.append(f"{label}: el sello de tiempo no es válido ({type(exc).__name__}).")
            continue
        if not (status.get("intact") and status.get("valid")):
            report.errors.append(f"{label}: el sello de tiempo no corresponde al ancla o su firma no es válida.")
            continue
        # pyHanko: la cadena llega a una raíz de confianza si hay ruta de validación y ningún problema de confianza
        trusted = status.get("validation_path") is not None and status.get("trust_problem_indic") is None
        if context is not None and not trusted:
            report.errors.append(f"{label}: el sello no lo firmó una TSA de confianza (--raices-tsa).")
        gen_time = signed_data["encap_content_info"]["content"].parsed["gen_time"].native
        if isinstance(gen_time, dt.datetime) and gen_time - parse_iso(a["createdAt"]) > MAX_STAMP_DELAY:
            report.warnings.append(f"{label}: sellada más de 24 h después de crearse ({gen_time.isoformat()}): compruébela con la copia externa.")
    report.info.append(f"Sellos de tiempo comprobados: {len(stamped)}.")


def check_external(anchors: list[dict[str, Any]], external_text: str, report: Report) -> None:
    """Las anclas copiadas fuera (líneas «… ancla <hash> …» del SIEM, o una exportación anterior) deben estar."""
    known = {a.get("anchorHash") for a in anchors}
    external = set(re.findall(r"ancla ([0-9a-f]{64})", external_text))
    try:
        data = json.loads(external_text)
        external |= {a["anchorHash"] for a in data.get("anchors", []) if HEX64.match(str(a.get("anchorHash", "")))}
    except (ValueError, AttributeError, TypeError):
        pass
    if not external:
        report.warnings.append("--anclas-externas no contiene ninguna ancla reconocible.")
        return
    missing = sorted(external - known)
    for h in missing:
        report.errors.append(f"El ancla {h} de la copia externa no está en la exportación: la auditoría se ha rehecho.")
    report.info.append(f"Anclas de la copia externa comprobadas: {len(external)} ({len(missing)} ausentes).")


def verify(export: dict[str, Any], roots_pem: Optional[bytes] = None, external_text: Optional[str] = None,
           validator: Optional[TstValidator] = None) -> Report:
    report = Report()
    manifest = export.get("manifest") or {}
    if manifest.get("format") != EXPORT_FORMAT or manifest.get("version") != EXPORT_VERSION:
        report.errors.append("No es una exportación verificable de ClinicSign (formato o versión desconocidos).")
        return report
    events = export.get("events") or []
    anchors = export.get("anchors") or []
    if manifest.get("eventCount") != len(events) or manifest.get("anchorCount") != len(anchors):
        report.errors.append("El número de eventos o de anclas no coincide con el manifiesto (exportación recortada).")
    tenants = {e.get("tenantId") for e in events} | {a.get("tenantId") for a in anchors}
    if tenants - {manifest.get("tenantId")}:
        report.errors.append("La exportación mezcla registros de otro departamento.")
    report.info.append(f"Departamento: {manifest.get('tenantName')} ({manifest.get('tenantId')}), exportado el {manifest.get('exportedAt')}.")

    hashes = check_events(events, report)
    check_anchors(anchors, hashes, report)
    check_timestamps(anchors, roots_pem, report, validator)
    if external_text is not None:
        check_external(anchors, external_text, report)
    return report


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Verifica una exportación de la auditoría de ClinicSign sin el servidor.")
    parser.add_argument("exportacion", type=Path, help="JSON descargado de Auditoría → exportación verificable")
    parser.add_argument("--raices-tsa", type=Path, help="PEM con las raíces de confianza de la TSA")
    parser.add_argument("--anclas-externas", type=Path, help="Anclas copiadas fuera del servidor (log del SIEM o exportación anterior)")
    args = parser.parse_args(argv)
    try:
        export = json.loads(args.exportacion.read_text(encoding="utf-8"))
        roots = args.raices_tsa.read_bytes() if args.raices_tsa else None
        external = args.anclas_externas.read_text(encoding="utf-8") if args.anclas_externas else None
    except (OSError, ValueError) as exc:
        print(f"No se pudieron leer los archivos: {exc}", file=sys.stderr)
        return 2
    report = verify(export, roots, external)
    for line in report.info:
        print(f"  {line}")
    for line in report.warnings:
        print(f"AVISO  {line}")
    for line in report.errors:
        print(f"ERROR  {line}")
    print("RESULTADO: la auditoría es íntegra." if report.ok else f"RESULTADO: {len(report.errors)} problema(s): la auditoría NO es íntegra.")
    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main())
