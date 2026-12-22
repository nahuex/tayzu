#!/usr/bin/env bash
# The static IaC checks of infra/ (change 046, design D2; Q22, Q24, N15),
# shared by the `infra` job of ci.yml and scripts/ci/local.sh:
#
#   0. infra-secrets-check.ts: no secret value in the IaC and no key-bearing
#      output or export (task 5.4; Q41), with no network or Docker needed;
#   1. tofu fmt -check, so an unformatted file fails and is named;
#   2. tofu init without a backend (no cloud login, providers verified
#      against the committed .terraform.lock.hcl), then tofu validate;
#   3. TFLint with the azurerm ruleset;
#   4. Checkov's built-in checks plus the platform's own policies
#      (infra/__fixtures__/checkov), over each environment variables file,
#      in two scans that together run every check (049 Q21).
#
# OpenTofu, TFLint and the ruleset are release binaries downloaded once into
# CI_TOOLS_CACHE (outside the repo) and verified by SHA-256 before they are
# unpacked, as gitleaks.sh does; Checkov runs from the image pinned by digest
# in Dockerfile.images. Blocking: any finding fails the script. A tool that
# cannot run here (no network, no Docker daemon, unsupported platform) prints
# an explicit SKIP for local.sh, and fails the job in GitHub Actions.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

TOFU_VERSION="1.13.9"
TFLINT_VERSION="0.66.0"
TFLINT_AZURERM_VERSION="0.33.0"

# A missing tool is a SKIP locally, never in CI, where the check must run.
cannot_run() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "ERROR: infra-check: $*" >&2
    exit 1
  fi
  skip "infra-check: $*"
}

# The image of the `checkov` stage of Dockerfile.images (as e2e.sh reads it).
pinned_image() {
  awk -v stage="$1" '$1 == "FROM" && $4 == stage { print $2 }' "$SCRIPT_DIR/Dockerfile.images"
}

OS="$(host_os)"
ARCH="$(host_arch)"

# The SHA-256 of each release archive, from docs/security/dependencies.md
# ("Release archive checksums").
case "$OS-$ARCH" in
  linux-amd64)
    TOFU_SHA256="b34b327cc1ef07178207b6f2cd1f5276537d3e5b7be316500f6dac50d4c0a857"
    TFLINT_SHA256="22be11cadc25cd02401e94c0ccc91aa63467debb8485c2a755d98f4c0a9d1e2e"
    TFLINT_AZURERM_SHA256="cd372389bd9ef17096ed7a9fbd856c0122521df141301685e974b269322819a8"
    ;;
  linux-arm64)
    TOFU_SHA256="5dc196dde75b667e4806d358310ec96742774cd0993c54c1237efee5644b69b8"
    TFLINT_SHA256="1105a0a5ddee7cdac7957a3475571a946b839192ea1bc0c722c6c4686001067e"
    TFLINT_AZURERM_SHA256="defe24ecc0b7d86629e1e9cb949e95b8cafc775bacd8d916f6d67a1b8c5b0928"
    ;;
  darwin-amd64)
    TOFU_SHA256="347e2e5a2cfe2f368829572d308b2e7c1e0486b20a1779090ff06360f7551e4f"
    TFLINT_SHA256="e2d98b60adb2602a252ee9efb036e237edf13c8fda91f4d513d3357e1a01a889"
    TFLINT_AZURERM_SHA256="86f32c79befda94cb0ff2e50b98f189c3f98ba75aad1ded5146f0e2eb9e9904c"
    ;;
  darwin-arm64)
    TOFU_SHA256="496f4c3064b5c3bff79174b3dae4faaf65a66774eb8e2bf074f895412c5f124f"
    TFLINT_SHA256="859b26af07ead7e65cee7eec9d050b2e2571dc28395b7a39191cae088cd67803"
    TFLINT_AZURERM_SHA256="af434684e202bdac741bff19425417b2848f807624be130877a0e3fe7a1ed531"
    ;;
  *)
    cannot_run "unsupported platform $OS-$ARCH"
    ;;
esac

# Downloads a release archive, verifies its SHA-256, and only then unpacks
# the one binary it needs into the cache. A cached binary is reused.
install_binary() {
  local name="$1" url="$2" sha256="$3" dest_dir="$4" binary="$5"
  if [ -x "$dest_dir/$binary" ]; then
    return 0
  fi
  local tmp archive
  tmp="$(mktemp -d)"
  archive="$tmp/${url##*/}"
  echo "infra-check: downloading $name into $dest_dir"
  if ! curl -fsSL --proto '=https' --tlsv1.2 -o "$archive" "$url"; then
    rm -rf "$tmp"
    cannot_run "$name could not be downloaded (network unavailable)"
  fi
  verify_sha256 "$archive" "$sha256"
  mkdir -p "$dest_dir"
  case "$archive" in
    *.tar.gz) tar -xzf "$archive" -C "$dest_dir" "$binary" ;;
    *.zip) unzip -q -o "$archive" "$binary" -d "$dest_dir" ;;
  esac
  chmod +x "$dest_dir/$binary"
  rm -rf "$tmp"
}

# No secret value in the IaC and no key material in the state (D2, D4, Q41);
# it needs no network, so it runs before any download can SKIP the script.
echo "== Secrets in the IaC =="
pnpm exec tsx scripts/ci/infra-secrets-check.ts

TOFU_DIR="$CI_TOOLS_CACHE/opentofu/$TOFU_VERSION"
TFLINT_DIR="$CI_TOOLS_CACHE/tflint/$TFLINT_VERSION"
TFLINT_PLUGIN_DIR="$CI_TOOLS_CACHE/tflint-ruleset-azurerm/$TFLINT_AZURERM_VERSION"
export TFLINT_PLUGIN_DIR

install_binary "OpenTofu v$TOFU_VERSION" \
  "https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}/tofu_${TOFU_VERSION}_${OS}_${ARCH}.tar.gz" \
  "$TOFU_SHA256" "$TOFU_DIR" tofu
install_binary "TFLint v$TFLINT_VERSION" \
  "https://github.com/terraform-linters/tflint/releases/download/v${TFLINT_VERSION}/tflint_${OS}_${ARCH}.zip" \
  "$TFLINT_SHA256" "$TFLINT_DIR" tflint
install_binary "tflint-ruleset-azurerm v$TFLINT_AZURERM_VERSION" \
  "https://github.com/terraform-linters/tflint-ruleset-azurerm/releases/download/v${TFLINT_AZURERM_VERSION}/tflint-ruleset-azurerm_${OS}_${ARCH}.zip" \
  "$TFLINT_AZURERM_SHA256" "$TFLINT_PLUGIN_DIR" tflint-ruleset-azurerm

TOFU="$TOFU_DIR/tofu"
TFLINT="$TFLINT_DIR/tflint"

# The providers land in a throwaway data directory, never in infra/.terraform;
# the plugin cache keeps the downloads between runs.
TF_DATA_DIR="$(mktemp -d)"
trap 'rm -rf "$TF_DATA_DIR"' EXIT
export TF_DATA_DIR
export TF_PLUGIN_CACHE_DIR="$CI_TOOLS_CACHE/opentofu/plugin-cache"
export TF_IN_AUTOMATION=1
export CHECKPOINT_DISABLE=1
mkdir -p "$TF_PLUGIN_CACHE_DIR"

echo "== OpenTofu: format =="
"$TOFU" -chdir=infra fmt -check -recursive -diff

echo "== OpenTofu: init (no backend) and validate =="
# -lockfile=readonly: a provider missing from the committed lock file, or a
# hash that does not match it, fails instead of rewriting the lock file.
"$TOFU" -chdir=infra init -backend=false -input=false -lockfile=readonly
"$TOFU" -chdir=infra validate

echo "== TFLint (azurerm ruleset $TFLINT_AZURERM_VERSION) =="
# The root and every local module it calls: the scope tofu validate checks.
# A module is not linted as a root of its own (--recursive would ask each
# one for a required_version).
"$TFLINT" --chdir=infra --config "$REPO_ROOT/infra/.tflint.hcl" --call-module-type=local

echo "== Checkov =="
if ! docker info >/dev/null 2>&1; then
  cannot_run "docker is not available, so Checkov cannot run here (the OpenTofu and TFLint checks passed)"
fi
CHECKOV_IMAGE="$(pinned_image checkov)"
[ -n "$CHECKOV_IMAGE" ] || { echo "ERROR: infra-check: no checkov stage in Dockerfile.images" >&2; exit 1; }
[ -d infra/__fixtures__/checkov ] || { echo "ERROR: infra-check: infra/__fixtures__/checkov is missing" >&2; exit 1; }

# Checkov over the whole root with one variables file (an absolute path);
# further arguments go to Checkov. The container has no network and reads the
# repository and the variables file read-only; --skip-download only stops
# Checkov fetching Prisma Cloud guideline links.
checkov_scan() {
  local var_file="$1"
  shift
  docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
    -v "$REPO_ROOT:/src:ro" -v "$var_file:/environment.tfvars.json:ro" -w /src "$CHECKOV_IMAGE" \
    -d /src/infra --var-file /environment.tfvars.json \
    --external-checks-dir /src/infra/__fixtures__/checkov \
    --framework terraform --compact --skip-download "$@"
}

# Copies a variables file with workload_secrets_ready off. It fails when the
# file does not set the switch or the copy cannot be written. Node is already
# required by the tsx check above.
write_switch_off_copy() {
  node -e '
    const { readFileSync, writeFileSync } = require("node:fs");
    const [source, copy] = process.argv.slice(1);
    const vars = JSON.parse(readFileSync(source, "utf8"));
    if (typeof vars.workload_secrets_ready !== "boolean") {
      console.error("workload_secrets_ready is missing or not a boolean");
      process.exit(1);
    }
    writeFileSync(copy, JSON.stringify({ ...vars, workload_secrets_ready: false }));
  ' "$1" "$2"
}

# TAYZU_APP_006 proves that every app, job and secret read is counted on
# workload_secrets_ready, which it can only see with the switch off (049 D4,
# Q21). So each environment has two scans: --skip-check leaves that one policy
# out of the scan of the committed file, and --check runs it alone over a copy
# with the switch off. Together they run every check: nothing is skipped.
SWITCH_POLICY="TAYZU_APP_006"
scanned=0
for env_file in infra/environments/*.tfvars.json; do
  # Fail closed: no variables file means nothing was scanned.
  [ -f "$env_file" ] || { echo "ERROR: infra-check: no infra/environments/*.tfvars.json" >&2; exit 1; }
  echo "-- Checkov with $env_file"
  checkov_scan "$REPO_ROOT/$env_file" --skip-check "$SWITCH_POLICY"

  # Under TF_DATA_DIR, so the trap above removes it.
  switch_off_file="$TF_DATA_DIR/switch-off-${env_file##*/}"
  write_switch_off_copy "$env_file" "$switch_off_file" || {
    echo "ERROR: infra-check: no copy of $env_file with workload_secrets_ready off" >&2
    exit 1
  }
  echo "-- Checkov $SWITCH_POLICY with $env_file, workload_secrets_ready off"
  checkov_scan "$switch_off_file" --check "$SWITCH_POLICY"
  scanned=$((scanned + 1))
done
echo "infra-check: passed (Checkov over $scanned environment variables files)"
