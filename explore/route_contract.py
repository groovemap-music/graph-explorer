"""The Catalog API operations the proxy may forward, read from the promoted producer contract.

`contracts/catalog-api/graph-explorer/v1/routes.json` lists every method and path this consumer
uses. The proxy forwards exactly those pairs and answers 404 for anything else, so the public edge
exposes the contract and not the whole of `catalog-api`'s `/api/` tree.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any
from urllib.parse import unquote


# Where the wheel carries the contract (see `[tool.hatch.build.targets.wheel.force-include]`).
PACKAGED_CONTRACT = Path(__file__).resolve().parent / "contract" / "routes.json"
# Where a source checkout keeps it: the promoted file itself, with its provenance beside it.
SOURCE_CONTRACT = Path(__file__).resolve().parents[1] / "contracts" / "catalog-api" / "graph-explorer" / "v1" / "routes.json"
API_PREFIX = "/api/"


class Parameter(Enum):
    """A `{parameter}` segment of a path template, by what catalog-api's router lets it hold."""

    # `{name}`: exactly one segment, so its value never holds a `/`.
    SEGMENT = "segment"
    # `{name:path}`: the rest of the path, one or more segments, so its value may hold a `/`.
    PATH = "path"


# A path template is a tuple of segments: a literal string, or the kind of `{parameter}` it is.
type Template = tuple[str | Parameter, ...]


def contract_path() -> Path:
    """The contract this process enforces: the packaged copy, else the source checkout's."""
    for candidate in (PACKAGED_CONTRACT, SOURCE_CONTRACT):
        if candidate.is_file():
            return candidate
    msg = f"Catalog API route contract not found at {PACKAGED_CONTRACT} or {SOURCE_CONTRACT}"
    raise FileNotFoundError(msg)


def _segment(segment: str) -> str | Parameter:
    if not (segment.startswith("{") and segment.endswith("}")):
        return segment
    # Starlette's other convertors (`int`, `float`, `uuid`, `str`) all stop at a `/`.
    return Parameter.PATH if segment.endswith(":path}") else Parameter.SEGMENT


def _template(path: str) -> Template:
    if not path.startswith(API_PREFIX):
        msg = f"contract path {path!r} is not under {API_PREFIX}"
        raise ValueError(msg)
    segments = path.removeprefix(API_PREFIX).split("/")
    if any(not segment for segment in segments):
        msg = f"contract path {path!r} has an empty segment"
        raise ValueError(msg)
    template = tuple(_segment(segment) for segment in segments)
    # A `{name:path}` takes the rest of the path, so only literals may follow it (the credits
    # `/profile` and `/timeline` sub-routes); a parameter after it would have no defined extent.
    if template.count(Parameter.PATH) > 1:
        msg = f"contract path {path!r} has more than one {{name:path}} parameter"
        raise ValueError(msg)
    if Parameter.PATH in template and any(isinstance(segment, Parameter) for segment in template[template.index(Parameter.PATH) + 1 :]):
        msg = f"contract path {path!r} has a parameter after its {{name:path}} parameter"
        raise ValueError(msg)
    return template


def _matches(template: Template, raw_segments: list[str]) -> bool:
    """Whether the raw (still percent-encoded) segments are what catalog-api routes to `template`.

    catalog-api decodes the forwarded path before it routes, so a literal must equal the decoded
    segment, a `{name}` must not decode to anything holding a `/` (catalog-api would split it and
    route the request somewhere else), and only a `{name:path}` may take a `/`, sent either
    encoded inside one segment or as several segments. Literals after it (`/profile`) are matched
    from the end, because catalog-api reads a value ending in that literal as the sub-route.
    """
    if Parameter.PATH in template:
        index = template.index(Parameter.PATH)
        tail = template[index + 1 :]
        if len(raw_segments) < index + 1 + len(tail):
            return False
        rest = raw_segments[index : len(raw_segments) - len(tail)]
        if not rest or not all(rest):
            return False
        fixed = template[:index] + tail
        raw_segments = raw_segments[:index] + raw_segments[len(raw_segments) - len(tail) :]
    else:
        fixed = template
    if len(fixed) != len(raw_segments):
        return False
    for expected, raw in zip(fixed, raw_segments, strict=True):
        decoded = unquote(raw)
        if expected is Parameter.SEGMENT:
            if not decoded or "/" in decoded:
                return False
        elif decoded != expected:
            return False
    return True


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

    def allows(self, method: str, raw_path: str) -> bool:
        """Whether `method` on `/api/{raw_path}` is a declared operation.

        `raw_path` is the path after `/api/` as the client sent it, still percent-encoded, so an
        encoded `/` (`AC%2FDC`) stays inside the segment it was sent in. Matching the decoded path
        instead saw one segment too many and refused every name with a slash in it.
        """
        segments = raw_path.split("/")
        return any(_matches(template, segments) for template in self.templates.get(method, ()))
