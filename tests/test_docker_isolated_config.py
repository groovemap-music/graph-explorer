"""Guards the credential-free Docker config used by scripts/build-image.sh.

The isolated config must still let the docker CLI discover plugins installed in the
operator's ~/.docker/cli-plugins (buildx on Homebrew lives there), or the build silently
falls back to the legacy builder. It must also carry no credentials.
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "scripts" / "docker-isolated-config.sh"
BUILD_SCRIPT = ROOT / "scripts" / "build-image.sh"

PLUGIN_METADATA = {
    "SchemaVersion": "0.1.0",
    "Vendor": "graph-explorer-tests",
    "Version": "0.0.0",
    "ShortDescription": "fake plugin for config discovery",
}

requires_docker = pytest.mark.skipif(shutil.which("docker") is None, reason="docker CLI not installed")


def _make_isolated_config(config_dir: Path, env: dict[str, str]) -> None:
    subprocess.run(  # noqa: S603 - fixed argv, no untrusted input
        ["bash", "-c", 'source "$1"; make_isolated_docker_config "$2"', "_", str(HELPER), str(config_dir)],  # noqa: S607
        check=True,
        env=env,
    )


def _fake_plugin(plugin_dir: Path) -> None:
    plugin_dir.mkdir(parents=True)
    plugin = plugin_dir / "docker-fakeplugin"
    metadata = json.dumps(PLUGIN_METADATA)
    plugin.write_text(
        f"#!/bin/sh\nif [ \"$1\" = \"docker-cli-plugin-metadata\" ]; then\n  printf '%s' '{metadata}'\n  exit 0\nfi\necho fakeplugin-ran\n"
    )
    plugin.chmod(plugin.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def test_helper_writes_plugin_dir_and_no_credentials(tmp_path: Path) -> None:
    home = tmp_path / "home"
    env = {**os.environ, "HOME": str(home)}
    env.pop("DOCKER_CONFIG", None)
    config_dir = tmp_path / "config"
    config_dir.mkdir()

    _make_isolated_config(config_dir, env)

    config = json.loads((config_dir / "config.json").read_text())
    assert config == {"cliPluginsExtraDirs": [str(home / ".docker" / "cli-plugins")]}
    assert set(config) == {"cliPluginsExtraDirs"}, "isolated config must carry nothing but plugin discovery"


def test_helper_honours_docker_config_env(tmp_path: Path) -> None:
    env = {**os.environ, "HOME": str(tmp_path / "home"), "DOCKER_CONFIG": str(tmp_path / "dc")}
    config_dir = tmp_path / "config"
    config_dir.mkdir()

    _make_isolated_config(config_dir, env)

    config = json.loads((config_dir / "config.json").read_text())
    assert config["cliPluginsExtraDirs"] == [str(tmp_path / "dc" / "cli-plugins")]


@requires_docker
def test_docker_discovers_operator_plugin_through_isolated_config(tmp_path: Path) -> None:
    home = tmp_path / "home"
    _fake_plugin(home / ".docker" / "cli-plugins")
    env = {**os.environ, "HOME": str(home)}
    env.pop("DOCKER_CONFIG", None)
    config_dir = tmp_path / "config"
    config_dir.mkdir()
    _make_isolated_config(config_dir, env)

    result = subprocess.run(  # noqa: S603 - fixed argv, no untrusted input
        ["docker", "--config", str(config_dir), "fakeplugin"],  # noqa: S607
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert "fakeplugin-ran" in result.stdout


def test_build_script_uses_isolated_config_and_buildx_load() -> None:
    script = BUILD_SCRIPT.read_text()
    assert 'source "$(dirname "$0")/docker-isolated-config.sh"' in script
    assert 'make_isolated_docker_config "${docker_config}"' in script
    assert 'docker --config "${docker_config}" buildx version' in script
    assert "buildx build --load" in script
