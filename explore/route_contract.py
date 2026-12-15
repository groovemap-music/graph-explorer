"""The Catalog API operations the proxy may forward, read from the promoted producer contract.

`contracts/catalog-api/graph-explorer/v1/routes.json` lists every method and path this consumer
uses. The proxy forwards exactly those pairs and answers 404 for anything else, so the public edge
exposes the contract and not the whole of `catalog-api`'s `/api/` tree.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any


# Where the wheel carries the contract (see `[tool.hatch.build.targets.wheel.force-include]`).
PACKAGED_CONTRACT = Path(__file__).resolve().parent / "contract" / "routes.json"
# Where a source checkout keeps it: the promoted file itself, with its provenance beside it.
SOURCE_CONTRACT = Path(__file__).resolve().parents[1] / "contracts" / "catalog-api" / "graph-explorer" / "v1" / "routes.json"
API_PREFIX = "/api/"

# A path template is a tuple of segments: a literal string, or None for a `{parameter}`.
type Template = tuple[str | None, ...]


def contract_path() -> Path:
    """The contract this process enforces: the packaged copy, else the source checkout's."""
    for candidate in (PACKAGED_CONTRACT, SOURCE_CONTRACT):
        if candidate.is_file():
            return candidate
    msg = f"Catalog API route contract not found at {PACKAGED_CONTRACT} or {SOURCE_CONTRACT}"
    raise FileNotFoundError(msg)


def _template(path: str) -> Template:
    if not path.startswith(API_PREFIX):
        msg = f"contract path {path!r} is not under {API_PREFIX}"
        raise ValueError(msg)
    segments = path.removeprefix(API_PREFIX).split("/")
    if any(not segment for segment in segments):
        msg = f"contract path {path!r} has an empty segment"
        raise ValueError(msg)
    return tuple(None if segment.startswith("{") and segment.endswith("}") else segment for segment in segments)


def _matches(template: Template, segments: list[str]) -> bool:
    return len(template) == len(segments) and all(
        bool(segment) if expected is None else segment == expected for expected, segment in zip(template, segments, strict=True)
    )


@dataclass(frozen=True)
class RouteContract:
    """The method and path-template pairs a consumer contract declares."""

    templates: dict[str, frozenset[Template]]

    @classmethod
    def from_document(cls, document: dict[str, Any]) -> RouteContract:
        templates: dict[str, set[Template]] = {}
        for name, operation in document["operations"].items():
            method = operation["method"]
            if not isinstance(method, str) or method != method.upper():
                msg = f"operation {name} has an invalid method {method!r}"
                raise ValueError(msg)
            templates.setdefault(method, set()).add(_template(operation["path"]))
        if not templates:
            msg = "the route contract declares no operations"
            raise ValueError(msg)
        return cls({method: frozenset(paths) for method, paths in templates.items()})

    @classmethod
    def load(cls, path: Path | None = None) -> RouteContract:
        return cls.from_document(json.loads((path or contract_path()).read_text()))

    def allows(self, method: str, path: str) -> bool:
        """Whether `method` on `/api/{path}` is a declared operation.

        `path` is the decoded path after `/api/`, which is also what `catalog-api` routes on once
        it decodes the forwarded URL, so a `{parameter}` matches exactly one non-empty segment there.
        """
        segments = path.split("/")
        return any(_matches(template, segments) for template in self.templates.get(method, ()))
