"""Genera los datos SINTÉTICOS de las pruebas de carga: un PDF de varias páginas y una imagen de firma.

Nada de esto son datos de pacientes ni PDF reales (AGENTS.md): el texto es genérico y las imágenes son ruido
aleatorio, solo para que el PDF y la firma pesen y cuesten procesar algo parecido a un consentimiento real
(por defecto: 3 páginas A4, ~170 KB; firma PNG de ~12 KB como data URL). Se escriben en --out-dir, fuera del
repositorio; run.sh los genera en cada `up`.

Uso (entorno Python del motor, que trae reportlab y Pillow):
    python tools/generar_datos.py --out-dir /tmp/clinicsign-load/datos
"""

from __future__ import annotations

import argparse
import base64
import io
import os
from pathlib import Path

from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

PAGES = 3
NOISE_SIDE = 220  # px del cuadrado de ruido de la página 1 (≈145 KB sin comprimir en PNG)
SIGNATURE_SIZE = (150, 28)  # ancho x alto del PNG de firma (≈12 KB de ruido)


def noise_png(width: int, height: int) -> bytes:
    out = io.BytesIO()
    Image.frombytes("RGB", (width, height), os.urandom(width * height * 3)).save(out, "PNG")
    return out.getvalue()


def build_pdf(path: Path) -> None:
    height = 842
    doc = canvas.Canvas(str(path), pagesize=(595, height), pageCompression=1)  # A4
    for number in range(1, PAGES + 1):
        doc.setFont("Helvetica", 13)
        doc.drawString(60, height - 70, f"Documento de prueba de carga (sintetico) - pagina {number} de {PAGES}")
        body = (
            "Este documento no contiene datos de pacientes. Se genera automaticamente para medir "
            "el rendimiento de ClinicSign. El texto se repite para dar al PDF un peso y una estructura "
            "parecidos a los de un formulario de consentimiento real."
        )
        doc.setFont("Helvetica", 9)
        for line in range(24):
            doc.drawString(60, height - (110 + line * 18), f"{line + 1:02d}. {body[:92]}")
        if number == 1:
            noise = ImageReader(io.BytesIO(noise_png(NOISE_SIDE, NOISE_SIDE)))
            doc.drawImage(noise, 60, height - (560 + 200), 200, 200)
        doc.showPage()
    doc.save()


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
