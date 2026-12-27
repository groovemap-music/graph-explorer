"""Focused tests for proxy construction boundaries."""

import httpx
import pytest
from starlette.requests import Request

from explore.proxy_transport import (
    MAX_REQUEST_BODY_BYTES,
    RequestBodyTooLargeError,
    build_upstream_request,
    encode_raw_path,
    forwarded_headers,
    has_dot_segment,
    is_within_upstream_api,
    raw_api_path,
    read_limited_body,
    response_headers,
)
from explore.runtime_config import RuntimeConfig


def _request(*, query: bytes = b"", headers: list[tuple[bytes, bytes]] | None = None, raw_path: bytes | None = None) -> Request:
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
            **({} if raw_path is None else {"raw_path": raw_path}),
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


# Every header a client could use to claim another address, host or scheme to catalog-api. The first
# six are the ones the ship-readiness probe saw reach the upstream unchanged.
SPOOFABLE_HEADERS = (
    ("x-real-ip", "198.51.100.66"),
    ("forwarded", "for=198.51.100.66;proto=https;host=evil.test"),
    ("cf-connecting-ip", "198.51.100.66"),
    ("true-client-ip", "198.51.100.66"),
    ("x-forwarded-host", "evil.test"),
    ("x-forwarded-proto", "ftp"),
    ("x-forwarded-port", "1"),
    ("x-forwarded-prefix", "/admin"),
    ("x-client-ip", "198.51.100.66"),
    ("x-cluster-client-ip", "198.51.100.66"),
)


@pytest.mark.parametrize(("name", "value"), SPOOFABLE_HEADERS)
def test_forwarded_headers_drop_client_sent_identity_headers(name: str, value: str) -> None:
    sent = [(name.encode(), value.encode()), (name.upper().encode(), value.encode())]
    headers = forwarded_headers(_request(headers=sent))
    assert {key.lower() for key in headers} == {"x-forwarded-for", "x-forwarded-proto"}
    assert headers["x-forwarded-for"] == "203.0.113.10"
    assert headers["x-forwarded-proto"] == "https"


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
        # An encoded slash beside a dot segment: one decoding pass makes it a segment of its own.
        ("node/AC%2F..%2Fmetrics", True),
        ("node/AC%2F.", True),
        ("node/AC%2F%2e%2e%2Fmetrics", True),
        ("node/AC%252F%252e%252e", True),
        ("node/AC%2F..%5Cmetrics", True),
        ("node/AC%2FDC", False),
        ("lookup/catalog_number/WARP%2F123", False),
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
    ("raw", "encoded"),
    [
        ("search", "search"),
        ("credits/person/a%3Fadmin=1%23frag", "credits/person/a%3Fadmin%3D1%23frag"),
        ("credits/person/Bj%C3%B6rk", "credits/person/Bj%C3%B6rk"),
        ("credits/person/a%20b+c&d;e", "credits/person/a%20b%2Bc%26d%3Be"),
        ("credits/person/%252e%252e", "credits/person/%252e%252e"),
        # An encoded slash stays encoded, inside the segment it was sent in.
        ("node/AC%2FDC", "node/AC%2FDC"),
        ("node/AC%2fDC", "node/AC%2FDC"),
        ("node/Funk%20%2F%20Soul", "node/Funk%20%2F%20Soul"),
        ("lookup/catalog_number/WARP%2F123", "lookup/catalog_number/WARP%2F123"),
    ],
)
def test_encode_raw_path_keeps_each_segment_whole(raw: str, encoded: str) -> None:
    assert encode_raw_path(raw) == encoded
    request = httpx.AsyncClient(base_url="http://catalog-api.invalid:8004").build_request("GET", f"/api/{encoded}")
    assert request.url.raw_path == f"/api/{encoded}".encode()
    assert request.url.query == b""


@pytest.mark.parametrize(
    ("raw_path", "path", "expected"),
    [
        (b"/api/node/AC%2FDC", "node/AC/DC", "node/AC%2FDC"),
        (b"/api/search", "search", "search"),
        # An encoded prefix, a root path, and `api` inside the parameter all split at the route's `/api/`.
        (b"/%61pi/node/AC%2FDC", "node/AC/DC", "node/AC%2FDC"),
        (b"/explore/api/node/AC%2FDC", "node/AC/DC", "node/AC%2FDC"),
        (b"/api/node/x%2Fapi/y", "node/x/api/y", "node/x%2Fapi/y"),
        # A raw path that does not decode to the routed path is not read as anything.
        (b"/api/node/other", "node/AC/DC", None),
    ],
)
def test_raw_api_path_is_the_routed_path_as_sent(raw_path: bytes, path: str, expected: str | None) -> None:
    assert raw_api_path(_request(raw_path=raw_path), path) == expected


def test_raw_api_path_without_a_raw_path_reencodes_the_decoded_path() -> None:
    assert raw_api_path(_request(), "credits/person/a?b") == "credits/person/a%3Fb"


@pytest.mark.asyncio
async def test_build_upstream_request_forwards_an_encoded_slash_still_encoded() -> None:
    async with httpx.AsyncClient(base_url="http://catalog") as client:
        upstream = await build_upstream_request(client, "node/AC%2FDC", _request(query=b"type=artist"))
    assert upstream.url.raw_path == b"/api/node/AC%2FDC?type=artist"


def _body_request(chunks: list[bytes], headers: list[tuple[bytes, bytes]]) -> tuple[Request, list[int]]:
    pending = list(chunks)
    pulled = [0]

    async def receive() -> dict[str, object]:
        pulled[0] += 1
        chunk = pending.pop(0) if pending else b""
        return {"type": "http.request", "body": chunk, "more_body": bool(pending)}

    request = Request(
        {"type": "http", "method": "POST", "path": "/api/x", "query_string": b"", "headers": headers},
        receive,
    )
    return request, pulled


@pytest.mark.asyncio
async def test_read_limited_body_refuses_declared_length_before_reading() -> None:
    request, pulled = _body_request([b"x"], [(b"content-length", str(MAX_REQUEST_BODY_BYTES + 1).encode())])
    with pytest.raises(RequestBodyTooLargeError):
        await read_limited_body(request)
    assert pulled[0] == 0


@pytest.mark.asyncio
async def test_read_limited_body_stops_reading_at_the_limit_without_a_length() -> None:
    chunk = b"x" * (MAX_REQUEST_BODY_BYTES // 4)
    request, pulled = _body_request([chunk] * 64, [])
    with pytest.raises(RequestBodyTooLargeError):
        await read_limited_body(request)
    assert pulled[0] <= 6


@pytest.mark.asyncio
async def test_read_limited_body_returns_a_body_at_the_limit() -> None:
    body = b"x" * MAX_REQUEST_BODY_BYTES
    request, _ = _body_request([body], [(b"content-length", str(len(body)).encode())])
    assert await read_limited_body(request) == body
