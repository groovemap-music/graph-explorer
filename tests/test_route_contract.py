"""The proxy's operation allowlist, read from the promoted Catalog API contract."""

import json
from pathlib import Path

import pytest

from explore import route_contract
from explore.route_contract import RouteContract


ROOT = Path(__file__).resolve().parents[1]
PROMOTED = ROOT / "contracts/catalog-api/graph-explorer/v1/routes.json"


def _contract(*operations: tuple[str, str]) -> RouteContract:
    return RouteContract.from_document(
        {"operations": {f"op{index}": {"method": method, "path": path} for index, (method, path) in enumerate(operations)}}
    )


def test_promoted_contract_declares_every_operation_it_lists() -> None:
    document = json.loads(PROMOTED.read_text())
    contract = RouteContract.load(PROMOTED)
    declared = {(operation["method"], operation["path"]) for operation in document["operations"].values()}
    assert sum(len(templates) for templates in contract.templates.values()) == len(declared)
    assert "PATCH" not in contract.templates


@pytest.mark.parametrize(
    ("method", "path", "expected"),
    [
        ("GET", "search", True),
        ("GET", "credits/person/Björk", True),
        ("GET", "credits/person/a?admin=1#frag", True),
        ("GET", "credits/person/x/profile", True),
        ("PUT", "user/consent/analytics", True),
        ("POST", "search", False),
        ("PATCH", "search", False),
        ("get", "search", False),
        ("GET", "search/", False),
        ("GET", "credits/person/", False),
        ("GET", "credits/person/x/secret", True),
        ("GET", "credits/person/x/y/profile", True),
        ("GET", "credits/person/AC%2FDC/profile", True),
        ("GET", "credits/person/x/profile/extra", True),
        ("GET", "credits/person//profile", False),
        ("GET", "credits/person/profile", True),
        ("GET", "admin/users", False),
        ("GET", "", False),
        # The path is matched as sent, so an encoded slash stays inside its segment...
        ("GET", "node/AC%2FDC", True),
        ("GET", "node/Funk%20%2F%20Soul", True),
        ("GET", "lookup/catalog_number/WARP%2F123", True),
        # ...and a `{name:path}` value may also be sent as several segments, as catalog-api routes it.
        ("GET", "lookup/catalog_number/WARP/123", True),
        ("GET", "node/a/b/c", True),
        ("GET", "node/AC%2FDC/", False),
        ("GET", "node/a//b", False),
        ("GET", "lookup/catalog_number", False),
        # A literal must decode to itself, and a `{name}` may not hold a slash, encoded or not.
        ("GET", "n%6Fde/AC%2FDC", True),
        ("GET", "node%2FAC", False),
        ("GET", "credits/person/AC%2FDC", True),
        ("GET", "credits/person/x%2Fprofile", True),
        ("GET", "credits/connections/AC%2FDC", False),
        ("GET", "lookup/catalog%2Fnumber/WARP", False),
        ("GET", "credits/person/%2F", True),
        ("PATCH", "node/AC%2FDC", False),
    ],
)
def test_allows_only_declared_method_and_path_pairs(method: str, path: str, expected: bool) -> None:
    contract = _contract(
        ("GET", "/api/search"),
        ("GET", "/api/credits/person/{name:path}"),
        ("GET", "/api/credits/person/{name:path}/profile"),
        ("GET", "/api/credits/connections/{name}"),
        ("PUT", "/api/user/consent/{purpose}"),
        ("GET", "/api/node/{node_id:path}"),
        ("GET", "/api/lookup/{provider}/{value:path}"),
    )
    assert contract.allows(method, path) is expected


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        ({"method": "GET", "path": "/metrics"}, "not under /api/"),
        ({"method": "GET", "path": "/api/a//b"}, "empty segment"),
        ({"method": "GET", "path": "/api/a/"}, "empty segment"),
        ({"method": "get", "path": "/api/a"}, "invalid method"),
        ({"method": "GET", "path": "/api/a/{rest:path}/{b}"}, "parameter after its"),
        ({"method": "GET", "path": "/api/a/{rest:path}/{more:path}"}, "more than one"),
    ],
)
def test_rejects_a_malformed_contract(operation: dict[str, str], message: str) -> None:
    with pytest.raises(ValueError, match=message):
        RouteContract.from_document({"operations": {"bad": operation}})


def test_rejects_an_empty_contract() -> None:
    with pytest.raises(ValueError, match="no operations"):
        RouteContract.from_document({"operations": {}})


def test_contract_path_prefers_the_packaged_copy(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    packaged = tmp_path / "routes.json"
    packaged.write_text("{}")
    monkeypatch.setattr(route_contract, "PACKAGED_CONTRACT", packaged)
    assert route_contract.contract_path() == packaged


def test_contract_path_falls_back_to_the_source_checkout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(route_contract, "PACKAGED_CONTRACT", tmp_path / "absent.json")
    assert route_contract.contract_path() == PROMOTED


def test_a_missing_contract_fails_loudly(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The service loads the contract at import; with none it must not start as an open proxy.
    monkeypatch.setattr(route_contract, "PACKAGED_CONTRACT", tmp_path / "absent.json")
    monkeypatch.setattr(route_contract, "SOURCE_CONTRACT", tmp_path / "also-absent.json")
    with pytest.raises(FileNotFoundError, match="route contract not found"):
        RouteContract.load()
