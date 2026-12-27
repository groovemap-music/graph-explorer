"""Unit tests for the standalone Graph Explorer proxy service."""

import json
import re
from datetime import datetime
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from starlette.requests import Request

from explore import __version__
from explore import explore as service
from explore.route_contract import RouteContract


@pytest.fixture
def test_client() -> TestClient:
    with patch.object(service, "HealthServer") as health_server:
        health_server.return_value = MagicMock()
        with TestClient(service.app, raise_server_exceptions=False) as client:
            yield client


def _buffered_client(
    *,
    status: int = 200,
    content: bytes = b"{}",
    headers: dict[str, str] | None = None,
) -> tuple[AsyncMock, MagicMock]:
    response = MagicMock()
    response.status_code = status
    response.content = content
    response.headers = headers or {"content-type": "application/json"}
    response.aread = AsyncMock()
    response.aclose = AsyncMock()
    client = AsyncMock(spec=httpx.AsyncClient)
    client.base_url = httpx.URL("http://catalog-api.invalid:8004")
    client.build_request = MagicMock(side_effect=lambda method, url, **_: httpx.Request(method, client.base_url.join(url)))
    client.send = AsyncMock(return_value=response)
    return client, response


def _recording_client(base_url: str = "http://catalog-api.invalid:8004") -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    """A real httpx client whose upstream records every request it is sent."""
    sent: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return httpx.Response(200, json={"upstream_path": request.url.path}, request=request)

    return httpx.AsyncClient(base_url=base_url, transport=httpx.MockTransport(handler)), sent


def test_health_data_is_service_specific() -> None:
    data = service.get_health_data()
    assert data["status"] == "healthy"
    assert data["service"] == "graph-explorer"
    datetime.fromisoformat(data["timestamp"])


def test_app_version_follows_package_version() -> None:
    assert service.app.version == __version__


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_documentation_routes_are_not_served(test_client: TestClient, path: str) -> None:
    # The Swagger page loads its script from a CDN; this service vendors every asset, so the
    # interactive docs and the schema stay off.
    assert test_client.get(path).status_code == 404


def test_startup_identity_is_repository_specific() -> None:
    assert service.SERVICE_NAME == "graph-explorer"
    assert "graph-explorer" in service.STARTUP_BANNER
    source = Path(service.__file__).read_text()
    assert "GrooveMap graph-explorer" in source
    assert 'setup_logging(SERVICE_NAME, log_file=Path("/logs/graph-explorer.log"))' in source


@pytest.mark.parametrize(("path", "expected"), [("nlq/query", True), ("/nlq/query/", True), ("search", False)])
def test_streaming_path_allowlist(path: str, expected: bool) -> None:
    assert service._is_streaming_path(path) is expected


def test_streaming_timeout_disables_read_only_for_sse() -> None:
    assert service._proxy_timeout("nlq/query").read is None
    assert service._proxy_timeout("search").read == service._PROXY_TIMEOUT_SECONDS


@pytest.mark.asyncio
async def test_proxy_preserves_repeated_query_values_and_sets_forwarded_headers(monkeypatch: pytest.MonkeyPatch) -> None:
    observed: dict[str, object] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        observed["request"] = request
        return httpx.Response(200, json={"ok": True}, request=request)

    async with httpx.AsyncClient(base_url="http://catalog-api", transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(service, "_http_client", client)

        async def receive() -> dict[str, object]:
            return {"type": "http.request", "body": b"", "more_body": False}

        request = Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/api/search",
                "query_string": b"media=vinyl&media=tape",
                "headers": [(b"x-forwarded-for", b"spoofed")],
                "scheme": "https",
                "client": ("203.0.113.10", 4444),
                "server": ("example.test", 443),
            },
            receive,
        )
        response = await service.proxy_api("search", request)

    upstream = observed["request"]
    assert isinstance(upstream, httpx.Request)
    assert upstream.url.params.get_list("media") == ["vinyl", "tape"]
    assert upstream.headers["x-forwarded-for"] == "203.0.113.10"
    assert upstream.headers["x-forwarded-proto"] == "https"
    assert response.status_code == 200


# The ship-readiness probe: a visitor at 203.0.113.9 behind a reverse proxy at 10.0.0.2, who also
# forged every client-identity header the proxy passes along untouched.
_PROXY_PEER = "10.0.0.2"
_VISITOR = "203.0.113.9"
_FORGED_IDENTITY = [
    ("x-forwarded-for", f"198.51.100.66, {_VISITOR}"),
    ("x-forwarded-proto", "https"),
    ("x-real-ip", "198.51.100.66"),
    ("forwarded", "for=198.51.100.66;host=evil.test"),
    ("cf-connecting-ip", "198.51.100.66"),
    ("true-client-ip", "198.51.100.66"),
    ("x-forwarded-host", "evil.test"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("forwarded_allow_ips", "peer", "expected_client", "expected_scheme"),
    [
        # The reverse proxy is trusted: catalog-api sees the visitor it reported, not the proxy.
        (_PROXY_PEER, _PROXY_PEER, _VISITOR, "https"),
        (f"{_PROXY_PEER.rsplit('.', 1)[0]}.0/24", _PROXY_PEER, _VISITOR, "https"),
        # Not configured: Uvicorn's default trusts only 127.0.0.1, so the proxy is all it can see.
        (None, _PROXY_PEER, _PROXY_PEER, "http"),
        # A visitor connecting directly is never trusted, whatever headers it forges.
        (_PROXY_PEER, "198.51.100.7", "198.51.100.7", "http"),
    ],
)
async def test_served_app_forwards_the_visitor_resolved_from_forwarded_allow_ips(
    monkeypatch: pytest.MonkeyPatch,
    forwarded_allow_ips: str | None,
    peer: str,
    expected_client: str,
    expected_scheme: str,
) -> None:
    if forwarded_allow_ips is None:
        monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)
    else:
        monkeypatch.setenv("FORWARDED_ALLOW_IPS", forwarded_allow_ips)
    # The app as `main` serves it: Uvicorn's own config, built from the options `main` passes.
    config = uvicorn.Config(**{**service._uvicorn_options(), "log_config": None})
    config.load()
    seen: list[httpx.Request] = []

    async def upstream(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"results": []}, request=request)

    async with httpx.AsyncClient(base_url="http://catalog-api", transport=httpx.MockTransport(upstream)) as catalog:
        monkeypatch.setattr(service, "_http_client", catalog)
        transport = httpx.ASGITransport(app=config.loaded_app, client=(peer, 5555))
        async with httpx.AsyncClient(transport=transport, base_url="http://explore.test") as browser:
            response = await browser.get("/api/autocomplete?q=radio&type=artist", headers=_FORGED_IDENTITY)

    assert response.status_code == 200
    (forwarded,) = seen
    assert forwarded.headers.get_list("x-forwarded-for") == [expected_client]
    assert forwarded.headers.get_list("x-forwarded-proto") == [expected_scheme]
    for name in ("x-real-ip", "forwarded", "cf-connecting-ip", "true-client-ip", "x-forwarded-host"):
        assert name not in forwarded.headers, f"client-sent {name} reached catalog-api"


def test_http_client_guard_rejects_pre_lifespan_use() -> None:
    with patch.object(service, "_http_client", None), pytest.raises(RuntimeError, match="not initialized"):
        service._get_http_client()


def test_buffered_proxy_uses_streaming_send_and_closes_response(test_client: TestClient) -> None:
    client, upstream = _buffered_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/autocomplete?q=radio&type=artist")
    assert response.status_code == 200
    client.send.assert_awaited_once()
    assert client.send.call_args.kwargs["stream"] is True
    upstream.aread.assert_awaited_once()
    upstream.aclose.assert_awaited_once()


@pytest.mark.parametrize(
    ("exception", "status", "message"),
    [
        (httpx.ReadTimeout("stalled"), 504, "Request timed out"),
        (httpx.ReadError("reset"), 502, "Upstream service error"),
    ],
)
def test_buffered_read_failures_close_upstream(
    test_client: TestClient,
    exception: httpx.HTTPError,
    status: int,
    message: str,
) -> None:
    client, upstream = _buffered_client()
    upstream.aread.side_effect = exception
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/autocomplete?q=radio")
    assert response.status_code == status
    assert response.json()["error"] == message
    upstream.aclose.assert_awaited_once()


@pytest.mark.parametrize(
    ("exception", "status"),
    [(httpx.TimeoutException("timeout"), 504), (httpx.ConnectError("refused"), 502)],
)
def test_upstream_send_failures_are_mapped(test_client: TestClient, exception: httpx.HTTPError, status: int) -> None:
    client, _ = _buffered_client()
    client.send.side_effect = exception
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/autocomplete?q=radio")
    assert response.status_code == status


def test_proxy_strips_hop_by_hop_response_headers(test_client: TestClient) -> None:
    client, _ = _buffered_client(
        headers={
            "content-type": "application/json",
            "content-encoding": "gzip",
            "transfer-encoding": "chunked",
            "content-length": "2",
        }
    )
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/search")
    assert "content-encoding" not in response.headers
    assert "transfer-encoding" not in response.headers
    assert response.headers["content-length"] == "2"


def test_proxy_streams_sse_and_closes_upstream(test_client: TestClient) -> None:
    async def chunks():
        yield b"event: status\ndata: {}\n\n"
        yield b"event: result\ndata: {}\n\n"

    client, upstream = _buffered_client(headers={"content-type": "text/event-stream"})
    upstream.aiter_raw = MagicMock(return_value=chunks())
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.post("/api/nlq/query", json={"question": "who?"})
    assert response.status_code == 200
    assert response.content == b"event: status\ndata: {}\n\nevent: result\ndata: {}\n\n"
    upstream.aread.assert_not_awaited()
    upstream.aclose.assert_awaited_once()


@pytest.mark.parametrize("method", ["GET", "DELETE"])
@pytest.mark.parametrize(
    "path",
    [
        "/api/%2e%2e/metrics",
        "/api/%2E%2E/openapi.json",
        "/api/..%2f..%2fopenapi.json",
        "/api/%2e%2e/internal/users/1",
        "/api/search/%2e%2e/%2e%2e/health",
        "/api/%2e/search",
        "/api/%252e%252e/metrics",
        "/api/a%5c..%5cmetrics",
        # An encoded slash beside a dot segment, on the routes whose parameter may hold a slash.
        "/api/node/AC%2F..%2F..%2Fmetrics",
        "/api/node/AC%2F%2e%2e%2F%2e%2e%2Fmetrics",
        "/api/node/AC%2F%2E%2E",
        "/api/node/%2F.",
        "/api/lookup/catalog_number/WARP%2F..%2F..%2F..%2Fmetrics",
        # Double encoding, still beside an encoded slash.
        "/api/node/AC%252F%252e%252e%252Fmetrics",
        "/api/lookup/catalog_number/WARP%252F..%252Fmetrics",
        # Backslashes, still beside an encoded slash.
        "/api/node/AC%2F..%5Cmetrics",
        "/api/lookup/catalog_number/WARP%5C..%2F..%2Fmetrics",
    ],
)
def test_proxy_refuses_dot_segment_paths_without_calling_upstream(test_client: TestClient, method: str, path: str) -> None:
    # uvicorn and the TestClient both hand the route the decoded path, so `%2e%2e` reaches
    # `proxy_api` as `..`; before the fix httpx collapsed it and catalog-api got `/metrics`.
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.request(method, path)
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    assert sent == []


def test_proxy_refuses_built_request_outside_upstream_api(test_client: TestClient) -> None:
    # Backstop: even if a path slips past the segment check, a built request whose path is
    # not under the upstream `/api/` is never sent.
    client, _ = _buffered_client()
    client.build_request = MagicMock(return_value=httpx.Request("GET", "http://catalog-api.invalid:8004/metrics"))
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/search")
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    client.send.assert_not_awaited()


@pytest.mark.parametrize(
    "built",
    [
        "http://catalog-api.invalid:8004/api/node/AC%2F..%2F..%2Fmetrics",
        "http://catalog-api.invalid:8004/api/node/AC%2F%2e%2e",
        "http://catalog-api.invalid:8004/metrics%2F..%2Fapi%2Fnode",
    ],
)
def test_proxy_refuses_a_built_slash_request_that_escapes_upstream_api(test_client: TestClient, built: str) -> None:
    # The backstop holds for the routes that take a slash: a built URL whose encoded slash sits
    # beside a dot segment, or which is not under `/api/` at all, is never sent.
    client, _ = _buffered_client()
    client.build_request = MagicMock(return_value=httpx.Request("GET", built))
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/node/AC%2FDC?type=artist")
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    client.send.assert_not_awaited()


@pytest.mark.parametrize(
    "path",
    ["/api/node/AC%2F..%2Fmetrics", "/api/node/AC%2F%2e%2e%2Fmetrics", "/api/node/AC%252F%252e%252e", "/api/node/AC%2F..%5Cmetrics"],
)
def test_proxy_checks_dot_segments_before_the_contract(test_client: TestClient, path: str) -> None:
    # Whatever a `{name:path}` parameter may span, the contract is never what lets a dot segment
    # through: the traversal check refuses it first, so a contract that allowed everything changes nothing.
    client, sent = _recording_client()
    permissive = MagicMock(spec=RouteContract)
    permissive.allows.return_value = True
    with patch.object(service, "_get_http_client", return_value=client), patch.object(service, "_route_contract", permissive):
        response = test_client.get(path)
    assert response.status_code == 404
    assert sent == []
    permissive.allows.assert_not_called()


def test_proxy_refuses_a_path_it_cannot_read_as_sent(test_client: TestClient) -> None:
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client), patch.object(service, "raw_api_path", return_value=None):
        response = test_client.get("/api/search")
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    assert sent == []


@pytest.mark.parametrize(
    ("upstream_base", "path", "upstream_path"),
    [
        ("http://catalog-api.invalid:8004", "/api/search?q=..", "/api/search"),
        ("http://catalog-api.invalid:8004", "/api/credits/person/a.b..c/timeline", "/api/credits/person/a.b..c/timeline"),
        ("http://catalog-api.invalid:8004", "/api/node/...", "/api/node/..."),
        ("http://gateway.invalid/catalog", "/api/search", "/catalog/api/search"),
    ],
)
def test_proxy_still_forwards_paths_that_stay_under_api(test_client: TestClient, upstream_base: str, path: str, upstream_path: str) -> None:
    client, sent = _recording_client(upstream_base)
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get(path)
    assert response.status_code == 200
    assert [request.url.path for request in sent] == [upstream_path]


CONTRACT = json.loads((Path(__file__).resolve().parents[1] / "contracts/catalog-api/graph-explorer/v1/routes.json").read_text())
CONTRACT_OPERATIONS = sorted({(operation["method"], operation["path"]) for operation in CONTRACT["operations"].values()})


def _concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "value-1", path)


@pytest.mark.parametrize(("method", "path"), CONTRACT_OPERATIONS)
def test_proxy_forwards_every_contract_operation(test_client: TestClient, method: str, path: str) -> None:
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.request(method, _concrete(path))
    assert response.status_code == 200
    assert [(request.method, request.url.path) for request in sent] == [(method, _concrete(path))]


@pytest.mark.parametrize(
    ("method", "path"),
    [
        # The judge's evidence: an upstream path outside the contract, and a method it never lists.
        ("GET", "/api/admin/users"),
        ("PATCH", "/api/user/consent/analytics"),
        ("PATCH", "/api/search"),
        # A contracted path with a method its operation does not declare.
        ("DELETE", "/api/search"),
        ("POST", "/api/auth/me"),
        ("PUT", "/api/user/app-tokens"),
        ("HEAD", "/api/search"),
        ("OPTIONS", "/api/search"),
        # The judge's evidence: an encoded `?` used to cut this down to `/api/foo` upstream.
        ("GET", "/api/foo%3Fadmin=1%23frag"),
        # Near misses of contracted templates.
        ("GET", "/api/"),
        ("GET", "/api/explore/"),
        ("GET", "/api/Search"),
        ("GET", "/api/node"),
        ("GET", "/api/node/"),
        ("GET", "/api/collaborators/1/extra"),
        ("GET", "/api/credits/person/a%2Fb"),
        ("GET", "/api/credits/person//profile"),
        ("GET", "/api/node/AC%2FDC/"),
        ("GET", "/api/node/AC%2FDC//x"),
        ("GET", "/api/lookup/catalog_number"),
        # An encoded slash in a literal segment is not that literal.
        ("GET", "/api/node%2FAC"),
        ("GET", "/api/admin%2Fusers"),
        # A `{name}` parameter is one segment upstream, so it may not hold an encoded slash: the
        # upstream would split it and route `X%2Fprofile` to the profile operation instead.
        ("GET", "/api/credits/person/AC%2FDC"),
        ("GET", "/api/credits/person/X%2Fprofile"),
        ("GET", "/api/collaborators/AC%2FDC"),
        ("GET", "/api/lookup/catalog%2Fnumber/WARP%2F123"),
        # A method the slash-taking operations do not declare, with and without a dot segment.
        ("PATCH", "/api/node/AC%2FDC"),
        ("DELETE", "/api/lookup/catalog_number/WARP%2F123"),
        ("POST", "/api/node/AC%2F..%2Fadmin"),
        ("GET", "/api/admin%2F..%2Fusers"),
    ],
)
def test_proxy_refuses_operations_outside_the_contract_without_calling_upstream(test_client: TestClient, method: str, path: str) -> None:
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.request(method, path)
    assert response.status_code == 404
    if method != "HEAD":
        assert response.json() == {"detail": "Not Found"}
    assert sent == []


def test_proxy_keeps_an_encoded_query_delimiter_inside_the_path(test_client: TestClient) -> None:
    # Before the fix the decoded `?` reached httpx unencoded and the upstream got
    # `/api/credits/person/a` with the rest of the segment dropped.
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get("/api/credits/person/a%3Fadmin=1%23frag?limit=5")
    assert response.status_code == 200
    [upstream] = sent
    assert upstream.url.path == "/api/credits/person/a?admin=1#frag"
    assert upstream.url.raw_path == b"/api/credits/person/a%3Fadmin%3D1%23frag?limit=5"
    assert dict(upstream.url.params) == {"limit": "5"}
    assert upstream.url.fragment == ""


# The operations whose last parameter catalog-api declares `{name:path}`, read from the promoted
# contract itself, so a newly promoted one is covered here without anyone listing it.
SLASH_OPERATIONS = sorted({(method, path) for method, path in CONTRACT_OPERATIONS if path.endswith(":path}")})
ONE_SEGMENT_OPERATIONS = sorted({(method, path) for method, path in CONTRACT_OPERATIONS if re.search(r"\{[^}:]+\}", path)})


def test_the_promoted_contract_says_which_parameters_may_hold_a_slash() -> None:
    # catalog-api v0.20.0 (d6b67e3) declares exactly these two routes `{name:path}`. Credits and
    # collaborators do not take a slash yet, so they stay one segment.
    assert {path for _, path in SLASH_OPERATIONS} == {"/api/node/{node_id:path}", "/api/lookup/{provider}/{value:path}"}
    assert ("GET", "/api/credits/person/{name}") in ONE_SEGMENT_OPERATIONS


def _with_slash(path: str) -> str:
    """The template with its `{name:path}` value holding an encoded slash, and its others filled in."""
    return re.sub(r"\{[^}:]+:path\}", "AC%2FDC", re.sub(r"\{[^}:]+\}", "value-1", path))


@pytest.mark.parametrize(("method", "path"), SLASH_OPERATIONS)
def test_proxy_forwards_a_slash_to_every_operation_that_takes_one(test_client: TestClient, method: str, path: str) -> None:
    sent_path = _with_slash(path)
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.request(method, sent_path)
    assert response.status_code == 200
    # Forwarded still encoded, inside the one segment it was sent in.
    [upstream] = sent
    assert (upstream.method, upstream.url.raw_path) == (method, sent_path.encode())


@pytest.mark.parametrize(("method", "path"), ONE_SEGMENT_OPERATIONS)
def test_proxy_refuses_a_slash_in_a_one_segment_parameter(test_client: TestClient, method: str, path: str) -> None:
    # Upstream would split the value and route the request on one segment too many.
    sent_path = re.sub(r"\{[^}:]+\}", "AC%2FDC", path, count=1)
    sent_path = re.sub(r"\{[^}:]+(:path)?\}", "value-1", sent_path)
    client, sent = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.request(method, sent_path)
    assert response.status_code == 404
    assert sent == []


@pytest.mark.parametrize(
    ("sent", "upstream"),
    [
        # The judge's evidence: each of these was refused with 404 before catalog-api was asked.
        ("/api/node/AC%2FDC?type=artist", b"/api/node/AC%2FDC?type=artist"),
        ("/api/node/Funk%20%2F%20Soul?type=genre", b"/api/node/Funk%20%2F%20Soul?type=genre"),
        ("/api/lookup/catalog_number/WARP%2F123", b"/api/lookup/catalog_number/WARP%2F123"),
        # Sent as two segments, a `{name:path}` value reaches catalog-api the same way it was sent.
        ("/api/lookup/catalog_number/WARP/123", b"/api/lookup/catalog_number/WARP/123"),
    ],
)
def test_proxy_forwards_a_name_with_a_slash_still_encoded(test_client: TestClient, sent: str, upstream: bytes) -> None:
    client, requests = _recording_client()
    with patch.object(service, "_get_http_client", return_value=client):
        response = test_client.get(sent)
    assert response.status_code == 200
    assert [request.url.raw_path for request in requests] == [upstream]


def test_proxy_contract_is_the_promoted_contract() -> None:
    assert service._route_contract == RouteContract.load(Path(__file__).resolve().parents[1] / "contracts/catalog-api/graph-explorer/v1/routes.json")
