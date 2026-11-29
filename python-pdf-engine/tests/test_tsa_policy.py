"""L7 · Política ante la caída de la TSA (TSA_POLICY=strict|fallback)."""

import json
from unittest.mock import patch

import pytest

import main
from settings import DEFAULT_TSA_POLICY, parse_tsa_policy, resolve_tsa_policy

ELEMENTS = json.dumps([{"tipo": "texto", "valor": "Dr. Prueba", "x": 10, "y": 10, "pagina": 1}])


@pytest.fixture
def tsa_caida(monkeypatch):
    """TSA activada pero inalcanzable (puerto cerrado en local): la petición real de pyHanko falla."""
    monkeypatch.setenv("ENABLE_TSA", "true")
    monkeypatch.setenv("TSA_URL", "https://127.0.0.1:9/tsa")


def flatten(client, pdf_bytes, **data):
    return client.post(
        "/api/pdf/flatten",
        files={"file": ("t.pdf", pdf_bytes, "application/pdf")},
        data={"elements": ELEMENTS, "document_id": "doc-tsa", **data},
    )


class TestConfiguracion:
    def test_por_defecto_strict(self):
        """ADR-0002/0010: sin TSA no se entrega el documento (queda pendiente de sello)."""
        assert DEFAULT_TSA_POLICY == "strict"
        assert resolve_tsa_policy({}) == "strict"
        assert resolve_tsa_policy({"TSA_POLICY": "  "}) == "strict"

    def test_valores_validos_sin_distinguir_mayusculas(self):
        assert resolve_tsa_policy({"TSA_POLICY": "STRICT"}) == "strict"
        assert resolve_tsa_policy({"TSA_POLICY": "fallback"}) == "fallback"

    def test_valor_desconocido_aborta_el_arranque(self):
        with pytest.raises(RuntimeError, match="TSA_POLICY"):
            resolve_tsa_policy({"TSA_POLICY": "lenient"})

    def test_parse_devuelve_none_si_no_es_valida(self):
        assert parse_tsa_policy("otro") is None
        assert parse_tsa_policy(None) is None


class TestSelladoConTsaCaida:
    def test_fallback_sella_sin_sello_de_tiempo_y_lo_indica(self, test_client, valid_pdf_bytes, dev_signer, tsa_caida):
        with patch("main.pades_signer", dev_signer):
            res = flatten(test_client, valid_pdf_bytes, tsa_policy="fallback")
        assert res.status_code == 200
        assert b"/ByteRange" in res.content
        assert res.headers["X-Timestamp-Status"] == "unavailable"

    def test_strict_responde_503_y_no_devuelve_pdf(self, test_client, valid_pdf_bytes, dev_signer, tsa_caida):
        with patch("main.pades_signer", dev_signer):
            res = flatten(test_client, valid_pdf_bytes, tsa_policy="strict")
        assert res.status_code == 503
        detail = res.json()["detail"]
        # ADR-0010: código propio para que el backend deje el documento pendiente de sello
        assert (detail["type"], detail["code"]) == ("/errors/tsa-unavailable", "TSA_UNAVAILABLE")
        assert "TSA" in detail["message"]
        assert b"%PDF" not in res.content

    def test_sin_politica_en_la_peticion_se_usa_la_del_motor(self, test_client, valid_pdf_bytes, dev_signer, tsa_caida):
        with patch("main.pades_signer", dev_signer), patch("main.TSA_POLICY", "strict"):
            assert flatten(test_client, valid_pdf_bytes).status_code == 503
        with patch("main.pades_signer", dev_signer), patch("main.TSA_POLICY", "fallback"):
            res = flatten(test_client, valid_pdf_bytes)
        assert res.status_code == 200
        assert res.headers["X-Timestamp-Status"] == "unavailable"

    def test_politica_invalida_en_la_peticion_es_422(self, test_client, valid_pdf_bytes, dev_signer):
        with patch("main.pades_signer", dev_signer):
            res = flatten(test_client, valid_pdf_bytes, tsa_policy="a-veces")
        assert res.status_code == 422

    def test_sign_aplica_la_misma_politica(self, test_client, valid_pdf_bytes, dev_signer, tsa_caida):
        with patch("main.pades_signer", dev_signer):
            strict = test_client.post("/api/pdf/sign", files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf")}, data={"tsa_policy": "strict"})
            fallback = test_client.post("/api/pdf/sign", files={"file": ("t.pdf", valid_pdf_bytes, "application/pdf")}, data={"tsa_policy": "fallback"})
        assert strict.status_code == 503
        assert fallback.status_code == 200
        assert fallback.headers["X-Timestamp-Status"] == "unavailable"


class TestEstadoDelSello:
    def test_tsa_desactivada_lo_indica(self, test_client, valid_pdf_bytes, dev_signer, monkeypatch):
        monkeypatch.setenv("ENABLE_TSA", "false")
        with patch("main.pades_signer", dev_signer):
            res = flatten(test_client, valid_pdf_bytes)
        assert res.status_code == 200
        assert res.headers["X-Timestamp-Status"] == "disabled"

    def test_con_tsa_que_responde_el_estado_es_stamped(self, valid_pdf_bytes, dev_signer, monkeypatch):
        """Sin red: se sustituye la firma real para comprobar solo la decisión del estado."""
        monkeypatch.setenv("ENABLE_TSA", "true")
        monkeypatch.setenv("TSA_URLS", "https://tsa.example/a")
        firmado = b"%PDF-1.7 /ByteRange [0 1 2 3]"
        with patch("main._sign", return_value=firmado) as sign, patch("main.validate_sealed", return_value={"ok": True}):
            out, status = main.seal_pdf_with_status(main.io.BytesIO(valid_pdf_bytes), dev_signer, tsa_policy="strict")
        assert (out, status) == (firmado, "stamped")
        assert sign.call_args.args[2] is not None  # se pidió sello de tiempo

    def test_un_error_que_no_es_de_la_tsa_no_se_disfraza_de_fallback(self, valid_pdf_bytes, dev_signer, monkeypatch):
        """Con 'fallback', un fallo del certificado o del PDF sigue siendo 500: solo la TSA activa el reintento."""
        monkeypatch.setenv("ENABLE_TSA", "true")
        monkeypatch.setenv("TSA_URLS", "https://tsa.example/a")
        with patch("main._sign", side_effect=ValueError("clave no soportada")) as sign:
            with pytest.raises(main.HTTPException) as err:
                main.seal_pdf_with_status(main.io.BytesIO(valid_pdf_bytes), dev_signer, tsa_policy="fallback")
        assert err.value.status_code == 500
        assert sign.call_count == 1

    def test_detecta_el_fallo_de_la_tsa_aunque_venga_envuelto(self):
        try:
            try:
                raise main.TimestampRequestError("sin respuesta")
            except main.TimestampRequestError as inner:
                raise RuntimeError("envuelto") from inner
        except RuntimeError as outer:
            assert main.is_tsa_failure(outer)
        assert not main.is_tsa_failure(ValueError("otro"))
