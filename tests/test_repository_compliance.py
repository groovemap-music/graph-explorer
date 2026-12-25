from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
CI_TARGET = "groovemap-music/automation/.github/workflows/reusable-ci.yml@8e00573c94eac5e4f9a5cad6b989b51f6572fde5 # v0.1.0"
E2E_MATRIX_INPUT = "      e2e-matrix: true\n"
AUTOMATION_PIN_JOB = "      - run: python3 -I -B scripts/verify-automation-pin.py\n"
SHA = "8e00573c94eac5e4f9a5cad6b989b51f6572fde5"
PLATFORMS_INPUT = "      platforms: linux/amd64,linux/arm64\n"
RELEASE_TARGET = "groovemap-music/automation/.github/workflows/reusable-release.yml@8e00573c94eac5e4f9a5cad6b989b51f6572fde5 # v0.1.0"


@pytest.mark.parametrize(
    ("workflow", "target", "replacement", "accepted"),
    [
        ("ci.yml", CI_TARGET, CI_TARGET, True),
        # A Dependabot bump moves the SHA and the version together; the check validates shape, not a fixed SHA.
        ("ci.yml", CI_TARGET, CI_TARGET.replace(SHA, "b80cccb7c514b0e394cbdfc90b386ac0877370fc").replace("v0.1.0", "v0.2.0"), True),
        ("ci.yml", CI_TARGET, CI_TARGET.replace(" # v0.1.0", ""), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("# v0.1.0", "# 0.1.0"), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace(SHA, SHA.upper()), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace(SHA, SHA[:12]), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("groovemap-music/automation", "foreign/automation"), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("groovemap-music/automation", "GrooveMap-Music/Automation"), False),
        ("ci.yml", CI_TARGET, f'"{CI_TARGET}"', False),
        ("ci.yml", CI_TARGET + "\n", CI_TARGET + " \n", False),
        ("ci.yml", AUTOMATION_PIN_JOB, "", False),
        ("ci.yml", E2E_MATRIX_INPUT, "", False),
        ("release.yml", RELEASE_TARGET, RELEASE_TARGET, True),
        ("release.yml", RELEASE_TARGET, RELEASE_TARGET.replace(SHA, "833cb464507678c38ab78bd4718ce697399463e9").replace("v0.1.0", "v0.1.1"), True),
        ("release.yml", RELEASE_TARGET, RELEASE_TARGET.replace(" # v0.1.0", ""), False),
        ("release.yml", PLATFORMS_INPUT, "", False),
        ("release.yml", PLATFORMS_INPUT, "      platforms: linux/amd64\n", False),
    ],
    ids=[
        "current-ci",
        "bumped-ci",
        "ci-without-version-comment",
        "ci-version-without-v",
        "ci-uppercase-sha",
        "ci-short-sha",
        "foreign-ci-repository",
        "ci-repository-case",
        "ci-quoted-uses",
        "ci-trailing-space",
        "pin-job-removed",
        "matrix-opt-in-removed",
        "unchanged-release",
        "bumped-release",
        "release-without-version-comment",
        "platforms-removed",
        "amd64-only-release",
    ],
)
def test_actual_checker_enforces_independent_workflow_pins(tmp_path: Path, workflow: str, target: str, replacement: str, *, accepted: bool) -> None:
    inventory = subprocess.check_output(  # noqa: S603 - fixed tracked-source inventory
        ["git", "-C", str(ROOT), "ls-files", "-z"]  # noqa: S607 - trusted test PATH
    )
    for raw_path in inventory.decode().split("\0"):
        if raw_path:
            destination = tmp_path / raw_path
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / raw_path, destination)
    path = tmp_path / ".github/workflows" / workflow
    original = path.read_text()
    assert original.count(target) == 1
    path.write_text(original.replace(target, replacement))
    for arguments in (["init", "--quiet"], ["add", "."]):
        subprocess.run(  # noqa: S603 - fixed disposable repository setup
            ["git", "-C", str(tmp_path), *arguments],  # noqa: S607 - trusted test PATH
            check=True,
            capture_output=True,
        )
    result = subprocess.run(  # noqa: S603 - actual fixed checker in owned fixture
        [sys.executable, str(tmp_path / "scripts/check-repository-compliance.py")],
        cwd=tmp_path,
        check=False,
        capture_output=True,
        text=True,
    )
    assert (result.returncode == 0) is accepted, result.stdout + result.stderr
    if not accepted:
        assert "AssertionError" in result.stderr or "PinError" in result.stderr
