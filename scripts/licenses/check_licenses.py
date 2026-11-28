#!/usr/bin/env python3
"""Comprueba las licencias de las dependencias (T-00.5, docs/LICENCIAS.md).

Lee la salida JSON de `license-checker-rseidelsohn` (Node) o de `pip-licenses` (Python) y la compara con la lista
de licencias permitidas de scripts/licenses/policy.json.

- Ámbito `production`: falla ante cualquier licencia que no esté en la lista de permitidas, salvo las
  excepciones documentadas en policy.json (PyMuPDF hasta que se decida el ADR-0008).
- Ámbito `development`: falla solo ante copyleft fuerte (GPL, AGPL, SSPL...); el resto se avisa.

No es un dictamen legal: la lista de permitidas la valida asesoría jurídica.
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from pathlib import Path
from typing import Any

Policy = dict[str, Any]
Entry = tuple[str, str, str]  # (paquete, versión, texto de licencia)

# Nombres libres de pip-licenses (clasificadores de PyPI) → identificador SPDX
PIP_NAMES = {
    "mit license": "MIT",
    "apache software license": "Apache-2.0",
    "apache 2.0": "Apache-2.0",
    "bsd license": "BSD-3-Clause",
    "3-clause bsd license": "BSD-3-Clause",
    "python software foundation license": "PSF-2.0",
    "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0",
    "isc license (iscl)": "ISC",
}


def load_policy(path: Path) -> Policy:
    data: Policy = json.loads(path.read_text(encoding="utf-8"))
    return data


def normalize_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def read_entries(fmt: str, path: Path, exclude: set[str]) -> list[Entry]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    entries: list[Entry] = []
    if fmt == "node":
        for key, value in raw.items():
            if key in exclude:
                continue
            name, _, version = key.rpartition("@")
            lic = value["licenses"]
            entries.append((name, version, lic if isinstance(lic, str) else " AND ".join(lic)))
    else:
        for item in raw:
            if item["Name"] in exclude:
                continue
            entries.append((item["Name"], item["Version"], item["License"]))
    return entries


def alternatives(expression: str, fmt: str) -> list[list[str]]:
    """Expresión SPDX → alternativas (OR); cada una es la lista de licencias que deben cumplirse (AND)."""
    text = expression.strip()
    if fmt == "pip":
        # pip-licenses une varios clasificadores con «;»: se exigen todos (criterio conservador)
        text = " AND ".join(PIP_NAMES.get(p.strip().lower(), p.strip()) for p in text.split(";"))
    text = re.sub(r"[()]", "", text)
    return [[p.strip() for p in re.split(r"\s+AND\s+", alt) if p.strip()] for alt in re.split(r"\s+OR\s+", text)]


def is_allowed(expression: str, fmt: str, allowed: set[str]) -> bool:
    return any(all(lic in allowed for lic in alt) for alt in alternatives(expression, fmt))


def is_strong_copyleft(expression: str, fmt: str, strong: list[str]) -> bool:
    """Copyleft fuerte solo si NO hay una alternativa (OR) libre de él."""

    def bad(lic: str) -> bool:
        return any(prefix.upper() in lic.upper() for prefix in strong)

    return all(any(bad(lic) for lic in alt) for alt in alternatives(expression, fmt))


def find_exception(policy: Policy, component: str, name: str, license_text: str) -> Policy | None:
    for exc in policy["excepciones"]:
        if (
            normalize_name(exc["paquete"]) == normalize_name(name)
            and component in exc["componentes"]
            and exc["licencia_observada"] == license_text
        ):
            exception: Policy = exc
            return exception
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--format", choices=["node", "pip"], required=True)
    parser.add_argument("--input", type=Path, required=True, help="JSON de license-checker o pip-licenses")
    parser.add_argument("--component", required=True, help="nombre del componente (backend, python-pdf-engine...)")
    parser.add_argument("--scope", choices=["production", "development"], required=True)
    parser.add_argument("--policy", type=Path, default=Path(__file__).with_name("policy.json"))
    parser.add_argument("--exclude", action="append", default=[], help="paquete a ignorar (el propio componente)")
    parser.add_argument("--csv", type=Path, help="añade las filas del inventario a este CSV")
    args = parser.parse_args()

    policy = load_policy(args.policy)
    allowed = set(policy["permitidas"])
    strong: list[str] = policy["copyleft_fuerte"]
    entries = read_entries(args.format, args.input, set(args.exclude))

    failures: list[str] = []
    warnings: list[str] = []
    rows: list[list[str]] = []
    for name, version, lic in sorted(entries):
        state = "permitida"
        if not is_allowed(lic, args.format, allowed):
            exc = find_exception(policy, args.component, name, lic)
            if exc is not None:
                state = "excepción documentada"
                warnings.append(f"EXCEPCIÓN {name}@{version}: {lic} -> {exc['motivo']}")
            elif args.scope == "production":
                state = "NO PERMITIDA"
                failures.append(f"{name}@{version}: {lic}")
            elif is_strong_copyleft(lic, args.format, strong):
                state = "COPYLEFT FUERTE"
                failures.append(f"{name}@{version}: {lic} (copyleft fuerte en desarrollo)")
            else:
                state = "revisar"
                warnings.append(f"AVISO {name}@{version}: {lic} (fuera de la lista de permitidas; solo desarrollo)")
        rows.append([args.component, args.scope, name, version, lic, state])

    if args.csv is not None:
        is_new = not args.csv.exists()
        with args.csv.open("a", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            if is_new:
                writer.writerow(["componente", "ambito", "paquete", "version", "licencia", "estado"])
            writer.writerows(rows)

    print(f"[{args.component}/{args.scope}] {len(entries)} paquetes revisados")
    for line in warnings:
        print(f"  {line}")
    if failures:
        print(f"ERROR: {len(failures)} paquete(s) con licencia no permitida en {args.component}/{args.scope}:", file=sys.stderr)
        for line in failures:
            print(f"  - {line}", file=sys.stderr)
        print(
            "Revise docs/LICENCIAS.md y scripts/licenses/policy.json (cualquier cambio de la lista lo valida asesoría jurídica).",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
