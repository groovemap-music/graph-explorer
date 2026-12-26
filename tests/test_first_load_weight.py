"""The first page load stays light: compressed, cached, and without what no pane has asked for yet."""

import hashlib
import json
import re
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.responses import PlainTextResponse

from explore import explore as service
from explore.static_cache import CACHE_CONTROL, StaticCacheMiddleware


STATIC = Path(service.__file__).parent / "static"
FONTS = Path(service.__file__).parent / "fonts" / "material-symbols"
INDEX = (STATIC / "index.html").read_text(encoding="utf-8")


@pytest.fixture
def client() -> TestClient:
    with patch.object(service, "HealthServer") as health_server:
        health_server.return_value = MagicMock()
        with TestClient(service.app, raise_server_exceptions=False) as test_client:
            yield test_client


@pytest.mark.parametrize("path", ["/", "/js/app.js", "/css/styles.css"])
def test_text_assets_are_compressed_for_a_browser_that_accepts_it(client: TestClient, path: str) -> None:
    response = client.get(path, headers={"Accept-Encoding": "gzip, br"})
    assert response.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in response.headers["vary"].lower()


def test_a_client_that_does_not_ask_for_compression_gets_the_plain_body(client: TestClient) -> None:
    response = client.get("/js/app.js", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in response.headers


def test_brand_assets_are_cacheable(client: TestClient) -> None:
    response = client.get("/brand/tokens.css")
    assert response.status_code == 200
    assert response.headers["cache-control"] == CACHE_CONTROL


def test_vendor_assets_are_cacheable() -> None:
    # The vendor directory is built with the image and is not in the source tree: use the same
    # middleware around a stand-in for it.
    app = FastAPI()
    app.add_middleware(StaticCacheMiddleware)

    @app.get("/vendor/plotly.min.js")
    def vendor() -> PlainTextResponse:
        return PlainTextResponse("x")

    @app.get("/vendor/missing")
    def missing() -> PlainTextResponse:
        return PlainTextResponse("no", status_code=404)

    @app.get("/api/thing")
    def api() -> PlainTextResponse:
        return PlainTextResponse("x")

    @app.get("/brand/set")
    def already_set() -> PlainTextResponse:
        return PlainTextResponse("x", headers={"Cache-Control": "no-store"})

    test_client = TestClient(app)
    assert test_client.get("/vendor/plotly.min.js").headers["cache-control"] == CACHE_CONTROL
    assert "cache-control" not in test_client.get("/vendor/missing").headers
    assert "cache-control" not in test_client.get("/api/thing").headers
    assert test_client.get("/brand/set").headers["cache-control"] == "no-store"


def test_pages_and_api_are_not_given_a_long_cache(client: TestClient) -> None:
    assert "max-age=86400" not in client.get("/").headers.get("cache-control", "")
    assert "max-age=86400" not in client.get("/health").headers.get("cache-control", "")


def test_plotly_is_not_loaded_by_the_page() -> None:
    # It is 4.8 MB: ChartTheme.whenPlotly loads it when the first chart is drawn.
    assert "vendor/plotly.min.js" not in INDEX
    assert "vendor/plotly.min.js" in (STATIC / "js" / "chart-theme.js").read_text(encoding="utf-8")


_IMPORT = re.compile(r"""^\s*(?:import|export)\s[^;]*?\sfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]""", re.MULTILINE)


def _static_imports(module: str, seen: set[str]) -> None:
    if module in seen:
        return
    seen.add(module)
    source = (STATIC / "js" / module).read_text(encoding="utf-8")
    for match in _IMPORT.finditer(source):
        target = match.group(1) or match.group(2)
        if target.startswith("./"):
            _static_imports(target[2:], seen)
        else:
            seen.add(target)


def test_three_is_not_reachable_from_the_scripts_the_page_loads() -> None:
    reached: set[str] = set()
    for src in re.findall(r'<script type="module" src="js/([^"]+)"', INDEX):
        _static_imports(src, reached)
    assert "three" not in reached
    assert "strata-renderer.js" not in reached
    assert "strata-atlas-renderer.js" not in reached


# --- the icon font -------------------------------------------------------------------------------

_ICON_TEXT = re.compile(r"""material-symbols-outlined[^"'>]*["'][^>]*>\s*([a-z][a-z0-9_]*)\s*<""")
_ICON_ASSIGNMENT = re.compile(r"""\.textContent\s*=\s*['"]([a-z][a-z0-9_]*)['"]""")


def test_the_icon_font_is_the_subset_and_covers_every_icon_the_page_names() -> None:
    manifest = json.loads((FONTS / "subset.json").read_text(encoding="utf-8"))
    font = FONTS / manifest["font"]
    assert font.stat().st_size < 400_000, "the 4 MB full font was committed, not the subset"

    assert hashlib.sha256(font.read_bytes()).hexdigest() == manifest["sha256"], "run scripts/subset-icons.py"

    named = set(_ICON_TEXT.findall(INDEX))
    assert len(named) > 40
    # Icons the scripts set on a span: only these two files do it for a Material Symbol.
    for script in ("settings.js", "app.js"):
        named.update(_ICON_ASSIGNMENT.findall((STATIC / "js" / script).read_text(encoding="utf-8")))
    missing = sorted(named - set(manifest["icons"]))
    assert not missing, f"icons the UI uses that the font subset lacks (run scripts/subset-icons.py): {missing}"


def test_the_icon_subset_is_cut_from_the_pinned_package_version() -> None:
    # The build pairs the package's outlined.css with the committed subset, so a material-symbols
    # bump must re-run scripts/subset-icons.py or the page ships glyphs from the old release.
    manifest = json.loads((FONTS / "subset.json").read_text(encoding="utf-8"))
    package = json.loads((Path(service.__file__).parent / "package.json").read_text(encoding="utf-8"))
    pinned = package["dependencies"]["material-symbols"]
    assert manifest["source"]["version"] == pinned, f"material-symbols is {pinned}: run scripts/subset-icons.py"


def test_the_web_build_ships_the_subset_not_the_package_font() -> None:
    build = (Path(service.__file__).parent.parent / "scripts" / "build-web-assets.sh").read_text(encoding="utf-8")
    assert "explore/fonts/material-symbols/material-symbols-outlined.woff2" in build
    assert "node_modules/material-symbols/material-symbols-outlined.woff2" not in build
