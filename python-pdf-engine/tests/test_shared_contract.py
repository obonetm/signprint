"""AUDITORIA fase 9 (DUP-15): el motor escala las coordenadas desde el mismo lienzo que la tablet
(shared/contract-vectors.json → geometry). La tablet tiene un test equivalente sobre el mismo archivo."""
import json
from pathlib import Path

import pytest

from main import TEMPLATE_CANVAS_WIDTH

_VECTORS = Path(__file__).resolve().parents[2] / "shared" / "contract-vectors.json"


@pytest.mark.skipif(not _VECTORS.exists(), reason="shared/ no está en este contexto (imagen Docker del motor)")
def test_ancho_del_lienzo_de_plantilla():
    vectors = json.loads(_VECTORS.read_text(encoding="utf-8"))
    assert TEMPLATE_CANVAS_WIDTH == vectors["geometry"]["templateCanvasWidth"]
