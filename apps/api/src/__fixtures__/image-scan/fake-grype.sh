#!/usr/bin/env bash
# A stand-in for the Grype 0.122.1 binary, used by image-scan-script.test.ts
# (046 task 2.6). The test places it where scripts/ci/image-scan.sh caches
# Grype ($CI_TOOLS_CACHE/grype/0.122.1/grype, the syft.sh and gitleaks.sh
# layout), so the script runs offline with no download.
#
# It decides nothing: it appends its arguments to $FAKE_GRYPE_LOG and prints
# the recorded Grype JSON result that sits next to the SBOM it is given
# (<dir>/<name>.spdx.json -> <dir>/<name>.grype.json), on standard output or
# into the file named by `-o json=<file>`, `--output json=<file>` or
# `--file <file>`. Only JSON output is recorded: any other output format exits
# 64, so a scan whose result is not read as JSON fails loudly.
#
# FAKE_GRYPE_DB_FAILS=1 makes every call fail the way Grype does when it cannot
# load or update its vulnerability database.

set -euo pipefail

log="${FAKE_GRYPE_LOG:?FAKE_GRYPE_LOG is not set}"
printf '%s\n' "$*" >>"$log"

db_fails() {
  echo "failed to load vulnerability db: unable to update vulnerability database" >&2
  exit 1
}

case "${1:-}" in
  version | --version)
    echo "Application:   grype"
    echo "Version:       0.122.1"
    exit 0
    ;;
  db)
    [ -z "${FAKE_GRYPE_DB_FAILS:-}" ] || db_fails
    exit 0
    ;;
esac

[ -z "${FAKE_GRYPE_DB_FAILS:-}" ] || db_fails

sbom=""
out=""
format=""

output_option() {
  case "$1" in
    json) format="json" ;;
    json=*)
      format="json"
      out="${1#json=}"
      ;;
    *)
      echo "fake grype: only JSON output is recorded (got -o $1)" >&2
      exit 64
      ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    sbom:*) sbom="${1#sbom:}" ;;
    -o | --output)
      shift
      output_option "${1:-}"
      ;;
    -o=* | --output=*) output_option "${1#*=}" ;;
    --file)
      shift
      out="${1:-}"
      ;;
    --file=*) out="${1#--file=}" ;;
    *.json) if [ -f "$1" ]; then sbom="$1"; fi ;;
  esac
  shift
done

if [ "$format" != "json" ]; then
  echo "fake grype: only JSON output is recorded (no -o json)" >&2
  exit 64
fi
if [ -z "$sbom" ]; then
  echo "fake grype: no SBOM argument (sbom:<file> or an existing <file>.json)" >&2
  exit 66
fi
result="${sbom%.spdx.json}.grype.json"
if [ ! -f "$result" ]; then
  echo "fake grype: no recorded result $result for $sbom" >&2
  exit 66
fi

if [ -n "$out" ]; then
  cp "$result" "$out"
else
  cat "$result"
fi
