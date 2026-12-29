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
#   api      the application image (the root Dockerfile; task 2.4): with its
#            default command, NODE_ENV=production and the local values of
#            scripts/ci/e2e.sh, next to the built sidecar and against a local
#            PostgreSQL behind verified TLS, it answers /healthz 200, serves an
#            app page from the web build baked into it with the strict
#            self-only CSP and HSTS, and answers anonymous GET /v1/blueprints
#            with the uniform 401 CATALOG_CONTEXT_REQUIRED, as from source.
#   jobs     the same application image (task 2.5; D1, D6, Q63): each job
#            command of infra/workloads.json, read with jq, runs in the image
#            with no variable, volume, entry point or working directory, and
#            must stop with the fixed configuration error its script prints
#            from source with an empty environment, which proves its entry
#            point resolves in the deployed tree. So do the workers of the
#            integrations (004) and the workflows (006), with their telemetry off.
#
# The sidecar runs in a network namespace of its own on the smoke's own bridge
# network, with no published port. The API joins that namespace
# (`--network container:<sidecar>`) and reaches the engine on 127.0.0.1, exactly
# as in the same Container Apps replica. The probes run inside that namespace
# too, from the pinned Node build image of the root Dockerfile, because neither
# the Cerbos image nor the distroless API image has a shell or an HTTP client;
# they read the namespace's own /proc/net/tcp{,6}. Nothing binds a host port
# but PostgreSQL's, on a random loopback port for the migrations, so the smoke
# never clashes with a local Cerbos on 3592/3593 or the e2e stack.
#
# The database keeps design D5's rule (sslmode=verify-full), with a throwaway
# CA generated per run as in e2e.sh. The PostgreSQL container is on the smoke
# network as tayzu-smoke-postgres, a name its certificate carries. The API's
# startup discovers Visma Connect over https, so a minimal discovery document
# is served in the sidecar's namespace at the e2e script's address, with a
# certificate of the same CA. The API run mounts nothing, so the web build it
# serves is the image's own: the CA reaches its container with `docker cp`.
#
# Every password and secret is random per run, masked in GitHub Actions and
# never printed; the API container's environment is never read back. A missing
# Docker daemon is a SKIP locally and fails the job in GitHub Actions. Every
# container, the network and the run's state directory are removed on exit.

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

API_IMAGE="${SMOKE_API_IMAGE:-tayzu-api:smoke}"
API="tayzu-smoke-api"
# The jobs and their commands in the image (design D1, D6).
WORKLOADS="$REPO_ROOT/infra/workloads.json"
PG="tayzu-smoke-postgres"
DISCOVERY="tayzu-smoke-oidc"
NETWORK="tayzu-smoke"
# The ports of scripts/ci/e2e.sh: the API listens on 127.0.0.1:3001 in the
# sidecar's namespace; 8443 is the e2e app origin the configuration names (no
# listener here), and 8444 the Visma Connect discovery origin.
API_PORT=3001
APP_PORT=8443
OIDC_PORT=8444
API_URL="http://127.0.0.1:${API_PORT}"
# Where `docker cp` puts the run's CA in the API container.
CONTAINER_CA=/tmp/tayzu-smoke-ca.crt
# Created after the Docker check; holds the run's TLS material only.
STATE_DIR=""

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

# Hides a generated value from GitHub Actions logs. A no-op elsewhere.
mask() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::add-mask::$1"
  fi
}

# Retries a command once per second; returns 1 when it never succeeds.
wait_for() {
  local attempts="$1"
  shift
  for _ in $(seq 1 "$attempts"); do
    if "$@" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

cleanup() {
  # The containers in the sidecar's network namespace go first. -v also
  # removes the anonymous volumes the Cerbos and postgres images declare.
  docker rm -f -v "$API" "$DISCOVERY" >/dev/null 2>&1 || true
  docker rm -f -v "$SIDECAR" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  if [ -n "$STATE_DIR" ]; then
    rm -rf "$STATE_DIR"
  fi
}
trap cleanup EXIT

if ! docker info >/dev/null 2>&1; then
  cannot_run "docker is not available, so the images cannot be built here"
fi

# The probe image: the build stage's base of the root Dockerfile, pinned by
# digest there (task 2.1), which has node and a shell.
PROBE_IMAGE="${SMOKE_PROBE_IMAGE:-$(awk '$1 == "FROM" && $4 == "build" { print $2 }' "$REPO_ROOT/Dockerfile")}"
[ -n "$PROBE_IMAGE" ] || fail "no build stage in the root Dockerfile"

# postgres:18, pinned by digest in Dockerfile.images, as for e2e.sh and dast.sh.
PG_IMAGE="${SMOKE_PG_IMAGE:-$(awk '$1 == "FROM" && $4 == "postgres" { print $2 }' "$SCRIPT_DIR/Dockerfile.images")}"
[ -n "$PG_IMAGE" ] || fail "no postgres stage in scripts/ci/Dockerfile.images"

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
  docker run -d --name "$SIDECAR" --network "$NETWORK" "$SIDECAR_IMAGE" >/dev/null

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

# GETs the URL (argv[1]) and prints the status, one `name: value` line per
# response header (fetch gives the names in lower case), a blank line and the
# body.
HTTP_PROBE='const res = await fetch(process.argv[1], { redirect: "manual" });
console.log(String(res.status));
for (const [name, value] of res.headers) console.log(name + ": " + value);
console.log("");
process.stdout.write(await res.text());'

# A minimal Visma Connect discovery document and an empty key set over https
# (argv: certificate, key, port, issuer): what the API's startup check
# (sso-discovery.ts) reads. Nothing here signs anyone in.
DISCOVERY_SERVER='import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const [certFile, keyFile, port, issuer] = process.argv.slice(1);
const documents = new Map([
  ["/.well-known/openid-configuration", { issuer, jwks_uri: issuer + "/jwks", authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token", userinfo_endpoint: issuer + "/userinfo", response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"] }],
  ["/jwks", { keys: [] }],
]);
createServer({ cert: readFileSync(certFile), key: readFileSync(keyFile) }, (req, res) => {
  const document = documents.get(req.url ?? "");
  res.writeHead(document === undefined ? 404 : 200, { "content-type": "application/json" });
  res.end(document === undefined ? "" : JSON.stringify(document));
}).listen(Number(port), "127.0.0.1", () => console.log("listening"));'

# The parts of an HTTP_PROBE answer.
status_of() {
  head -n 1 <<<"$1"
}

header_of() {
  awk -v name="$2" 'NR == 1 { next } $0 == "" { exit } index($0, name ": ") == 1 { print substr($0, length(name) + 3); exit }' <<<"$1"
}

body_of() {
  awk 'body { print } $0 == "" { body = 1 }' <<<"$1"
}

# Whether a Content-Security-Policy ($1) has the directive $2, exactly.
has_directive() {
  local directive
  while read -r directive; do
    [ "$directive" = "$2" ] && return 0
  done < <(tr ';' '\n' <<<"$1")
  return 1
}

# Signs a server certificate named $1 for the DNS names and addresses of the
# subjectAltName $2 with the run's CA.
sign_server() {
  local dir="$STATE_DIR/tls" name="$1"
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$name" \
    -keyout "$dir/$name.key" -out "$dir/$name.csr" 2>/dev/null
  printf '%s\n' \
    "basicConstraints=CA:FALSE" \
    "keyUsage=critical,digitalSignature,keyEncipherment" \
    "extendedKeyUsage=serverAuth" \
    "subjectAltName=$2" >"$dir/$name.ext"
  openssl x509 -req -in "$dir/$name.csr" -CA "$dir/ca.crt" -CAkey "$dir/ca.key" \
    -CAcreateserial -days 1 -extfile "$dir/$name.ext" -out "$dir/$name.crt" 2>/dev/null
  rm -f "$dir/$name.csr" "$dir/$name.ext"
}

# One CA per run, valid one day, and the two certificates it signs: `server`
# for PostgreSQL (its name on the smoke network for the API, localhost for
# the migrations) and `oidc` for the discovery document at 127.0.0.1. The CA
# key is deleted once both are signed.
generate_tls() {
  local dir="$STATE_DIR/tls"
  mkdir -p "$dir"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=tayzu-image-smoke-ca" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "$dir/ca.key" -out "$dir/ca.crt" 2>/dev/null
  sign_server server "DNS:$PG,DNS:localhost,IP:127.0.0.1"
  sign_server oidc "DNS:localhost,IP:127.0.0.1"
  rm -f "$dir/ca.key" "$dir/ca.srl"
  # The API's non-root user reads the CA `docker cp` gives its container.
  chmod 0644 "$dir/ca.crt"
}

# PostgreSQL 18 with ssl=on, as in e2e.sh, on the smoke network and on a
# random loopback port of the host. The key is copied inside the container so
# it is owned by the postgres user with mode 0600, which the server requires.
start_postgres() {
  local password="$1"
  docker run -d --name "$PG" --network "$NETWORK" \
    -e POSTGRES_USER=tayzu \
    -e POSTGRES_PASSWORD="$password" \
    -e POSTGRES_DB=tayzu_smoke \
    -p "127.0.0.1::5432" \
    -v "$STATE_DIR/tls:/tls-source:ro" \
    --entrypoint bash \
    "$PG_IMAGE" \
    -c 'install -d -o postgres -g postgres -m 0700 /tls &&
        install -o postgres -g postgres -m 0600 /tls-source/server.crt /tls-source/server.key /tls/ &&
        exec docker-entrypoint.sh postgres -c ssl=on \
          -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key' \
    >/dev/null
}

postgres_accepts_tls() {
  # A verified TLS handshake from the host, as the migrations make it.
  (cd "$REPO_ROOT/packages/db" && node --input-type=module -e "
    import pg from 'pg';
    const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await client.connect();
    await client.query('select 1');
    await client.end();
  ")
}

discovery_listening() {
  [ "$(docker inspect --format '{{.State.Running}}' "$DISCOVERY")" = "true" ] &&
    grep -q '^listening$' <<<"$(docker logs "$DISCOVERY" 2>&1)"
}

# Fails, with the API's own last log lines, when its container stopped.
api_running() {
  if [ "$(docker inspect --format '{{.State.Running}}' "$API")" != "true" ]; then
    docker logs --tail 50 "$API" >&2 || true
    fail "the API container exited before it was ready"
  fi
}

smoke_api() {
  log "api: building $API_IMAGE from the root Dockerfile"
  docker build -f "$REPO_ROOT/Dockerfile" -t "$API_IMAGE" "$REPO_ROOT"

  command -v openssl >/dev/null || fail "openssl is required"
  generate_tls

  local password app_password auth_password secret hmac_secret oidc_client_secret pg_port tls
  local workflow_callback_key
  password="$(openssl rand -hex 24)"
  app_password="$(openssl rand -hex 24)"
  auth_password="$(openssl rand -hex 24)"
  secret="$(openssl rand -hex 32)"
  hmac_secret="$(openssl rand -hex 32)"
  oidc_client_secret="$(openssl rand -hex 32)"
  workflow_callback_key="$(openssl rand -base64 32)"
  mask "$password"
  mask "$app_password"
  mask "$auth_password"
  mask "$secret"
  mask "$hmac_secret"
  mask "$oidc_client_secret"
  mask "$workflow_callback_key"

  log "api: starting PostgreSQL 18 behind verified TLS"
  start_postgres "$password"
  pg_port="$(docker port "$PG" 5432/tcp | head -n 1)"
  pg_port="${pg_port##*:}"
  # 048 design D1: db:migrate reads only MIGRATION_DATABASE_URL. The owner
  # only migrates, from the host and from source, as in e2e.sh.
  export MIGRATION_DATABASE_URL="postgres://tayzu:${password}@localhost:${pg_port}/tayzu_smoke?sslmode=verify-full&sslrootcert=${STATE_DIR}/tls/ca.crt"
  wait_for 60 postgres_accepts_tls || fail "PostgreSQL did not accept a verified TLS connection in time"

  log "api: applying migrations"
  (cd "$REPO_ROOT" && pnpm db:migrate)
  # The migrations create tayzu_app and tayzu_auth without a password (design
  # D15 of 001); they get random ones over the container's local socket.
  printf "ALTER ROLE tayzu_app PASSWORD '%s';\nALTER ROLE tayzu_auth PASSWORD '%s';\n" \
    "$app_password" "$auth_password" |
    docker exec -i "$PG" psql -q -v ON_ERROR_STOP=1 -U tayzu -d tayzu_smoke >/dev/null

  # The API's values, passed by name below so they never reach a command line.
  # It runs as the runtime roles, at the database's name on the smoke network,
  # trusting the CA `docker cp` gives its container.
  tls="sslmode=verify-full&sslrootcert=${CONTAINER_CA}"
  export DATABASE_URL="postgres://tayzu_app:${app_password}@${PG}:5432/tayzu_smoke?${tls}"
  export AUTH_DATABASE_URL="postgres://tayzu_auth:${auth_password}@${PG}:5432/tayzu_smoke?${tls}"
  export BETTER_AUTH_SECRETS="1:$secret"
  export IDENTITY_TOKEN_HMAC_SECRET="$hmac_secret"
  export VISMA_CONNECT_CLIENT_SECRET="$oidc_client_secret"
  export WORKFLOW_CALLBACK_KEY="$workflow_callback_key"
  # The API only locks the secrets of the workflows, so nobody keeps the private key.
  WORKFLOW_SECRETS_PUBLIC_KEY="$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 2>/dev/null |
    openssl pkey -pubout 2>/dev/null)"
  export WORKFLOW_SECRETS_PUBLIC_KEY

  log "api: serving the Visma Connect discovery document in the sidecar's namespace"
  docker run -d --name "$DISCOVERY" --network "container:$SIDECAR" \
    --user "$(id -u):$(id -g)" -v "$STATE_DIR/tls:/tls:ro" \
    "$PROBE_IMAGE" node --input-type=module -e "$DISCOVERY_SERVER" \
    /tls/oidc.crt /tls/oidc.key "$OIDC_PORT" "https://127.0.0.1:${OIDC_PORT}" >/dev/null
  wait_for 30 discovery_listening || fail "the discovery document was not served in time"

  # The default command, NODE_ENV=production and every variable e2e.sh exports
  # before it starts apps/api, with its literals; no volume and no
  # WEB_DIST_DIR, so the web build served is the image's own, and no
  # EMBED_HOSTS, so the headers are the strict ones.
  log "api: starting the image with its default command next to the sidecar"
  docker run -d --name "$API" --network "container:$SIDECAR" \
    -e NODE_ENV=production \
    -e DATABASE_URL -e AUTH_DATABASE_URL \
    -e NODE_EXTRA_CA_CERTS="$CONTAINER_CA" \
    -e CERBOS_ADDRESS="127.0.0.1:${SIDECAR_GRPC_PORT}" \
    -e BETTER_AUTH_SECRETS -e IDENTITY_TOKEN_HMAC_SECRET \
    -e BETTER_AUTH_URL="https://localhost:${APP_PORT}" \
    -e ALLOWED_ORIGINS="https://localhost:${APP_PORT}" \
    -e TRUST_PROXY_HOPS=1 -e TRUST_PROXY_CIDRS="127.0.0.1/32,::1/128" \
    -e INVITATION_LINK_BASE_URL="https://localhost:${APP_PORT}" \
    -e PASSWORD_RESET_LINK_BASE_URL="https://localhost:${APP_PORT}" \
    -e MOUNT_IDENTITY_ROUTES=true -e EMAIL_PROVIDER=none \
    -e VISMA_CONNECT_DISCOVERY_URL="https://127.0.0.1:${OIDC_PORT}/.well-known/openid-configuration" \
    -e VISMA_CONNECT_CLIENT_ID=tayzu-e2e -e VISMA_CONNECT_CLIENT_SECRET \
    -e WORKFLOW_SECRETS_PUBLIC_KEY -e WORKFLOW_CALLBACK_KEY \
    -e TAYZU_TELEMETRY_DISABLED=true \
    -e PORT="$API_PORT" -e HOST=127.0.0.1 \
    "$API_IMAGE" >/dev/null
  # The CA is a file the API reads at startup (sslrootcert, NODE_EXTRA_CA_CERTS),
  # and `docker cp` can only reach a container once it exists: the first start
  # may run without it, so the container restarts once the file is in place.
  docker cp "$STATE_DIR/tls/ca.crt" "$API:$CONTAINER_CA"
  docker restart "$API" >/dev/null

  local ready=false
  for _ in $(seq 1 60); do
    api_running
    if in_sidecar_netns node --input-type=module -e "$HEALTH_PROBE" "$API_URL/healthz" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 1
  done
  [ "$ready" = true ] || fail "the API did not become healthy in time"

  local health page csp hsts answer
  log "api: GET /healthz"
  health="$(in_sidecar_netns node --input-type=module -e "$HTTP_PROBE" "$API_URL/healthz")"
  [ "$(status_of "$health")" = 200 ] || fail "/healthz answered $(status_of "$health"), not 200"

  log "api: GET an app page"
  page="$(in_sidecar_netns node --input-type=module -e "$HTTP_PROBE" "$API_URL/catalog/service")"
  [ "$(status_of "$page")" = 200 ] || fail "the app page answered $(status_of "$page"), not 200"
  [[ "$(header_of "$page" content-type)" == text/html* ]] || fail "the app page is not HTML"
  csp="$(header_of "$page" content-security-policy)"
  { has_directive "$csp" "default-src 'self'" && [[ "$csp" != *unsafe-* ]]; } ||
    fail "the app page's Content-Security-Policy is not the strict self-only policy"
  hsts="$(header_of "$page" strict-transport-security)"
  [[ "$hsts" == max-age=* ]] || fail "the app page has no Strict-Transport-Security header"

  log "api: anonymous GET /v1/blueprints"
  answer="$(in_sidecar_netns node --input-type=module -e "$HTTP_PROBE" "$API_URL/v1/blueprints")"
  [ "$(status_of "$answer")" = 401 ] || fail "anonymous GET /v1/blueprints answered $(status_of "$answer"), not 401"
  grep -Eq '"code": ?"CATALOG_CONTEXT_REQUIRED"' <<<"$(body_of "$answer")" ||
    fail "anonymous GET /v1/blueprints did not answer CATALOG_CONTEXT_REQUIRED"

  log "api: passed (healthz, the app page with the strict headers, the API route as from source)"
}

# The fixed configuration error each job of infra/workloads.json prints from
# source when it runs with an empty environment: the migration runner's
# uncaught Error message, and each job script's `<name> failed: ` line, whose
# prefix tells apart the two jobs that both need DATABASE_URL first. A job the
# manifest gains must add its own line here. The workers (004 and 006
# design D1) are apps with another command, so they have a line too.
expected_job_error() {
  case "$1" in
    tayzu-migrate) echo "MIGRATION_DATABASE_URL is not set: db:migrate needs the migration role's connection string." ;;
    tayzu-backfill-user-blueprint) echo "backfill failed: DATABASE_URL is required." ;;
    tayzu-reconcile-users) echo "reconcile failed: DATABASE_URL is required." ;;
    tayzu-cancel-org-deletion) echo "cancel-org-deletion failed: cancel-org-deletion requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT)." ;;
    tayzu-purge) echo "purge-job failed: purge-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT)." ;;
    tayzu-purge-warning) echo "purge-warning-job failed: purge-warning-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT)." ;;
    tayzu-rate-limit-prune) echo "prune-rate-limit-job failed: prune-rate-limit-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT)." ;;
    tayzu-orphan-marker-check) echo "orphan-marker-check-job failed: orphan-marker-check-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT)." ;;
    tayzu-integrations-worker) echo "integrations worker: startup failed: PORT must be an integer between 0 and 65535" ;;
    tayzu-workflows-worker) echo "workflows worker: startup failed: PORT must be an integer between 0 and 65535" ;;
    *) fail "infra/workloads.json has the job $1, which has no expected configuration error here" ;;
  esac
}

# Runs every job command of infra/workloads.json in the image smoke_api built,
# with no configuration and no network: each must exit non-zero with its own
# fixed configuration error. The workers run in the same way, with their
# telemetry off: they load their packages only after their telemetry starts, and
# the point is that they are in the image.
smoke_jobs() {
  command -v jq >/dev/null || fail "jq is required to read infra/workloads.json"

  local job_list name command_json expected output count=0
  local -a command options
  # One `<job name>\t<command as a JSON array>` line per job.
  job_list="$(jq -r '.jobs | to_entries[] | [.key, (.value.command | tojson)] | @tsv' "$WORKLOADS")"
  [ -n "$job_list" ] || fail "infra/workloads.json has no job"
  job_list+=$'\n'"$(jq -r '.apps | to_entries[] | select(.key | endswith("-worker")) | [.key, (.value.command | tojson)] | @tsv' "$WORKLOADS")"

  while IFS=$'\t' read -r name command_json; do
    mapfile -t command < <(jq -r '.[]' <<<"$command_json")
    [ "${#command[@]}" -gt 0 ] || fail "the job $name has no command in infra/workloads.json"
    expected="$(expected_job_error "$name")"
    options=()
    case "$name" in
      tayzu-integrations-worker | tayzu-workflows-worker) options=(--env TAYZU_TELEMETRY_DISABLED=true) ;;
    esac
    log "jobs: $name, with no configuration"
    if output="$(docker run --rm --network none "${options[@]}" "$API_IMAGE" "${command[@]}" 2>&1)"; then
      fail "the job $name started without its configuration"
    fi
    if ! grep -qF -- "$expected" <<<"$output"; then
      tail -n 20 <<<"$output" >&2
      fail "the job $name did not stop with its own configuration error"
    fi
    count=$((count + 1))
  done <<<"$job_list"

  log "jobs: passed ($count job commands start from the image and stop with their own configuration error)"
}

# A run killed before its trap leaves its fixed-name containers behind.
cleanup
STATE_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/tayzu-image-smoke.XXXXXX")"
docker network create "$NETWORK" >/dev/null

smoke_sidecar
smoke_api
smoke_jobs
log "passed"
