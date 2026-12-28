#!/usr/bin/env bash
# Package the extension runtime files into a Chrome Web Store upload zip.
set -euo pipefail

cd "$(dirname "$0")"

VERSION="$(node -p 'require("./manifest.json").version')"
OUT_DIR="dist"
OUT_FILE="${OUT_DIR}/hn-user-tags-v${VERSION}.zip"

FILES=(
  manifest.json
  background.js
  content.js
  content.css
  options.html
  options.css
  options.js
  lib/core.js
  lists/default.json
  lists/meethn.json
  lists/10k-karma.json
  icons/icon-16.png
  icons/icon-32.png
  icons/icon-48.png
  icons/icon-128.png
)

for f in "${FILES[@]}"; do
  if [[ ! -f "$f" ]]; then
    echo "Missing required file: $f" >&2
    exit 1
  fi
done

mkdir -p "$OUT_DIR"
rm -f "$OUT_FILE"

zip -q -X "$OUT_FILE" "${FILES[@]}"

echo "Created ${OUT_FILE}"
unzip -l "$OUT_FILE"
