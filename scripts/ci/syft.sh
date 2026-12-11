#!/usr/bin/env bash
# Generates an SPDX JSON SBOM with Syft, from a pinned release binary
# downloaded once into CI_TOOLS_CACHE and verified by sha256. By default it
# scans the repository (the pnpm dependency tree); the `image` job of ci.yml
# passes an image instead (change 046, design D7), which Syft reads from the
# local Docker daemon.
#
# A scan failure fails the caller. A Syft that cannot run here (unsupported
# platform, unreachable download) prints an explicit SKIP for local.sh, and
# fails the job in GitHub Actions (N14).
#
# Usage: syft.sh [output-path] [source]. The output path defaults to a path
# outside the repo so a local run never leaves an untracked file in the
# working tree; the source defaults to `dir:.` and is passed to `syft scan`
# unchanged (for example `tayzu-api:smoke` or
# `docker:tayzu-cerbos-sidecar:smoke`).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

# A Syft that cannot run is a SKIP locally, never in CI, where the SBOM must be
# produced (the pattern of image-scan.sh).
cannot_run() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "ERROR: syft: $*" >&2
    exit 1
  fi
  skip "syft: $*"
}

VERSION="1.52.0"
OS="$(host_os)"
ARCH="$(host_arch)"

case "$OS-$ARCH" in
  linux-amd64)
    SHA256="caeedb81fb0491615f1ebd1761e4145d41ee86dd2cc7bf80669f9f5ad9d6133d"
    ;;
  linux-arm64)
    SHA256="c46d5e4c28e12aa4c5becfaa343ef1c7f89045b6b895f2c21d471c62db09c706"
    ;;
  darwin-amd64)
    SHA256="56975f5d7ffa9846a1eaf64330647841b878097bc7e3730cb9325f93add96917"
    ;;
  darwin-arm64)
    SHA256="014d561b6d13059124155f74a6c5a9a99501f5e209313638dd884f39eb418ee6"
    ;;
  *)
    cannot_run "unsupported platform $OS-$ARCH"
    ;;
esac

BIN_DIR="$CI_TOOLS_CACHE/syft/$VERSION"
BIN="$BIN_DIR/syft"
OUT="${1:-$CI_TOOLS_CACHE/sbom/sbom.spdx.json}"
SOURCE="${2:-dir:.}"
mkdir -p "$(dirname "$OUT")"

# The SBOM's source name: `tayzu` for the repository, as before, and for an
# image its repository name, without the `docker:` scheme, tag or digest
# (`tayzu-api`, `tayzu-cerbos-sidecar`).
if [ "$SOURCE" = "dir:." ]; then
  SOURCE_NAME="tayzu"
else
  SOURCE_NAME="${SOURCE#docker:}"
  SOURCE_NAME="${SOURCE_NAME%%@*}"
  case "${SOURCE_NAME##*/}" in
    *:*) SOURCE_NAME="${SOURCE_NAME%:*}" ;;
  esac
fi

if [ ! -x "$BIN" ]; then
  mkdir -p "$BIN_DIR"
  TMP="$(mktemp -d)"
  ARCHIVE="$TMP/syft.tar.gz"
  echo "syft: downloading v$VERSION ($OS/$ARCH) into $BIN_DIR"
  if ! curl -fsSL -o "$ARCHIVE" \
    "https://github.com/anchore/syft/releases/download/v${VERSION}/syft_${VERSION}_${OS}_${ARCH}.tar.gz"; then
    rm -rf "$TMP"
    cannot_run "syft v$VERSION could not be downloaded (network unavailable)"
  fi
  verify_sha256 "$ARCHIVE" "$SHA256"
  tar -xzf "$ARCHIVE" -C "$BIN_DIR" syft
  chmod +x "$BIN"
  rm -rf "$TMP"
fi

"$BIN" scan "$SOURCE" --source-name "$SOURCE_NAME" -o "spdx-json=$OUT"
echo "syft: SBOM written to $OUT"
