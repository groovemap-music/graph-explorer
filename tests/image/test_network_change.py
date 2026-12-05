"""A host network change during page load must not abort the requests of the page under test.

The change is real: a Docker network is created and removed (a bridge gaining and losing an
address) while the page still has requests queued. Only a Linux host shows Chrome that change; on
macOS and Windows, Docker's interfaces live inside its VM. The direct load is the control that
proves the injected change does abort an unprotected page.
"""

from __future__ import annotations

import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING

import pytest
from playwright.sync_api import sync_playwright

from tests.image.relay import relay_origin


if TYPE_CHECKING:
    from collections.abc import Iterator


pytestmark = [
    pytest.mark.image,
    pytest.mark.skipif(sys.platform != "linux", reason="Docker's network changes reach the host's Chrome only on Linux"),
]

# More than Chrome's six connections per host, so some are still waiting when the change lands.
STYLESHEETS = 20
# Longer than Chrome takes to report a network change (about two seconds at most).
DELAY_SECONDS = 4.0


class _SlowServer(ThreadingHTTPServer):
    request_queue_size = 64

    def __init__(self) -> None:
        super().__init__(("127.0.0.1", 0), _SlowHandler)
        self.loading = threading.Event()


class _SlowHandler(BaseHTTPRequestHandler):
    server: _SlowServer

    def do_GET(self) -> None:
        if self.path.endswith(".css"):
            self.server.loading.set()
            time.sleep(DELAY_SECONDS)
            content_type, body = "text/css", b":root{--loaded:1}"
        else:
            links = "".join(f'<link rel="stylesheet" href="/{index}.css">' for index in range(STYLESHEETS))
            content_type, body = "text/html", f"<!doctype html>{links}<p>slow</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def slow_server() -> Iterator[_SlowServer]:
    server = _SlowServer()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def _docker_network(*args: str) -> None:
    subprocess.run(["docker", "network", *args], check=True, capture_output=True, timeout=60)  # noqa: S603, S607


def _load_during_network_change(server: _SlowServer, *, relayed: bool) -> list[str]:
    """Load the slow page while a Docker network comes and goes; return the failed requests."""
    origin = f"http://127.0.0.1:{server.server_port}"
    name = f"graph-explorer-netchange-{uuid.uuid4().hex[:8]}"

    def change_network() -> None:
        if not server.loading.wait(timeout=30):
            return
        _docker_network("create", name)
        time.sleep(DELAY_SECONDS)
        _docker_network("rm", name)

    changer = threading.Thread(target=change_network)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context()
        if relayed:
            relay_origin(context, origin)
        page = context.new_page()
        failures: list[str] = []
        page.on("requestfailed", lambda request: failures.append(str(request.failure)))
        changer.start()
        try:
            page.goto(origin, wait_until="load", timeout=60_000)
        finally:
            changer.join()
            subprocess.run(["docker", "network", "rm", name], capture_output=True, check=False)  # noqa: S603, S607
        browser.close()
    return failures


def test_network_change_aborts_an_unrelayed_page(slow_server: _SlowServer) -> None:
    assert "net::ERR_NETWORK_CHANGED" in _load_during_network_change(slow_server, relayed=False)


def test_network_change_does_not_abort_a_relayed_page(slow_server: _SlowServer) -> None:
    assert _load_during_network_change(slow_server, relayed=True) == []
