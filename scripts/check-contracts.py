"""Verify the promoted Catalog API route contract and consumer route usage."""

import argparse
import json
import re
import subprocess
import zipfile
from hashlib import sha256
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
# Where the wheel carries the contract the proxy enforces (pyproject's wheel force-include).
WHEEL_CONTRACT = "explore/contract/routes.json"


def route_pattern(path: str) -> re.Pattern[str]:
    """Convert a producer path template into a full-match expression."""
    pieces = re.split(r"(\{[^}]+\})", path)
    # `{name:path}` may hold a slash; any other parameter is one segment.
    return re.compile(
        "^" + "".join((".+" if piece.endswith(":path}") else "[^/]+") if piece.startswith("{") else re.escape(piece) for piece in pieces) + "$"
    )


def check_wheel(wheel: Path, contract_bytes: bytes) -> None:
    """The built wheel carries the promoted contract byte for byte, where the proxy loads it."""
    with zipfile.ZipFile(wheel) as archive:
        assert WHEEL_CONTRACT in archive.namelist(), f"{wheel.name} omits {WHEEL_CONTRACT}; the proxy would not start"
        assert archive.read(WHEEL_CONTRACT) == contract_bytes, f"{wheel.name} carries a {WHEEL_CONTRACT} that differs from the promoted contract"
    print(f"verified {WHEEL_CONTRACT} in {wheel.name}")


def check(producer_repo: Path | None = None, wheel: Path | None = None) -> None:
    contract_root = ROOT / "contracts/catalog-api/graph-explorer/v1"
    source = json.loads((contract_root / "source.json").read_text())
    contract_path = contract_root / "routes.json"
    contract = json.loads(contract_path.read_text())
    contract_bytes = contract_path.read_bytes()
    assert sha256(contract_bytes).hexdigest() == source["contract_sha256"]
    assert source["version"] == contract["version"] == 1
    assert len(source["producer_commit"]) == 40

    if producer_repo:
        producer_path = "api/contracts/graph-explorer/v1/routes.json"
        expected = subprocess.run(  # noqa: S603
            ["git", "-C", str(producer_repo), "show", f"{source['producer_commit']}:{producer_path}"],  # noqa: S607
            check=True,
            capture_output=True,
        ).stdout
        assert expected == contract_bytes, "promoted bytes differ from the pinned producer revision"
        assert sha256(expected).hexdigest() == source["contract_sha256"]
        print(f"verified {producer_path} at {source['producer_commit']} ({source['contract_sha256']})")

    if wheel:
        check_wheel(wheel, contract_bytes)

    # An operation carries its method and path, and may carry the query parameters the producer
    # promised this consumer, the fixed query values that select it and the response fields it promised. The key set is checked rather than ignored so a producer that
    # starts publishing a field this checker does not understand is a loud failure here rather
    # than a silently unverified promise.
    operation_keys = {"method", "path", "parameters", "query", "response_fields"}
    for name, operation in contract["operations"].items():
        assert set(operation) <= operation_keys, f"unknown keys in operation {name}: {sorted(set(operation) - operation_keys)}"
        assert {"method", "path"} <= set(operation), f"operation {name} is missing method or path"
        assert all(isinstance(parameter, str) for parameter in operation.get("parameters", ()))
        # A fixed query value is only meaningful for a parameter the operation declares.
        assert set(operation.get("query", {})) <= set(operation.get("parameters", ())), f"operation {name} fixes an undeclared query parameter"
        assert all(isinstance(field, str) for field in operation.get("response_fields", ()))

    patterns = [route_pattern(operation["path"]) for operation in contract["operations"].values()]
    literal_pattern = re.compile(r"['\"`](/api/[^'\"`? ]+)")
    for javascript in sorted((ROOT / "explore/static/js").glob("*.js")):
        for literal in literal_pattern.findall(javascript.read_text()):
            concrete = literal.replace("${entityType}", "artist")
            concrete = re.sub(r"\$\{[^}]+\}", "value", concrete)
            assert any(pattern.fullmatch(concrete) for pattern in patterns), f"uncontracted Catalog API route in {javascript.name}: {literal}"

    architecture = (ROOT / "docs/architecture.md").read_text()
    contract_source = json.loads((contract_root / "source.json").read_text())
    assert contract_source["producer_commit"] in architecture


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--producer-repo",
        type=Path,
        help="optionally verify the promoted bytes with git show from this local producer checkout",
    )
    parser.add_argument(
        "--wheel",
        type=Path,
        help="also verify that this built wheel carries the promoted contract the proxy enforces",
    )
    args = parser.parse_args()
    check(args.producer_repo, args.wheel)


if __name__ == "__main__":
    main()
