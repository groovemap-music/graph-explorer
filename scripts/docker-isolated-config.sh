#!/usr/bin/env bash
# Source this file, then call make_isolated_docker_config <dir>.
#
# Writes a Docker client config that carries no credentials (no auths, no
# credsStore, no contexts) but still lets the client find the operator's CLI
# plugins. Docker only searches <config>/cli-plugins and system directories, so a
# bare temp config hides a user-installed buildx (on Homebrew it is linked into
# ~/.docker/cli-plugins); docker then silently falls back to the legacy builder.
# cliPluginsExtraDirs adds the operator's plugin directory without touching
# credentials.

make_isolated_docker_config() {
  local dir="$1"
  local plugin_dir="${DOCKER_CONFIG:-${HOME}/.docker}/cli-plugins"
  python3 -c 'import json, sys; print(json.dumps({"cliPluginsExtraDirs": [sys.argv[1]]}))' "${plugin_dir}" > "${dir}/config.json"
}
