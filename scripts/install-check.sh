#!/usr/bin/env bash
set -euo pipefail
bash scripts/prepare-runtime-wheel.sh
uv export --frozen --no-dev --no-emit-project --no-emit-package groovemap-runtime --output-file .build/requirements.txt >/dev/null
install_tmp="$(mktemp -d)"
trap 'rm -rf "${install_tmp}"' EXIT
uv venv "${install_tmp}/venv"
uv pip install --no-config --python "${install_tmp}/venv/bin/python" --require-hashes --requirements .build/requirements.txt
uv pip install --no-config --python "${install_tmp}/venv/bin/python" --no-deps .build/runtime/*.whl dist/*.whl
uv pip check --python "${install_tmp}/venv/bin/python"
"${install_tmp}/venv/bin/python" -c 'import explore.explore'
