"""Focused tests for proxy construction boundaries."""

import httpx
import pytest
from starlette.requests import Request

from explore.proxy_transport import (
    build_upstream_request,
    encode_path,
    forwarded_headers,
    has_dot_segment,
    is_within_upstream_api,
    response_headers,
)
from explore.runtime_config import RuntimeConfig


def _request(*, query: bytes = b"", headers: list[tuple[bytes, bytes]] | None = None) -> Request:
    async def receive() -> dict[str, object]:
        return {"type": "http.request", "body": b"payload", "more_body": False}

    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/search",
            "query_string": query,
            "headers": headers or [],
            "scheme": "https",
            "client": ("203.0.113.10", 4444),
            "server": ("example.test", 443),
        },
        receive,
    )


def test_runtime_config_reads_and_normalizes_environment_at_construction() -> None:
    config = RuntimeConfig.from_environment({"API_BASE_URL": "http://catalog:8004", "CORS_ORIGINS": " https://one.test,https://two.test "})
    assert config.api_base_url == "http://catalog:8004"
    assert config.cors_origins == ("https://one.test", "https://two.test")


def test_forwarded_headers_replace_untrusted_client_values() -> None:
    headers = forwarded_headers(_request(headers=[(b"x-forwarded-for", b"spoofed"), (b"x-extra", b"kept")]))
    assert headers == {
        "x-extra": "kept",
        "x-forwarded-for": "203.0.113.10",
        "x-forwarded-proto": "https",
    }


@pytest.mark.asyncio
async def test_build_upstream_request_preserves_repeated_query_values() -> None:
    async with httpx.AsyncClient(base_url="http://catalog") as client:
        upstream = await build_upstream_request(client, "search", _request(query=b"media=vinyl&media=tape"))
    assert upstream.url.params.get_list("media") == ["vinyl", "tape"]
    assert upstream.content == b"payload"


def test_response_headers_strip_transport_owned_metadata() -> None:
    assert response_headers({"content-type": "application/json", "content-encoding": "gzip", "content-length": "2"}) == {
        "content-type": "application/json"
    }


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("search", False),
        ("artists/a.b..c/...", False),
        ("search%25", False),
        ("..", True),
        ("../metrics", True),
        ("search/./x", True),
        ("%2e%2e/metrics", True),
        ("%252e%252e/metrics", True),
        ("a\\..\\metrics", True),
        ("%2525252e", True),
    ],
)
def test_has_dot_segment_decodes_before_checking(path: str, expected: bool) -> None:
    assert has_dot_segment(path) is expected


@pytest.mark.parametrize(
    ("upstream_base", "url", "expected"),
    [
        ("http://catalog", "http://catalog/api/search", True),
        ("http://catalog", "http://catalog/metrics", False),
        ("http://catalog", "http://catalog/api", False),
        ("http://catalog", "http://catalog/api/%2e%2e/metrics", False),
        ("http://gw/catalog", "http://gw/catalog/api/search", True),
        ("http://gw/catalog", "http://gw/api/search", False),
    ],
)
def test_is_within_upstream_api_requires_the_base_api_prefix(upstream_base: str, url: str, expected: bool) -> None:
    client = httpx.AsyncClient(base_url=upstream_base)
    assert is_within_upstream_api(client, httpx.Request("GET", url)) is expected


@pytest.mark.parametrize(
    ("path", "encoded"),
    [
        ("search", "search"),
        ("credits/person/a?admin=1#frag", "credits/person/a%3Fadmin%3D1%23frag"),
        ("credits/person/Björk", "credits/person/Bj%C3%B6rk"),
        ("credits/person/a b+c&d;e", "credits/person/a%20b%2Bc%26d%3Be"),
        ("credits/person/%2e%2e", "credits/person/%252e%252e"),
    ],
)
def test_encode_path_keeps_each_segment_whole(path: str, encoded: str) -> None:
    assert encode_path(path) == encoded
    request = httpx.AsyncClient(base_url="http://catalog-api.invalid:8004").build_request("GET", f"/api/{encoded}")
    assert request.url.path == f"/api/{path}"
    assert request.url.query == b""
