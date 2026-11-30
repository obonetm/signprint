FROM python:3.11-slim

WORKDIR /app

# Instalar dependencias del sistema mínimas
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .

# Dependencias con versiones fijadas (pyhanko y cryptography incluidos)
RUN pip install --no-cache-dir -r requirements.txt

# El motor no se ejecuta como root
RUN useradd --system --create-home --uid 10001 engine
COPY --chown=engine:engine . .
USER engine

# SIN certificado dentro de la imagen y SIN contraseña por defecto. El sellado usa, por orden:
#   1) el certificado del hospital que sube SuperAdmin (se envía en cada petición, ADR-0019), o
#   2) ENGINE_CERT_FILE + ENGINE_CERT_PASSWORD (certificado montado como volumen), o
#   3) solo para pruebas, ENGINE_DEV_CERT=true (autofirmado en memoria, sin validez legal).
# Sin ninguno, el motor rechaza sellar (503) en lugar de devolver un PDF sin firma.
# ENGINE_API_KEY es obligatoria: el backend la envía en X-Engine-Key.
ENV ENVIRONMENT=production

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
