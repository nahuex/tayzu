#!/usr/bin/env bash
# The smoke test of the images the `image` job of ci.yml builds (change 046,
# design D7). Each image has its own section:
#
#   sidecar  the Cerbos sidecar image (config/cerbos/Dockerfile; task 2.2;
#            J2, N14, Q50): it compiles the policy bundle baked into it (and
#            runs its policy tests) with no volume, answers a real
#            CheckResources request with the expected decisions, runs as a
#            non-root user, and listens on loopback only, on both 3592 (HTTP)
#            and 3593 (gRPC).
#
# The sidecar runs in a network namespace of its own with no published port.
# The probes run inside that namespace (`--network container:<sidecar>`), from
# the pinned Node build image of the root Dockerfile, because the Cerbos image
# has no shell and no HTTP client: they reach the engine on 127.0.0.1 exactly
# as the API does in the same Container Apps replica, and read the
# namespace's own /proc/net/tcp{,6}.
#
# Every value here is a fixed smoke value: no secret or connection string is
# read or printed. A missing Docker daemon is a SKIP locally and fails the job
# in GitHub Actions. Every container is removed on exit.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./lib.sh
source "$SCRIPT_DIR/lib.sh"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

SIDECAR_IMAGE="${SMOKE_SIDECAR_IMAGE:-tayzu-cerbos-sidecar:smoke}"
SIDECAR="tayzu-smoke-cerbos"
SIDECAR_HTTP_PORT=3592
SIDECAR_GRPC_PORT=3593

log() {
  echo "image-smoke: $*"
}

fail() {
  echo "ERROR: image-smoke: $*" >&2
  exit 1
}

# A tool that cannot run is a SKIP locally, never in CI, where the check must run.
cannot_run() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    fail "$*"
  fi
  skip "image-smoke: $*"
}

cleanup() {
  # -v also removes the anonymous volumes the Cerbos base image declares.
  docker rm -f -v "$SIDECAR" >/dev/null 2>&1 || true
}
trap cleanup EXIT

if ! docker info >/dev/null 2>&1; then
  cannot_run "docker is not available, so the images cannot be built here"
fi

# The probe image: the build stage's base of the root Dockerfile, pinned by
# digest there (task 2.1), which has node and a shell.
PROBE_IMAGE="${SMOKE_PROBE_IMAGE:-$(awk '$1 == "FROM" && $4 == "build" { print $2 }' "$REPO_ROOT/Dockerfile")}"
[ -n "$PROBE_IMAGE" ] || fail "no build stage in the root Dockerfile"

# Runs a command in the sidecar's network namespace, as the probe image's
# unprivileged node user.
in_sidecar_netns() {
  docker run --rm --network "container:$SIDECAR" --user 1000:1000 "$PROBE_IMAGE" "$@"
}

# POSTs the JSON request (argv[2]) to the URL (argv[1]) and prints one
# `<resource id> <action> <effect>` line per decision of the response.
CHECK_PROBE='const res = await fetch(process.argv[1], { method: "POST", headers: { "content-type": "application/json" }, body: process.argv[2] });
if (!res.ok) { console.error("HTTP status " + res.status); process.exit(1); }
for (const result of (await res.json()).results ?? []) for (const [action, effect] of Object.entries(result.actions ?? {})) console.log(result.resource.id + " " + action + " " + effect);'

# Exits 0 once the URL answers 2xx.
HEALTH_PROBE='const res = await fetch(process.argv[1]).catch(() => undefined); process.exit(res?.ok ? 0 : 1);'

# One CheckResources request with a deterministic decision for each resource,
# from policies/resource_policies/organization.yaml: a tenant admin may delete
# their own organization (EFFECT_ALLOW, which proves the bundle is loaded,
# since an engine with no policy denies everything), and the explicit
# cross-tenant rule denies the same action on another tenant (EFFECT_DENY).
CHECK_REQUEST='{
  "requestId": "image-smoke",
  "principal": { "id": "smoke-admin", "roles": ["admin"], "attr": { "tenantId": "smoke-tenant" } },
  "resources": [
    { "actions": ["delete"], "resource": { "kind": "organization", "id": "smoke-tenant", "attr": { "tenantId": "smoke-tenant" } } },
    { "actions": ["delete"], "resource": { "kind": "organization", "id": "smoke-other-tenant", "attr": { "tenantId": "smoke-other-tenant" } } }
  ]
}'

# The local addresses listening (state 0A) on a port, in a /proc/net/tcp{,6}
# listing; the port is the 4-digit hex of the listing. The ports are compared
# as strings: awk reads `0E08` and `0E09` as the number 0.
listening_addresses() {
  local listing="$1" port_hex="$2"
  awk -v port="$port_hex" '$4 == "0A" { split($2, local_addr, ":"); if ((local_addr[2] "") == (port "")) print local_addr[1] }' <<<"$listing"
}

# 127.0.0.0/8, ::1, or ::ffff:127.0.0.0/104, as /proc/net/tcp{,6} writes them.
is_loopback() {
  [[ "$1" =~ ^[0-9A-F]{6}7F$ ||
    "$1" == "00000000000000000000000001000000" ||
    "$1" =~ ^0000000000000000FFFF0000[0-9A-F]{6}7F$ ]]
}

smoke_sidecar() {
  log "sidecar: building $SIDECAR_IMAGE from config/cerbos/Dockerfile"
  docker build -f "$REPO_ROOT/config/cerbos/Dockerfile" \
    -t "$SIDECAR_IMAGE" "$REPO_ROOT"

  # J2: no volume, so what compiles is the bundle baked into the image; the
  # policy tests of policies/ run too.
  log "sidecar: compiling the policy bundle baked into the image"
  docker run --rm --network none "$SIDECAR_IMAGE" compile /policies

  log "sidecar: checking the image's user"
  local image_user
  image_user="$(docker image inspect --format '{{.Config.User}}' "$SIDECAR_IMAGE")"
  case "$image_user" in
    "" | 0 | 0:* | root | root:* | *:0 | *:root) fail "the sidecar image runs as root (user '$image_user')" ;;
  esac

  log "sidecar: starting the engine with its default command"
  docker run -d --name "$SIDECAR" "$SIDECAR_IMAGE" >/dev/null

  local ready=false
  for _ in $(seq 1 30); do
    if [ "$(docker inspect --format '{{.State.Running}}' "$SIDECAR")" != "true" ]; then
      docker logs "$SIDECAR" >&2 || true
      fail "the sidecar exited before it was ready"
    fi
    if in_sidecar_netns node --input-type=module -e "$HEALTH_PROBE" \
      "http://127.0.0.1:${SIDECAR_HTTP_PORT}/_cerbos/health" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 1
  done
  [ "$ready" = true ] || fail "the sidecar did not report healthy on 127.0.0.1:${SIDECAR_HTTP_PORT}"

  log "sidecar: checking the running user"
  local process_ids
  # Every process of the container, as `<pid> <uid> <gid>` (the header dropped).
  process_ids="$(docker top "$SIDECAR" -o pid,uid,gid | tail -n +2)"
  [ -n "$process_ids" ] || fail "docker top lists no process for the sidecar"
  while read -r _ uid gid; do
    if [ "$uid" = 0 ] || [ "$gid" = 0 ] || [ "$uid" = root ] || [ "$gid" = root ]; then
      fail "a sidecar process runs as root (uid $uid, gid $gid)"
    fi
  done <<<"$process_ids"

  log "sidecar: sending a CheckResources request on 127.0.0.1:${SIDECAR_HTTP_PORT}"
  local decisions
  decisions="$(in_sidecar_netns node --input-type=module -e "$CHECK_PROBE" "http://127.0.0.1:${SIDECAR_HTTP_PORT}/api/check/resources" "$CHECK_REQUEST")"
  grep -qx "smoke-tenant delete EFFECT_ALLOW" <<<"$decisions" ||
    fail "the same-tenant admin was not allowed to delete the organization"
  grep -qx "smoke-other-tenant delete EFFECT_DENY" <<<"$decisions" ||
    fail "the cross-tenant delete was not denied"

  log "sidecar: checking that both listeners are bound to loopback only"
  local listing port port_hex address found
  listing="$(in_sidecar_netns sh -c 'cat /proc/net/tcp; cat /proc/net/tcp6 2>/dev/null || true')"
  for port in "$SIDECAR_HTTP_PORT" "$SIDECAR_GRPC_PORT"; do
    port_hex="$(printf '%04X' "$port")"
    found=false
    while read -r address; do
      [ -n "$address" ] || continue
      found=true
      is_loopback "$address" || fail "the sidecar listens on port $port on a non-loopback address ($address in /proc/net/tcp)"
    done < <(listening_addresses "$listing" "$port_hex")
    [ "$found" = true ] || fail "the sidecar does not listen on port $port"
  done

  log "sidecar: passed (compiles, answers a check, non-root, loopback only)"
}

smoke_sidecar
log "passed"
