#!/usr/bin/env python3
"""GrooveMap's public graph exploration web application and Catalog API proxy."""

import asyncio
import html
import os
import time
from collections.abc import AsyncGenerator  # noqa: TC003  # Required for runtime annotation evaluation.
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import structlog
import uvicorn
from common import (
    HealthServer,
    describe_exception,
    get_meter,
    instrument_fastapi_app,
    instrument_httpx,
    setup_logging,
    setup_telemetry,
    shutdown_telemetry,
    start_event_loop_monitor,
)
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

from explore import __version__
from explore.proxy_transport import (
    PROXY_SKIP_HEADERS,
    PROXY_TIMEOUT_SECONDS,
    STREAMING_CONTENT_TYPE_PREFIX,
    STREAMING_PATHS,
    RequestBodyTooLargeError,
    build_upstream_request,
    has_dot_segment,
    is_streaming_path,
    is_within_upstream_api,
    proxy_timeout,
    raw_api_path,
    response_headers,
)
from explore.route_contract import RouteContract
from explore.runtime_config import DEFAULT_PUBLIC_URL, RuntimeConfig
from explore.security_headers import SecurityHeadersMiddleware
from explore.static_cache import StaticCacheMiddleware


logger = structlog.get_logger(__name__)
SERVICE_NAME = "graph-explorer"

# OTEL service.name: the docker-compose service key, per the GrooveMap telemetry conventions.
# Deliberately distinct from SERVICE_NAME above, which identifies this process in logs.
_TELEMETRY_SERVICE_NAME = "explore"

STARTUP_BANNER = r"""
                    _                    _
 __ _ _ _ __ _ _ __| |_ ___ _____ ___ __| |___ _ _ ___ _ _
/ _` | '_/ _` | '_ \ ' \___/ -_) \ / '_ \ / _ \ '_/ -_) '_|
\__, |_| \__,_| .__/_||_|  \___/_\_\ .__/_\___/_| \___|_|
|___/         |_|                  |_|
                         graph-explorer
""".strip("\n")

_runtime_config = RuntimeConfig.from_environment()
_cors_origins = list(_runtime_config.cors_origins) if _runtime_config.cors_origins else None
_api_base_url = _runtime_config.api_base_url
# Loaded at import, so a build that ships without the contract fails to start instead of serving
# an open proxy. The route answers 404 for every method and path pair the contract does not list.
_route_contract = RouteContract.load()


# Domain metric: the full duration of an /api/* proxy request, including the complete SSE
# stream when the response streams. Separate from the `http.client.request.duration` that
# `instrument_httpx` emits, which — because the proxy issues `client.send(req, stream=True)` —
# only covers the wait for response headers, not the time spent draining a streamed body.
_PROXY_DURATION_METRIC = "groovemap.explore.proxy.duration"
# Matches the FastAPI route pattern declared below (and what instrument_fastapi_app's own
# http.route attribute reports for it) verbatim, so both metrics agree on the templated value.
_PROXY_ROUTE = "/api/{path:path}"
# The metric records seconds, so the SDK's default boundaries (0, 5, 10, 25, ... meant for
# milliseconds) would put every request faster than five seconds in one bucket. Up to 60 s these
# match groovemap-runtime's duration histograms. The upper two cover requests that outlast the
# 150 s proxy timeout budget and long SSE streams, which have no read timeout.
_PROXY_DURATION_BUCKETS = (
    0.0001,
    0.00025,
    0.0005,
    0.001,
    0.0025,
    0.005,
    0.01,
    0.025,
    0.05,
    0.1,
    0.25,
    0.5,
    1.0,
    2.5,
    5.0,
    10.0,
    30.0,
    60.0,
    150.0,
    300.0,
)
_proxy_duration_histogram: Any | None = None


def _proxy_duration_instrument() -> Any:
    """Return the proxy-duration histogram, built lazily against the active provider.

    Deferred past import time so it binds to the MeterProvider `setup_telemetry` installs in
    `main()`, rather than to whatever was active when this module was first imported.
    """
    global _proxy_duration_histogram
    if _proxy_duration_histogram is None:
        meter = get_meter("groovemap.explore")
        _proxy_duration_histogram = meter.create_histogram(
            _PROXY_DURATION_METRIC,
            unit="s",
            description="Duration of a graph-explorer /api/* proxy request to catalog-api, including the full SSE stream.",
            explicit_bucket_boundaries_advisory=list(_PROXY_DURATION_BUCKETS),
        )
    return _proxy_duration_histogram


def _record_proxy_duration(start: float, *, outcome: str) -> None:
    """Record one proxy request's duration. Never raises — telemetry must not break a request."""
    try:
        _proxy_duration_instrument().record(time.perf_counter() - start, {"http.route": _PROXY_ROUTE, "outcome": outcome})
    except Exception:
        logger.debug("Could not record proxy duration metric", exc_info=True)


def reset_proxy_telemetry() -> None:
    """Drop the cached proxy-duration instrument. Test seam only."""
    global _proxy_duration_histogram
    _proxy_duration_histogram = None


def get_health_data() -> dict[str, Any]:
    """Return health check data."""
    return {
        "status": "healthy",
        "service": SERVICE_NAME,
        "timestamp": datetime.now(UTC).isoformat(),
    }


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
    """Manage application lifecycle."""
    logger.info("🚀 Starting GrooveMap graph-explorer")
    if not _runtime_config.public_url_configured:
        # Once, at start: link previews of a self-hosted copy would name the project's own origin.
        logger.warning(
            "⚠️ PUBLIC_URL is not set, so shared links preview as the default origin; set it to this deployment's public origin",
            default=DEFAULT_PUBLIC_URL,
        )

    # Start health server on separate port
    # HEALTH_PORT defaults to the port the image's HEALTHCHECK probes. The E2E sessions run side by
    # side on one host and set it to 0 (any free port) so they do not fight over 8007.
    health_server = HealthServer(int(os.getenv("HEALTH_PORT", "8007")), get_health_data)
    health_server.start_background()
    logger.info("🏥 Health server started", port=health_server.server_address[1])

    # Initialize HTTP client during startup to avoid lazy-init race condition
    global _http_client
    _http_client = httpx.AsyncClient(base_url=_api_base_url, timeout=150.0)
    # Called after setup_telemetry (main() runs it before starting uvicorn) so this binds to
    # the configured provider. A no-op (returns False, logs once) without the otel-http extra.
    instrument_httpx(client=_http_client)

    # Event-loop lag is the one runtime signal the process view cannot supply: it has to be
    # sampled from the loop that actually serves requests, which only exists here and not in
    # main(). Returns None (and logs once) when metrics are not being exported, so this costs
    # a service with no collector configured nothing at all. shutdown_telemetry cancels it.
    start_event_loop_monitor()

    logger.info("✅ GrooveMap graph-explorer ready")
    yield

    # Shutdown
    logger.info("🛑 Shutting down GrooveMap graph-explorer")
    if _http_client is not None:
        await _http_client.aclose()
    health_server.stop()
    logger.info("✅ GrooveMap graph-explorer shutdown complete")


app = FastAPI(
    title="GrooveMap Graph Explorer",
    version=__version__,
    default_response_class=JSONResponse,
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

_STATIC_DIR = Path(__file__).parent / "static"

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins or ["http://localhost:3000", "http://localhost:8003"],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)
# Compress what compresses (the vendored scripts, CSS, HTML, JSON). Below the minimum a response is
# sent as it is, and event streams are never compressed, so the NLQ stream still flushes per event.
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(StaticCacheMiddleware)
# Added last so it is outermost: CORS preflights and error responses carry the headers too.
app.add_middleware(SecurityHeadersMiddleware, static_dir=_STATIC_DIR)


@app.get("/health")
async def health_check() -> JSONResponse:
    """Health check endpoint."""
    return JSONResponse(content=get_health_data())


# x-forwarded-*, forwarded, x-real-ip, cf-connecting-ip, true-client-ip and the other
# client-identity headers are stripped from the inbound request before forwarding:
# graph-explorer is the public edge, so any value a client sent for these is untrusted and
# must not be passed through verbatim (that would let an attacker spoof their
# apparent IP to the API and defeat per-IP rate limiting downstream). explore sets
# its own x-forwarded-for/-proto from the peer Uvicorn resolved. Behind a reverse proxy
# that peer is the proxy unless FORWARDED_ALLOW_IPS names it (see _uvicorn_options).
_PROXY_SKIP_HEADERS = PROXY_SKIP_HEADERS

# Content-Type prefix used by sse_starlette's EventSourceResponse (see
# api/routers/nlq.py) for the NLQ 'Ask' streaming endpoint.
_STREAMING_CONTENT_TYPE_PREFIX = STREAMING_CONTENT_TYPE_PREFIX

# Total budget for connect/write/pool, and the default read budget for every
# BUFFERED proxied response.
_PROXY_TIMEOUT_SECONDS = PROXY_TIMEOUT_SECONDS

# The only upstream paths that stream (SSE). The timeout has to be chosen before
# the response's content-type is known, so the read timeout may only be disabled
# for these — disabling it for every request meant a stalled upstream wedged a
# buffered request forever, pinning an httpx pool connection and a server task
# with no deadline until the pool was exhausted (legacy stalled-stream regression).
_STREAMING_PATHS = STREAMING_PATHS

_http_client: httpx.AsyncClient | None = None


def _get_http_client() -> httpx.AsyncClient:
    if _http_client is None:
        msg = "HTTP client not initialized — service not started"
        raise RuntimeError(msg)
    return _http_client


def _is_streaming_path(path: str) -> bool:
    """Whether this upstream path returns an SSE stream."""
    return is_streaming_path(path)


def _proxy_timeout(path: str) -> httpx.Timeout:
    """Build the per-request timeout, disabling the read budget for SSE only.

    An SSE response may legitimately go quiet between events for longer than the
    total timeout (e.g. a long Anthropic generation phase), so streaming paths
    get `read=None`. Every other path keeps a bounded read timeout: without it
    `client.send()`/`aread()` on a buffered response had no deadline at all, and
    a stalled-but-connected upstream (hung Neo4j query, half-open TCP after an
    OOM-kill) parked the request forever (legacy stalled-stream regression).
    """
    return proxy_timeout(path)


def _not_found() -> JSONResponse:
    """The same 404 FastAPI gives an unmatched route, so a refused path reveals nothing more."""
    return JSONResponse(content={"detail": "Not Found"}, status_code=404)


# Every method reaches the handler, so a pair the contract does not declare gets the same 404 as
# an unknown path rather than a 405 that would confirm the path exists.
PROXY_METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]


@app.api_route("/api/{path:path}", methods=PROXY_METHODS)
async def proxy_api(path: str, request: Request) -> Response:
    """Proxy /api/* requests to the API service.

    Uses a streamed httpx request/response instead of the non-streaming
    client.request()/.content, which used to buffer the ENTIRE upstream body
    before returning. That broke Server-Sent-Event endpoints (e.g. the NLQ 'Ask'
    endpoint /api/nlq/query): events were held back until the whole stream
    finished, and a long-running answer that went quiet between events for
    longer than the client's fixed total timeout was aborted with a 504,
    discarding an otherwise-successful response. text/event-stream responses are
    now forwarded chunk-by-chunk via StreamingResponse with the read timeout
    disabled; every other response is still read fully and returned as before.
    """
    start = time.perf_counter()
    # The route sees the decoded path, so `AC%2FDC` arrives as `AC/DC` and `%2e%2e` as `..`. Every
    # check below reads the path as the client sent it instead, so an encoded `/` stays inside its
    # own segment, and the request is forwarded with it still encoded.
    raw_path = raw_api_path(request, path)
    if raw_path is None:
        logger.warning("⚠️ Proxy refused a path it could not read as sent", path=path)
        return _not_found()
    # Dot segments first, in any encoding and whatever a `{name:path}` parameter may span: httpx
    # would collapse `/api/../metrics` to the upstream's `/metrics`. Anything with a dot segment is
    # not a Catalog API path: answer as an unknown route would, and never send it.
    if has_dot_segment(raw_path):
        logger.warning("⚠️ Proxy refused a dot-segment path", path=raw_path)
        return _not_found()
    # Only the operations the promoted catalog-api contract declares are forwarded; the rest of
    # the upstream `/api/` tree (admin, internal, methods the browser never sends) is not public.
    if not _route_contract.allows(request.method, raw_path):
        logger.info("🚫 Proxy refused an operation outside the Catalog API contract", method=request.method, path=raw_path)
        return _not_found()
    client = _get_http_client()
    try:
        req = await build_upstream_request(client, raw_path, request)
    except RequestBodyTooLargeError:
        logger.warning("⚠️ Proxy refused an oversized request body", path=path)
        return JSONResponse(content={"error": "Request body too large"}, status_code=413)
    # Backstop: whatever the path check missed, never send a request outside the upstream `/api/`.
    if not is_within_upstream_api(client, req):
        logger.warning("⚠️ Proxy refused a path outside the upstream API", path=path, upstream_path=req.url.path)
        return _not_found()

    try:
        if _is_streaming_path(path):
            # The read timeout is disabled for this path, and httpx's read
            # timeout also covers waiting for the response HEADERS — so bound
            # the header phase explicitly. Otherwise an upstream that accepts
            # the connection and then stalls before responding parks this task
            # (and its pool connection) with no deadline at all.
            async with asyncio.timeout(_PROXY_TIMEOUT_SECONDS):
                proxied = await client.send(req, stream=True)
        else:
            proxied = await client.send(req, stream=True)
    except httpx.TimeoutException, TimeoutError:
        logger.warning("⚠️ Proxy request timed out", path=path)
        _record_proxy_duration(start, outcome="timeout")
        return JSONResponse(content={"error": "Request timed out"}, status_code=504)
    except httpx.HTTPError as exc:
        logger.error("❌ Proxy request failed", path=path, error=describe_exception(exc))
        _record_proxy_duration(start, outcome="upstream_error")
        return JSONResponse(content={"error": "Upstream service error"}, status_code=502)

    headers = response_headers(proxied.headers)
    content_type = proxied.headers.get("content-type", "")

    if content_type.startswith(_STREAMING_CONTENT_TYPE_PREFIX):

        async def _forward_stream() -> AsyncGenerator[bytes]:
            # `instrument_httpx`'s http.client.request.duration only covers the wait for
            # headers (client.send(..., stream=True) returns before the body is read), so
            # this domain metric's own timer is what covers the full SSE stream duration.
            outcome = "success"
            try:
                async for chunk in proxied.aiter_raw():
                    yield chunk
            except httpx.HTTPError as exc:
                outcome = "upstream_error"
                logger.warning("⚠️ Proxy stream interrupted", path=path, error=describe_exception(exc))
            finally:
                await proxied.aclose()
                _record_proxy_duration(start, outcome=outcome)

        return StreamingResponse(_forward_stream(), status_code=proxied.status_code, headers=headers, media_type=content_type)

    try:
        await proxied.aread()
    except httpx.TimeoutException, TimeoutError:
        logger.warning("⚠️ Proxy request timed out", path=path)
        _record_proxy_duration(start, outcome="timeout")
        return JSONResponse(content={"error": "Request timed out"}, status_code=504)
    except httpx.HTTPError as exc:
        logger.error("❌ Proxy request failed", path=path, error=describe_exception(exc))
        _record_proxy_duration(start, outcome="upstream_error")
        return JSONResponse(content={"error": "Upstream service error"}, status_code=502)
    finally:
        # finally, not per-branch: a client disconnect cancels this task mid-read,
        # and the pool connection must be released on that path too.
        await proxied.aclose()

    _record_proxy_duration(start, outcome="success")
    return Response(content=proxied.content, status_code=proxied.status_code, headers=headers)


PUBLIC_URL_PLACEHOLDER = "__PUBLIC_URL__"


def render_index(static_dir: Path, public_url: str) -> str:
    """index.html with the absolute public origin filled into its link-preview tags."""
    page = (static_dir / "index.html").read_text(encoding="utf-8")
    return page.replace(PUBLIC_URL_PLACEHOLDER, html.escape(public_url, quote=True))


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
async def index_page() -> HTMLResponse:
    """The page, templated so shared links unfurl with an absolute origin from configuration."""
    return HTMLResponse(render_index(_STATIC_DIR, _runtime_config.public_url))


# Serve UI — must be mounted after all API routes so /health and /api/* take priority
app.mount("/", StaticFiles(directory=_STATIC_DIR, html=True), name="static")


def _uvicorn_options() -> dict[str, Any]:
    """The arguments `main` passes to `uvicorn.run`.

    `proxy_headers` and `forwarded_allow_ips` are deliberately left at Uvicorn's defaults: Uvicorn
    then reads FORWARDED_ALLOW_IPS from the environment (default `127.0.0.1`) and, for a request
    whose peer is listed there, takes the client address and scheme from x-forwarded-for and
    x-forwarded-proto. Without that, every visitor behind Traefik or Caddy is the proxy's address,
    and that is the address the Catalog API proxy forwards as x-forwarded-for.
    """
    return {
        "app": "explore.explore:app",
        "host": "0.0.0.0",  # noqa: S104  # nosec B104
        "port": 8006,
        "reload": False,
        "log_level": os.getenv("LOG_LEVEL", "INFO").lower(),
    }


def main() -> None:  # pragma: no cover
    """Entry point for GrooveMap graph-explorer."""
    setup_logging(SERVICE_NAME, log_file=Path("/logs/graph-explorer.log"))
    setup_telemetry(_TELEMETRY_SERVICE_NAME, service_version=__version__)
    # instrument_fastapi_app must run after setup_telemetry so it binds to the configured
    # provider; `app` already exists at module import time, ahead of this call.
    instrument_fastapi_app(app)
    print(STARTUP_BANNER)
    try:
        uvicorn.run(**_uvicorn_options())
    finally:
        shutdown_telemetry()


if __name__ == "__main__":
    main()
