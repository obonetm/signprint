"""Hoja de evidencias y marca de consentimiento denegado.

Separado de main.py (AUDITORIA fase 10a). main.py reexporta estos nombres."""

from __future__ import annotations

import json
import math
import pymupdf as fitz
import textwrap
from datetime import datetime, timezone
from fastapi import HTTPException
from typing import Any, Dict, List, Optional, Tuple

# ── Hoja de evidencias (plan de evolución, A4) ─────────────────────────────
# El backend envía un registro `clinicsign-evidence` (evidence-sheet.ts). El motor lo muestra como páginas finales
# y lo incrusta tal cual como adjunto `evidence.json`, ANTES del sellado PAdES: el sello cubre ambos.

EVIDENCE_FORMAT = "clinicsign-evidence"
EVIDENCE_MAX_BYTES = 64 * 1024
EVIDENCE_ATTACHMENT = "evidence"
EVIDENCE_MARGIN = 40.0
EVIDENCE_COLOR: tuple[float, float, float] = (0.1, 0.1, 0.1)
# estilo → (tamaño de letra, fuente, espacio tras el bloque, caracteres por línea en A4)
EVIDENCE_STYLES: Dict[str, Tuple[float, str, float, int]] = {
    "title": (15.0, "hebo", 8.0, 55),
    "h": (10.5, "hebo", 3.0, 80),
    "p": (8.5, "helv", 2.0, 105),
}

POINTER_TEXT = {"pen": "lápiz", "touch": "dedo", "mouse": "ratón", "unknown": "puntero desconocido"}
BIOMETRIC_TEXT = {
    "bound": "Vector biométrico cifrado y vinculado a este documento (sobre v2): documento, PDF original, sesión de firma e imágenes de firma.",
    "legacy": "Vector biométrico cifrado SIN vinculación al documento (sobre v1, documento abierto antes de la actualización).",
    "none": "Sin vector biométrico.",
}


ID_METHOD_TEXT = {
    "DOCUMENTO": "identificado con el documento presentado",
    "CONOCIDO": "conocido por el profesional",
    "SIN_VERIFICAR": "identidad declarada, sin verificar",
}

NOTICE_STATUS_TEXT = {
    "match": "La tablet confirmó que mostró este texto antes de la firma.",
    "different": "ATENCIÓN: la tablet mostró una versión distinta del texto (el departamento lo cambió mientras el documento estaba abierto).",
    "not-reported": "La tablet no informó de qué texto mostró.",
}


def parse_evidence(raw: Optional[str]) -> Optional[Dict[str, Any]]:
    """Valida el registro de evidencias recibido. None si no llega; 413 si es demasiado grande; 422 si no es válido."""
    if raw is None or raw == "":
        return None
    if len(raw.encode("utf-8")) > EVIDENCE_MAX_BYTES:
        raise HTTPException(status_code=413, detail="El registro de evidencias es demasiado grande.")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail=f"El registro de evidencias no es un JSON válido: {exc}") from exc
    if not isinstance(data, dict) or data.get("format") != EVIDENCE_FORMAT:
        raise HTTPException(status_code=422, detail="El registro de evidencias no tiene el formato esperado.")
    return data


def _txt(value: Any, default: str = "—") -> str:
    if value is None or value == "":
        return default
    return str(value)


def _dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


REJECTED_MARK = "CONSENTIMIENTO DENEGADO"
REJECTED_COLOR: tuple[float, float, float] = (0.80, 0.08, 0.08)


def consent_rejected(ev: Optional[Dict[str, Any]]) -> bool:
    """B4: el registro de evidencias dice que el interesado denegó el consentimiento."""
    return isinstance(ev, dict) and _dict(ev.get("consent")).get("decision") == "REJECTED"


def stamp_rejected(page: fitz.Page) -> None:
    """B4: marca de agua diagonal y franja superior «CONSENTIMIENTO DENEGADO» (antes del sello: queda cubierta)."""
    rect = page.rect
    font = fitz.Font("helv")
    # A lo largo de la diagonal (de abajo a la izquierda a arriba a la derecha), ocupando el 70 % sin salirse
    diagonal = math.hypot(rect.width, rect.height)
    angle = math.degrees(math.atan2(rect.height, rect.width))
    fontsize = 0.70 * diagonal / font.text_length(REJECTED_MARK, fontsize=1.0)
    width = font.text_length(REJECTED_MARK, fontsize=fontsize)
    center = fitz.Point(rect.width / 2, rect.height / 2)
    writer = fitz.TextWriter(rect, opacity=0.22, color=REJECTED_COLOR)
    writer.append(fitz.Point(center.x - width / 2, center.y + fontsize / 3), REJECTED_MARK, font=font, fontsize=fontsize)
    writer.write_text(page, morph=(center, fitz.Matrix(angle)))
    banner = fitz.Rect(0, 0, rect.width, 18)
    page.draw_rect(banner, color=None, fill=REJECTED_COLOR, fill_opacity=0.9, overlay=True)
    page.insert_text((8, 13), f"{REJECTED_MARK}: el interesado no otorga su consentimiento (ver hoja de evidencias)",
                     fontsize=8, fontname="hebo", color=(1, 1, 1))


def handoff_text(h: Any) -> str:
    """B3: cómo fue el turno de un firmante con la tablet bloqueada (lo declara la tablet)."""
    if not isinstance(h, dict):
        return "Firmó sin traspaso registrado de la tablet."

    def when(value: Any) -> str:
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            return _txt(value)

    text = (f"Tablet entregada en modo firmante (bloqueada) de {when(h.get('startedAt'))} a {when(h.get('endedAt'))} UTC; "
            f"tuvo en pantalla {_txt(h.get('pagesRead'))} de {_txt(h.get('totalPages'))} páginas")
    extras = []
    if h.get("readAloud"):
        extras.append("usó la lectura en voz alta")
    if h.get("magnified"):
        extras.append("usó la vista ampliada")
    if extras:
        text += "; " + " y ".join(extras)
    return text + ". El profesional recuperó la tablet con su PIN."


def evidence_lines(ev: Dict[str, Any]) -> List[Tuple[str, str]]:
    """Contenido de la hoja de evidencias como (estilo, texto). Tolerante a campos ausentes."""
    doc = _dict(ev.get("document"))
    prof = _dict(ev.get("professional"))
    bio = _dict(ev.get("biometric"))
    chain = ev.get("auditChain")
    override = ev.get("override")

    lines: List[Tuple[str, str]] = [
        ("title", "Hoja de evidencias de firma"),
        ("p", "Anexo generado por ClinicSign antes del sellado. Forma parte del documento firmado: "
              "cualquier modificación de este anexo o del documento invalida la firma electrónica (PAdES)."),
        ("h", "Documento"),
        ("p", f"Identificador: {_txt(doc.get('id'))}"),
        ("p", f"Departamento: {_txt(doc.get('department'))}"),
        ("p", f"Plantilla: {_txt(doc.get('template'), 'sin plantilla')}"),
        ("p", f"Equipo de origen: {_txt(doc.get('originPc'))}"),
        ("p", f"SHA-256 del PDF original: {_txt(doc.get('originalSha256'))}"),
    ]
    consent = _dict(ev.get("consent"))
    if consent.get("decision") == "REJECTED":
        lines.append(("h", "CONSENTIMIENTO DENEGADO"))
        who = _txt(consent.get("roleLabel"), "El interesado")
        if consent.get("signedByRejecter"):
            lines.append(("p", f"{who} no otorga su consentimiento y firma para dejar constancia de su negativa."))
        else:
            lines.append(("p", f"{who} no otorga su consentimiento y no ha querido firmar; el profesional responsable "
                               "registra la negativa con su sesión y PIN."))
        lines.append(("p", f"Motivo: {_txt(consent.get('reason'), 'no indicado')}"))
        lines.append(("p", "El documento se conserva sellado para dejar constancia de la negativa (Ley 41/2002)."))
    revokes = _dict(ev.get("revokes"))
    if revokes.get("documentId"):
        lines.append(("h", "Revocación del consentimiento (Ley 41/2002, art. 8.5)"))
        lines.append(("p", f"Este documento revoca el consentimiento otorgado en el documento {_txt(revokes.get('documentId'))}"
                           f" ({_txt(revokes.get('template'), 'sin plantilla')}), firmado el {_txt(revokes.get('signedAt'))}, "
                           f"CSV {_txt(revokes.get('csv'), 'sin CSV')}."))
        lines.append(("p", f"SHA-256 del documento revocado: {_txt(revokes.get('signedPdfSha256'))}. Ese PDF no se modifica: "
                           "la revocación consta en el sistema y en su verificación."))
    verification = _dict(ev.get("verification"))
    if verification.get("code"):
        lines.append(("p", f"Código seguro de verificación (CSV): {verification.get('code')}"))
        if verification.get("url"):
            lines.append(("p", f"Verificación: {verification.get('url')} (el archivo se comprueba en el navegador, sin enviarlo)"))
    lines += [
        ("h", "Firma"),
        ("p", f"Hora del servidor (UTC): {_txt(ev.get('serverTime'))}"),
        ("p", f"Sello de tiempo: política «{_txt(ev.get('tsaPolicy'))}». El sello de tiempo de la TSA, si se obtuvo, "
              "está dentro de la firma PAdES de este PDF."),
        ("p", f"Profesional responsable: {_txt(prof.get('name'))} ({_txt(prof.get('operatorId'))}, {_txt(prof.get('role'))})"),
        ("p", f"Tableta: {_txt(ev.get('tablet'))}"),
        ("h", "Firmas manuscritas"),
    ]

    fields = ev.get("fields") if isinstance(ev.get("fields"), list) else []
    if not fields:
        lines.append(("p", "El documento no contiene firmas manuscritas."))
    for f in fields:
        f = _dict(f)
        summary = _dict(f.get("summary"))
        text = f"Firma {_txt(f.get('field'))} · página {_txt(f.get('page'))} · nivel {_txt(f.get('level'), 'sin datos biométricos')}"
        if f.get("required"):
            text += f" (mínimo exigido {f.get('required')})"
        if summary:
            pointers = summary.get("pointerTypes") if isinstance(summary.get("pointerTypes"), list) else []
            text += " · " + " y ".join(POINTER_TEXT.get(str(p), str(p)) for p in pointers)
            text += f" · {_txt(summary.get('sampleCount'))} muestras"
            if summary.get("sampleRateHz"):
                text += f" a {summary.get('sampleRateHz')} Hz"
            text += " · presión variable" if summary.get("pressureVaries") else " · sin presión variable"
        lines.append(("p", text))
        lines.append(("p", f"    SHA-256 de la imagen: {_txt(f.get('imageSha256'))}"))

    if isinstance(override, dict):
        firmas = ", ".join(str(x) for x in override.get("fields", []))
        lines.append(("h", "Firma por debajo del nivel exigido"))
        lines.append(("p", f"Firma(s) {firmas}. Justificación del profesional: {_txt(override.get('reason'))}"))

    signers = ev.get("signers") if isinstance(ev.get("signers"), list) else []
    if signers:
        lines.append(("h", "Firmantes"))
        for s in signers:
            s = _dict(s)
            label = _txt(s.get("roleLabel"), _txt(s.get("role")))
            if s.get("status") == "NOT_SIGNED":
                lines.append(("p", f"{_txt(s.get('order'))}. {label}: firmante opcional, no firmó."))
                continue
            fields = ", ".join(str(n) for n in s.get("fields", [])) if isinstance(s.get("fields"), list) else ""
            text = f"{_txt(s.get('order'))}. {label}: {_txt(s.get('name'), 'identidad no registrada')}"
            if s.get("method") == "SESION":
                text += f" ({_txt(s.get('operatorId'))}), autenticado con su sesión y PIN"
            else:
                if s.get("idType") and s.get("idType") != "NINGUNO":
                    text += f" · {s.get('idType')} {_txt(s.get('idNumberMasked'))}"
                if s.get("relation"):
                    text += f" · relación con el paciente: {s.get('relation')}"
                if s.get("method"):
                    text += f" · {ID_METHOD_TEXT.get(str(s.get('method')), str(s.get('method')))}"
            text += f" · firma(s) {fields}" if fields else ""
            if s.get("evidenceLevel"):
                text += f" · nivel {s.get('evidenceLevel')}"
            lines.append(("p", text))
            if "handoff" in s:
                lines.append(("p", "    " + handoff_text(s.get("handoff"))))
        if ev.get("fullReadRequired"):
            lines.append(("p", "La plantilla exigía que cada firmante leyera todas las páginas antes de poder firmar."))

    notice = _dict(ev.get("privacyNotice"))
    lines.append(("h", "Información al interesado (RGPD art. 13)"))
    if notice.get("text"):
        lines.append(("p", NOTICE_STATUS_TEXT.get(str(notice.get("shownOnTablet")), NOTICE_STATUS_TEXT["not-reported"])))
        lines.append(("p", f"Texto vigente al firmar (SHA-256 {_txt(notice.get('sha256'))}):"))
        lines.append(("p", f"«{notice.get('text')}»"))
    else:
        lines.append(("p", "El departamento no tenía configurado el texto informativo al firmar."))

    lines.append(("h", "Datos biométricos"))
    lines.append(("p", BIOMETRIC_TEXT.get(str(bio.get("status")), BIOMETRIC_TEXT["none"])))
    if bio.get("envelopeSha256"):
        lines.append(("p", f"SHA-256 del sobre cifrado: {bio.get('envelopeSha256')} (adjunto biometric_data)."))
    if bio.get("keyId"):
        lines.append(("p", f"Clave de cifrado: {bio.get('keyId')}. Solo el custodio de la clave privada puede descifrarlo."))

    lines.append(("h", "Registro de auditoría"))
    if isinstance(chain, dict):
        lines.append(("p", f"Último eslabón de la cadena del departamento antes de la firma: nº {_txt(chain.get('seq'))}, "
                           f"hash {_txt(chain.get('hash'))}."))
    else:
        lines.append(("p", "Sin registros previos en la cadena de auditoría del departamento."))
    lines.append(("p", "El evento DOCUMENT_SIGNED de la auditoría guarda el SHA-256 de este PDF firmado."))
    lines.append(("p", f"Registro legible por máquina: adjunto {EVIDENCE_ATTACHMENT}.json."))
    return lines


def append_evidence_pages(doc: fitz.Document, ev: Dict[str, Any]) -> int:
    """Añade la hoja de evidencias al final del documento (con el tamaño de la última página). Devuelve las páginas añadidas."""
    ref = doc[-1].rect if doc.page_count else fitz.paper_rect("a4")
    width, height = ref.width, ref.height
    usable = max(width - 2 * EVIDENCE_MARGIN, 100.0)
    bottom = height - 30.0  # deja sitio al pie de auditoría
    a4_usable = fitz.paper_rect("a4").width - 2 * EVIDENCE_MARGIN

    added = 0
    page: Optional[fitz.Page] = None
    y = 0.0

    def new_page() -> None:
        nonlocal page, y, added
        page = doc.new_page(width=width, height=height)
        added += 1
        y = EVIDENCE_MARGIN

    new_page()
    for kind, text in evidence_lines(ev):
        size, font, gap, chars = EVIDENCE_STYLES[kind]
        wrap = max(int(chars * usable / a4_usable), 20)
        chunks = textwrap.wrap(text, width=wrap, break_long_words=True, break_on_hyphens=False) or [""]
        if kind == "h":
            y += 6.0
        for chunk in chunks:
            if y + size > bottom:
                new_page()
            y += size + 1.5
            assert page is not None
            page.insert_text((EVIDENCE_MARGIN, y), chunk, fontsize=size, fontname=font, color=EVIDENCE_COLOR)
        y += gap
    return added
