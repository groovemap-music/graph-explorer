"""The service sets security headers on every response and the CSP matches the shipped pages."""

import re
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from explore import explore as service
from explore.security_headers import build_csp, inline_script_hashes


STATIC = Path(service.__file__).parent / "static"


@pytest.fixture
def client() -> TestClient:
    with patch.object(service, "HealthServer") as health_server:
        health_server.return_value = MagicMock()
        with TestClient(service.app, raise_server_exceptions=False) as test_client:
            yield test_client


@pytest.mark.parametrize("path", ["/", "/index.html", "/js/app.js", "/health", "/api/unknown", "/nope"])
def test_every_response_carries_the_security_headers(client: TestClient, path: str) -> None:
    response = client.get(path)
    csp = response.headers["content-security-policy"]
    assert "frame-ancestors 'none'" in csp
    assert "default-src 'self'" in csp
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-frame-options"] == "DENY"
    assert response.headers["referrer-policy"]


def test_csp_forbids_arbitrary_inline_and_remote_script() -> None:
    script_src = next(d for d in build_csp([]).split("; ") if d.startswith("script-src"))
    assert "'unsafe-inline'" not in script_src
    assert "http" not in script_src
    assert "object-src 'none'" in build_csp([])


def test_every_inline_script_in_the_pages_is_allowed_by_hash(client: TestClient) -> None:
    hashes = inline_script_hashes(STATIC)
    # index.html: theme bootstrap, import map, Alpine store; the OAuth page: theme bootstrap.
    assert len(hashes) >= 3
    csp = client.get("/").headers["content-security-policy"]
    for value in hashes:
        assert value in csp
    inline = sum(
        1 for page in STATIC.glob("*.html") for m in re.finditer(r"<script([^>]*)>", page.read_text(encoding="utf-8")) if "src=" not in m.group(1)
    )
    assert inline >= len(hashes)
