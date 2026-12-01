#!/usr/bin/env bash
set -euo pipefail
image="${IMAGE_TAG:-graph-explorer:local}"
# Shared helper: builds a credential-free docker config that still discovers CLI plugins.
source "$(dirname "$0")/docker-isolated-config.sh"
docker_config="$(mktemp -d)"
make_isolated_docker_config "${docker_config}"
docker --config "${docker_config}" buildx version >/dev/null
trap 'rm -rf "${docker_config}"' EXIT
active_context="$(docker context ls --format '{{if .Current}}{{.Name}}{{end}}' | sed -n '1p')"
docker_host="$(docker context inspect "${active_context}" --format '{{.Endpoints.docker.Host}}')"
vcs_ref="$(git rev-parse HEAD)"
build_version="$(python3 -c 'import tomllib; print(tomllib.load(open("pyproject.toml", "rb"))["project"]["version"])')"
build_date="$(git show -s --format=%cI HEAD)"
[[ "${vcs_ref}" =~ ^[0-9a-f]{40}$ ]]
DOCKER_HOST="${docker_host}" docker --config "${docker_config}" buildx build --load \
  --build-arg "BUILD_DATE=${build_date}" \
  --build-arg "BUILD_VERSION=${build_version}" \
  --build-arg "VCS_REF=${vcs_ref}" \
  --tag ${image} .
test "$(DOCKER_HOST="${docker_host}" docker --config "${docker_config}" image inspect ${image} --format '{{index .Config.Labels "org.opencontainers.image.licenses"}}')" = "AGPL-3.0-only"
test "$(DOCKER_HOST="${docker_host}" docker --config "${docker_config}" image inspect ${image} --format '{{index .Config.Labels "org.opencontainers.image.source"}}')" = "https://github.com/groovemap-music/graph-explorer"
test "$(DOCKER_HOST="${docker_host}" docker --config "${docker_config}" image inspect ${image} --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "${vcs_ref}"
DOCKER_HOST="${docker_host}" docker --config "${docker_config}" run --rm \
  --entrypoint /app/.venv/bin/python ${image} \
  -c 'from importlib.resources import files; root = files("explore").joinpath("static"); vendor = root.joinpath("vendor"); assert vendor.joinpath("THIRD_PARTY_NOTICES.md").is_file(); assert vendor.joinpath("ASSET_LICENSES.json").is_file(); assert len(tuple(vendor.joinpath("licenses").iterdir())) == 11; assert root.joinpath("brand/source.json").is_file()'
DOCKER_HOST="${docker_host}" docker --config "${docker_config}" run --rm \
  --entrypoint /bin/sh ${image} \
  -c 'test -s /usr/share/doc/graph-explorer/LICENSE && test -s /usr/share/doc/graph-explorer/NOTICE && test -s /usr/share/doc/graph-explorer/COMMERCIAL-LICENSING.md && test -s /usr/share/doc/graph-explorer/BRAND-NOTICE.md'
