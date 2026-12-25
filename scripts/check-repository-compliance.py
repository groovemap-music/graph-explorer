"""Validate graph-explorer identity, automation, documentation, and exposure policy."""

import importlib.util
import json
import re
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
PYTHON_LIBRARIES_REVISION = "a81314453ac6d72870d415567d0fac330e5a9278"
DESIGN_REVISION = "46763e413dcd326a5b44e68a48b82bb9278b67eb"
E2E_PROJECTS = {"chromium", "firefox", "webkit", "iphone", "ipad"}
EXPECTED_BROWSER_COVERAGE = [
    {
        "project": project,
        "lcov": f"coverage/e2e/{project}/lcov.info",
        "artifacts": [f"test-results/{project}", f"coverage/e2e/raw/{project}"],
    }
    for project in ("chromium", "firefox", "webkit", "iphone", "ipad")
]


_pin_spec = importlib.util.spec_from_file_location("verify_automation_pin", ROOT / "scripts/verify-automation-pin.py")
assert _pin_spec is not None and _pin_spec.loader is not None
verify_automation_pin = importlib.util.module_from_spec(_pin_spec)
_pin_spec.loader.exec_module(verify_automation_pin)


def automation_pins(workflow: str, reusable: str) -> list[tuple[str, str]]:
    """Return (sha, tag) for each pin of `reusable` in a workflow, validating its shape and every pin in the file.

    Only the shape is enforced ('@<40 lowercase hex> # vX.Y.Z'), so a Dependabot bump does not break this check.
    Whether the SHA is the release its comment names is checked against the remote by scripts/verify-automation-pin.py.
    """
    pins = verify_automation_pin.parse_workflow(workflow, (ROOT / ".github/workflows" / workflow).read_text())
    return [(sha, tag) for _, name, sha, tag in pins if name == reusable]


def workflow_jobs(text: str) -> set[str]:
    """Return top-level job IDs from a workflow's jobs section."""
    jobs = text.split("\njobs:\n", 1)[1]
    return set(re.findall(r"(?m)^  ([a-zA-Z0-9_-]+):\s*$", jobs))


def explicit_repository_path(value: str) -> bool:
    """Mirror reusable-ci's `explicit_path` rule for artifact-paths entries.

    An entry must be a repository-relative path that normalization leaves unchanged:
    no trailing slash, no `./` prefix, no `..` segment, no glob or separator characters.
    """
    if not value or value != value.strip():
        return False
    if any(character in value for character in "\r\n,\\*?[]{}"):
        return False
    if value.startswith("!"):
        return False
    path = PurePosixPath(value)
    if path.is_absolute() or value.startswith("./") or ".." in path.parts:
        return False
    return path.as_posix() == value and value != "."


# The reusable-ci contract is pinned behaviour, so check it against known inputs.
assert explicit_repository_path("test-results/image-themes")
for rejected in ("test-results/image-themes/", "./test-results/image-themes", "test-results/../x", "a//b", "a/./b", "/abs", "a/*", "."):
    assert not explicit_repository_path(rejected), rejected


ci = (ROOT / ".github/workflows/ci.yml").read_text()
assert re.search(r"(?m)^  pull_request:\s*$", ci)
assert 'cron: "0 1 * * 6"' in ci
assert 'cron: "0 4 * * 1"' in ci
assert "github.actor" not in ci
assert "dependabot" not in ci.casefold()
assert "fallback-command" not in ci
assert workflow_jobs(ci) == {"required", "automation-pin"}
assert len(automation_pins("ci.yml", "reusable-ci.yml")) == 1
assert len(verify_automation_pin.parse_workflow("ci.yml", ci)) == 1
# The caller-owned pin guard: a plain job beside the reusable one, never routed through its commands.
pin_job = ci.split("\n  automation-pin:\n", 1)[1]
assert pin_job.count("    name: Automation pin\n") == 1
assert "    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n    steps:\n" in pin_job
assert pin_job.count("      - uses: ") == 1
assert re.search(
    r"(?m)^      - uses: actions/checkout@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+\n        with:\n          persist-credentials: false\n", pin_job
)
assert pin_job.rstrip("\n").endswith("      - run: python3 -I -B scripts/verify-automation-pin.py")
assert "secrets" not in pin_job and "setup-" not in pin_job and "check-command" not in pin_job
for required_input in (
    "language: mixed",
    "coverage-command: just coverage",
    "secret-scan-command: just secret-scan",
    "e2e-setup-command: just e2e-setup",
    "e2e-instrument-command: just e2e-instrument",
    "e2e-command: just e2e-run",
    "e2e-post-command: just e2e-post",
    "e2e-matrix: true",
    "upload-codecov: true",
    "image-command: just image",
    "artifact-paths: test-results/image-themes",
    "CODECOV_TOKEN: ${{ secrets.CODECOV_TOKEN }}",
):
    assert required_input in ci
artifact_paths_values = re.findall(r"(?m)^      artifact-paths: (.+)$", ci)
assert len(artifact_paths_values) == 1, "ci.yml must declare exactly one artifact-paths input"
assert explicit_repository_path(artifact_paths_values[0].strip()), (
    f"artifact-paths {artifact_paths_values[0]!r} changes under normalization; "
    "reusable-ci requires an explicit repository-relative path (no trailing slash, ./ or ..)"
)
coverage_mapping_match = re.search(
    r"(?m)^      browser-coverage-mapping: >-\n(?P<body>(?:^        .*\n)+)",
    ci,
)
assert coverage_mapping_match is not None
coverage_mapping = json.loads(" ".join(line.strip() for line in coverage_mapping_match.group("body").splitlines()))
assert coverage_mapping == EXPECTED_BROWSER_COVERAGE
assert "coverage/e2e/*/lcov.info" not in ci
assert "coverage/e2e/raw/**/*.json" not in ci
assert "test-results/**/*" not in ci
assert "coverage-flags: python,javascript,explorer" in ci
# Each project job saves its own LCOV, so no job produces a merged report for Codecov to receive.
assert "coverage/e2e/lcov.info" not in ci
assert not any(f"e2e-{project}" in ci for project in E2E_PROJECTS)
assert "secrets: inherit" not in ci
for marker in (
    "requires-private-library",
    "private-library-client-id",
    "private-library-revision",
    "private_library_private_key",
    "groovemap_ci_app_client_id",
    "groovemap_ci_app_private_key",
):
    assert marker not in ci.lower()

justfile = (ROOT / "Justfile").read_text()
assert "uv run ruff format --check ." in justfile
assert "uvx --from ruff" not in justfile
assert "check: source-check secret-scan typecheck test js-test build artifact-check" in justfile
assert "js-test: web-dependencies" in justfile
assert "coverage: test web-dependencies" in justfile
assert "web-build: web-dependencies" in justfile
assert "artifact-check: build" in justfile
assert "bash scripts/release-dry-run.sh --reuse-packages" in justfile
assert "uv run cz bump --version-files-only" in justfile
assert "uv run cz bump --files-only" not in justfile
assert "uv run python scripts/check-docs.py" in justfile
assert not re.search(r"(?m)^[ \t]*python\b", justfile), (
    "Justfile recipes must invoke `uv run python`, not a bare `python` that may be absent from PATH"
)

source_check = justfile.split("source-check:", 1)[1].split("\n\n", 1)[0]
assert "npm " not in source_check
assert "build:web" not in source_check
assert "gitleaks" not in source_check

secret_scan = justfile.split("secret-scan:\n", 1)[1].split("\n\n", 1)[0]
assert secret_scan.count("gitleaks git") == 1
assert secret_scan.count("gitleaks dir") == 1

release = (ROOT / ".github/workflows/release.yml").read_text()
assert "attestations: write" in release
assert len(automation_pins("release.yml", "reusable-release.yml")) == 1
assert len(verify_automation_pin.parse_workflow("release.yml", release)) == 1
for required_input in (
    "repository-name: graph-explorer",
    "release-command: just release-dry-run",
    "publish-image: true",
    "prepare-image-command: just prepare-runtime-wheel",
):
    assert required_input in release
assert re.findall(r"(?m)^      platforms: (.+)$", release) == ["linux/amd64,linux/arm64"]
assert "secrets: inherit" not in release
for marker in (
    "requires-private-library",
    "private-library-client-id",
    "private-library-revision",
    "private_library_private_key",
    "groovemap_ci_app_client_id",
    "groovemap_ci_app_private_key",
):
    assert marker not in release.lower()

pyproject = (ROOT / "pyproject.toml").read_text()
codeowners = (ROOT / ".github/CODEOWNERS").read_text()
assert re.search(r"(?m)^/\.github/workflows/ +@\S+", codeowners)
assert re.search(r"(?m)^/scripts/verify-automation-pin\.py +@\S+", codeowners)

assert "https://github.com/groovemap-music/python-libraries.git" in pyproject
assert PYTHON_LIBRARIES_REVISION in pyproject
# The image installs the runtime wheel this script builds, so it must build the locked revision.
assert f'expected="{PYTHON_LIBRARIES_REVISION}"' in (ROOT / "scripts/prepare-runtime-wheel.sh").read_text()

workflow_names = {path.name.casefold() for path in (ROOT / ".github/workflows").iterdir()}
assert not any("renovate" in name or "claude" in name for name in workflow_names)
assert not any(path.name.casefold().startswith("renovate") for path in ROOT.iterdir())

matrix = (ROOT / "scripts/run-e2e-matrix.sh").read_text()
projects_match = re.search(r"projects=\(([^)]+)\)", matrix)
assert projects_match is not None
assert set(projects_match.group(1).split()) == E2E_PROJECTS
assert '--output="test-results/${project}/playwright"' in matrix
assert "E2E_PROJECT" in matrix
instrument = (ROOT / "explore/scripts/instrument-e2e-coverage.mjs").read_text()
instrument_guard = (ROOT / "scripts/instrument-e2e-coverage.sh").read_text()
restore = (ROOT / "explore/scripts/e2e-coverage-sources.mjs").read_text()
finalize = (ROOT / "explore/scripts/finalize-e2e-coverage.mjs").read_text()
assert "istanbul-lib-instrument" in instrument
assert instrument_guard.index("trap restore_on_failure EXIT") < instrument_guard.index("node explore/scripts/instrument-e2e-coverage.mjs")
assert "restoreSources();" in instrument
assert "e2e-original" in restore
assert "Missing Istanbul coverage" in finalize
assert set(re.findall(r'"(chromium|firefox|webkit|iphone|ipad)"', finalize)) == E2E_PROJECTS
assert "process.env.E2E_PROJECT" in finalize
assert "finally" in finalize and "restoreSources();" in finalize

conftest = (ROOT / "tests/conftest.py").read_text()
assert "def _finalize_e2e_page(" in conftest
assert 'instance.screenshot(path=artifact_root / f"{node_digest}.png"' in conftest
assert "context.tracing.stop" in conftest
assert "context.close()" in conftest
assert "finally:" in conftest

package = json.loads((ROOT / "explore/package.json").read_text())
for dependency in ("istanbul-lib-coverage", "istanbul-lib-instrument", "istanbul-lib-report", "istanbul-reports"):
    assert dependency in package["devDependencies"]

private_planning = (
    ROOT / ".planning",
    ROOT / "docs/superpowers/plans",
    ROOT / "docs/superpowers/specs",
    ROOT / "docs/extraction.md",
)
assert not any(path.exists() for path in private_planning)
rehearsal = (ROOT / "scripts/rehearse-history-sanitization.sh").read_text()
assert "--mirror --no-local" in rehearsal
assert "filter-repo --force --invert-paths" in rehearsal
assert "remote-cutover-approved=false" in rehearsal
assert "public-visibility-approved=false" in rehearsal
assert 'gitleaks git --config "${gitleaks_config}"' in rehearsal
assert 'trufflehog git "file://${sanitized_repo}" --bare --fail --only-verified' in rehearsal
assert 'cd "${sanitized_worktree}"' in rehearsal
assert not re.search(r"\bgit\s+push\b", rehearsal)

readme = (ROOT / "README.md").read_text()
docs_index = (ROOT / "docs/README.md").read_text()
assert "GrooveMap Graph Explorer" in readme
assert "graph-explorer" in readme
assert "```mermaid" in readme
assert "architecture.md" in docs_index
assert "release-compliance.md" in docs_index
assert "history-rewrite-gate.md" in docs_index
assert "active release workflow" in readme
assert "explicitly approved `v*` tag" in readme
assert "publishing workflow remains disabled" not in readme
assert "```mermaid" in (ROOT / "docs/architecture.md").read_text()
assert "```mermaid" in (ROOT / "docs/release-compliance.md").read_text()
assert "configuration.md" in docs_index
assert "user-guide.md" in docs_index

architecture = (ROOT / "docs/architecture.md").read_text()
for component in (
    "ApplicationLifecycle",
    "GraphSessionState",
    "UserPaneState",
    "SettingsState",
    "ApiTransport",
    "proxy_transport",
):
    assert component in architecture
# The route contract's revision is read from the promoted provenance rather than
# pinned here, so a promotion updates the table it is checked against instead of
# passing because both copies are equally stale.
contract_source = json.loads((ROOT / "contracts/catalog-api/graph-explorer/v1/source.json").read_text())
for revision in (
    contract_source["producer_commit"],
    PYTHON_LIBRARIES_REVISION,
    DESIGN_REVISION,
):
    assert revision in architecture

configuration = (ROOT / "docs/configuration.md").read_text()
for setting in ("API_BASE_URL", "CORS_ORIGINS", "FORWARDED_ALLOW_IPS", "LOG_LEVEL"):
    assert setting in configuration
for entry_point in ("explore.explore:main", "GET /health", "/api/{path:path}", "GET :8007/health"):
    assert entry_point in configuration

user_guide = (ROOT / "docs/user-guide.md").read_text()
for workflow in ("Explore", "Trends", "Find Path", "Search", "Insights", "Genres", "Credits", "Ask"):
    assert workflow in user_guide
for accessibility_contract in ("Arrow Down/Arrow Up", "Control+K", "Escape", "native multi-select"):
    assert accessibility_contract in user_guide

source = (ROOT / "explore/explore.py").read_text()
assert 'SERVICE_NAME = "graph-explorer"' in source
assert "GrooveMap graph-explorer" in source
assert 'Path("/logs/graph-explorer.log")' in source
assert "graph-explorer" in (ROOT / "explore/static/index.html").read_text()

dockerfile = (ROOT / "Dockerfile").read_text()
assert 'org.opencontainers.image.title="graph-explorer"' in dockerfile
assert 'org.opencontainers.image.source="https://github.com/groovemap-music/graph-explorer"' in dockerfile
assert 'org.opencontainers.image.revision="${VCS_REF}"' in dockerfile

brand_source = json.loads((ROOT / "explore/static/brand/source.json").read_text())
assert brand_source["producer_repository"] == "https://github.com/groovemap-music/design"
assert brand_source["producer_commit"] == DESIGN_REVISION
