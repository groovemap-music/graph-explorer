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
        ("GET", "credits/person/x/secret", False),
        ("GET", "credits/person/x/y/profile", False),
        ("GET", "admin/users", False),
        ("GET", "", False),
    ],
)
def test_allows_only_declared_method_and_path_pairs(method: str, path: str, expected: bool) -> None:
    contract = _contract(
        ("GET", "/api/search"),
        ("GET", "/api/credits/person/{name}"),
        ("GET", "/api/credits/person/{name}/profile"),
        ("PUT", "/api/user/consent/{purpose}"),
    )
    assert contract.allows(method, path) is expected


@pytest.mark.parametrize(
    ("operation", "message"),
    [
        ({"method": "GET", "path": "/metrics"}, "not under /api/"),
        ({"method": "GET", "path": "/api/a//b"}, "empty segment"),
        ({"method": "GET", "path": "/api/a/"}, "empty segment"),
        ({"method": "get", "path": "/api/a"}, "invalid method"),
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
