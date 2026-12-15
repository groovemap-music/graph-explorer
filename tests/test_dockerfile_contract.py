"""Static regression tests for the repository-owned runtime image."""

import re
import shlex
from pathlib import Path


ROOT = Path(__file__).parent.parent
DOCKERFILE = (ROOT / "Dockerfile").read_text()
SENSITIVE_ENV = re.compile(r"(?:PASSWORD|USERNAME|SECRET|TOKEN|CREDENTIAL|PRIVATE_KEY)(?:$|_)")


def _instructions() -> list[str]:
    instructions: list[str] = []
    parts: list[str] = []
    for raw_line in DOCKERFILE.splitlines():
        line = raw_line.strip()
        if not parts and (not line or line.startswith("#")):
            continue
        continued = line.endswith("\\")
        parts.append(line.removesuffix("\\").rstrip())
        if not continued:
            instructions.append(" ".join(parts))
            parts.clear()
    return instructions


def test_image_build_receives_the_route_contract_the_proxy_enforces() -> None:
    # The wheel force-includes the contract from this path, and the proxy will not start without it.
    assert "COPY contracts/catalog-api/graph-explorer/v1/routes.json ./contracts/catalog-api/graph-explorer/v1/routes.json" in DOCKERFILE
    assert "contracts" not in (ROOT / ".dockerignore").read_text().split()


def test_image_metadata_uses_repository_name() -> None:
    assert 'org.opencontainers.image.title="graph-explorer"' in DOCKERFILE
    assert "github.com/groovemap-music/graph-explorer" in DOCKERFILE


def test_image_metadata_reports_license_and_exact_revision() -> None:
    assert 'org.opencontainers.image.licenses="AGPL-3.0-only"' in DOCKERFILE
    assert 'org.opencontainers.image.revision="${VCS_REF}"' in DOCKERFILE


def test_image_ships_first_party_legal_files() -> None:
    assert "LICENSE NOTICE COMMERCIAL-LICENSING.md BRAND-NOTICE.md /usr/share/doc/graph-explorer/" in DOCKERFILE


def test_runtime_user_is_numeric_and_non_root() -> None:
    users = [line.removeprefix("USER ") for line in _instructions() if line.startswith("USER ")]
    assert users
    assert users[-1] in {"1000:1000", "${UID}:${GID}"}


def test_healthcheck_uses_exec_form() -> None:
    healthchecks = [line for line in _instructions() if line.startswith("HEALTHCHECK ")]
    assert healthchecks
    assert 'CMD ["' in healthchecks[0]


def test_image_does_not_persist_credential_placeholders() -> None:
    for instruction in _instructions():
        if instruction.startswith("ENV "):
            keys = (assignment.split("=", 1)[0] for assignment in shlex.split(instruction.removeprefix("ENV ")))
            assert not [key for key in keys if SENSITIVE_ENV.search(key)]


def test_image_recipe_runs_the_packaged_theme_check() -> None:
    justfile = (ROOT / "Justfile").read_text()
    image_recipe = justfile.split("image: prepare-runtime-wheel", 1)[1].split("\n\n", 1)[0]

    assert "    just image-themes\n" in image_recipe + "\n"
    assert "not image" in justfile  # the default pytest run must not need a container
