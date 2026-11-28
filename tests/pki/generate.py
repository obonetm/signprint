#!/usr/bin/env python3
"""Genera la PKI de prueba de ClinicSign en tests/pki/generated/ (SOLO PRUEBAS, SIN VALIDEZ LEGAL).

    python tests/pki/generate.py            # regenera certificados con las claves versionadas
    python tests/pki/generate.py --check    # falla si lo versionado no coincide con lo que produce el generador
    python tests/pki/generate.py --new-keys # rota TODAS las claves (cambia todos los certificados)

Requiere solo `cryptography` (la del motor: pip install -r python-pdf-engine/requirements.txt).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from clinicsign_test_pki import generator  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=generator.DEFAULT_OUTPUT, help="directorio de salida")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true", help="comprueba sin escribir nada")
    group.add_argument("--new-keys", action="store_true", help="genera claves nuevas para todas las entidades")
    args = parser.parse_args()

    if args.check:
        drift = generator.check(args.output)
        if drift:
            print("La PKI versionada no coincide con el generador:", *drift, sep="\n  ", file=sys.stderr)
            print("Regenérela con `python tests/pki/generate.py` y haga commit del resultado.", file=sys.stderr)
            return 1
        print("PKI de prueba al día.")
        return 0

    generator.generate(args.output, new_keys=args.new_keys)
    print(f"PKI de prueba escrita en {args.output} (SOLO PRUEBAS).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
