"""Arranca el motor PDF (uvicorn) confiando además en la raíz de la PKI de prueba, SOLO PARA PRUEBAS DE CARGA.

El cliente TSA del motor (pyHanko HTTPTimeStamper) solo confía en el bundle de certifi y exige HTTPS. La TSA
simulada (tools/tsa_simulada.py) usa el certificado TLS de la PKI de prueba, que certifi no conoce. Para no
tocar el código del motor ni relajar la comprobación de TLS, este lanzador sustituye `certifi.where()` por un
bundle temporal = certifi + raíz de la PKI de prueba, y después arranca `main:app` tal cual.

Uso (cwd = python-pdf-engine/):
    python /ruta/a/motor_con_tsa_local.py --bundle-out /tmp/ca-bundle.pem --host 127.0.0.1 --port 8000
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import certifi
import uvicorn

REPO_ROOT = Path(__file__).resolve().parents[3]
TEST_ROOT = REPO_ROOT / "tests" / "pki" / "generated" / "trust-roots.pem"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle-out", required=True, type=Path, help="dónde escribir el bundle combinado (temporal)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    bundle = Path(certifi.where()).read_text(encoding="ascii") + "\n" + TEST_ROOT.read_text(encoding="ascii")
    args.bundle_out.write_text(bundle, encoding="ascii")
    combined = str(args.bundle_out)
    certifi.where = lambda: combined  # type: ignore[assignment]

    sys.path.insert(0, str(Path.cwd()))  # main.py está en el directorio actual (python-pdf-engine/)
    uvicorn.run("main:app", host=args.host, port=args.port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
