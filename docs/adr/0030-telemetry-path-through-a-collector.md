# ADR-0030: Telemetry leaves the platform only through a pinned OpenTelemetry Collector

- **Status**: Accepted
- **Date**: 2026-12-08
- **Change**: [`046-azure-deployment-and-first-release`](../../openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md) (design D6, D8, D10 and D11; Resolved decisions Q9, Q26, Q43, Q44, Q56, Q65, Q66, Q67, Q68, Q95 and Q100; amends `048` Q40)

## Context

Tayzu's libraries depend on the OpenTelemetry API only. The hosts (the API,
every job and the operator CLIs) choose the SDK, and they export over
OTLP/HTTP to whatever `OTEL_EXPORTER_OTLP_ENDPOINT` names
(`apps/api/src/telemetry.ts`). Until `046` that endpoint was "a collector
chosen in `010`", and nothing processed the telemetry between the process and
Azure Monitor.

Telemetry has to be processed before it leaves the platform:

- **Third-party error text.** Better Auth's adapter spans put the database
  error message in the span status and in an `exception` event (`048` Q40),
  and `@opentelemetry/instrumentation-pg@0.74.0` does the same for every
  failing query (`build/src/utils.js:197-207`). A PostgreSQL error can carry
  tenant values, such as the text of an invalid UUID taken from a request.
  Tayzu's own `@tayzu/*` tracers never record free text, but Tayzu does not
  control what a third-party instrumentation records, now or in a later
  version.
- **Client addresses and queries (G1).** HTTP instrumentation records the
  client address and the URL query on spans.
- **No sampling or drop of security and audit signals (G2).** Every
  `auth.security.*`, `catalog.audit.*` and `catalog.security.*` event,
  `identity.internal_error` and the T5b counters must reach Azure Monitor
  unchanged (`001`, `048`).

The rules that do this must be versioned code that CI tests (Q9), not portal
settings. Delivery must also survive a short ingestion outage and a collector
restart, and the loss of the collector must be visible (Q44).

Application Insights, like the Log Analytics workspace, has local
authentication disabled (`046` Q41). Ingestion therefore needs an Entra ID
token: an instrumentation key alone is not accepted.

## Decision

All telemetry of the API and of every job goes over OTLP/HTTP to one internal
Container Apps app that runs the OpenTelemetry Collector contrib distribution,
pinned by digest, with the versioned configuration
`config/otel-collector/config.yaml` (Q9, Q26). The collector app has its own
user-assigned managed identity, one replica, and an HTTPS ingress reachable
from the VNET only, never publicly: `external_enabled = true` inside the
internal environment, with IP security restrictions that admit only the
Container Apps infrastructure subnet and the Cloud Shell container subnet of
the operator path (D6, Q67), so that `recover:admin-mfa` can flush its audit
event from Cloud Shell. Every app and job sets `OTEL_EXPORTER_OTLP_ENDPOINT`
to it.

Container stdout, the Cerbos decision log, and the Front Door, Key Vault and
PostgreSQL resource logs do not pass through the collector. They reach the
workspace through diagnostic settings (D10).

### Processing rules

The traces pipeline is `memory_limiter` → `transform` → `filter` →
`attributes` → `batch`. The logs pipeline is `memory_limiter` → `transform`
→ `batch`. The metrics pipeline is `memory_limiter` → `batch`.

1. **Error text, deny by default (Q43, amends `048` Q40).**
   - A `transform` statement sets the status message to empty on every span
     whose instrumentation scope name does not start with `@tayzu/`:
     `set(span.status.message, "") where not IsMatch(instrumentation_scope.name, "^@tayzu/")`.
     The status code and `error.type` are kept, so the failure stays
     countable.
   - A `filter` drops the span events named `exception` of those same spans.
     Only span events match: no span, log record or metric is dropped.
   - Both processors use `error_mode: propagate`, so a statement that fails
     drops the payload instead of passing it through unprocessed (fail
     closed).

   `048` Q40 named only the `better-auth` scope. Q43 widens the rule to every
   scope that is not a `@tayzu/*` tracer: today `better-auth` and
   `@opentelemetry/instrumentation-pg`, and any instrumentation added later
   without a further decision. Spans of Tayzu's own tracers keep their status
   message and their `exception` events.

2. **Addresses and queries (G1).** An `attributes` processor deletes
   `client.address`, `url.query` and the older `http.client_ip` and
   `net.sock.peer.addr` from every span, of any scope. It matches exact keys
   only, never a pattern, so `server.address`, `url.path` and every other
   attribute pass unchanged.
3. **No sampling, no drop (G2).** There is no sampler and no processor that
   drops a span, a log record or a metric. Logs and metrics, and therefore
   every security and audit event and the T5b counters, are exported
   unchanged, except for the one attribute that rule 5 adds to a log record. `service.name` and `deployment.environment.name` come from each
   workload's `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` (D6); the
   collector does not rewrite them.
4. **Span events (Q66).** The `azure_monitor` exporter's `spaneventsenabled`
   defaults to `false`, which would drop every span event, including the
   `exception` events of `@tayzu/*` spans. It is set to `true`. Third-party
   `exception` events are already removed by rule 1 before the exporter.
5. **Event name (Q95).** The services emit each event with
   `logger.emit({ eventName })`, which sets the OTLP log record's top-level
   event name, not an attribute. The `azure_monitor` exporter writes only a
   record's attributes to `AppTraces.Properties` and drops the event name, so
   no alert could find an event by name. A `transform` processor in the logs
   pipeline copies the event name, when it is not empty, into the attribute
   `event.name`:
   `set(log.attributes["event.name"], log.event_name) where log.event_name != nil and log.event_name != ""`.
   The alert queries read `Properties["event.name"]`. A record without an
   event name gets no `event.name` attribute, every other field and attribute
   passes unchanged, and spans and metrics are not touched. It uses
   `error_mode: propagate`, like the rule 1 processors.
6. **Delta temporality (Q100).** The `azure_monitor` exporter writes each
   metric point's value unchanged to `AppMetrics`, and the alert queries sum
   the points of a window. With the SDK's default cumulative temporality,
   every alert that sums a counter would fire on every evaluation after the
   first increment. Counters and histograms are therefore exported as deltas
   at the source: the workloads' OTLP metric exporter in
   `apps/api/src/telemetry.ts` sets `temporalityPreference` to delta, and the
   collector's periodic reader of its own metrics sets
   `temporality_preference: delta`. The collector converts nothing (there is
   no `cumulativetodelta` processor), and up-down counters and gauges stay as
   they are.

### Export and delivery (Q44, Q56)

- **Exporter.** The contrib `azure_monitor` exporter (renamed from
  `azuremonitor`, beta in 0.165.0) sends to the workspace-based Application
  Insights resource of the environment (D10).
- **Queue.** The exporter has no `retry_on_failure`, and its `sending_queue`
  is off by default. The configuration enables `sending_queue` explicitly with
  `storage: file_storage`. The `file_storage` extension keeps the queue on a
  volume of the collector app (`/var/lib/otelcol/file_storage`), so queued
  data outlives the collector process. The volume is an `EmptyDir` (`046`
  Q88): the queue survives a collector restart and a short ingestion outage,
  and is lost when the replica is replaced, which is accepted for telemetry.
  An Azure Files share would need a storage account and an access key. No
  `retry_on_failure` key is set on this exporter (Q56 amends Q44, which had
  asked for both).
- **Self-telemetry.** The collector's own metrics, at level `normal`, are read
  by a periodic reader of `service::telemetry::metrics::readers` and sent over
  OTLP/HTTP, with delta temporality (rule 6, Q100), to the collector's own
  receiver (`localhost:4318`). They then go
  through the metrics pipeline to Azure Monitor, where D11 alerts on
  `otelcol_exporter_send_failed_{spans,log_records,metric_points}` (Sev 1) and
  on `otelcol_exporter_queue_size` against `otelcol_exporter_queue_capacity`
  (Sev 2). No `otelcol_processor_refused_*` metric is documented, so none is
  used (Q56).

### Authentication (Q65)

The `azure_monitor` exporter of contrib 0.165.0 has no managed identity
support of its own. Its `AUTHENTICATION.md` documents only an authenticator
extension or the AAD proxy sidecar.

- The exporter's `auth.authenticator` is the contrib `azure_auth` extension.
  It uses the collector's user-assigned managed identity
  (`managed_identity.client_id: ${env:AZURE_CLIENT_ID}`) and the scope
  `https://monitor.azure.com/.default`.
- The extension is used on the client side only: no other credential kind, no
  default credential chain and no inbound `server` block.
- The identity holds `Monitoring Metrics Publisher` on the Application
  Insights resource only.
- `DisableLocalAuth` stays on, with no key and no certificate.

## Alternatives considered

- **The Azure Container Apps managed OpenTelemetry agent.** It is a setting of
  the Container Apps environment that forwards each signal to a destination.
  It runs no processor pipeline that Tayzu writes, versions and tests, so the
  Q43 and G1 rules could not be expressed or proved in CI, and Q9 asks for
  them as versioned code. It also runs a version that Microsoft chooses,
  while the spec requires a collector image pinned by digest. Rejected.
- **The Azure Monitor OpenTelemetry distro in each process.** Every host (the
  API, every job, the operator CLIs) would take a vendor SDK in place of the
  standard OTLP exporters it uses today. The redaction rules would become
  in-process span processors repeated in each host, the approach `048` left
  as a ticket, instead of one configuration applied before telemetry leaves
  the platform. The CI test could no longer check them against one pinned
  binary and one file, and the spec requires all telemetry to pass through
  the platform's collector. Rejected.
- **Better Auth's `experimental.instrumentation.enabled: false`.** It would
  remove Better Auth's spans entirely, failures included. It does nothing
  for `@opentelemetry/instrumentation-pg` or for any later instrumentation,
  which the deny-by-default rule covers (D8). Rejected.

## Consequences

- **The ingestion connection string is a Key Vault secret (Q26).** The
  operator copies it into the vault out of band in `049`. The collector app
  reads it as a Key Vault reference through its own identity, whose
  `Key Vault Secrets User` assignment is scoped to that one secret, and gets
  it as `APPLICATIONINSIGHTS_CONNECTION_STRING`. There is no container-secret
  exception, and the value is never in the IaC or in the state. With Q65 the
  string carries only the instrumentation key and the ingestion endpoint;
  with local authentication disabled it does not authorize ingestion on its
  own, and it stays a Secret-class value all the same.
- **No sampler.** G2 holds by construction. Every span, log record and metric
  is ingested and billed, and its volume is watched through the budget of
  D11. A later sampler must be a new decision, and the collector test of
  task 3.3 fails if a processor drops an exempt name.
- **One replica, alerted (Q44, D11).** The collector app runs with
  `minReplicas` and `maxReplicas` 1, so it is a single point through which all
  OTLP telemetry passes. Its loss is alerted at Sev 1: the app not running or
  restarting (platform replica and restart metrics), and no telemetry from
  the API's `service.name` for 15 minutes while its revision runs. That
  absence alert reads the Application Insights tables, not the collector's
  own metrics, so it fires even when the collector cannot report anything.
  The persistent queue holds data across a collector restart and a short
  ingestion outage for as long as its volume lasts. The volume's kind, and so
  whether the queue outlives a replaced replica, is set with the collector app
  (task 6.6).
- **Gates handed to `049`.**
  - **Real ingestion (Q65).** Ingestion from the collector's managed identity
    through `azure_auth`, with `DisableLocalAuth` on, is verified as a
    rehearsal gate. If it fails, the fallback is decided there.
  - **Outage behaviour (Q44, Q56).** A short ingestion outage must be held by
    the exporter's persistent `sending_queue`. The offline test of task 3.5
    proves the queue and its `file_storage` with an `otlp_http` stand-in that
    retries. Whether `azure_monitor` re-sends a failed batch is recorded in
    `049`. If it drops the batch, the residual risk and its fix are decided
    there.
  - **Rules against the real service.** A forced Better Auth adapter error
    and a value-bearing PostgreSQL error must show no third-party error text
    in Azure Monitor, and no `client.address` or `url.query` may appear. The
    collector absence alert is fired once by stopping the collector.
- **The pinned image and its updates.** The image is
  `otel/opentelemetry-collector-contrib:0.165.0` by its multi-arch index
  digest, the `otel-collector` stage of `scripts/ci/Dockerfile.images`. The
  collector test (`apps/api/src/otel-collector.int.test.ts`) reads that stage,
  and `config/otel-collector/Dockerfile` builds the collector app's image
  from the same base and digest, adding only the production configuration
  (`046` task 6.6). Dependabot's `docker` entry for `/scripts/ci` and
  `/config/otel-collector` proposes updates after its 14-day cooldown, and
  the two copies of the digest move together. Each bump is
  reviewed like any other pin in `docs/security/dependencies.md`: the
  components' stability levels, renamed component types such as
  `azuremonitor` → `azure_monitor`, and the advisories. The
  `azure_monitor` exporter and the `azure_auth`, `file_storage`, `transform`
  and `attributes` components are beta, and the `filter` processor is alpha.
  Their configuration can still change between releases, and the tests of
  group 3 run every bump against the production file.
- **Alerts find events by name (Q95).** Every log record with a non-empty
  event name leaves the collector with that name also in the attribute
  `event.name`, and the alert queries depend on it. No application code or
  contract changes; removing the rule would silence every alert that matches
  an event by name.
- **Metrics are deltas at the source (Q100).** Every counter and histogram
  point in `AppMetrics` is the increment of one export interval, so a window
  query sums them directly. Delta export is stateless: a workload or collector
  restart loses no increment and needs no per-replica state, unlike the
  rejected `cumulativetodelta` processor. A new host that exports metrics must
  prefer delta too, or its counters would be summed as running totals.
- **Tests use the production file.** `apps/api/src/otel-collector.int.test.ts`
  runs the pinned image with `config/otel-collector/config.yaml` and an
  overlay that replaces only the exporters, the started extensions and the
  self-telemetry readers. A change to a processing rule is therefore tested
  as it ships.
- **The receiver is not authenticated (046 SSA Mode A, Q115).** The OTLP
  receiver admits any sender its IP restrictions allow: every workload of the
  Container Apps infrastructure subnet and every operator session in the Cloud
  Shell subnet. A compromised workload or operator session could inject forged
  telemetry, security events included, so Azure Monitor's security events are
  trusted only as far as those two subnets are. Receiver authentication (a
  bearer token from Key Vault, or an Entra token) is a ticket of `046`.
