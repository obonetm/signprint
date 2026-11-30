"""Tests del verificador de la auditoría (ADR-0020, T-08.5). Las exportaciones se fabrican aquí con los mismos cálculos
que el backend (vectores comprobados con audit.service.ts y audit-anchor.service.ts) y se sellan con la TSA de la PKI de
prueba (pyHanko DummyTimeStamper)."""
import asyncio
import base64
import copy
import datetime as dt
import sys
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(ROOT / "tests" / "pki"))
import audit_verify as av  # noqa: E402
from clinicsign_test_pki.loader import SharedPki  # noqa: E402

TENANT = "22222222-2222-4222-8222-222222222222"


@pytest.fixture(scope="session")
def shared_pki():
    """PKI de prueba de tests/pki/generated/ (solo el cargador: sin los servicios HTTP)."""
    return SharedPki()


# ── Vectores: los mismos resultados que el backend ──


def test_hash_de_evento_igual_que_el_backend():
    e = {"id": "11111111-1111-4111-8111-111111111111", "tenantId": TENANT, "chainSeq": 1, "eventType": "SETTING_CHANGED",
         "operatorId": "SUPERADMIN:ana", "documentId": None, "timestamp": "2026-11-30T10:00:00.000Z",
         "description": 'Ajuste «x» — ñ "comillas" \\ barra\nlínea', "prevHash": "0" * 64}
    assert av.event_hash(e) == "9228f75e04c6866d03b50f5c38c4bdfc6a9a9ddef628a05ddf729e100fe8ce9a"


def test_hash_de_ancla_igual_que_el_backend():
    a = {"tenantId": TENANT, "fromSeq": 1, "toSeq": 1, "merkleRoot": "a" * 64, "prevAnchorHash": "0" * 64,
         "createdAt": "2026-11-30T11:45:00.000Z"}
    assert av.anchor_hash(a) == "d245f1f4c3f0f68c043f8a26ac0f000d2121567a34fcfaa644de5f39717a2b48"


@pytest.mark.parametrize("n, root", [
    (1, "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d"),
    (2, "fac54203e7cc696cf0dfcb42c92a1d9dbaf70ad9e621f4bd8d98662f00e3c125"),
    (3, "aeb6bcfe274b70a14fb067a5e5578264db0fa9b51af5e0ba159158f329e06e77"),
    (5, "4e3bbb1f7b478dcfe71fb631631519a3bca12c9aefca1612bfce4c13a86264d4"),
    (8, "5dc9da79a70659a9ad559cb701ded9a2ab9d823aad2f4960cfe370eff4604328"),
])
def test_merkle_rfc6962(n, root):
    leaves = [bytes.fromhex(h) for h in ["", "00", "10", "2021", "3031", "40414243", "5051525354555657",
                                         "606162636465666768696a6b6c6d6e6f"]]
    assert av.merkle_tree_hash(leaves[:n]).hex() == root


# ── Exportaciones fabricadas ──


def _events(n: int, start_prev: str = av.GENESIS_HASH, start_seq: int = 1) -> list[dict]:
    out, prev = [], start_prev
    for seq in range(start_seq, start_seq + n):
        e = {"id": str(uuid.uuid4()), "tenantId": TENANT, "chainSeq": seq, "eventType": "SETTING_CHANGED",
             "operatorId": "SUPERADMIN:ana", "documentId": None,
             "timestamp": f"2026-11-30T10:{seq:02d}:00.000Z", "description": f"Ajuste modificado: k{seq}", "prevHash": prev}
        e["hash"] = av.event_hash(e)
        out.append(e)
        prev = e["hash"]
    return out


def _rechain(events: list[dict]) -> None:
    prev = av.GENESIS_HASH
    for e in events:
        e["prevHash"] = prev
        e["hash"] = av.event_hash(e)
        prev = e["hash"]


def _anchors(events: list[dict], cuts: list[int], timestamper, prev: str = av.GENESIS_HASH) -> list[dict]:
    out, start = [], 1
    now = dt.datetime.now(dt.timezone.utc)
    for end in cuts:
        a = {"tenantId": TENANT, "fromSeq": start, "toSeq": end, "eventCount": end - start + 1,
             "merkleRoot": av.merkle_tree_hash([bytes.fromhex(e["hash"]) for e in events[start - 1:end]]).hex(),
             "prevAnchorHash": prev, "createdAt": now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"}
        a["anchorHash"] = av.anchor_hash(a)
        token = asyncio.run(timestamper.async_timestamp(bytes.fromhex(a["anchorHash"]), "sha256"))
        a.update(timestampStatus="STAMPED", timestampToken=base64.b64encode(token.dump()).decode(), timestampedAt=None)
        out.append(a)
        prev, start = a["anchorHash"], end + 1
    return out


def _export(events, anchors):
    return {"manifest": {"format": av.EXPORT_FORMAT, "version": av.EXPORT_VERSION, "tenantId": TENANT, "tenantName": "Cirugía",
                         "exportedAt": "2026-11-30T12:00:00.000Z", "eventCount": len(events), "anchorCount": len(anchors)},
            "events": events, "anchors": anchors}


@pytest.fixture
def good(shared_pki):
    events = _events(7)
    return _export(events, _anchors(events, [3, 7], shared_pki.timestamper()))


@pytest.fixture
def roots(shared_pki):
    return shared_pki.trust_roots_path.read_bytes()


def _errors(report) -> str:
    return "\n".join(report.errors)


def test_una_exportacion_integra_pasa_con_las_raices_de_la_tsa(good, roots):
    report = av.verify(good, roots)
    assert report.ok, _errors(report)


def test_detecta_un_evento_alterado(good, roots):
    good["events"][4]["description"] = "manipulado"
    assert "registro alterado" in _errors(av.verify(good, roots))


def test_detecta_un_evento_borrado(good, roots):
    del good["events"][2]
    good["manifest"]["eventCount"] -= 1
    errors = _errors(av.verify(good, roots))
    assert "se ha borrado un registro" in errors


def test_detecta_un_evento_intercalado(good, roots):
    intruder = copy.deepcopy(good["events"][1])
    intruder["id"] = str(uuid.uuid4())
    good["events"].insert(2, intruder)
    good["manifest"]["eventCount"] += 1
    assert not av.verify(good, roots).ok


def test_detecta_la_cadena_rehecha_entera_con_las_anclas(good, roots):
    # Quien controla la base de datos cambia un evento y recalcula toda la cadena: la cadena cuadra, las anclas no
    good["events"][1]["description"] = "manipulado"
    _rechain(good["events"])
    errors = _errors(av.verify(good, roots))
    assert "cadena rehecha" in errors
    assert "registro alterado" not in errors


def test_detecta_tambien_las_anclas_rehechas_con_la_copia_externa(good, roots, shared_pki):
    original = [a["anchorHash"] for a in good["anchors"]]
    siem = "\n".join(f"<133>1 ... AUDIT_CHAIN_SEALED - {{\"description\":\"Ancla de la auditoría: ... ancla {h}.\"}}" for h in original)
    # Rehace la cadena y las anclas (y las vuelve a sellar): sin copia externa no se nota…
    good["events"][1]["description"] = "manipulado"
    _rechain(good["events"])
    good["anchors"] = _anchors(good["events"], [3, 7], shared_pki.timestamper())
    assert av.verify(good, roots).ok
    # …con las anclas que salieron al SIEM, sí
    assert "la auditoría se ha rehecho" in _errors(av.verify(good, roots, siem))


def test_un_sello_de_otra_ancla_no_vale(good, roots):
    good["anchors"][0]["timestampToken"] = good["anchors"][1]["timestampToken"]
    assert "el sello de tiempo no corresponde" in _errors(av.verify(good, roots))


def test_con_raices_que_no_son_las_de_la_tsa_no_es_de_confianza(good, shared_pki):
    other_root = shared_pki.cert_path("agents-ca").read_bytes()
    assert "TSA de confianza" in _errors(av.verify(good, other_root))


def test_sin_raices_comprueba_la_integridad_y_avisa(good):
    report = av.verify(good, None)
    assert report.ok, _errors(report)
    assert any("--raices-tsa" in w for w in report.warnings)


def test_exportacion_recortada_o_de_otro_formato(good, roots):
    good["manifest"]["eventCount"] = 99
    assert "recortada" in _errors(av.verify(good, roots))
    assert not av.verify({"manifest": {"format": "otro"}}).ok


def test_la_linea_de_ordenes_devuelve_0_o_1(good, roots, tmp_path):
    import json
    path = tmp_path / "auditoria.json"
    path.write_text(json.dumps(good), encoding="utf-8")
    roots_path = tmp_path / "raices.pem"
    roots_path.write_bytes(roots)
    assert av.main([str(path), "--raices-tsa", str(roots_path)]) == 0
    good["events"][0]["description"] = "x"
    path.write_text(json.dumps(good), encoding="utf-8")
    assert av.main([str(path), "--raices-tsa", str(roots_path)]) == 1
    assert av.main([str(tmp_path / "no-existe.json")]) == 2
