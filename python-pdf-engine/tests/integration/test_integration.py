import pytest
import requests
import json
import base64
import time
import os

API_URL = "http://localhost:8001/api/pdf"
TOXIPROXY_URL = "http://localhost:8474/proxies"
# Misma clave que docker-compose.test.yml
HEADERS = {"X-Engine-Key": os.environ.get("INTEGRATION_ENGINE_KEY", "integration-test-engine-key-0123456789abcdef")}

# Obtener IPs reales para configurar los upstreams del proxy
# (Asumimos que Toxiproxy resolverá estos DNS reales)
# La TSA del motor de pruebas es https://timestamp.digicert.com (docker-compose.test.yml). Toxiproxy reenvía el
# TCP de 443 sin descifrarlo, así que el TLS sigue siendo de extremo a extremo con la TSA real.
DIGICERT_UPSTREAM = "timestamp.digicert.com:443"

@pytest.fixture(scope="session", autouse=True)
def setup_toxiproxy():
    """
    Configura Toxiproxy dinámicamente antes de correr los tests: proxy hacia la TSA de DigiCert (443).
    """
    proxies = [
        {
            "name": "digicert_proxy",
            "listen": "0.0.0.0:443",
            "upstream": DIGICERT_UPSTREAM,
            "enabled": True
        }
    ]
    
    for proxy in proxies:
        # Borrar si ya existe
        requests.delete(f"{TOXIPROXY_URL}/{proxy['name']}")
        # Crear proxy
        res = requests.post(TOXIPROXY_URL, json=proxy)
        assert res.status_code == 201, f"No se pudo crear el proxy {proxy['name']}"
    
    yield
    
    # Clean up (Opcional)
    for proxy in proxies:
        requests.delete(f"{TOXIPROXY_URL}/{proxy['name']}")

def reset_toxics(proxy_name):
    """Elimina todos los 'toxics' (anomalías de red) de un proxy."""
    res = requests.get(f"{TOXIPROXY_URL}/{proxy_name}/toxics")
    if res.status_code == 200:
        for toxic in res.json():
            requests.delete(f"{TOXIPROXY_URL}/{proxy_name}/toxics/{toxic['name']}")

def add_latency(proxy_name, latency_ms, jitter_ms=0):
    """Añade un retardo de red a la conexión hacia el upstream."""
    toxic = {
        "name": f"latency_{proxy_name}",
        "type": "latency",
        "stream": "upstream",
        "attributes": {
            "latency": latency_ms,
            "jitter": jitter_ms
        }
    }
    res = requests.post(f"{TOXIPROXY_URL}/{proxy_name}/toxics", json=toxic)
    res.raise_for_status()

# -----------------------------------------------------------------------------
# Test Data
# -----------------------------------------------------------------------------

def get_dummy_pdf():
    # PDF de prueba básico de 1 página
    return b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n189\n%%EOF"

def get_dummy_base64_image():
    # Pixel transparente PNG 1x1
    return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=="

# -----------------------------------------------------------------------------
# Integración: Happy Path
# -----------------------------------------------------------------------------

def test_flatten_e2e_happy_path():
    """
    E2E Happy Path: Envío de payload JSON real con PDF.
    Verifica procesamiento exitoso y conexión al TSA.
    """
    reset_toxics("digicert_proxy")
    
    elements = [{
        "tipo": "texto",
        "valor": "Prueba de Integración E2E",
        "x": 50, "y": 50, "width": 200, "height": 30,
        "pagina": 1
    }]
    
    files = {
        "file": ("dummy.pdf", get_dummy_pdf(), "application/pdf")
    }
    data = {
        "elements": json.dumps(elements),
        "document_id": "E2E-TEST-100"
    }
    
    response = requests.post(f"{API_URL}/flatten", files=files, data=data, headers=HEADERS)
    
    # Comprobar que completó con éxito (200 OK)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/pdf"
    assert len(response.content) > 0

# -----------------------------------------------------------------------------
# Integración: Caos de Red (Timeouts)
# -----------------------------------------------------------------------------

def test_flatten_tsa_timeout():
    """
    Caos en la Red: Toxiproxy añade un retraso masivo simulando que el TSA está caído o sobrecargado.
    El microservicio debe manejar el Timeout (5 s) sin quedarse colgado. Con TSA_POLICY=strict (compose de
    pruebas) no sella sin sello de tiempo: responde 503 y el documento puede firmarse más tarde.
    """
    # La TSA configurada es DigiCert (TSA_URL en docker-compose.test.yml)
    reset_toxics("digicert_proxy")
    # Añadimos 10 segundos de latencia, pero la API tiene timeout=5, debería abortar rápido.
    add_latency("digicert_proxy", latency_ms=10000)
    
    elements = [{
        "tipo": "checkbox",
        "valor": "true",
        "x": 50, "y": 50, "width": 20, "height": 20,
        "pagina": 1
    }]
    
    files = {
        "file": ("dummy.pdf", get_dummy_pdf(), "application/pdf")
    }
    data = {
        "elements": json.dumps(elements),
        "document_id": "E2E-TEST-TIMEOUT"
    }
    
    start_time = time.time()
    response = requests.post(f"{API_URL}/flatten", files=files, data=data, headers=HEADERS)
    elapsed_time = time.time() - start_time
    
    # El sistema no debió quedarse colgado 10 segundos, sino fallar al alcanzar el timeout interno (~5s)
    assert elapsed_time < 8.0, "La API se quedó bloqueada en el TSA (Timeout Mitigation falló)"
    assert response.status_code == 503

    reset_toxics("digicert_proxy")

# -----------------------------------------------------------------------------
# Integración: I/O Catastrófico
# -----------------------------------------------------------------------------

def test_sign_io_catastrophic_corrupt_pdf():
    """
    I/O Catastrófico: Simula un payload que dice ser PDF pero son bytes de basura.
    Verifica que la app no colapse al leer el PDF (pypdf) o al sellarlo (pyHanko).
    """
    files = {
        "file": ("basura.pdf", b"\x00\xFF\x01\x02"*1000, "application/pdf")
    }
    data = {
        "elements": "[]",
        "document_id": "E2E-TEST-CORRUPT"
    }
    
    response = requests.post(f"{API_URL}/flatten", files=files, data=data, headers=HEADERS)
    
    # La API debe responder 422 Unprocessable Entity
    assert response.status_code == 422

def test_flatten_io_catastrophic_payload_too_large():
    """
    I/O Catastrófico: Simula una Zip Bomb de gran tamaño para probar los límites
    implementados en la auditoría SAST.
    """
    files = {
        # Creamos en memoria un archivo de 16MB de ceros (supera límite de 15MB)
        "file": ("huge.pdf", b"\x00" * (16 * 1024 * 1024), "application/pdf")
    }
    data = {
        "elements": "[]",
        "document_id": "E2E-TEST-HUGE"
    }
    
    response = requests.post(f"{API_URL}/flatten", files=files, data=data, headers=HEADERS)
    
    # Debe abortar con 413 Payload Too Large
    assert response.status_code == 413
