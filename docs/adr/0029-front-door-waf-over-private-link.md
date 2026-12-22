# ADR-0029: Front Door Premium with a WAF is the only public entry, over Private Link to an internal environment

- **Status**: Accepted
- **Date**: 2026-12-08
- **Change**: [`046-azure-deployment-and-first-release`](../../openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md) (design D3, D4, D6 and D17; N7, N8 and N12; Resolved decisions Q5, Q6, Q25, Q34, Q51, Q67, Q69, Q70 and Q71; amends [`openspec/project.md`](../../openspec/project.md) §7, line 113)

## Context

`apps/api` is Tayzu's only application. It serves the catalog API, Better
Auth's allowlisted routes and, since `003`, the web app's assets and its SPA
fallback on one origin ([ADR-0025](0025-same-origin-web-hosting.md)). The
first deployment (`046`) has to put it on the internet. `openspec/project.md`
§7 described that as an app with "ingress externo" in a Container Apps
environment with VNET integration.

The app needs one public entry that does more than terminate TLS:

- **A web application firewall with rate limits (Q5).** The application
  limiters of `002`, `044` and `048` are per principal, per email and per
  address, and some are per replica. Nothing filters known attack payloads or
  bot traffic before the request reaches Fastify, and nothing limits the
  hashed assets and the root build files, which have no in-process limit.
  ADR-0025 (point 6) left that limit as a gate of the first deployment.
- **A managed certificate on a Visma-owned subdomain (Q6)**, with TLS 1.2 at
  least and no certificate for Tayzu to rotate.
- **No public endpoint on the application environment (Q25).** If the
  Container Apps environment had a public endpoint, the WAF could be
  bypassed by any caller who found it, and the safeguard would rest on a
  check in configuration.

## Decision

Every environment (`sandbox` and `production`) has exactly one public
endpoint: an Azure Front Door Premium endpoint with a WAF policy. Front Door
reaches the API over Private Link to an internal Container Apps environment,
which has no public endpoint. The HCL is `infra/modules/edge/main.tf`,
`infra/modules/network/main.tf` and `infra/modules/containers/main.tf`.

### The public endpoint (D3, Q5, Q6)

- **Front Door Premium** (`Premium_AzureFrontDoor`), the only tier with
  Private Link origins and the managed WAF rule sets, with one endpoint.
- **One custom domain** on the Visma-owned subdomain, with a Front Door
  managed certificate and `minimum_version = "TLS12"`. The domain is the apex
  of its own Azure DNS zone, which the human delegates from the parent zone
  in `049`. The zone holds the `_dnsauth` validation record and an alias `A`
  record to the endpoint.

### The WAF policy (D3, Q34)

- **Prevention mode** with `request_body_check_enabled = true`.
- **Managed rule sets**: `Microsoft_DefaultRuleSet` 2.2 with action `Block`,
  and `Microsoft_BotManagerRuleSet` 1.1.
- **Two rate-limit rules**, each per minute and keyed on the socket address,
  Front Door's grouping when none is given:
  - `GlobalRateLimit`, every request: 1 000 per minute per address;
  - `AssetsRateLimit`, the hashed assets and the root build files
    (`/assets/`, `/theme-init.js`, `/favicon.svg`): 300 per minute per
    address. This closes ADR-0025's open item.

  The thresholds are the per-environment variables
  `waf_global_rate_limit_threshold` and `waf_assets_rate_limit_threshold` in
  `infra/environments/*.tfvars.json`, the same in both environments today.

- A security policy applies the WAF policy to every path (`/*`) of the
  custom domain.

### The route and the origin (N7, Q25)

- **HTTPS only.** The route accepts HTTP and HTTPS, answers HTTP with a
  redirect to HTTPS (`https_redirect_enabled = true`), and reaches the origin
  over HTTPS only (`forwarding_protocol = "HttpsOnly"`) with the origin
  certificate name check on.
- **No default domain.** `link_to_default_domain = false`, so the endpoint's
  `*.azurefd.net` host name serves nothing. Only the custom domain serves.
- **A fixed origin host.** The origin's `host_name` and `origin_host_header`
  are both `tayzu-api.<environment default domain>`, the API app's fixed name
  (Q70) under the environment's default domain. A spoofed `Host` therefore
  cannot reach another app of the environment, such as the collector.
- **A Private Link origin.** The origin's `private_link` block targets the
  Container Apps environment (`target_type = "managedEnvironments"`). The
  private endpoint connection is approved by hand in `049`.

### The internal environment (D6, N8, Q67)

- **Internal, workload profiles.** The environment has
  `internal_load_balancer_enabled = true`, has
  `public_network_access = "Disabled"`, which private endpoints require, and
  runs the `Consumption` workload profile in the delegated Container Apps
  infrastructure subnet.
- **Only two apps accept traffic from the VNET.** Inside an internal
  environment, `external_enabled = true` means "reachable from the
  environment's VNET", never public. Only two apps set it:
  - `tayzu-api`, the API, which is the target of the Private Link path;
  - `tayzu-otel-collector`, the collector ([ADR-0030](0030-telemetry-path-through-a-collector.md)),
    with IP security restrictions that admit only the Container Apps
    infrastructure subnet (`10.20.0.0/23`) and the Cloud Shell container
    subnet (`10.20.4.0/24`) of the operator path (D17, Q67).

  Every other app and every job has no external ingress.

- **Peer-to-peer encryption (N12, Q71).** Traffic between the apps of the
  environment is encrypted. `azurerm` 5.14.0 has no attribute for
  `peerTrafficConfiguration.encryption.enabled`, so an
  `azapi_update_resource` in the same module sets it to `true` on the
  `azurerm` environment.

### The address plan (Q70)

One fixed plan, the same in both environments, written as literals so that
the static checks can compare them:

| Range          | Use                                                          |
| -------------- | ------------------------------------------------------------ |
| `10.20.0.0/16` | The VNET                                                     |
| `10.20.0.0/23` | Container Apps infrastructure subnet (the environment)       |
| `10.20.2.0/24` | Database subnet, delegated to PostgreSQL Flexible Server     |
| `10.20.3.0/24` | Private-endpoint subnet (the key vault, Cloud Shell's relay) |
| `10.20.4.0/24` | Cloud Shell container subnet, the operator path (D17)        |

The database and private-endpoint NSGs admit only the Container Apps
infrastructure subnet and the operator path (and, for the database, its own
subnet for the primary-standby traffic of same-zone HA), and each ends with an
inbound deny-all rule so that Azure's default `AllowVnetInBound` does not
admit the rest of the VNET. The resource group the edge and the network live
in is created by the bootstrap, not by the root (Q69).

### Proxy trust (`048` D2)

`TRUST_PROXY_HOPS=2` (Front Door, then the environment's ingress) and
`TRUST_PROXY_CIDRS` equal to the Container Apps infrastructure subnet, derived
in HCL from the subnet.

## Alternatives considered

- **Container Apps ingress alone.** The API app would have an external
  ingress in a public environment, with no component in front of it. It
  offers no WAF, managed rule sets or bot rules, and no rate limit for the
  hashed assets, so neither Q5 nor ADR-0025's open item could be met, and the
  environment would have a public endpoint, against Q25. Rejected.
- **Application Gateway.** A regional WAF that would sit inside the
  platform's VNET, in its own subnet with its own public IP address, so the
  public endpoint would live inside the VNET instead of at the edge. It has
  no managed certificate, so Tayzu would hold and rotate a certificate in Key
  Vault, against Q6. Q5 chose Front Door Premium, which reaches an internal
  environment over Private Link without a public address in the VNET.
  Rejected.
- **A public environment restricted to Front Door.** Front Door would reach a
  public Container Apps environment whose ingress admits only the
  `AzureFrontDoor.Backend` service tag, and the app would check the
  `X-Azure-FDID` header against the profile's id. The environment keeps a
  public endpoint, and the only thing that keeps other Front Door profiles out
  is a header check in configuration, which a mistake removes silently. The
  internal environment over Private Link has no public endpoint to protect.
  Rejected (D3).

## Consequences

- **Two hops.** Every request passes Front Door and then the environment's
  ingress before Fastify, so `TRUST_PROXY_HOPS` is 2 and `TRUST_PROXY_CIDRS`
  is the infrastructure subnet. If Front Door's Private Link source addresses
  fall outside that subnet, every request would key the application limiters
  on one address. `049` verifies this with a spoofed `X-Forwarded-For` before
  the first user, and `TRUST_PROXY_CIDRS` stays a variable.
- **The thresholds are tuned in `049`.** 1 000 and 300 requests per minute
  are starting values (Q34). `049` runs the e2e suite and DAST through Front
  Door and tunes them under load. WAF exclusions for false positives on `/v1`
  JSON bodies are committed with their reasons.
- **`002:619-622` is unchanged.** `002` rejected deferring the account
  takeover protection to an infrastructure WAF (Azure Front Door) for Phase 1,
  because no such component was provisioned and the first internet-facing
  listener should not wait for it
  ([`002` design](../../openspec/changes/archive/2026-10-15-002-auth-and-rbac/design.md),
  lines 619-622). That decision stands. The application limiters remain the
  primary per-principal, per-email and per-address limits. The WAF is an
  outer, coarse layer in front of them, not a replacement.
- **`openspec/project.md:113` is amended (Q51).** §7 said the web+API app has
  "ingress externo". It now says that the external ingress is Front Door
  Premium with its WAF, and that the app is internal behind it over Private
  Link.
- **The edge logs go to `AzureDiagnostics`.** Front Door Premium has no
  resource-specific table, so its access, health-probe and WAF logs are the
  documented exception to resource-specific tables, at the same retention
  (D10, Q56).
- **Gates handed to `049`.**
  - **Private Link approval.** The private endpoint connection from Front Door
    to the environment is approved by hand, and the reading of N8 and Q67 is
    confirmed: the API and the collector are reachable from the VNET, nothing
    is reachable publicly, and no source other than the two admitted subnets
    reaches the collector.
  - **DRS 2.2.** `azurerm` 5.14.0 documents the default rule set up to 2.1 and
    rejects only versions below 1.1. The first plan and apply show whether the
    Front Door API accepts 2.2. If it does not, 2.1 is committed.
  - **Rate-limit grouping.** The rules name no grouping, so Front Door groups
    by socket address. `049` confirms under load that the rules count
    requests per client socket address, as the thresholds assume.
  - **DNS delegation and the managed certificate (Q6).** The human delegates
    the zone from the Visma-owned parent zone, and Front Door issues the
    managed certificate.
  - **Peer-to-peer encryption (Q71).** After the first apply, a second plan
    shows no change to the environment, so `azurerm` does not reset
    `peerTrafficConfiguration.encryption.enabled`.
  - **Negative tests from outside (N26).** A spoofed `Host` through Front Door
    does not reach the collector, the default domain serves nothing, and the
    WAF blocks a test payload.
