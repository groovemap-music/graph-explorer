"""A shared link unfurls: the served page carries absolute, configured link-preview tags."""

import struct
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from explore import explore as service
from explore.runtime_config import DEFAULT_PUBLIC_URL, RuntimeConfig


STATIC = Path(service.__file__).parent / "static"


class _Meta(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.tags: dict[str, str] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "meta":
            d = dict(attrs)
            key = d.get("property") or d.get("name")
            if key:
                self.tags[key] = d.get("content") or ""


@pytest.fixture
def client() -> TestClient:
    with patch.object(service, "HealthServer") as health_server:
        health_server.return_value = MagicMock()
        with TestClient(service.app, raise_server_exceptions=False) as test_client:
            yield test_client


def _tags(page: str) -> dict[str, str]:
    parser = _Meta()
    parser.feed(page)
    return parser.tags


@pytest.mark.parametrize("path", ["/", "/index.html"])
def test_served_page_has_every_preview_tag(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    tags = _tags(response.text)
    for key in ("description", "og:title", "og:description", "og:type", "og:url", "og:site_name", "og:image:alt", "twitter:card"):
        assert tags.get(key), key
    assert tags["twitter:card"] == "summary_large_image"
    assert (tags["og:image:width"], tags["og:image:height"]) == ("1200", "630")
    image = tags["og:image"]
    assert image.startswith("https://")
    assert image.endswith(".png")
    assert "__PUBLIC_URL__" not in response.text


def test_origin_comes_from_configuration() -> None:
    page = service.render_index(STATIC, "https://maps.example.test")
    tags = _tags(page)
    assert tags["og:image"] == "https://maps.example.test/social/og-image.png"
    assert tags["og:url"] == "https://maps.example.test/"


def test_public_url_setting() -> None:
    assert RuntimeConfig.from_environment({}).public_url == DEFAULT_PUBLIC_URL
    assert RuntimeConfig.from_environment({"PUBLIC_URL": " https://x.test/ "}).public_url == "https://x.test"


def test_image_is_served_with_declared_size(client: TestClient) -> None:
    png = (STATIC / "social/og-image.png").read_bytes()
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    assert struct.unpack(">II", png[16:24]) == (1200, 630)
    assert client.get("/social/og-image.png").headers["content-type"] == "image/png"


def test_start_warns_once_when_public_url_is_unset() -> None:
    from structlog.testing import capture_logs

    for configured, expected in (({}, 1), ({"PUBLIC_URL": "https://x.example"}, 0)):
        config = RuntimeConfig.from_environment(configured)
        assert config.public_url_configured is bool(configured)
        with (
            patch.object(service, "_runtime_config", config),
            patch.object(service, "HealthServer") as health_server,
            capture_logs() as logs,
            TestClient(service.app) as test_client,
        ):
            health_server.return_value = MagicMock()
            test_client.get("/")
            test_client.get("/")
        warned = [log for log in logs if "PUBLIC_URL is not set" in log["event"]]
        assert len(warned) == expected
