import os
import sys
from pathlib import Path

# PKI de prueba compartida (tests/pki/ en la raíz del repositorio): fixtures shared_pki, pki_services, ...
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests" / "pki"))
from clinicsign_test_pki.pytest_plugin import (  # noqa: F401 - fixtures que pytest descubre por nombre
    pki_seal_signer,
    pki_services,
    pki_timestamper,
    pki_trust_roots_file,
    shared_pki,
)

# El motor exige ENGINE_API_KEY al importarse (salvo en desarrollo): se fija ANTES de importar main
ENGINE_KEY = "test-engine-key-" + "k" * 32
os.environ["ENGINE_API_KEY"] = ENGINE_KEY
os.environ.pop("ENGINE_CERT_FILE", None)
os.environ.pop("ENGINE_DEV_CERT", None)

import pytest
from unittest.mock import MagicMock
import base64
import io
from fastapi.testclient import TestClient
from pyhanko.sign import signers
from settings import generate_dev_p12
from main import app
from pdf_canvas import Box, PageCanvas, blank_pdf


@pytest.fixture(autouse=True)
def allow_test_pki(monkeypatch):
    """Los tests sellan y validan con la PKI de prueba de tests/pki, que el motor rechaza fuera de development
    (issue #7). Se permite solo en los tests, sin ninguna variable que lo haga posible en un despliegue; los tests
    del rechazo (test_test_pki_guard.py) la vuelven a prohibir con `production_engine`."""
    import main
    monkeypatch.setattr(main, "is_production", lambda: False)


@pytest.fixture
def production_engine(monkeypatch):
    """El motor como en producción: rechaza la PKI de prueba."""
    import main
    monkeypatch.setattr(main, "is_production", lambda: True)


@pytest.fixture
def engine_key():
    return ENGINE_KEY


@pytest.fixture
def test_client():
    """
    Cliente de pruebas de FastAPI para llamadas a endpoints, autenticado con la clave del motor.
    Aísla las solicitudes del entorno de red.
    """
    with TestClient(app, headers={"X-Engine-Key": ENGINE_KEY}) as client:
        yield client


@pytest.fixture
def anon_client():
    """Cliente SIN clave del motor (lo que vería un atacante en la red)."""
    with TestClient(app) as client:
        yield client


@pytest.fixture
def dev_p12():
    """(bytes, contraseña) de un certificado de pruebas generado en memoria."""
    return generate_dev_p12()


@pytest.fixture
def dev_signer(dev_p12):
    p12, password = dev_p12
    return signers.SimpleSigner.load_pkcs12_data(p12, (), passphrase=password.encode())

@pytest.fixture
def mock_page():
    """
    Mock de una página del motor (pdf_canvas.PageCanvas) para probar los helpers de inserción
    sin requerir documentos PDF reales.
    """
    page = MagicMock(spec=PageCanvas)
    page.rect = Box(0, 0, 595, 842)  # Dimensiones A4 estándar
    return page

@pytest.fixture
def valid_base64_image():
    """
    Genera un string en base64 de un PNG válido (pixel transparente 1x1) 
    para inyectar firmas y probar decodificación.
    """
    png_bytes = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82'
    return base64.b64encode(png_bytes).decode('utf-8')

@pytest.fixture
def valid_pdf_bytes():
    """
    Devuelve los bytes de un archivo PDF válido en memoria (generado al vuelo)
    para no depender de archivos externos en los tests.
    """
    return blank_pdf()
