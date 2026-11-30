"""TSA RFC 3161 y respondedor OCSP RFC 6960 de prueba, en proceso (SOLO PRUEBAS).

`PkiServices` levanta un servidor HTTP (o HTTPS con el certificado `tls-server`) de la biblioteca estándar en
127.0.0.1 y un puerto libre:

    POST /tsa              application/timestamp-query → application/timestamp-reply (pyHanko DummyTimeStamper)
    POST /ocsp/<ca>        application/ocsp-request    → application/ocsp-response   (cryptography.x509.ocsp)
    GET  /certs/<ca>.cer   certificado DER de la CA (caIssuers de la AIA)

Las URL de AIA de los certificados (http://pki.clinicsign.test/...) se redirigen aquí con `url_for()` o con
`fetcher_backend()` (para pyHanko). Cualquier otra URL se rechaza: los tests nunca salen a servicios reales.

Ni la firma del sello de tiempo ni la de las respuestas OCSP se implementan aquí: las hacen pyHanko y
cryptography. Este módulo solo enruta peticiones y decide el estado de cada certificado según el manifiesto.
"""

from __future__ import annotations

import asyncio
import base64
import datetime as dt
import hmac
import os
import ssl
import sys
import threading
import urllib.error
import urllib.request
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Self

import requests
from asn1crypto import tsp
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.x509 import ocsp

from . import spec
from .loader import SharedPki

MAX_REQUEST_BYTES = 64 * 1024
OCSP_VALIDITY = dt.timedelta(days=1)


class OcspResponder:
    """Decide y firma respuestas OCSP para las CA de la PKI de prueba."""

    def __init__(self, pki: SharedPki) -> None:
        self.pki = pki

    @staticmethod
    def _unsuccessful(status: ocsp.OCSPResponseStatus) -> bytes:
        return ocsp.OCSPResponseBuilder.build_unsuccessful(status).public_bytes(serialization.Encoding.DER)

    def _signer_for(self, issuer: str) -> str:
        """RFC 6960 §4.2.2.2: la propia CA o un respondedor delegado emitido por ella."""
        return spec.BY_NAME[issuer].ocsp_signer or issuer

    def respond(self, issuer: str, der_request: bytes, now: dt.datetime | None = None) -> bytes:
        if issuer not in self.pki.names or not self.pki.manifest["entities"][issuer]["isCa"]:
            return self._unsuccessful(ocsp.OCSPResponseStatus.UNAUTHORIZED)
        try:
            request = ocsp.load_der_ocsp_request(der_request)
        except ValueError:
            return self._unsuccessful(ocsp.OCSPResponseStatus.MALFORMED_REQUEST)

        algorithm = request.hash_algorithm
        issuer_asn1 = self.pki.asn1_cert(issuer)
        if isinstance(algorithm, hashes.SHA1):
            expected = (issuer_asn1.subject.sha1, issuer_asn1.public_key.sha1)
        elif isinstance(algorithm, hashes.SHA256):
            expected = (issuer_asn1.subject.sha256, issuer_asn1.public_key.sha256)
        else:
            return self._unsuccessful(ocsp.OCSPResponseStatus.MALFORMED_REQUEST)
        if (request.issuer_name_hash, request.issuer_key_hash) != expected:
            # La petición es de otra CA: este respondedor no está autorizado a contestarla
            return self._unsuccessful(ocsp.OCSPResponseStatus.UNAUTHORIZED)

        this_update = (now or dt.datetime.now(dt.UTC)).replace(microsecond=0)
        next_update = this_update + OCSP_VALIDITY
        subject = next(
            (n for n in self.pki.issued_by(issuer) if self.pki.cert(n).serial_number == request.serial_number), None
        )
        builder = ocsp.OCSPResponseBuilder()
        if subject is None:
            builder = builder.add_response_by_hash(
                issuer_name_hash=request.issuer_name_hash, issuer_key_hash=request.issuer_key_hash,
                serial_number=request.serial_number, algorithm=algorithm, cert_status=ocsp.OCSPCertStatus.UNKNOWN,
                this_update=this_update, next_update=next_update, revocation_time=None, revocation_reason=None,
            )
        else:
            revocation = self.pki.revocation(subject)
            builder = builder.add_response(
                cert=self.pki.cert(subject), issuer=self.pki.cert(issuer), algorithm=algorithm,
                cert_status=ocsp.OCSPCertStatus.REVOKED if revocation else ocsp.OCSPCertStatus.GOOD,
                this_update=this_update, next_update=next_update,
                revocation_time=revocation.revoked_at if revocation else None,
                revocation_reason=revocation.reason if revocation else None,
            )

        signer = self._signer_for(issuer)
        builder = builder.responder_id(ocsp.OCSPResponderEncoding.HASH, self.pki.cert(signer))
        if signer != issuer:
            builder = builder.certificates([self.pki.cert(signer)])
        try:
            nonce = request.extensions.get_extension_for_class(x509.OCSPNonce).value
            builder = builder.add_extension(nonce, critical=False)
        except x509.ExtensionNotFound:
            pass
        response = builder.sign(self.pki.key(signer), hashes.SHA256())
        return response.public_bytes(serialization.Encoding.DER)


class _Handler(BaseHTTPRequestHandler):
    services: PkiServices  # se fija en la subclase que crea PkiServices.start()

    def log_message(self, format: str, *args: Any) -> None:
        return  # sin ruido en la salida de los tests

    def _reply(self, status: int, body: bytes = b"", content_type: str = "text/plain; charset=utf-8") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self, content_type: str) -> bytes | None:
        if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != content_type:
            self._reply(415, f"Se esperaba {content_type}".encode())
            return None
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_REQUEST_BYTES:
            self._reply(413 if length > 0 else 400, b"Longitud no valida")
            return None
        return self.rfile.read(length)

    def _tsa_authorized(self) -> bool:
        """ADR-0017: la TSA de prueba puede exigir autenticación básica o una cabecera con token (el certificado
        de cliente lo exige ya el TLS: ver PkiServices(require_client_cert=True))."""
        services = self.services
        if services.tsa_basic_auth is not None:
            user, password = services.tsa_basic_auth
            expected = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()
            if not hmac.compare_digest(self.headers.get("Authorization", ""), expected):
                return False
        if services.tsa_header is not None:
            name, value = services.tsa_header
            if not hmac.compare_digest(self.headers.get(name, ""), value):
                return False
        return True

    def do_POST(self) -> None:
        path = self.path.split("?")[0]
        if path == spec.TSA_PATH:
            if not self._tsa_authorized():
                self.services.hits["tsa-unauthorized"] += 1
                self._reply(401, b"Credenciales no validas")
                return
            body = self._body("application/timestamp-query")
            if body is None:
                return
            try:
                ts_request = tsp.TimeStampReq.load(body)
                ts_request.native  # fuerza el análisis completo: un DER corrupto falla aquí  # noqa: B018
            except (ValueError, TypeError):
                self._reply(400, b"TimeStampReq no valido")
                return
            self.services.hits["tsa"] += 1
            answer = self.services.timestamper.request_tsa_response(ts_request).dump()
            self._reply(200, answer, "application/timestamp-reply")
            return
        if path.startswith("/ocsp/"):
            body = self._body("application/ocsp-request")
            if body is None:
                return
            issuer = path[len("/ocsp/"):]
            self.services.hits[f"ocsp/{issuer}"] += 1
            self._reply(200, self.services.ocsp.respond(issuer, body), "application/ocsp-response")
            return
        self._reply(404)

    def do_GET(self) -> None:
        path = self.path.split("?")[0]
        if path.startswith("/certs/") and path.endswith(".cer"):
            name = path[len("/certs/"):-len(".cer")]
            if name in self.services.pki.names and self.services.pki.manifest["entities"][name]["isCa"]:
                self.services.hits[f"certs/{name}"] += 1
                der = self.services.pki.cert(name).public_bytes(serialization.Encoding.DER)
                self._reply(200, der, "application/pkix-cert")
                return
        self._reply(404)


class _Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request: Any, client_address: Any) -> None:
        # Un cliente que cierra la conexión (p. ej. el test de TLS, que solo hace el handshake) no es un error
        if isinstance(sys.exc_info()[1], (ConnectionError, ssl.SSLError)):
            return
        super().handle_error(request, client_address)


class PkiServices:
    """Servidor local con la TSA, el OCSP y los caIssuers de la PKI de prueba. Úselo como gestor de contexto."""

    def __init__(self, pki: SharedPki, *, tls: bool = False, tsa_basic_auth: tuple[str, str] | None = None,
                 tsa_header: tuple[str, str] | None = None, require_client_cert: bool = False) -> None:
        """`tsa_basic_auth` (usuario, contraseña), `tsa_header` (nombre, valor) y `require_client_cert` (TLS mutuo
        con un certificado de la PKI de prueba, p. ej. `agent-client`) hacen que la TSA exija autenticación."""
        if require_client_cert and not tls:
            raise ValueError("require_client_cert exige tls=True")
        self.pki = pki
        self.tls = tls
        self.tsa_basic_auth = tsa_basic_auth
        self.tsa_header = tsa_header
        self.require_client_cert = require_client_cert
        self.ocsp = OcspResponder(pki)
        self.timestamper = pki.timestamper()
        self.hits: Counter[str] = Counter()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._tsa_sessions: list[Any] = []

    # ── Ciclo de vida ───────────────────────────────────────────────────────
    def start(self) -> Self:
        handler = type("PkiHandler", (_Handler,), {"services": self})
        server = _Server(("127.0.0.1", 0), handler)
        if self.tls:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            context.load_cert_chain(self.pki.chain_path("tls-server"), self.pki.key_path("tls-server"))
            if self.require_client_cert:
                context.verify_mode = ssl.CERT_REQUIRED
                context.load_verify_locations(cafile=str(self.pki.trust_roots_path))
            server.socket = context.wrap_socket(server.socket, server_side=True)
        self._server = server
        self._thread = threading.Thread(target=server.serve_forever, name="clinicsign-test-pki", daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5)
        self._server = self._thread = None
        sessions, self._tsa_sessions = self._tsa_sessions, []
        for session in sessions:
            asyncio.run(session.close_all())

    def __enter__(self) -> Self:
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.stop()

    # ── Direcciones ─────────────────────────────────────────────────────────
    @property
    def base_url(self) -> str:
        if self._server is None:
            raise RuntimeError("PkiServices no está en marcha")
        port = self._server.server_address[1]
        return f"{'https' if self.tls else 'http'}://127.0.0.1:{port}"

    @property
    def tsa_url(self) -> str:
        return self.base_url + spec.TSA_PATH

    def url_for(self, aia_url: str) -> str:
        """Traduce una URL de AIA de la PKI de prueba a este servidor. Cualquier otra URL es un error."""
        prefix = self.pki.manifest["aiaBaseUrl"]
        if not aia_url.startswith(prefix + "/"):
            raise ValueError(f"URL fuera de la PKI de prueba (los tests no salen a servicios reales): {aia_url}")
        return self.base_url + aia_url[len(prefix):]

    @property
    def ca_file(self) -> str | None:
        """Archivo de confianza para clientes HTTPS (None en HTTP)."""
        return str(self.pki.trust_roots_path) if self.tls else None

    # ── Clientes ────────────────────────────────────────────────────────────
    def post(self, url: str, body: bytes, content_type: str) -> tuple[int, str, bytes]:
        """POST directo (sin proxies del entorno) al servidor local. Devuelve (estado, content-type, cuerpo)."""
        handlers: list = [urllib.request.ProxyHandler({})]
        if self.tls:
            handlers.append(urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=self.ca_file)))
        opener = urllib.request.build_opener(*handlers)
        request = urllib.request.Request(url, data=body, method="POST", headers={"Content-Type": content_type})
        try:
            with opener.open(request, timeout=10) as res:
                return res.status, res.headers.get("Content-Type", ""), res.read()
        except urllib.error.HTTPError as err:
            return err.code, err.headers.get("Content-Type", ""), err.read()

    def fetch_ocsp(self, name: str, algorithm: hashes.HashAlgorithm | None = None,
                   nonce: bytes | None = None) -> ocsp.OCSPResponse:
        """Consulta por HTTP el estado de `name` en la URL OCSP de su AIA (CertID con SHA-1 por defecto, como
        la mayoría de clientes)."""
        issuer = self.pki.issuer_of(name)
        url = self.pki.ocsp_url(name)
        if issuer is None or url is None:
            raise ValueError(f"'{name}' no tiene URL OCSP")
        builder = ocsp.OCSPRequestBuilder().add_certificate(
            self.pki.cert(name), self.pki.cert(issuer), algorithm or hashes.SHA1()
        )
        builder = builder.add_extension(x509.OCSPNonce(nonce or os.urandom(16)), critical=False)
        der = builder.build().public_bytes(serialization.Encoding.DER)
        status, content_type, body = self.post(self.url_for(url), der, "application/ocsp-request")
        if status != 200 or content_type != "application/ocsp-response":
            raise RuntimeError(f"El OCSP local respondió {status} ({content_type})")
        return ocsp.load_der_ocsp_response(body)

    def pyhanko_http_timestamper(self) -> Any:
        """El cliente TSA de pyHanko que usa el motor (`HTTPTimeStamper`, sobre aiohttp) contra la TSA local.

        En HTTPS confía solo en la raíz de prueba gracias al parámetro público `session` de `HTTPTimeStamper`
        (pyHanko 0.38): se le pasa una `LazySession` cuya `aiohttp.ClientSession` lleva
        `TCPConnector(ssl=ssl.create_default_context(cafile=<raíz de prueba>))`. No sirve construir la
        `ClientSession` aquí: aiohttp 3.14 exige un bucle de asyncio en marcha y `sign_pdf` abre el suyo con
        `asyncio.run`, así que la sesión se crea dentro de ese bucle (ver `_TrustingLazySession`). Sin `session`,
        `HTTPTimeStamper` confía en el bundle de certifi, no en el almacén del sistema ni en esta raíz.
        Las sesiones se cierran en `stop()`."""
        from pyhanko.sign.timestamps import HTTPTimeStamper

        if not self.tls:
            return HTTPTimeStamper(self.tsa_url, timeout=10)
        assert self.ca_file is not None
        session = _trusting_lazy_session(self.ca_file)
        self._tsa_sessions.append(session)
        return HTTPTimeStamper(self.tsa_url, https=True, timeout=10, session=session)

    def timestamper_client(self) -> Any:
        """Cliente TSA (pyHanko TimeStamper) que habla HTTP o HTTPS con la TSA local confiando solo en la raíz de
        prueba. pyHanko construye la petición y comprueba la respuesta (estado, nonce); aquí solo se transporta."""
        from pyhanko.sign.timestamps.api import TimeStamper
        from pyhanko.sign.timestamps.common_utils import TimestampRequestError

        services = self

        class LocalTimeStamper(TimeStamper):
            async def async_request_tsa_response(self, req: tsp.TimeStampReq) -> tsp.TimeStampResp:
                def task() -> tsp.TimeStampResp:
                    try:
                        status, content_type, body = services.post(
                            services.tsa_url, req.dump(), "application/timestamp-query"
                        )
                    except OSError as exc:
                        raise TimestampRequestError("No se pudo contactar con la TSA de prueba") from exc
                    if status != 200 or content_type != "application/timestamp-reply":
                        raise TimestampRequestError(f"La TSA de prueba respondió {status} ({content_type})")
                    return tsp.TimeStampResp.load(body)

                return await asyncio.to_thread(task)

        return LocalTimeStamper()

    def fetcher_backend(self) -> Any:
        """FetcherBackend de pyHanko que resuelve OCSP y caIssuers de la PKI de prueba en este servidor."""
        return _make_fetcher_backend(self)


def _trusting_lazy_session(cafile: str) -> Any:
    """`LazySession` de pyHanko (el tipo que `HTTPTimeStamper` acepta en `session` además de `ClientSession`) que
    crea, dentro del bucle de asyncio en curso, una `aiohttp.ClientSession` que confía solo en `cafile`."""
    import aiohttp
    from pyhanko_certvalidator.fetchers.aiohttp_fetchers.util import LazySession

    class _TrustingLazySession(LazySession):
        def __init__(self) -> None:
            super().__init__()
            self._current: tuple[asyncio.AbstractEventLoop, aiohttp.ClientSession] | None = None
            self._created: list[aiohttp.ClientSession] = []

        def get_session(self) -> aiohttp.ClientSession:
            # Una ClientSession pertenece al bucle que la creó: cada sign_pdf (asyncio.run) necesita la suya.
            loop = asyncio.get_running_loop()
            if self._current is None or self._current[0] is not loop:
                context = ssl.create_default_context(cafile=cafile)
                # force_close: sin conexiones vivas en el pool, la sesión se puede cerrar después en otro bucle
                session = aiohttp.ClientSession(connector=aiohttp.TCPConnector(ssl=context, force_close=True))
                self._current = (loop, session)
                self._created.append(session)
            return self._current[1]

        async def close(self) -> None:
            await self.close_all()

        async def close_all(self) -> None:
            created, self._created, self._current = self._created, [], None
            for session in created:
                await session.close()

    return _TrustingLazySession()


def _make_fetcher_backend(services: PkiServices) -> Any:
    """Backend de descargas para pyhanko-certvalidator: los clientes `requests` de la biblioteca con la URL
    reescrita a este servidor y sin proxies del entorno. Una URL ajena a la PKI de prueba falla."""
    from pyhanko_certvalidator.fetchers.api import FetcherBackend, Fetchers, FetchLimits
    from pyhanko_certvalidator.fetchers.common_utils import FetchBudget
    from pyhanko_certvalidator.fetchers.requests_fetchers.cert_fetch_client import (
        RequestsCertificateFetcher,
    )
    from pyhanko_certvalidator.fetchers.requests_fetchers.crl_client import (
        RequestsCRLFetcher,
    )
    from pyhanko_certvalidator.fetchers.requests_fetchers.ocsp_client import (
        RequestsOCSPFetcher,
    )

    def _send(method: str, url: str, timeout: float, headers: dict, data: bytes | None = None) -> Any:
        def task() -> requests.Response:
            try:
                target = services.url_for(url)
            except ValueError as exc:
                raise requests.RequestException(str(exc)) from exc
            with requests.Session() as session:
                session.trust_env = False  # ni proxies ni CA del entorno
                response = session.request(method, target, data=data, headers=headers, timeout=timeout,
                                           verify=services.ca_file or True)
            if response.status_code != 200:
                raise requests.RequestException(f"status code {response.status_code}")
            return response

        return asyncio.to_thread(task)

    class _Routed:
        # Sustituye los métodos de RequestsFetcherMixin (pyhanko-certvalidator 0.33): mismo contrato
        user_agent: str
        per_request_timeout: float

        def _get(self, url: str, *, acceptable_content_types: Any) -> Any:
            headers = {"Accept": ",".join(acceptable_content_types), "User-Agent": self.user_agent}
            return _send("GET", url, self.per_request_timeout, headers)

        def _post(self, url: str, data: bytes, *, content_type: str, acceptable_content_types: Any) -> Any:
            headers = {"Accept": ",".join(acceptable_content_types), "User-Agent": self.user_agent,
                       "Content-Type": content_type}
            return _send("POST", url, self.per_request_timeout, headers, data)

    class _OCSP(_Routed, RequestsOCSPFetcher):
        pass

    class _CRL(_Routed, RequestsCRLFetcher):
        pass

    class _Certs(_Routed, RequestsCertificateFetcher):
        pass

    class LocalPkiFetcherBackend(FetcherBackend):
        def get_fetchers(self) -> Fetchers:
            budget = FetchBudget(FetchLimits())
            return Fetchers(
                ocsp_fetcher=_OCSP(per_request_timeout=10, budget=budget),
                crl_fetcher=_CRL(per_request_timeout=10, budget=budget),
                cert_fetcher=_Certs(per_request_timeout=10, budget=budget),
            )

    return LocalPkiFetcherBackend()
