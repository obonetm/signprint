import pytest
from unittest.mock import MagicMock, patch
from fastapi import HTTPException
from pydantic import ValidationError
import json

from main import (
    decode_base64_image,
    get_scaled_coords,
    inject_firma,
    inject_texto,
    inject_checkbox,
    stamp_audit_footer,
    DrawElement,
    ElementType
)

# -----------------------------------------------------------------------------
# Pruebas para decode_base64_image
# -----------------------------------------------------------------------------

@pytest.mark.parametrize("input_val,expected_bytes", [
    ("data:image/png;base64,aG9sYQ==", b"hola"),
    ("aG9sYQ==", b"hola"),
    ("data:base64,", b""),
    ("", b""),
])
def test_decode_base64_image_happy_path(input_val, expected_bytes):
    """
    Comportamiento validado: Decodifica correctamente data URLs, strings base64 planos, o cadenas vacías.
    Previene: Fallos en el procesamiento si el frontend altera las cabeceras u omite el payload.
    """
    assert decode_base64_image(input_val) == expected_bytes

@pytest.mark.parametrize("invalid_input", [
    "data:image/png;base64",        # Faltan datos después de la coma
    "---invalid_base64---",         # Caracteres no válidos
])
def test_decode_base64_image_chaos(invalid_input):
    """
    Comportamiento validado: Fallo controlado al intentar decodificar basura o formatos corruptos.
    Previene: Excepciones silenciosas o ejecución de código arbitrario (Buffer overflow / Decode errors) 
    al inyectar payloads corruptos.
    """
    with pytest.raises(ValueError):
        decode_base64_image(invalid_input)

# -----------------------------------------------------------------------------
# Pruebas para get_scaled_coords
# -----------------------------------------------------------------------------

def test_get_scaled_coords(mock_page):
    """
    Comportamiento validado: Las coordenadas se escalan proporcionalmente.
    Previene: Elementos dibujados fuera de la página o superpuestos si el backend no respeta
    la resolución base del frontend (800px).
    """
    el = DrawElement(tipo=ElementType.texto, valor="test", x=100, y=200, width=50, height=50)
    x, y, w, h = get_scaled_coords(el, mock_page)
    scale = 595.0 / 800.0
    assert x == 100 * scale
    assert y == 200 * scale
    assert w == 50 * scale
    assert h == 50 * scale

# -----------------------------------------------------------------------------
# Pruebas para Funciones de Inyección (Mutación de Estado)
# -----------------------------------------------------------------------------

def test_inject_firma_valid(mock_page, valid_base64_image):
    """
    Comportamiento validado: Inyección exitosa de la imagen en las coordenadas correctas.
    Previene: Omisión de renderizado de la firma o llamadas incorrectas al motor C de PyMuPDF.
    """
    el = DrawElement(tipo=ElementType.firma, valor=valid_base64_image, x=0, y=0, width=10, height=10)
    inject_firma(mock_page, el)
    mock_page.insert_image.assert_called_once()

def test_inject_firma_invalid_base64(mock_page):
    """
    Comportamiento validado: Rechaza firmemente una firma con payload corrupto devolviendo HTTPException 422.
    Previene: Crashes internos (C-level errors en PyMuPDF) si intenta parsear una imagen corrupta.
    """
    el = DrawElement(tipo=ElementType.firma, valor="---invalid_base64---", x=0, y=0)
    with pytest.raises(HTTPException) as exc:
        inject_firma(mock_page, el)
    assert exc.value.status_code == 422

@pytest.mark.parametrize("checkbox_val,should_draw_tick", [
    ("true", True),
    ("1", True),
    ("yes", True),
    ("x", True),
    ("false", False),
    ("0", False),
    ("unknown", False)
])
def test_inject_checkbox(mock_page, checkbox_val, should_draw_tick):
    """
    Comportamiento validado: Solo los valores truthy ('true', '1', 'yes', 'x') dibujan la cruz.
    Previene: Lógica errónea de validación de booleanos en strings, fallos por case sensitivity.
    """
    el = DrawElement(tipo=ElementType.checkbox, valor=checkbox_val, x=10, y=10)
    inject_checkbox(mock_page, el)
    
    mock_page.draw_rect.assert_called_once()
    if should_draw_tick:
        assert mock_page.draw_line.call_count == 2
    else:
        assert mock_page.draw_line.call_count == 0

def test_stamp_audit_footer(mock_page):
    """
    Comportamiento validado: Añade el texto inmutable (Timestamp y Document ID) al pie de cada página.
    Previene: Ausencia de trazabilidad forense en los documentos firmados.
    """
    stamp_audit_footer(mock_page, "DOC-123", "2026-08-12T10:00:00Z")
    mock_page.insert_text.assert_called_once()

# -----------------------------------------------------------------------------
# Pruebas de Pydantic Model (DrawElement) y Edge Cases (Chaos)
# -----------------------------------------------------------------------------

@pytest.mark.parametrize("payload", [
    {"tipo": "texto", "valor": "", "x": 10, "y": 10},               # Vacío
    {"tipo": "texto", "valor": "   ", "x": 10, "y": 10},            # Espacios
    {"tipo": "inexistente", "valor": "test", "x": 10, "y": 10},     # Tipo inválido
    {"tipo": "texto", "valor": "test", "x": -10, "y": 10},          # x negativo (fuera de plano)
])
def test_drawelement_chaos_validation(payload):
    """
    Comportamiento validado: Rechaza configuraciones maliciosas o imposibles de elementos.
    Previene: Corrupción de base de datos o fallos al inyectar por coordenadas negativas / strings nulos.
    """
    with pytest.raises(ValidationError):
        DrawElement(**payload)

# -----------------------------------------------------------------------------
# Pruebas de Integración (Endpoint API)
# -----------------------------------------------------------------------------

def test_api_flatten_pdf_happy_path(test_client, valid_pdf_bytes, valid_base64_image, dev_signer):
    """
    Comportamiento validado: El endpoint procesa correctamente un PDF y una lista de elementos.
    Previene: Fallos en el pipeline global o caídas de integración entre FastAPI y PyMuPDF.
    """
    elements = [
        {"tipo": "texto", "valor": "Test string", "x": 10, "y": 10, "pagina": 1},
        {"tipo": "firma", "valor": f"data:image/png;base64,{valid_base64_image}", "x": 100, "y": 100, "pagina": 1}
    ]
    
    # Mockear la firma PAdES
    with patch("main.pades_signer", dev_signer):
        response = test_client.post(
            "/api/pdf/flatten",
            data={
                "elements": json.dumps(elements),
                "documentId": "TEST-123"
            },
            files={"file": ("test.pdf", valid_pdf_bytes, "application/pdf")}
        )
        assert response.status_code == 200
        assert response.headers["content-type"] == "application/pdf"
        assert len(response.content) > 0

def test_api_flatten_pdf_malformed_json(test_client, valid_pdf_bytes):
    """
    Comportamiento validado: El endpoint rechaza JSON corrupto en el form-data.
    Previene: 500 Internal Server Error al parsear el form-data de elements.
    """
    response = test_client.post(
        "/api/pdf/flatten",
        data={
            "elements": "{ bad json ]",
            "documentId": "TEST-123"
        },
        files={"file": ("test.pdf", valid_pdf_bytes, "application/pdf")}
    )
    assert response.status_code == 422


def test_api_flatten_pdf_rejects_elements_out_of_page_range(test_client, valid_pdf_bytes, valid_base64_image, dev_signer):
    """
    Comportamiento validado: un elemento que apunta a una página inexistente devuelve 422.
    Previene: sellar como firmado un documento al que se le descartó en silencio una firma.
    """
    elements = [
        {"tipo": "texto", "valor": "ok", "x": 10, "y": 10, "pagina": 1},
        {"tipo": "firma", "valor": f"data:image/png;base64,{valid_base64_image}", "x": 10, "y": 50, "pagina": 99},
    ]
    with patch("main.pades_signer", dev_signer):
        response = test_client.post(
            "/api/pdf/flatten",
            files={"file": ("test.pdf", valid_pdf_bytes, "application/pdf")},
            data={"elements": json.dumps(elements), "document_id": "doc-oor"},
        )
    assert response.status_code == 422
    assert "página 99" in response.json()["detail"]


def test_api_flatten_embeds_biometric_vector_as_attachment(test_client, valid_pdf_bytes, dev_signer):
    """
    Comportamiento validado: el vector biométrico cifrado viaja dentro del PDF sellado como adjunto.
    Previene: que embfile_add falle (keyword incorrecto) y el PDF salga sin el vector, solo con un aviso en el log.
    """
    import pymupdf as fitz
    vector = "eyJrZXlJZCI6ImFiYyJ9"  # contenido opaco: el motor no lo interpreta
    with patch("main.pades_signer", dev_signer):
        response = test_client.post(
            "/api/pdf/flatten",
            files={"file": ("test.pdf", valid_pdf_bytes, "application/pdf")},
            data={"elements": "[]", "document_id": "DOC-BIO", "encrypted_vector": vector},
        )
    assert response.status_code == 200
    out = fitz.open(stream=response.content, filetype="pdf")
    assert out.embfile_names() == ["biometric_data"]
    assert out.embfile_get("biometric_data") == vector.encode("utf-8")


def test_api_flatten_fails_if_biometric_vector_cannot_be_embedded(test_client, valid_pdf_bytes, dev_signer):
    """Si el vector no se puede adjuntar la firma se rechaza (500), no se sella un PDF incompleto."""
    import pymupdf as fitz
    with patch("main.pades_signer", dev_signer), patch.object(fitz.Document, "embfile_add", side_effect=RuntimeError("boom")):
        response = test_client.post(
            "/api/pdf/flatten",
            files={"file": ("test.pdf", valid_pdf_bytes, "application/pdf")},
            data={"elements": "[]", "document_id": "DOC-BIO2", "encrypted_vector": "abc"},
        )
    assert response.status_code == 500
    assert "vector biométrico" in response.json()["detail"]
