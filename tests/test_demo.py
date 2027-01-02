"""`just demo` lets a visitor see the app work without a reachable catalog-api."""

from __future__ import annotations

import os
import re
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import TYPE_CHECKING
from urllib.parse import quote, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient

from tests import explore_test_app
from tests.explore_test_app import CREDITS_PEOPLE, DEMO_HOST, create_test_app


if TYPE_CHECKING:
    from collections.abc import Generator


ROOT = Path(__file__).parent.parent
README = (ROOT / "README.md").read_text()


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind((DEMO_HOST, 0))
        return int(probe.getsockname()[1])


def test_demo_recipe_serves_the_mock_catalog_on_loopback() -> None:
    justfile = (ROOT / "Justfile").read_text()
    recipe = re.search(r"^demo:.*\n((?:[ \t]+.*\n?)+)", justfile, re.MULTILINE)
    assert recipe is not None, "the Justfile has no `demo` recipe"
    assert "web-build" in justfile.split("demo:", 1)[1].splitlines()[0], "demo must build the page it serves"
    assert "tests.explore_test_app --demo" in recipe.group(1)
    assert DEMO_HOST == "127.0.0.1"


@pytest.fixture(scope="module")
def demo_url() -> Generator[str]:
    """`just demo`, as the recipe starts it, on a free loopback port."""
    port = _free_port()
    proc = subprocess.Popen(  # noqa: S603
        [sys.executable, "-m", "tests.explore_test_app", "--demo", str(port)],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    base = f"http://{DEMO_HOST}:{port}"
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                if httpx.get(f"{base}/api/genre-tree", timeout=2).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            assert time.monotonic() < deadline, "the demo never came up"
            time.sleep(0.2)
        yield base
    finally:
        proc.terminate()
        proc.wait(timeout=15)


def _children(pid: int) -> list[int]:
    found = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True, check=False)  # noqa: S603, S607
    return [int(line) for line in found.stdout.split()]


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _wait_gone(pids: list[int]) -> None:
    for pid in pids:
        for _ in range(100):
            if not _alive(pid):
                break
            time.sleep(0.1)
        assert not _alive(pid), f"child {pid} outlived the demo"


def _reap(proc: subprocess.Popen[bytes], children: list[int]) -> None:
    if proc.poll() is None:
        proc.kill()
        proc.wait()
    for child in children:
        if _alive(child):
            os.kill(child, signal.SIGKILL)


def test_terminating_the_demo_stops_both_of_its_servers(tmp_path: Path) -> None:
    """SIGTERM (what a fixture, a supervisor or `kill` sends) must not orphan the mock catalog and the app."""
    # The demo's output goes to a file, not a pipe: a child left behind would otherwise hold a pipe open and hang the test.
    output = tmp_path / "demo.out"
    port = _free_port()
    with output.open("wb") as stdout:
        proc = subprocess.Popen(  # noqa: S603
            [sys.executable, "-m", "tests.explore_test_app", "--demo", str(port)],
            cwd=ROOT,
            stdin=subprocess.DEVNULL,
            stdout=stdout,
            stderr=subprocess.DEVNULL,
        )
    children: list[int] = []
    try:
        deadline = time.monotonic() + 60
        # The demo prints its URL only after it has started both servers.
        while f"http://{DEMO_HOST}:{port}" not in output.read_text():
            assert proc.poll() is None, "the demo exited before it printed its URL"
            assert time.monotonic() < deadline, "the demo never printed its URL"
            time.sleep(0.1)
        children = _children(proc.pid)
        assert len(children) == 2
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=30)
        _wait_gone(children)
    finally:
        _reap(proc, children)


_SIGTERM_BETWEEN_STARTS = """
import os, signal, subprocess, sys
from tests import explore_test_app

real_popen = subprocess.Popen
started = 0

def popen(*args, **kwargs):
    global started
    started += 1
    if started == 2:
        os.kill(os.getpid(), signal.SIGTERM)  # the second server is about to start
    child = real_popen(*args, **kwargs)
    with open(sys.argv[1], "w") as pidfile:
        pidfile.write(str(child.pid))
    return child

subprocess.Popen = popen
explore_test_app.demo(0)
"""


def test_a_signal_between_the_two_starts_still_stops_the_first_server(tmp_path: Path) -> None:
    pidfile = tmp_path / "first.pid"
    proc = subprocess.Popen(  # noqa: S603
        [sys.executable, "-c", _SIGTERM_BETWEEN_STARTS, str(pidfile)],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    children: list[int] = []
    try:
        proc.wait(timeout=60)
        assert pidfile.exists(), "the first server never started"
        children = [int(pidfile.read_text())]
        _wait_gone(children)
    finally:
        _reap(proc, children)


def test_demo_serves_the_page_through_the_real_app(demo_url: str) -> None:
    page = httpx.get(f"{demo_url}/")
    assert "content-security-policy" in page.headers
    assert page.headers["x-frame-options"] == "DENY"
    assert f'<meta property="og:url" content="{demo_url}/">' in page.text
    assert "__PUBLIC_URL__" not in page.text


def test_demo_accepts_any_sign_in_and_still_needs_both_fields(demo_url: str) -> None:
    for credentials in ({"email": "me@example.com", "password": "hunter2hunter2"}, {"email": "test@example.com", "password": "testpassword"}):
        response = httpx.post(f"{demo_url}/api/auth/login", json=credentials)
        assert response.status_code == 200
        assert response.json()["access_token"]
    assert httpx.post(f"{demo_url}/api/auth/login", json={"email": "me@example.com", "password": ""}).status_code == 401


@pytest.mark.parametrize(("kind", "name"), [("artist", "Kraftwerk"), ("genre", "Electronic"), ("label", "Warp Records")])
def test_each_example_chip_draws_the_entity_it_names(demo_url: str, kind: str, name: str) -> None:
    chips = re.findall(r'data-example-type="(\w+)" data-example-name="([^"]+)"', (ROOT / "explore/static/index.html").read_text())
    assert (kind, name) in chips
    centre = httpx.get(f"{demo_url}/api/explore", params={"name": name, "type": kind}).json()["center"]
    assert centre["name"] == name


def test_every_pane_has_data_through_the_proxy(demo_url: str) -> None:
    """Each route a pane opens on answers 200 with rows. Going through the real proxy also proves each is in the promoted contract."""
    name = next(candidate for candidate, data in CREDITS_PEOPLE.items() if "/" not in candidate and data["connections"])
    person = quote(name, safe="")
    token = httpx.post(f"{demo_url}/api/auth/login", json={"email": "a@b.example", "password": "x"}).json()["access_token"]
    routes = {
        "/api/genre-tree": "genres",
        "/api/insights/top-artists": "items",
        "/api/insights/this-month": "items",
        "/api/insights/data-completeness": "items",
        "/api/insights/label-longevity": "items",
        "/api/insights/genre-trends?genre=Rock": "trends",
        "/api/insights/style-atlas": "genres",
        "/api/credits/autocomplete?q=" + quote(name[:3]): "results",
        "/api/credits/role/Producer/top": "entries",
        f"/api/credits/person/{person}": "credits",
        f"/api/credits/person/{person}/profile": None,
        f"/api/credits/connections/{person}": "connections",
        "/api/trends?name=Warp+Records&type=label": "data",
        "/api/user/collection": None,
        "/api/user/wantlist": None,
    }
    for route, rows in routes.items():
        response = httpx.get(f"{demo_url}{route}", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200, route
        if rows is not None:
            assert response.json()[rows], f"{route} has no {rows}"


def test_demo_upstream_is_loopback_only(monkeypatch: pytest.MonkeyPatch) -> None:
    started: list[dict[str, str]] = []

    class _Process:
        def __init__(self, command: list[str], *, env: dict[str, str] | None = None, **_: object) -> None:
            if env is not None:
                started.append(env)

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def terminate(self) -> None:
            pass

    monkeypatch.setattr(explore_test_app.subprocess, "Popen", _Process)
    explore_test_app.demo(0)
    (environment,) = started
    for key in ("API_BASE_URL", "PUBLIC_URL"):
        assert urlparse(environment[key]).hostname == DEMO_HOST


def test_the_fixture_rules_and_the_shipped_app_do_not_accept_any_sign_in() -> None:
    with TestClient(create_test_app()) as client:
        assert client.post("/api/auth/login", json={"email": "me@example.com", "password": "hunter2hunter2"}).status_code == 401
        assert client.post("/api/auth/login", json={"email": "test@example.com", "password": "testpassword"}).status_code == 200
    # Any-sign-in is a parameter of the test module, set only by `--demo-catalog`. Nothing under explore/ can import it,
    # and no environment variable reaches it.
    for source in (ROOT / "explore").rglob("*.py"):
        text = source.read_text()
        assert "explore_test_app" not in text, source
        assert "accept_any_sign_in" not in text, source
    module = (ROOT / "tests/explore_test_app.py").read_text()
    assert "accept_any_sign_in=True" in module
    assert module.count("accept_any_sign_in=True") == 1
    assert "os.environ" not in module.split("def create_test_app", 1)[1].split("def create_demo_catalog_app", 1)[0]


def test_readme_opens_with_strata_and_atlas_screenshots_that_exist() -> None:
    images = re.findall(r"!\[[^\]]*\]\(([^)]+)\)", README)
    assert images[:2] == ["docs/screenshots/discography-strata.png", "docs/screenshots/genre-atlas.png"]
    assert README.index(images[0]) < README.index("## Quick start")
    for image in images[:2]:
        assert (ROOT / image).stat().st_size > 10_000, f"{image} is missing or empty"


def test_readme_points_to_the_demo_and_the_deployment_repository() -> None:
    assert "just demo" in README
    assert "groovemap-music/deployment" in README
