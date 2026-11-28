"""Genera los datos SINTÉTICOS de las pruebas de carga: un PDF de varias páginas y una imagen de firma.

Nada de esto son datos de pacientes ni PDF reales (AGENTS.md): el texto es genérico y las imágenes son ruido
aleatorio, solo para que el PDF y la firma pesen y cuesten procesar algo parecido a un consentimiento real
(por defecto: 3 páginas A4, ~170 KB; firma PNG de ~12 KB como data URL). Se escriben en --out-dir, fuera del
repositorio; run.sh los genera en cada `up`.

Uso (entorno Python del motor, que trae PyMuPDF):
    python tools/generar_datos.py --out-dir /tmp/clinicsign-load/datos
"""

from __future__ import annotations

import argparse
import base64
import os
from pathlib import Path

import pymupdf

PAGES = 3
NOISE_SIDE = 220  # px del cuadrado de ruido de la página 1 (≈145 KB sin comprimir en PNG)
SIGNATURE_SIZE = (150, 28)  # ancho x alto del PNG de firma (≈12 KB de ruido)


def noise_png(width: int, height: int) -> bytes:
    pixmap = pymupdf.Pixmap(pymupdf.csRGB, width, height, os.urandom(width * height * 3), False)
    return pixmap.tobytes("png")


def build_pdf(path: Path) -> None:
    doc = pymupdf.open()
    for number in range(1, PAGES + 1):
        page = doc.new_page(width=595, height=842)  # A4
        page.insert_text((60, 70), f"Documento de prueba de carga (sintetico) - pagina {number} de {PAGES}", fontsize=13)
        body = (
            "Este documento no contiene datos de pacientes. Se genera automaticamente para medir "
            "el rendimiento de ClinicSign. El texto se repite para dar al PDF un peso y una estructura "
            "parecidos a los de un formulario de consentimiento real."
        )
        for line in range(24):
            page.insert_text((60, 110 + line * 18), f"{line + 1:02d}. {body[:92]}", fontsize=9)
    doc[0].insert_image(pymupdf.Rect(60, 560, 60 + 200, 560 + 200), stream=noise_png(NOISE_SIDE, NOISE_SIDE))
    doc.save(path, garbage=3, deflate=True)
    doc.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out-dir", required=True, type=Path)
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    pdf = args.out_dir / "carga.pdf"
    build_pdf(pdf)
    signature = base64.b64encode(noise_png(*SIGNATURE_SIZE)).decode("ascii")
    (args.out_dir / "firma.dataurl").write_text(f"data:image/png;base64,{signature}", encoding="ascii")
    print(f"{pdf} ({pdf.stat().st_size} bytes), firma.dataurl ({len(signature)} caracteres base64)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
