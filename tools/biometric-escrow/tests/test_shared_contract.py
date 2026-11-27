"""AUDITORIA fase 9 (DUP-8): el custodio reconstruye la AAD del vector biométrico igual que el servidor y la tablet
(shared/contract-vectors.json). Backend y tablet tienen un test equivalente sobre el mismo archivo."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import escrow  # noqa: E402

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "shared" / "contract-vectors.json").read_text(encoding="utf-8"))


def test_prefijo_de_la_aad():
    assert escrow.BINDING_PREFIX == VECTORS["constants"]["bindingPrefix"]


@pytest.mark.parametrize("case", VECTORS["evidence"], ids=lambda c: c["line"])
def test_linea_de_evidencia(case):
    assert escrow.evidence_line(case["summary"]) == case["line"]


@pytest.mark.parametrize("case", VECTORS["bindingAad"], ids=lambda c: c["binding"]["documentId"])
def test_aad_del_vector_biometrico(case):
    assert escrow.binding_aad(case["binding"]) == case["aad"]
