from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
CI_TARGET = "groovemap-music/automation/.github/workflows/reusable-ci.yml@9c0473aa7042f4cd78939d4a4e8254af879c501d"
E2E_MATRIX_INPUT = "      e2e-matrix: true\n"
PLATFORMS_INPUT = "      platforms: linux/amd64,linux/arm64\n"
RELEASE_TARGET = "groovemap-music/automation/.github/workflows/reusable-release.yml@d55ef787d397054b781473162aa6d475a9f376d9"


@pytest.mark.parametrize(
    ("workflow", "target", "replacement", "accepted"),
    [
        ("ci.yml", CI_TARGET, CI_TARGET, True),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("9c0473aa7042f4cd78939d4a4e8254af879c501d", "b80cccb7c514b0e394cbdfc90b386ac0877370fc"), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("9c0473aa7042f4cd78939d4a4e8254af879c501d", "dbf22ed83d486e9484fc8c6385c7c3e5995700e4"), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("groovemap-music/automation", "foreign/automation"), False),
        ("ci.yml", CI_TARGET, CI_TARGET.replace("9c0473aa7042f4cd78939d4a4e8254af879c501d", "0" * 40), False),
        ("ci.yml", E2E_MATRIX_INPUT, "", False),
        ("release.yml", RELEASE_TARGET, RELEASE_TARGET, True),
        (
            "release.yml",
            RELEASE_TARGET,
            RELEASE_TARGET.replace("d55ef787d397054b781473162aa6d475a9f376d9", "833cb464507678c38ab78bd4718ce697399463e9"),
            False,
        ),
        (
            "release.yml",
            RELEASE_TARGET,
            RELEASE_TARGET.replace("d55ef787d397054b781473162aa6d475a9f376d9", "9c0473aa7042f4cd78939d4a4e8254af879c501d"),
            False,
        ),
        ("release.yml", PLATFORMS_INPUT, "", False),
        ("release.yml", PLATFORMS_INPUT, "      platforms: linux/amd64\n", False),
    ],
    ids=[
        "current-ci",
        "old-ci",
        "previous-ci",
        "foreign-ci-repository",
        "foreign-ci-revision",
        "matrix-opt-in-removed",
        "unchanged-release",
        "altered-release",
        "previous-release",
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
        assert "AssertionError" in result.stderr
