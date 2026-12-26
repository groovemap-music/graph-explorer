#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
vendor="${repo_root}/explore/static/vendor"
mkdir -p "${vendor}"
find "${vendor}" -mindepth 1 -depth -delete
cp "${repo_root}/explore/node_modules/d3/dist/d3.min.js" "${vendor}/d3.min.js"
cp "${repo_root}/explore/node_modules/plotly.js-dist-min/plotly.min.js" "${vendor}/plotly.min.js"
cp "${repo_root}/explore/node_modules/alpinejs/dist/cdn.min.js" "${vendor}/alpine.min.js"
cp "${repo_root}/explore/node_modules/qrcodejs/qrcode.min.js" "${vendor}/qrcode.min.js"
cp "${repo_root}/explore/node_modules/dompurify/dist/purify.es.mjs" "${vendor}/dompurify.mjs"
cp "${repo_root}/explore/node_modules/marked/lib/marked.esm.js" "${vendor}/marked.mjs"
cp "${repo_root}/explore/node_modules/three/build/three.module.js" "${vendor}/three.module.js"
cp "${repo_root}/explore/node_modules/three/build/three.core.js" "${vendor}/three.core.js"
mkdir -p "${vendor}/fonts/inter/files" "${vendor}/fonts/jetbrains-mono/files" "${vendor}/fonts/jura/files" "${vendor}/fonts/material-symbols"
cp "${repo_root}"/explore/node_modules/@fontsource/inter/latin-{400,500,600,700}.css "${vendor}/fonts/inter/"
cp "${repo_root}"/explore/node_modules/@fontsource/inter/files/inter-latin-{400,500,600,700}-normal.woff* "${vendor}/fonts/inter/files/"
cp "${repo_root}"/explore/node_modules/@fontsource/jetbrains-mono/latin-{400,500}.css "${vendor}/fonts/jetbrains-mono/"
cp "${repo_root}"/explore/node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-{400,500}-normal.woff* "${vendor}/fonts/jetbrains-mono/files/"
cp "${repo_root}"/explore/node_modules/@fontsource/jura/latin-{300,400}.css "${vendor}/fonts/jura/"
cp "${repo_root}"/explore/node_modules/@fontsource/jura/files/jura-latin-{300,400}-normal.woff* "${vendor}/fonts/jura/files/"
cp "${repo_root}/explore/node_modules/material-symbols/outlined.css" "${vendor}/fonts/material-symbols/"
# The committed subset (scripts/subset-icons.py): the icons the UI uses, not the package's 4 MB font.
cp "${repo_root}/explore/fonts/material-symbols/material-symbols-outlined.woff2" "${vendor}/fonts/material-symbols/material-symbols-outlined.woff2"
test "$(find "${vendor}" -maxdepth 1 -type f | wc -l | tr -d ' ')" = "8"
node "${repo_root}/explore/scripts/vendor-licenses.mjs" build
