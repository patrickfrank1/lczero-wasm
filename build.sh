#!/usr/bin/env bash

# Builds the engine of this package: Leela Chess Zero compiled to WebAssembly.
#
# Requirements:
#   - the Emscripten SDK, activated so that emcc is in PATH:
#     https://emscripten.org/docs/getting_started/downloads.html
#   - meson and ninja
#   - git and curl
#
# Usage:
#   ./build.sh
#
# The source code of lc0 is not part of this repository. This script clones it
# at the version pinned below into build/lc0, applies the patches from
# patches/, and builds it with the cross file in meson/. The result is copied
# next to this script, where the JavaScript files of the package expect it:
# lc0-engine.js, lc0-engine.wasm and build-info.json.
#
# Set LC0_NO_NETWORK=1 to build without an embedded network. Such an engine
# needs a network provided by the page, see README.md.
# Set LC0_REPO to clone lc0 from another URL, e.g. a fork.

set -e

# Move to this script's directory.
CDPATH= cd -- "$(dirname -- "$0")"

# The version of lc0 which the patches in patches/ are made for.
LC0_REPO=${LC0_REPO:-https://github.com/LeelaChessZero/lc0.git}
LC0_COMMIT=fd41ee6be74fb8715b60ac5cc34082d650cb856e

# The network embedded in the engine. It is the smallest of the networks
# recommended by lc0 and was distilled from the strongest ones, see
# https://lczero.org/play/networks/bestnets/
NETWORK_URL="https://storage.lczero.org/files/networks-contrib/t1-256x10-distilled-swa-2432500.pb.gz"
NETWORK_SHA256="bc27a6cae8ad36f2b9a80a6ad9dabb0d6fda25b1e7f481a79bc359e14f563406"

HERE=$(pwd)
LC0_DIR=build/lc0
BUILDDIR=build/wasm
NETWORK_FILE=build/default-network.pb.gz
EMBEDDED_NETWORK=

for tool in emcc meson ninja git curl
do
  command -v "${tool}" >/dev/null || { echo "${tool} not found, see the comments at the top of this script." >&2; exit 1; }
done

checksum() {
  if command -v sha256sum >/dev/null
  then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# A checksum of the patches, to recognize a checkout which was made with other
# ones.
patch_stamp() {
  cat patches/*.patch | checksum /dev/stdin
}

# A missing checkout, one at another version, one made with other patches, or
# one with further changes: make a new one. Otherwise the existing checkout
# is kept, as it may hold a build already.
if [ ! -d "${LC0_DIR}" ] \
   || [ "$(git -C "${LC0_DIR}" rev-parse HEAD)" = "" ] \
   || ! git -C "${LC0_DIR}" merge-base --is-ancestor "${LC0_COMMIT}" HEAD \
   || [ "$(cat "${LC0_DIR}/.lczero-wasm-patches" 2>/dev/null)" != "$(patch_stamp)" ] \
   || [ -n "$(git -C "${LC0_DIR}" status --porcelain --untracked-files=no 2>/dev/null)" ]
then
  echo "Checking out lc0 ${LC0_COMMIT} into ${LC0_DIR} and applying the patches..."
  rm -rf "${LC0_DIR}"
  mkdir -p "${LC0_DIR}"
  git clone -q "${LC0_REPO}" "${LC0_DIR}"
  git -C "${LC0_DIR}" checkout -q "${LC0_COMMIT}"
  for patch in patches/*.patch
  do
    git -C "${LC0_DIR}" apply --3way "${HERE}/${patch}"
  done
  # The applied patches become part of the checkout's history, so that it is a
  # clean checkout of "lc0 with the patches".
  git -C "${LC0_DIR}" -c user.name=lczero-wasm -c user.email=lczero-wasm@localhost \
    commit -q -am "Apply the lczero-wasm patches"
  patch_stamp > "${LC0_DIR}/.lczero-wasm-patches"
fi

if [ -z "${LC0_NO_NETWORK}" ]
then
  if [ ! -f "${NETWORK_FILE}" ] || [ "$(checksum "${NETWORK_FILE}")" != "${NETWORK_SHA256}" ]
  then
    echo "Downloading the default network (about 40 MB)..."
    mkdir -p "$(dirname "${NETWORK_FILE}")"
    rm -f "${NETWORK_FILE}"
    curl -fsSL -o "${NETWORK_FILE}" "${NETWORK_URL}" \
      || { echo "Could not download ${NETWORK_URL}" >&2; exit 1; }
  fi
  EMBEDDED_NETWORK="${HERE}/${NETWORK_FILE}"
fi

# The network is a link argument, so it has to be downloaded before the
# engine is configured. Changing its content does not make the engine link
# again by itself.
if [ -f "${BUILDDIR}/build.ninja" ]
then
  meson configure "${BUILDDIR}" -Dembedded_network="${EMBEDDED_NETWORK}" "$@"
else
  meson setup "${BUILDDIR}" "${LC0_DIR}" --cross-file meson/wasm32-emscripten \
    --buildtype release -Dnative_arch=false -Db_lto=false -Dgtest=false \
    -Dembedded_network="${EMBEDDED_NETWORK}" "$@"
fi

meson compile -C "${BUILDDIR}" lc0-engine

cp "${BUILDDIR}/lc0-engine.js" "${BUILDDIR}/lc0-engine.wasm" .

# Record what the engine was built from. The GPL requires that recipients of
# the compiled engine are offered its source, see "License and source" in
# README.md.
NETWORK_INFO=null
if [ -n "${EMBEDDED_NETWORK}" ]
then
  NETWORK_INFO="{\"name\": \"$(basename "${NETWORK_URL}" .pb.gz)\", \"sha256\": \"${NETWORK_SHA256}\"}"
fi
PATCH_INFO=""
for patch in patches/*.patch
do
  [ -n "${PATCH_INFO}" ] && PATCH_INFO="${PATCH_INFO},"
  PATCH_INFO="${PATCH_INFO} {\"file\": \"$(basename "${patch}")\", \"sha256\": \"$(checksum "${patch}")\"}"
done
{
  echo "{"
  echo "  \"lc0Commit\": \"${LC0_COMMIT}\","
  echo "  \"patches\": [${PATCH_INFO}],"
  echo "  \"lczeroWasmCommit\": \"$(git rev-parse --verify HEAD 2>/dev/null || echo unknown)\","
  echo "  \"lczeroWasmCommitHasChanges\": $(git diff-index --quiet HEAD -- 2>/dev/null && echo false || echo true),"
  echo "  \"emscripten\": \"$(emcc --version | head -1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)\","
  echo "  \"embeddedNetwork\": ${NETWORK_INFO}"
  echo "}"
} > build-info.json

echo "Built lc0-engine.js and lc0-engine.wasm."
echo "To try them in a browser: node serve.js"
