"""Graph Explorer ships no upstream orjson, directly or through groovemap-runtime.

orjson up to and including 3.13.0 (the latest release as of 2026-12-15) is affected by
PYSEC-2026-4403..4406, and no fixed release exists. No first-party module needs a fast codec, so
the direct orjson dependency is gone: the app's own responses go through the standard library, and
proxied catalog-api bodies are forwarded as the bytes received. The project declares meteorjson,
Trail of Bits' fork with those defects fixed, at its first patched release, so the codec the
runtime pulls in can never resolve below it; code that comes to need a fast codec must use it.

``groovemap-runtime`` renders structured logs with a fast codec. Its pin is at a
``python-libraries`` revision that uses meteorjson, so ``uv.lock`` holds no orjson at all and
``uv run pip-audit`` (the Python half of ``just audit``) passes without an ignore.
"""

from __future__ import annotations

import ast
import re
import tomllib
from pathlib import Path
from typing import Any

import httpx
import pytest

from explore import explore as service


ROOT = Path(__file__).parent.parent
FIRST_PARTY_DIRS = ("explore", "tests", "scripts")


def _toml(name: str) -> dict[str, Any]:
    return tomllib.loads((ROOT / name).read_text())


def _requirement_name(spec: str) -> str:
    match = re.match(r"[A-Za-z0-9._-]+", spec)
    assert match, spec
    return match[0].lower()


def test_project_does_not_declare_orjson() -> None:
    project = _toml("pyproject.toml")
    declared = project["project"]
    groups = [declared["dependencies"], *declared.get("optional-dependencies", {}).values(), *project["dependency-groups"].values()]
    names = {_requirement_name(spec) for group in groups for spec in group if isinstance(spec, str)}

    assert "orjson" not in names


def test_project_holds_meteorjson_at_the_patched_release() -> None:
    declared = {_requirement_name(spec): spec for spec in _toml("pyproject.toml")["project"]["dependencies"]}

    assert declared["meteorjson"] == "meteorjson>=3.13.0,<4"


def test_lock_holds_no_orjson() -> None:
    lock = _toml("uv.lock")["package"]
    dependents = {
        package["name"]
        for package in lock
        for group in (
            package.get("dependencies", []),
            *package.get("optional-dependencies", {}).values(),
            *package.get("dev-dependencies", {}).values(),
        )
        for dependency in group
        if dependency["name"] == "orjson"
    }

    assert dependents == set()
    assert "orjson" not in {package["name"] for package in lock}


def test_runtime_renders_logs_with_meteorjson() -> None:
    runtime = next(package for package in _toml("uv.lock")["package"] if package["name"] == "groovemap-runtime")

    assert "meteorjson" in {dependency["name"] for dependency in runtime["dependencies"]}


def test_no_first_party_module_imports_orjson() -> None:
    offenders = []
    for directory in FIRST_PARTY_DIRS:
        for source in sorted((ROOT / directory).rglob("*.py")):
            if "node_modules" in source.parts:
                continue
            for node in ast.walk(ast.parse(source.read_text(), filename=str(source))):
                if isinstance(node, ast.Import):
                    modules = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                    modules = [node.module]
                else:
                    continue
                if any(module.split(".")[0] == "orjson" for module in modules):
                    offenders.append(f"{source.relative_to(ROOT)}:{node.lineno}")

    assert offenders == []


async def _get(path: str) -> httpx.Response:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=service.app), base_url="http://explorer") as client:
        return await client.get(path)


@pytest.mark.asyncio
async def test_health_response_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service, "get_health_data", lambda: {"status": "healthy", "service": "Björk", "n": [1, 2.5, None, True]})

    response = await _get("/health")

    assert response.content == b'{"status":"healthy","service":"Bj\xc3\xb6rk","n":[1,2.5,null,true]}'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "status", "body"),
    [
        (httpx.ReadTimeout, 504, b'{"error":"Request timed out"}'),
        (httpx.ConnectError, 502, b'{"error":"Upstream service error"}'),
    ],
)
async def test_proxy_error_response_bytes(monkeypatch: pytest.MonkeyPatch, failure: type[httpx.HTTPError], status: int, body: bytes) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise failure("boom", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(fail), base_url="http://catalog") as upstream:
        monkeypatch.setattr(service, "_http_client", upstream)
        response = await _get("/api/search")

    assert (response.status_code, response.content) == (status, body)


@pytest.mark.asyncio
async def test_proxied_json_is_forwarded_byte_for_byte(monkeypatch: pytest.MonkeyPatch) -> None:
    # Spacing, escapes, duplicate keys and oversized numbers would all change if the proxy re-encoded.
    body = b'{ "b":1,  "a":"Bj\\u00f6rk", "a":2, "big":18446744073709551616, "f":1.0E3 }\n'

    def answer(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={"content-type": "application/json"}, stream=httpx.ByteStream(body))

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer), base_url="http://catalog") as upstream:
        monkeypatch.setattr(service, "_http_client", upstream)
        response = await _get("/api/search")

    assert response.content == body


@pytest.mark.asyncio
@pytest.mark.parametrize("chunked", [False, True])
async def test_proxy_refuses_an_oversized_request_body_without_calling_upstream(monkeypatch: pytest.MonkeyPatch, chunked: bool) -> None:
    calls: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={})

    big = b"x" * (2 * 1024 * 1024)

    async def chunks():
        for i in range(0, len(big), 65536):
            yield big[i : i + 65536]

    async with httpx.AsyncClient(transport=httpx.MockTransport(answer), base_url="http://catalog") as upstream:
        monkeypatch.setattr(service, "_http_client", upstream)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=service.app), base_url="http://explorer") as client:
            response = await client.post("/api/auth/login", content=chunks() if chunked else big)

    assert response.status_code == 413
    assert calls == []
