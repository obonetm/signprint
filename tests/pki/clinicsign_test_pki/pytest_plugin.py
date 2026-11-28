"""Fixtures de pytest de la PKI de prueba (SOLO PRUEBAS).

Uso desde un conftest.py (ver python-pdf-engine/tests/conftest.py):

    sys.path.insert(0, "<repo>/tests/pki")
    from clinicsign_test_pki.pytest_plugin import shared_pki, pki_services, ...  # noqa: F401
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from .loader import SharedPki
from .services import PkiServices


@pytest.fixture(scope="session")
def shared_pki() -> SharedPki:
    """La PKI de tests/pki/generated/."""
    return SharedPki()


@pytest.fixture(scope="session")
def pki_services(shared_pki: SharedPki) -> Iterator[PkiServices]:
    """TSA, OCSP y caIssuers por HTTP en 127.0.0.1 durante toda la sesión."""
    with PkiServices(shared_pki) as services:
        yield services


@pytest.fixture(scope="session")
def pki_seal_signer(shared_pki: SharedPki) -> Any:
    """Firmante pyHanko del sello de departamento, con su cadena."""
    return shared_pki.signer("department-seal")


@pytest.fixture(scope="session")
def pki_timestamper(shared_pki: SharedPki) -> Any:
    """TSA RFC 3161 en proceso (pyHanko DummyTimeStamper) con el certificado `tsa`."""
    return shared_pki.timestamper()


@pytest.fixture(scope="session")
def pki_trust_roots_file(shared_pki: SharedPki) -> Path:
    """Ruta de trust-roots.pem (la raíz de prueba)."""
    return shared_pki.trust_roots_path
