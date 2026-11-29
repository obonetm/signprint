"""Herramienta del custodio de la clave biométrica (plan de evolución, A5)."""
import base64
import hashlib
import itertools
import json
import os
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import escrow  # noqa: E402

PEN = {"source": "web-pointer", "pointerTypes": ["pen"], "sampleCount": 240, "sampleRateHz": 240, "pressureVaries": True, "tiltAvailable": True}
FINGER = {"source": "web-pointer", "pointerTypes": ["touch"], "sampleCount": 120, "sampleRateHz": 62.5, "pressureVaries": False, "tiltAvailable": False}


@pytest.fixture(scope="module")
def small_key():
    # 2048 bits para que los tests vayan rápidos; la herramienta genera 4096
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


# ── Shamir ─────────────────────────────────────────────────────────────────

def test_shamir_cualquier_par_de_tres_reconstruye_el_secreto():
    secret = os.urandom(300)
    shares = escrow.shamir_split(secret, 3, 2)
    for pair in itertools.combinations(shares, 2):
        assert escrow.shamir_combine(list(pair)) == secret
    assert escrow.shamir_combine(shares) == secret


def test_shamir_una_sola_parte_no_revela_el_secreto():
    secret = os.urandom(64)
    shares = escrow.shamir_split(secret, 3, 2)
    assert all(ys != secret for _, ys in shares)


@pytest.mark.parametrize("total,threshold", [(3, 1), (2, 3), (300, 2)])
def test_shamir_parametros_invalidos(total, threshold):
    with pytest.raises(escrow.EscrowError):
        escrow.shamir_split(b"x", total, threshold)


# ── Generación y recuperación ──────────────────────────────────────────────

def test_generate_no_escribe_la_privada_y_las_partes_la_reconstruyen(tmp_path, small_key):
    result = escrow.write_key_material(small_key, tmp_path, "Cirugía 2026", 3, 2)
    files = list(tmp_path.iterdir())
    assert len(result["shares"]) == 3
    assert all(b"PRIVATE KEY" not in f.read_bytes() for f in files)
    public = serialization.load_pem_public_key((tmp_path / "public.pem").read_bytes())
    assert escrow.key_id(public) == result["key_id"]

    texts = [p.read_text() for p in result["shares"]]
    key, kid, used = escrow.recover_private_key([texts[0], texts[2]])
    assert kid == result["key_id"] and used == [1, 3]
    assert escrow.key_id(key.public_key()) == result["key_id"]


def test_recuperar_con_menos_partes_que_el_umbral_falla(tmp_path, small_key):
    result = escrow.write_key_material(small_key, tmp_path, "k", 3, 2)
    with pytest.raises(escrow.EscrowError, match="Faltan partes"):
        escrow.recover_private_key([result["shares"][0].read_text()])


def test_una_parte_mal_transcrita_se_detecta(tmp_path, small_key):
    result = escrow.write_key_material(small_key, tmp_path, "k", 3, 2)
    text = result["shares"][0].read_text()
    data_line = next(ln for ln in text.splitlines() if ln.startswith("data: "))
    damaged = text.replace(data_line, data_line[:-6] + ("AAAA==" if not data_line.endswith("AAAA==") else "BBBB=="))
    with pytest.raises(escrow.EscrowError, match="dañada"):
        escrow.parse_share(damaged)


def test_partes_de_claves_distintas_no_se_mezclan(tmp_path, small_key):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    a = escrow.write_key_material(small_key, tmp_path / "a", "a", 3, 2)
    b = escrow.write_key_material(other, tmp_path / "b", "b", 3, 2)
    with pytest.raises(escrow.EscrowError, match="claves distintas"):
        escrow.recover_private_key([a["shares"][0].read_text(), b["shares"][1].read_text()])


# ── Formato compartido con el servidor ─────────────────────────────────────

def test_aad_identica_a_la_del_servidor_y_la_tablet():
    binding = {"documentId": "doc-1", "documentSha256": "a" * 64, "nonce": "N" * 43,
               "signatureSha256": ["b" * 64, "c" * 64], "evidence": [PEN, FINGER]}
    assert escrow.binding_aad(binding) == (
        f"CLINICSIGN-BIO-v2\ndoc-1\n{'a' * 64}\n{'N' * 43}\n{'b' * 64},{'c' * 64}\n"
        "web-pointer|pen|240|240|1|1;web-pointer|touch|120|62.5|0|0"
    )


@pytest.mark.parametrize("value,expected", [(240, "240"), (240.0, "240"), (62.5, "62.5"), (0.7322, "0.7322"), (-3, "-3")])
def test_numeros_como_javascript(value, expected):
    assert escrow.js_number(value) == expected


def test_estadisticas_como_la_tablet():
    stroke = {"pointerType": "pen", "samples": [[i * 4, i, i, 0.2 + (i % 10) / 20, 10, 5, None, None, 0] for i in range(60)]}
    finger = {"pointerType": "touch", "samples": [[i * 16, i, i, 0.5, 0, 0, None, None, 0] for i in range(10)]}
    assert escrow.compute_stats([stroke]) == {
        "pointerTypes": ["pen"], "sampleCount": 60, "sampleRateHz": 250.0, "pressureVaries": True, "tiltAvailable": True,
    }
    stats = escrow.compute_stats([stroke, finger])
    assert stats["pointerTypes"] == ["pen", "touch"] and stats["sampleCount"] == 70
    assert escrow.compute_stats([{"pointerType": "pen", "samples": [[0, 0, 0, 0.5, 0, 0, None, None, 0]] * 3}])["sampleRateHz"] is None


# ── Descifrado de un PDF firmado ───────────────────────────────────────────

PNG = "data:image/png;base64,AAAA"


def tablet_envelope(public_key, record, binding):
    """Réplica del cifrado de la tablet (frontend-tablet/src/lib/crypto.ts) con binding como AAD."""
    aes = AESGCM.generate_key(bit_length=256)
    iv = os.urandom(12)
    ct = AESGCM(aes).encrypt(iv, json.dumps(record).encode(), escrow.binding_aad(binding).encode())
    wrapped = public_key.encrypt(aes, padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
    env = {"v": 2, "keyId": escrow.key_id(public_key), "encryptedKey": base64.b64encode(wrapped).decode(),
           "iv": base64.b64encode(iv).decode(), "ciphertext": base64.b64encode(ct).decode(), "binding": binding}
    return base64.b64encode(json.dumps(env).encode()).decode()


def signed_pdf(tmp_path, public_key, declared_evidence=None):
    from pypdf import PdfWriter

    samples = [[i * 4, i, i, 0.2 + (i % 10) / 20, 10, 5, None, None, 0] for i in range(60)]
    record = {"format": "clinicsign-biometric-capture", "version": 1,
              "fields": [{"fieldId": "f1", "channels": escrow.SAMPLE_CHANNELS, "strokes": [{"pointerType": "pen", "samples": samples}]}]}
    real = {"source": "web-pointer", **escrow.compute_stats(record["fields"][0]["strokes"])}
    binding = {"documentId": "doc-9", "documentSha256": "e" * 64, "nonce": "N" * 43,
               "signatureSha256": [hashlib.sha256(PNG.encode()).hexdigest()], "evidence": [declared_evidence or real]}
    envelope = tablet_envelope(public_key, {**record, "binding": binding}, binding)
    evidence = {"format": "clinicsign-evidence", "version": 1,
                "document": {"id": "doc-9", "originalSha256": "e" * 64},
                "fields": [{"field": 1, "imageSha256": binding["signatureSha256"][0]}],
                "biometric": {"status": "bound", "envelopeSha256": hashlib.sha256(envelope.encode()).hexdigest()}}
    writer = PdfWriter()
    writer.add_blank_page(width=595, height=842)
    # Las claves del árbol de adjuntos son las que escribe el motor (biometric_data, evidence)
    writer.add_attachment("biometric_data", envelope.encode())
    writer.add_attachment("evidence", json.dumps(evidence).encode())
    path = tmp_path / "firmado.pdf"
    with path.open("wb") as fh:
        writer.write(fh)
    return path


def test_descifra_comprueba_exporta_y_levanta_acta(tmp_path, small_key):
    material = escrow.write_key_material(small_key, tmp_path / "claves", "k", 3, 2)
    pdf = signed_pdf(tmp_path, small_key.public_key())
    out = tmp_path / "salida"
    report = escrow.run_decrypt(pdf, material["shares"][1:], out, "Diligencias 123/2026", ["DPO", "Notario"])

    statuses = {c["check"]: c["status"] for c in report["checks"]}
    assert statuses["firma PAdES del PDF"] != "OK"  # PDF de prueba sin firmar: el acta lo deja dicho
    assert all(s == "OK" for c, s in statuses.items() if c != "firma PAdES del PDF")
    assert report["key"]["sharesUsed"] == [2, 3]
    assert (out / "firma-1-muestras.csv").read_text(encoding="utf-8").splitlines()[0] == "trazo,puntero," + ",".join(escrow.SAMPLE_CHANNELS)
    acta = (out / "acta-custodia.txt").read_text(encoding="utf-8")
    assert "Diligencias 123/2026" in acta and "DPO, Notario" in acta and report["pdf"]["sha256"] in acta
    assert "0.2" not in acta  # el acta no lleva muestras biométricas


def test_un_resumen_declarado_que_no_corresponde_a_las_muestras_queda_como_incidencia(tmp_path, small_key):
    material = escrow.write_key_material(small_key, tmp_path / "claves", "k", 3, 2)
    fake = {**PEN, "sampleCount": 999}  # la tablet declaró más de lo que capturó
    pdf = signed_pdf(tmp_path, small_key.public_key(), declared_evidence=fake)
    report = escrow.run_decrypt(pdf, material["shares"][:2], tmp_path / "salida", "caso", [])
    check = next(c for c in report["checks"] if c["check"].startswith("firma 1: resumen"))
    assert check["status"] == "FALLO" and "muestras 60 ≠ 999" in check["detail"]
    assert report["result"] == "CON INCIDENCIAS"


def test_partes_de_otra_clave_no_descifran(tmp_path, small_key):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    material = escrow.write_key_material(other, tmp_path / "claves", "otra", 3, 2)
    pdf = signed_pdf(tmp_path, small_key.public_key())
    with pytest.raises(escrow.EscrowError, match="no con la de estas partes"):
        escrow.run_decrypt(pdf, material["shares"][:2], tmp_path / "salida", "caso", [])


def test_cli_decrypt_devuelve_2_si_hay_incidencias(tmp_path, small_key):
    material = escrow.write_key_material(small_key, tmp_path / "claves", "k", 3, 2)
    pdf = signed_pdf(tmp_path, small_key.public_key())
    args = ["decrypt", "--pdf", str(pdf), "--share", str(material["shares"][0]), "--share", str(material["shares"][1]),
            "--out", str(tmp_path / "cli"), "--case", "prueba"]
    assert escrow.main(args) == 2  # sin firma PAdES en el PDF de prueba
    assert escrow.main(["decrypt", "--pdf", str(pdf), "--share", str(material["shares"][0]), "--out", str(tmp_path / "x"), "--case", "c"]) == 1


# ── migrate-server-key (T-01.1) ───────────────────────────────────────────

def _server_dir(tmp_path, key):
    keys = tmp_path / "keys"
    keys.mkdir()
    (keys / "biometric_private.pem").write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return keys


def test_migrate_server_key_deja_solo_la_publica_y_las_partes_reconstruyen_la_clave(tmp_path, small_key):
    keys = _server_dir(tmp_path, small_key)
    assert escrow.main(["migrate-server-key", "--keys-dir", str(keys), "--out", str(tmp_path / "custodia")]) == 0
    assert sorted(p.name for p in keys.iterdir()) == ["biometric_legacy_public.pem"]
    assert (keys / "biometric_legacy_public.pem").read_text(encoding="utf-8") == escrow.public_pem(small_key.public_key())
    shares = sorted((tmp_path / "custodia").glob("parte-*.txt"))
    assert len(shares) == 3
    recovered, kid, _ = escrow.recover_private_key([p.read_text(encoding="utf-8") for p in shares[1:]])
    assert kid == escrow.key_id(small_key.public_key())
    assert recovered.private_numbers() == small_key.private_numbers()


def test_migrate_server_key_no_borra_nada_si_algo_no_cuadra(tmp_path, small_key):
    keys = _server_dir(tmp_path, small_key)
    # las partes no pueden quedarse en la carpeta del servidor
    assert escrow.main(["migrate-server-key", "--keys-dir", str(keys), "--out", str(keys / "custodia")]) == 1
    # ya hay otra pública anterior distinta: se revisa a mano
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    (keys / "biometric_legacy_public.pem").write_text(escrow.public_pem(other.public_key()), encoding="utf-8")
    assert escrow.main(["migrate-server-key", "--keys-dir", str(keys), "--out", str(tmp_path / "custodia")]) == 1
    assert (keys / "biometric_private.pem").exists()


def test_migrate_server_key_sin_privada_avisa(tmp_path):
    (tmp_path / "keys").mkdir()
    assert escrow.main(["migrate-server-key", "--keys-dir", str(tmp_path / "keys"), "--out", str(tmp_path / "c")]) == 1

# ── T-01.2: alg y AAD alterada ─────────────────────────────────────────────

def test_el_custodio_no_descifra_un_sobre_con_la_vinculacion_alterada(small_key):
    binding = {"documentId": "doc-1", "documentSha256": "a" * 64, "nonce": "N" * 43, "signatureSha256": [], "evidence": []}
    env = escrow.parse_envelope(tablet_envelope(small_key.public_key(), {"x": 1}, binding))
    assert escrow.decrypt_envelope(env, small_key) == {"x": 1}
    tampered = {**env, "binding": {**binding, "documentId": "doc-2"}}  # el sobre trasplantado a otro documento
    with pytest.raises(escrow.EscrowError, match="AAD"):
        escrow.decrypt_envelope(tampered, small_key)


def test_el_custodio_acepta_alg_conocido_o_ausente_y_rechaza_otros(small_key):
    binding = {"documentId": "d", "documentSha256": "a" * 64, "nonce": "N" * 43, "signatureSha256": [], "evidence": []}
    env = json.loads(base64.b64decode(tablet_envelope(small_key.public_key(), {"x": 1}, binding)))
    for alg, ok in [(None, True), ("RSA-OAEP-256+A256GCM", True), ("HPKE-X25519+A256GCM", False)]:
        variant = {k: v for k, v in env.items() if k != "alg"} if alg is None else {**env, "alg": alg}
        raw = base64.b64encode(json.dumps(variant).encode()).decode()
        if ok:
            assert escrow.parse_envelope(raw)["ciphertext"] == env["ciphertext"]
        else:
            with pytest.raises(escrow.EscrowError, match="Algoritmo"):
                escrow.parse_envelope(raw)

# ── rotate (T-01.4) ────────────────────────────────────────────────────────

def test_rotate_avala_la_clave_nueva_con_la_anterior(tmp_path, small_key, monkeypatch):
    monkeypatch.setattr(escrow, "RSA_BITS", 2048)  # rapidez: la herramienta genera 4096
    old = escrow.write_key_material(small_key, tmp_path / "anterior", "2026", 3, 2)
    args = ["rotate", "--label", "2027", "--out", str(tmp_path / "nueva")]
    for share in old["shares"][:2]:
        args += ["--previous-share", str(share)]
    assert escrow.main(args) == 0
    [record_path] = (tmp_path / "nueva").glob("rotacion-*.json")
    record = json.loads(record_path.read_text(encoding="utf-8"))
    assert record["previousKeyId"] == old["key_id"]
    assert (tmp_path / "nueva" / "public.pem").read_text(encoding="utf-8") == record["publicKeyPem"]
    previous_pem = old["public"].read_text(encoding="utf-8")
    assert escrow.verify_rotation_record(record, previous_pem) == []
    assert escrow.main(["verify-rotation", "--record", str(record_path), "--previous-public", str(old["public"])]) == 0
    # Un registro manipulado (otra etiqueta) o sin aval de la anterior no pasa
    assert escrow.verify_rotation_record({**record, "label": "otra"}, previous_pem)
    assert escrow.verify_rotation_record({k: v for k, v in record.items() if k != "previousKeySignature"}, previous_pem)


def test_rotate_sin_clave_anterior_solo_lleva_prueba_de_posesion(tmp_path, monkeypatch):
    monkeypatch.setattr(escrow, "RSA_BITS", 2048)
    assert escrow.main(["rotate", "--label", "primera", "--out", str(tmp_path)]) == 0
    record = json.loads(next(tmp_path.glob("rotacion-*.json")).read_text(encoding="utf-8"))
    assert record["previousKeyId"] is None and "previousKeySignature" not in record
    assert escrow.verify_rotation_record(record) == []