#!/usr/bin/env bash
# `pnpm ci:local`: runs the same checks as .github/workflows/ci.yml, in the
# same order, against the local sandbox. gitleaks, Semgrep and Syft download
# their pinned version into CI_TOOLS_CACHE (outside the repo) the first
# time; if a tool truly cannot run here (no network, unsupported platform),
# its step prints an explicit SKIP and is not counted as a failure. The DAST
# step (scripts/ci/dast.sh) needs Docker and skips the same way without it,
# as does the Checkov part of the infra step (scripts/ci/infra-check.sh) and
# the image step (scripts/ci/image-smoke.sh).
# Every other step failure is fatal, Syft included, as in CI, except the
# steps run with advisory_step, which CI marks continue-on-error: their
# failure prints a WARNING and does not fail the run.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

SKIP_EXIT_CODE=77
FAILED=0

step() {
  local desc="$1"
  shift
  echo
  echo "== $desc =="
  "$@"
  local code=$?
  if [ "$code" -eq 0 ]; then
    return 0
  elif [ "$code" -eq "$SKIP_EXIT_CODE" ]; then
    echo "SKIPPED: $desc"
  else
    echo "FAILED: $desc"
    FAILED=1
  fi
}

# A non-blocking step (continue-on-error in CI): a failure is reported as a
# WARNING and never sets FAILED.
advisory_step() {
  local desc="$1"
  shift
  echo
  echo "== $desc (non-blocking) =="
  if "$@"; then
    return 0
  fi
  echo "WARNING (non-blocking): $desc reported findings"
}

# The e2e suite needs Docker (e2e.sh exits 77 without it) and the Playwright
# Chromium (preinstalled at /opt/pw-browsers in the sandbox, or installed by
# `pnpm --filter @tayzu/web exec playwright install chromium`).
e2e_suite() {
  local browsers="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"
  if ! compgen -G "$browsers/chromium*" >/dev/null; then
    echo "SKIP: no Playwright chromium under $browsers"
    return "$SKIP_EXIT_CODE"
  fi
  bash "$SCRIPT_DIR/e2e.sh" all
}

# The image job of ci.yml (change 046, design D7, Q114): build and smoke-test
# the API and sidecar images, build the collector image, an SBOM of each,
# then the vulnerability scan of those SBOMs. The
# SBOMs go outside the repo. A SKIP (77) or failure of any script ends the
# step with that status.
IMAGE_SBOM_DIR="${CI_TOOLS_CACHE:-$HOME/.cache/tayzu-ci-tools}/image-sbom"
image_job() {
  bash "$SCRIPT_DIR/image-smoke.sh" || return
  bash "$SCRIPT_DIR/syft.sh" "$IMAGE_SBOM_DIR/sbom-api.spdx.json" docker:tayzu-api:smoke || return
  bash "$SCRIPT_DIR/syft.sh" "$IMAGE_SBOM_DIR/sbom-sidecar.spdx.json" docker:tayzu-cerbos-sidecar:smoke || return
  docker build -f "$REPO_ROOT/config/otel-collector/Dockerfile" -t tayzu-otel-collector:smoke "$REPO_ROOT" || return
  bash "$SCRIPT_DIR/syft.sh" "$IMAGE_SBOM_DIR/sbom-collector.spdx.json" docker:tayzu-otel-collector:smoke || return
  bash "$SCRIPT_DIR/image-scan.sh" "$IMAGE_SBOM_DIR/sbom-api.spdx.json" "$IMAGE_SBOM_DIR/sbom-sidecar.spdx.json" "$IMAGE_SBOM_DIR/sbom-collector.spdx.json"
}

step "lint" pnpm lint
step "format:check" pnpm format:check
step "typecheck" pnpm typecheck
step "web build" pnpm --filter @tayzu/web build
step "web bundle check" pnpm --filter @tayzu/web check:bundle
step "gitleaks (web dist)" bash "$SCRIPT_DIR/gitleaks.sh" dir apps/web/dist
step "policy:compile" pnpm policy:compile
step "test" pnpm test --concurrency=2
step "contract:check" pnpm contract:check
step "otel-smoke-check" pnpm otel-smoke-check
step "pnpm audit --prod --audit-level=high" pnpm audit --prod --audit-level=high
advisory_step "pnpm audit --audit-level=critical" pnpm audit --audit-level=critical
step "gitleaks" bash "$SCRIPT_DIR/gitleaks.sh"
step "semgrep" bash "$SCRIPT_DIR/semgrep.sh"
step "infra (OpenTofu, TFLint, Checkov)" bash "$SCRIPT_DIR/infra-check.sh"
step "dast (OWASP ZAP baseline)" bash "$SCRIPT_DIR/dast.sh" all
step "e2e (Playwright, Chromium)" e2e_suite
step "image (smoke, SBOM, vulnerability scan)" image_job

step "syft (SBOM)" bash "$SCRIPT_DIR/syft.sh"

echo
if [ "$FAILED" -ne 0 ]; then
  echo "ci:local FAILED"
  exit 1
fi
echo "ci:local passed"
