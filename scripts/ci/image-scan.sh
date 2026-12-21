#!/usr/bin/env bash
# The image vulnerability scan (change 046, design D7, Resolved decision Q48),
# run by the `image` job of ci.yml over each image's SBOM, after syft.sh.
#
# Grype is a pinned release binary downloaded once into CI_TOOLS_CACHE and
# verified by SHA-256 before it is unpacked, as syft.sh does. Its vulnerability
# database comes from Grype's own update from grype.anchore.io, with the age
# check left on. Grype only writes JSON; the decision is
# image-scan-findings.ts: a High or Critical finding with a fixed version fails
# the script unless the audited waivers table of docs/security/dependencies.md
# names its advisory and package. There is no Grype configuration or ignore
# file, and no --fail-on, which would fail on a waived finding too.
#
# A Grype that cannot run here (no network, unsupported platform, no
# database) prints an explicit SKIP for local.sh, and fails the job in GitHub
# Actions.
#
# Usage: image-scan.sh <sbom.spdx.json>...

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

# A Grype that cannot run is a SKIP locally, never in CI, where the scan must run.
cannot_run() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "ERROR: image-scan: $*" >&2
    exit 1
  fi
  skip "image-scan: $*"
}

[ "$#" -ge 1 ] || { echo "usage: image-scan.sh <sbom.spdx.json>..." >&2; exit 2; }

# Fail closed: every SBOM named must exist, before anything is downloaded.
SBOMS=()
for sbom in "$@"; do
  [ -f "$sbom" ] || { echo "ERROR: image-scan: $sbom is not a file" >&2; exit 1; }
  SBOMS+=("$(cd "$(dirname "$sbom")" && pwd)/$(basename "$sbom")")
done
cd "$REPO_ROOT"

VERSION="0.122.1"
OS="$(host_os)"
ARCH="$(host_arch)"

# The SHA-256 of each release archive, from docs/security/dependencies.md
# ("Release archive checksums").
case "$OS-$ARCH" in
  linux-amd64)
    SHA256="f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538"
    ;;
  linux-arm64)
    SHA256="819e5be3d9516432fedb7b6b56df7306c3a16607606dfc05826eefbb00e471da"
    ;;
  darwin-amd64)
    SHA256="8063aef11b52e6da342068aa6980e92f40b28849eff990c8375a0a8e6b6dfbc5"
    ;;
  darwin-arm64)
    SHA256="8bbb3c01695d1e954875cf9f7403c5d3cdb652caf763867955fad520e3cd6c00"
    ;;
  *)
    cannot_run "unsupported platform $OS-$ARCH"
    ;;
esac

BIN_DIR="$CI_TOOLS_CACHE/grype/$VERSION"
BIN="$BIN_DIR/grype"

if [ ! -x "$BIN" ]; then
  mkdir -p "$BIN_DIR"
  TMP="$(mktemp -d)"
  ARCHIVE="$TMP/grype.tar.gz"
  echo "image-scan: downloading grype v$VERSION ($OS/$ARCH) into $BIN_DIR"
  if ! curl -fsSL --proto '=https' --tlsv1.2 -o "$ARCHIVE" \
    "https://github.com/anchore/grype/releases/download/v${VERSION}/grype_${VERSION}_${OS}_${ARCH}.tar.gz"; then
    rm -rf "$TMP"
    cannot_run "grype v$VERSION could not be downloaded (network unavailable)"
  fi
  verify_sha256 "$ARCHIVE" "$SHA256"
  tar -xzf "$ARCHIVE" -C "$BIN_DIR" grype
  chmod +x "$BIN"
  rm -rf "$TMP"
fi

# Grype's own update from grype.anchore.io; the scans below then find the
# database current, and Grype still refuses one older than its age limit.
echo "image-scan: updating the vulnerability database from grype.anchore.io"
if ! "$BIN" db update; then
  cannot_run "grype could not update its vulnerability database from grype.anchore.io"
fi

RESULTS="$(mktemp -d)"
trap 'rm -rf "$RESULTS"' EXIT

i=0
for sbom in "${SBOMS[@]}"; do
  i=$((i + 1))
  result="$RESULTS/$i-$(basename "$sbom" .spdx.json).grype.json"
  echo "image-scan: scanning $sbom"
  "$BIN" "sbom:$sbom" -o "json=$result"
done

pnpm exec tsx scripts/ci/image-scan-findings.ts "$RESULTS"/*.grype.json
