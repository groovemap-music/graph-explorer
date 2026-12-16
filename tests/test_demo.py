"""`just demo` lets a visitor see the app work without a reachable catalog-api."""

from __future__ import annotations

import json
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from tests.explore_test_app import DEMO_HOST


ROOT = Path(__file__).parent.parent
README = (ROOT / "README.md").read_text()


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind((DEMO_HOST, 0))
        return int(probe.getsockname()[1])


def test_demo_recipe_serves_the_mock_catalog_on_loopback() -> None:
    justfile = (ROOT / "Justfile").read_text()
    recipe = re.search(r"^demo:.*\n((?:[ \t]+.*\n?)+)", justfile, re.MULTILINE)
    assert recipe is not None, "the Justfile has no `demo` recipe"
    assert "web-build" in justfile.split("demo:", 1)[1].splitlines()[0], "demo must build the page it serves"
    assert "tests.explore_test_app --demo" in recipe.group(1)
    assert DEMO_HOST == "127.0.0.1"


def test_demo_answers_with_mock_catalog_data_and_the_page() -> None:
    port = _free_port()
    proc = subprocess.Popen(  # noqa: S603
        [sys.executable, "-m", "tests.explore_test_app", "--demo", str(port)],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        base = f"http://{DEMO_HOST}:{port}"
        deadline = time.monotonic() + 30
        while True:
            try:
                with urllib.request.urlopen(f"{base}/health", timeout=2) as response:  # noqa: S310
                    assert json.load(response)["status"] == "healthy"
                break
            except OSError:
                assert time.monotonic() < deadline, "the demo never came up"
                time.sleep(0.2)
        with urllib.request.urlopen(f"{base}/api/genre-tree", timeout=5) as response:  # noqa: S310
            assert json.load(response)["genres"], "the demo serves no catalog data"
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def test_readme_opens_with_strata_and_atlas_screenshots_that_exist() -> None:
    images = re.findall(r"!\[[^\]]*\]\(([^)]+)\)", README)
    assert images[:2] == ["docs/screenshots/discography-strata.png", "docs/screenshots/genre-atlas.png"]
    assert README.index(images[0]) < README.index("## Quick start")
    for image in images[:2]:
        assert (ROOT / image).stat().st_size > 10_000, f"{image} is missing or empty"


def test_readme_points_to_the_demo_and_the_deployment_repository() -> None:
    assert "just demo" in README
    assert "groovemap-music/deployment" in README
