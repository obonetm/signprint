"""TSA RFC 3161 local con latencia añadida, para las pruebas de carga (SOLO PRUEBAS, sin validez legal).

Reutiliza la TSA de la PKI compartida (tests/pki, T-00.3) por HTTPS y le suma una espera fija antes de cada
respuesta, para simular una TSA lenta (objetivo del plan: «TSA simulada con 300 ms de latencia»). Nunca llama a
una TSA real: el único servidor es el que arranca este proceso en 127.0.0.1.

Además deja en el directorio de ejecución:
  - tsa_url                 URL HTTPS de la TSA simulada (para TSA_URL del motor); su presencia indica «listo»
  - engine-seal.p12         certificado de sellado `department-seal` de la PKI de prueba (para ENGINE_CERT_FILE);
                            su contraseña llega por la variable LOAD_ENGINE_CERT_PASSWORD (efímera, la fija run.sh)
  - tsa-stats.json          al terminar (SIGTERM/SIGINT): peticiones atendidas y tiempo de servicio

Uso (lo lanza run.sh; hace falta el entorno Python del motor: pyHanko y cryptography):
    python tools/tsa_simulada.py --run-dir /tmp/clinicsign-load --latency-ms 300
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tests" / "pki"))

from clinicsign_test_pki.loader import SharedPki  # noqa: E402
from clinicsign_test_pki.services import PkiServices  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--run-dir", required=True, type=Path, help="directorio de ejecución (fuera del repositorio)")
    parser.add_argument("--latency-ms", type=int, default=300, help="latencia añadida a cada respuesta (por defecto 300)")
    args = parser.parse_args()
    if args.latency_ms < 0:
        parser.error("--latency-ms no puede ser negativo")

    password = os.environ.get("LOAD_ENGINE_CERT_PASSWORD", "")
    if not password:
        print("Falta LOAD_ENGINE_CERT_PASSWORD (contraseña efímera del .p12 de sellado).", file=sys.stderr)
        return 2
    args.run_dir.mkdir(parents=True, exist_ok=True)

    pki = SharedPki()
    services = PkiServices(pki, tls=True)

    # La latencia se añade ANTES de firmar el sello: así el cliente la nota como la de una TSA remota lenta
    # y las peticiones concurrentes esperan en paralelo (el servidor es multihilo), no una detrás de otra.
    real_request = services.timestamper.request_tsa_response
    lock = threading.Lock()
    served: list[float] = []

    def delayed(ts_request):  # type: ignore[no-untyped-def]
        started = time.perf_counter()
        time.sleep(args.latency_ms / 1000)
        response = real_request(ts_request)
        with lock:
            served.append((time.perf_counter() - started) * 1000)
        return response

    services.timestamper.request_tsa_response = delayed  # type: ignore[method-assign]
    services.start()

    seal = args.run_dir / "engine-seal.p12"
    seal.write_bytes(pki.pkcs12("department-seal", password))
    seal.chmod(0o600)
    tmp = args.run_dir / "tsa_url.tmp"
    tmp.write_text(services.tsa_url, encoding="utf-8")
    tmp.replace(args.run_dir / "tsa_url")
    print(f"TSA simulada en {services.tsa_url} con {args.latency_ms} ms de latencia añadida", flush=True)

    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    stop.wait()

    services.stop()
    with lock:
        times = sorted(served)
    stats = {
        "latencyMsAdded": args.latency_ms,
        "requests": len(times),
        "serviceTimeMs": {
            "min": round(times[0], 1) if times else None,
            "p50": round(times[len(times) // 2], 1) if times else None,
            "max": round(times[-1], 1) if times else None,
        },
    }
    (args.run_dir / "tsa-stats.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print(json.dumps(stats), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
