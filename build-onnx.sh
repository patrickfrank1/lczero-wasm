#!/usr/bin/env bash

# Makes the models in ONNX format which the engine uses for its faster
# search, see "Faster search with ONNX Runtime Web" in README.md.
#
# Requirements:
#   - a native lc0 binary, which converts the networks: build/native/lc0,
#     or the one named in $LC0
#   - curl
#
# Usage:
#   ./build-onnx.sh              all networks listed in README.md
#   ./build-onnx.sh maia-1900 t1-256x10-distilled-swa-2432500
#
# A network is downloaded to build/networks/<network>.pb.gz unless it is
# there already, and its model is written to build/onnx/<network>.onnx. Both
# directories are not part of version control.

set -e

# Move to this script's directory.
CDPATH= cd -- "$(dirname -- "$0")"

LC0=${LC0:-build/native/lc0}
NETWORKS_DIR=build/networks
ONNX_DIR=build/onnx

command -v curl >/dev/null || { echo "curl not found" >&2; exit 1; }
[ -x "${LC0}" ] || { echo "${LC0} not found. Build a native lc0 first, or name one in LC0." >&2; exit 1; }

mkdir -p "${NETWORKS_DIR}" "${ONNX_DIR}"

# The length of a file in whole megabytes.
size_in_mb() {
  awk -v bytes="$(wc -c < "$1")" 'BEGIN { printf "%.0f MB", bytes / 1000000 }'
}

# The networks which README.md lists: "name url" per line, in the order of
# its tables.
networks_of_readme() {
  sed -n '/^## Networks/,/^### Using another network/p' README.md \
    | grep '\.pb\.gz)' \
    | sed -E 's/^\| *`?([^`|]+)`? *\|.*\((https:\/\/[^)]+)\).*/\1 \2/'
}

if [ "$#" -eq 0 ]
then
  set -- $(networks_of_readme | cut -d' ' -f1)
fi

for network in "$@"
do
  weights="${NETWORKS_DIR}/${network}.pb.gz"
  model="${ONNX_DIR}/${network}.onnx"
  if [ ! -f "${weights}" ]
  then
    url=$(networks_of_readme | grep -E "^${network} " | cut -d' ' -f2-)
    [ -n "${url}" ] || { echo "${network} is not a network of README.md." >&2; exit 1; }
    echo "Downloading ${network}..."
    curl -fsSL -o "${weights}" "${url}"
  fi
  echo "Converting ${network}..."
  "${LC0}" leela2onnx "--input=${weights}" "--output=${model}.tmp" > /dev/null 2>&1
  mv "${model}.tmp" "${model}"
  echo "  $(size_in_mb "${weights}") network -> $(size_in_mb "${model}") model: ${model}"
done
