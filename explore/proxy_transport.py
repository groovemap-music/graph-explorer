"""Request construction and response metadata for the Catalog API proxy."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING
from urllib.parse import quote, unquote

import httpx


if TYPE_CHECKING:
    from collections.abc import Mapping

    from starlette.requests import Request


# Headers that claim who the client is or how it reached the edge. graph-explorer is the public
# edge, so whatever a client sent for any of them is untrusted: passed through, it would let a
# visitor choose the IP, host or scheme catalog-api sees. Every one is dropped; the proxy then sets
# x-forwarded-for and x-forwarded-proto itself from the peer Uvicorn resolved, which is the real
# visitor when FORWARDED_ALLOW_IPS names the reverse proxy in front (docs/configuration.md).
CLIENT_IDENTITY_HEADERS = frozenset(
    {
        "x-forwarded-for",
        "x-forwarded-proto",
        "x-forwarded-host",
        "x-forwarded-port",
        "x-forwarded-prefix",
        "forwarded",
        "x-real-ip",
        "x-client-ip",
        "x-cluster-client-ip",
        "cf-connecting-ip",
        "true-client-ip",
    }
)
PROXY_SKIP_HEADERS = frozenset({"host", "content-length", "transfer-encoding"}) | CLIENT_IDENTITY_HEADERS
STREAMING_CONTENT_TYPE_PREFIX = "text/event-stream"
PROXY_TIMEOUT_SECONDS = 150.0
# The largest legitimate request body is a login or consent JSON; anything bigger is refused.
MAX_REQUEST_BODY_BYTES = 1024 * 1024
STREAMING_PATHS = frozenset({"nlq/query"})
SKIP_RESPONSE_HEADERS = frozenset({"content-encoding", "transfer-encoding", "content-length"})
DOT_SEGMENTS = frozenset({".", ".."})
# Bound on repeated percent-decoding: a path still changing after this many passes is refused.
MAX_PATH_DECODE_PASSES = 4
_SEGMENT_SEPARATORS = re.compile(r"[/\\]")


def has_dot_segment(path: str) -> bool:
    """Whether `path` could resolve outside where it was written once decoded.

    The proxy route receives the already-decoded `{path:path}`, so `%2e%2e` arrives as
    `..`, and httpx then collapses `/api/../x` to `/x` when it builds the upstream URL.
    A double-encoded `%252e%252e` arrives as `%2e%2e`, which httpx sends verbatim for the
    upstream to decode. Decode until the path is stable and refuse any `.` or `..` segment,
    splitting on backslashes too because some servers treat them as separators. A path that
    has not settled within MAX_PATH_DECODE_PASSES is refused as well.
    """
    decoded = path
    for _ in range(MAX_PATH_DECODE_PASSES):
        if any(segment in DOT_SEGMENTS for segment in _SEGMENT_SEPARATORS.split(decoded)):
            return True
        next_decoded = unquote(decoded)
        if next_decoded == decoded:
            return False
        decoded = next_decoded
    return True


def upstream_api_prefix(client: httpx.AsyncClient) -> str:
    """The upstream path every proxied request must stay under: the base URL's path plus `api/`."""
    return f"{client.base_url.path.rstrip('/')}/api/"


def is_within_upstream_api(client: httpx.AsyncClient, upstream: httpx.Request) -> bool:
    """Whether the built upstream request still targets the Catalog API's `/api/` tree."""
    path = upstream.url.path
    return path.startswith(upstream_api_prefix(client)) and not has_dot_segment(path)


def is_streaming_path(path: str) -> bool:
    return path.strip("/") in STREAMING_PATHS


def proxy_timeout(path: str) -> httpx.Timeout:
    if is_streaming_path(path):
        return httpx.Timeout(PROXY_TIMEOUT_SECONDS, read=None)
    return httpx.Timeout(PROXY_TIMEOUT_SECONDS)


def forwarded_headers(request: Request) -> dict[str, str]:
    headers = {key: value for key, value in request.headers.items() if key.lower() not in PROXY_SKIP_HEADERS}
    if request.client:
        headers["x-forwarded-for"] = request.client.host
    headers["x-forwarded-proto"] = request.url.scheme
    return headers


def encode_path(path: str) -> str:
    """Percent-encode each segment of the decoded route path for the upstream URL.

    The route receives `{path:path}` already decoded, so a `%3F` or `%23` the client sent arrives
    as `?` or `#`. Interpolated as-is into the upstream URL, httpx read it as the start of a query
    or fragment and cut the path there: `/api/foo%3Fadmin=1` reached the upstream as `/api/foo`.
    Encoding every segment keeps the path whole; the upstream decodes it back to the same segments
    the route saw and the contract was checked against.
    """
    return "/".join(quote(segment, safe="") for segment in path.split("/"))


class RequestBodyTooLargeError(Exception):
    """The client's request body is over MAX_REQUEST_BODY_BYTES."""


async def read_limited_body(request: Request, limit: int = MAX_REQUEST_BODY_BYTES) -> bytes:
    """Read the request body, refusing one over `limit` bytes.

    A declared `Content-Length` over the limit is refused before a byte is read. When the length is
    missing (chunked) or understated, reading stops as soon as the bytes received pass the limit, so
    memory and the upstream never see more than `limit` bytes.
    """
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > limit:
                raise RequestBodyTooLargeError
        except ValueError:
            pass  # malformed length: the server rejects it; the streaming check below still bounds the read
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise RequestBodyTooLargeError
    return bytes(body)


async def build_upstream_request(client: httpx.AsyncClient, path: str, request: Request) -> httpx.Request:
    return client.build_request(
        method=request.method,
        url=f"/api/{encode_path(path)}",
        params=httpx.QueryParams(tuple(request.query_params.multi_items())),
        content=await read_limited_body(request),
        headers=forwarded_headers(request),
        timeout=proxy_timeout(path),
    )


def response_headers(headers: Mapping[str, str]) -> dict[str, str]:
    return {key: value for key, value in headers.items() if key.lower() not in SKIP_RESPONSE_HEADERS}
