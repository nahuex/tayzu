# platform-deployment Specification

## Purpose
Defines the deployable platform as code: the environments and the invariants their infrastructure
must hold, the image, the deployment pipeline, the telemetry collection rules, the log retention,
the alerts and the release checklist, each verifiable without an Azure subscription.

## Requirements

### Requirement: Each environment is declared as code from one root

The platform's Azure infrastructure MUST be declared in one OpenTofu root shared by every
environment, with one variables file per environment, `sandbox` and `production`, and no other
difference between environments than those variables. Every resource of an environment MUST be in
the one region its variables name. The OpenTofu release and every provider MUST be pinned to an
exact version, with the provider lock file committed. The remote state MUST be reached through
Entra ID only and MUST be encrypted by OpenTofu's state encryption. On every change to the IaC,
CI MUST check its format, validate it, lint it, and scan it against the built-in policy checks and
the platform's own invariant policies with each environment's variables file, and MUST fail on any
finding that is not an explained, committed exception.

#### Scenario: Both environments validate from the same root

- **WHEN** CI validates the root and runs the static checks with each environment's variables file, with no Azure credentials
- **THEN** both pass, and every resource that has a location takes it from the environment's region variable

#### Scenario: An unformatted or failing IaC change fails CI

- **WHEN** a change leaves an IaC file unformatted, or introduces a lint or policy-scan finding with no committed exception
- **THEN** the IaC check fails and names the file and the rule

#### Scenario: The state is encrypted and reached through Entra ID

- **WHEN** the root's backend and encryption configuration are read
- **THEN** the backend uses Entra ID authentication with no access key, and state and plan encryption are enforced

### Requirement: No secret value is part of the IaC

No secret value MUST appear in the IaC, its variables files or its committed manifests. Every
variable the platform classifies as a secret MUST reach a workload only as a reference to a Key
Vault secret, read through the workload's own identity, with no exception, including the values
that a managed resource itself generates, such as the telemetry ingestion connection string. Key
Vault secret values MUST NOT be created by the IaC.

#### Scenario: A literal secret in the IaC is refused

- **WHEN** a variables file, a manifest or a resource argument holds a literal value for a variable the secrets inventory classifies as a secret
- **THEN** the IaC check fails and names the variable, not the value

#### Scenario: Secret-class variables reach workloads only as references

- **WHEN** the workload definitions are compared with the secrets inventory
- **THEN** every secret-class variable of every workload is a Key Vault reference read by that workload's identity, and no Key Vault secret value is declared

### Requirement: Only the edge is public

The only public endpoint of an environment MUST be its Front Door endpoint, with a web application
firewall policy in prevention mode that applies managed rules and rate-limit rules, including a
rule for the hashed assets and the root build files, inspection of request bodies, a minimum TLS
version of 1.2 on the custom domain, HTTPS only towards the client and the origin, a fixed origin
host and no default Front Door domain. The Container Apps environment MUST be internal and
reachable from Front Door only through Private Link; inside it, only the API and the collector
MUST accept traffic from the environment's network, and the collector MUST accept it only from the
application subnet and the operator path. The database server and the key vault MUST have public network access disabled: the
database through private access in a delegated subnet and the key vault through a private
endpoint, each resolved through a private DNS zone linked to the environment's network, and each
subnet MUST admit only the application subnet and the operator path.

#### Scenario: The application environment has no public endpoint

- **WHEN** an environment's IaC is statically checked
- **THEN** the Container Apps environment is internal, its only inbound path is Front Door's Private Link origin, only the API and the collector accept traffic from the environment's network, and the collector accepts it only from the application subnet and the operator path

#### Scenario: The database and the key vault are private

- **WHEN** an environment's IaC is statically checked
- **THEN** the database server and the key vault have public network access disabled, and their subnets admit only the application subnet and the operator path

#### Scenario: The edge filters and limits traffic

- **WHEN** an environment's IaC is statically checked
- **THEN** the Front Door security policy is in prevention mode with managed rules, rate-limit rules and body inspection, the route is HTTPS only with a fixed origin host and no default domain, and the custom domain refuses TLS below 1.2

### Requirement: The database server meets the platform's data rules

Each environment's database server MUST run the PostgreSQL major the platform tracks (ADR-0024),
require TLS on every connection, allow the `pg_trgm` extension, keep backups for 7 days and never
store geo-redundant backups. The production server MUST be highly available, with its
high-availability mode declared explicitly in the IaC (same-zone while the region blocks new
zone-redundant deployments); the sandbox server MUST NOT be highly available.

#### Scenario: Backups and TLS are set in both environments

- **WHEN** each environment's IaC is statically checked
- **THEN** the server runs major 18, requires secure transport, allows `pg_trgm`, keeps backups 7 days and has geo-redundant backup disabled

#### Scenario: High availability differs by environment

- **WHEN** the two environments' variables and IaC are statically checked
- **THEN** production has high availability with its mode declared explicitly as same-zone, and the sandbox has none

### Requirement: Every workload has its own identity and the narrowest role

Each container app and each job MUST run under its own user-assigned managed identity. A
workload's identity MUST be able to read only the Key Vault secrets that workload declares, and to
pull images from the platform's registry. No workload identity MUST hold Owner, Contributor or any
role that assigns roles. The email relay's credential MUST exist only as Key Vault secrets, readable
only by the identities of the workloads that send email, and no role on an email-sending Azure
resource MUST exist. The identity that starts maintenance jobs MUST be able to start only the
reversal, backfill and reconcile jobs. The pipeline MUST use a read-only identity for plans and a
separate identity for applies, each trusted only through federated credentials bound to this
repository and to its GitHub environment.

#### Scenario: A workload cannot read another workload's secret

- **WHEN** the role assignments of an environment's IaC are statically checked
- **THEN** each secret-reader assignment is scoped to one secret declared by the assigned workload, and no assignment grants a vault-wide secret role to a workload

#### Scenario: The email role is narrow

- **WHEN** the workload definitions, role definitions and role assignments that serve email in an environment's IaC are evaluated
- **THEN** the only access is the secret-reader role on the relay username and password secrets, declared and read only by the API and the pre-purge warning job, and no role definition or assignment targets an email-sending Azure resource

#### Scenario: No workload holds a broad role

- **WHEN** every role assignment of an environment's IaC is statically checked
- **THEN** no managed identity of a workload holds Owner, Contributor, User Access Administrator or a role-assignment role

#### Scenario: The maintenance identity starts only its three jobs

- **WHEN** the maintenance identity's role and the maintenance workflow are compared
- **THEN** the role's scope is exactly the reversal, backfill and reconcile jobs, and those are the jobs the workflow starts

### Requirement: Workloads run with the configuration their code declares

Each job MUST receive exactly the variables its script declares, and the API MUST receive every
variable its startup requires outside the test environment. In every environment: `NODE_ENV`
MUST be `production`; the authentication base URL, the allowed origins and both link bases MUST
name the one public origin; the proxy trust MUST be two hops from the Container Apps environment's
infrastructure subnet; the email provider MUST be named explicitly as the SMTP relay, with the
environment's relay host and port; the identity routes' mount switch MUST default to off; and the
retired variables `BETTER_AUTH_SECRET`, `ACS_CONNECTION_STRING` and `ACS_ENDPOINT` MUST never be
set. Only the backfill and reconcile jobs, and the API, MUST run with an authorization-engine
sidecar; the purge, reversal, warning, prune and migration jobs MUST have none. The purge job MUST
be provisioned disabled, the warning and prune jobs MUST run daily, and the reversal, backfill,
reconcile and migration jobs MUST start only on demand. Only the migration job MUST receive the
migration role's connection string.

#### Scenario: A job's variables match its script's declaration

- **WHEN** the workload definitions are compared with the variables each script declares
- **THEN** every job receives exactly its declared variables, and a variable added to a script without its workload definition fails the check

#### Scenario: One public origin in every variable

- **WHEN** an environment's API configuration is evaluated
- **THEN** the authentication base URL, the allowed origins and both link bases share one origin derived from the environment's public host name

#### Scenario: The proxy trust matches the ingress

- **WHEN** an environment's API configuration is evaluated
- **THEN** the hop count is 2 and the trusted ranges are the Container Apps environment's infrastructure subnet

#### Scenario: The email workloads name the SMTP relay

- **WHEN** the configuration of the API and of the pre-purge warning job is evaluated
- **THEN** each sets the SMTP provider with the environment's relay host and port as plain values and the relay username and password as Key Vault references

#### Scenario: Retired variables and the test environment are never configured

- **WHEN** every workload's configuration is evaluated
- **THEN** none sets `BETTER_AUTH_SECRET`, `ACS_CONNECTION_STRING`, `ACS_ENDPOINT` or `NODE_ENV=test`, and the mount switch defaults to off

#### Scenario: Sidecars and schedules follow each job's design

- **WHEN** the job definitions of an environment are checked
- **THEN** only the backfill and reconcile jobs carry the authorization-engine sidecar, the purge job is disabled, the warning and prune jobs are scheduled daily, and the migration role's connection string is referenced by the migration job only

### Requirement: One image runs the API and every job

The platform MUST ship one application image, built from the repository with production
dependencies only, that starts the API by default and each job by its own command, carries the web
application's build and serves it, runs as a non-root user and is built from base images pinned by
digest. The authorization-engine sidecar MUST run from an image built in the same pipeline run
from the pinned engine image, the reviewed production engine configuration and the policy bundle of
the same commit, bound to the loopback interface and running as a non-root user. CI MUST build
both images, start them against the local stack, record a software bill of materials for each,
fail when the bill of materials cannot be produced, and fail on a high or critical vulnerability
that has a fixed version unless an audited waiver names it.

#### Scenario: The image serves the API and the web app

- **GIVEN** the image built in CI, started against the local database and the sidecar image
- **WHEN** the health route, an app page and an API route are requested
- **THEN** the health route answers 200, the app page is served with the strict security headers, and the API answers as it does from source

#### Scenario: Every job command starts from the image

- **WHEN** each job's command is run in the image without its configuration
- **THEN** the job starts and stops with its own fixed configuration error, proving its entry point resolves

#### Scenario: The image does not run as root

- **WHEN** the image's configuration is inspected
- **THEN** its user is not root, its base images are pinned by digest, and it holds no secret value or development dependency

#### Scenario: A fixable high vulnerability fails the image job

- **WHEN** an image's bill of materials lists a package with a high or critical vulnerability that has a fixed version and no audited waiver
- **THEN** the image job fails and names the package and the advisory

### Requirement: Deployments go through the reviewed pipeline only

Infrastructure changes and releases MUST run only through the repository's deployment workflow,
authenticated to Azure through OIDC federated credentials with no stored cloud secret, with every
third-party action pinned to a full commit SHA and no workflow input interpolated into a shell
command. A pull request that changes the IaC MUST get a plan from the read-only identity, and a
plan MUST run only after a human other than the requester approves it, since its identity can read
the state. An apply MUST run only from the default branch, only after a human other than the
requester approves it in the target environment's GitHub environment, and MUST apply exactly the
plan file that was produced for that approval. Images MUST be pushed and rolled out by a separate
release identity that can only push images and update the apps and jobs, always by digest; the
identity that applies MUST NOT be able to grant roles to people or to the pipeline's own
identities. A release MUST build and push the images, run the migrations as the migration role
from inside the environment's network and stop if they fail, and only then update the jobs and the
API revision. The workflow MUST do nothing until it is explicitly enabled.

#### Scenario: An apply waits for a human

- **WHEN** the deployment workflow's text is checked
- **THEN** every apply and release job runs only on the default branch, inside a GitHub environment named for its target, with `id-token: write` and no stored cloud secret

#### Scenario: The approved plan is what is applied

- **WHEN** the deployment workflow's text is checked
- **THEN** the plan job uploads its encrypted plan file, the apply job applies that file and runs no plan of its own, and the release job updates every app and job by image digest with the release identity

#### Scenario: Migrations run before the release and stop it on failure

- **WHEN** the release job's steps are checked
- **THEN** the migration job runs and its success is awaited before any job or API image is updated, and a failed migration ends the release

#### Scenario: The workflow is inert until enabled

- **WHEN** the deployment workflow runs while the repository's enabling variable is unset
- **THEN** every job that reaches Azure is skipped

### Requirement: Telemetry is shaped before it leaves the platform

All telemetry MUST pass through the platform's collector before it reaches Azure Monitor. The
collector MUST remove the status message and the exception events of every span whose
instrumentation scope is not one of the platform's own tracers, keeping its error type, so that no
third-party library's or database's error text leaves the platform; it MUST remove the client
address and the URL query from every span, and MUST NOT sample or drop any security event, audit
event, the identity internal-error event or the T5b counters. Its configuration MUST be versioned,
MUST queue exports explicitly in persistent storage, and MUST run from a collector image pinned by
digest.

#### Scenario: Third-party error text never leaves the platform

- **GIVEN** the pinned collector running the platform's configuration
- **WHEN** it receives spans of the authentication library's scope and of the database instrumentation's scope, each with an error status message and an exception event carrying a marker
- **THEN** the exported spans keep their error type but have no status message and no exception event, the marker appears in no exported record, and a span of a platform tracer keeps its status message

#### Scenario: A value-bearing database error leaves no text

- **GIVEN** the API running from source with its telemetry sent to the pinned collector
- **WHEN** a database statement fails with an error whose message carries a marker from the request
- **THEN** the marker appears in no exported span, event or log record

#### Scenario: Client addresses and queries are removed

- **WHEN** the collector receives spans that carry a client address or a URL query
- **THEN** no exported span carries either attribute

#### Scenario: Security and audit signals pass unchanged

- **WHEN** the collector receives every declared security and audit event, the identity internal-error event and the T5b counters
- **THEN** each is exported once, unchanged except that a log record's event name is also copied into the attribute `event.name`

### Requirement: Security and audit logs are retained for 24 months

The workspace that receives the platform's security and audit logs, the authorization engine's
decision log, the ingress logs, the container logs, the database connection logs and the
subscription's Activity Log MUST keep them interactively for 12 months and in archive up to 24
months in total, and so MUST every table that an alert or the incident log-export runbook queries.
Front Door, Container Apps, the database server and the key vault MUST send their required log
categories to that workspace, in resource-specific tables wherever the resource offers them and
otherwise in the shared diagnostics table, which then has the same retention; the database MUST log
connections and disconnections; and the subscription's Administrative, Security, Policy and Alert
Activity Log categories MUST reach the workspace, unless the environment declares that an
organization-level export replaces it. The workspace MUST refuse shared-key access.

#### Scenario: Retention is set on every security table

- **WHEN** an environment's IaC is statically checked
- **THEN** every table that holds security, audit, decision, ingress, container, database connection or Activity Log records, and every table an alert or the log-export runbook queries, has 365 days of interactive retention and 730 days of total retention

#### Scenario: Platform resources send their logs

- **WHEN** an environment's IaC is statically checked
- **THEN** Front Door, the Container Apps environment, the database server and the key vault each send their required categories to the workspace, in resource-specific tables wherever the resource offers them and otherwise in the shared diagnostics table, and the database logs connections and disconnections

#### Scenario: The control plane is logged

- **WHEN** an environment's IaC is statically checked with the Activity Log export enabled
- **THEN** a subscription diagnostic setting sends the Administrative, Security, Policy and Alert categories to the workspace

### Requirement: Alerts watch the declared signals

Every alert rule MUST be defined as code, MUST reference only telemetry names the platform's
telemetry contracts declare, or platform metrics, and MUST notify one action group that reaches the
platform owner and the Visma GSOC channel. The alerts MUST cover every first-deployment alerting
gate: the T5b signals, the identity and recovery security events, the orphan deletion marker, the
missed or failed runs of the warning, purge and prune jobs, the purge failures, the identity
internal error and authorization-engine errors, repeated rejected tenant switches, the security
denials, a trend of content-security-policy violations, and the loss of the collector: the
collector not running or restarting, its export failures, and no telemetry from the API for 15
minutes while the API runs. Each subscription MUST have a monthly
budget whose alerts reach the same action group. Notification addresses and budget amounts MUST
come from the environment's deployment configuration, never from the repository.

#### Scenario: An alert on an undeclared name is refused

- **WHEN** an alert's query references a telemetry name that no contract declares
- **THEN** the alert check fails and names the alert and the name

#### Scenario: Every alerting gate has an alert

- **WHEN** the alert definitions are compared with the list of alerting gates
- **THEN** each gate has at least one alert with a severity and the action group, and the policy-violation alert is a trend alert

#### Scenario: An orphan deletion marker is detected

- **WHEN** the warning job reports a deletion marker for a tenant with no deletion request recorded in the workspace in the last 15 days
- **THEN** the daily orphan-marker check emits a security event for that tenant, a severity 1 alert fires on it, and the check's own missed or failed runs are alerted

#### Scenario: A collector outage is detected

- **WHEN** the alert definitions are checked
- **THEN** there is a severity 1 alert on the collector not running or restarting, one on the collector's export failures, and an absence alert on the API's telemetry over 15 minutes that does not depend on the collector's own telemetry

#### Scenario: Addresses are not committed

- **WHEN** the repository's IaC files are read
- **THEN** no notification address or budget amount is committed, and both are declared as required inputs

### Requirement: Operators reach private resources only through the operator path

Operator work inside an environment's network (setting secret values, creating database roles and
their passwords, the bootstrap and recovery commands) MUST go through one declared operator path,
an isolated cloud shell inside the environment's network, usable only by the privileged operator
group with personal accounts. No other operator access to the database or the key vault MUST be
declared.

#### Scenario: The operator path is isolated and restricted

- **WHEN** an environment's IaC is statically checked
- **THEN** the operator path has its own delegated subnet, a relay reached through a private endpoint and a storage account with public access off, and only the operator group is granted its use

### Requirement: The first release follows a checklist

The repository MUST hold a release checklist and a rehearsal runbook that list every gate that can
only be verified in a deployed environment, each with the evidence to record, the person who
records it and the order in which it runs, ending with the identity mount switch.

#### Scenario: Every Azure-only gate is in the checklist

- **WHEN** the release checklist is compared with the gates the design hands to the rehearsal and release change
- **THEN** each gate appears once with an evidence field, and the mount switch is the last production step

### Requirement: Outbound email is authenticated and leaves only through the relay

The sending domain MUST publish, as code in the environment's DNS zone, an SPF record that
authorizes only the relay and ends with a hard fail, the relay's DKIM records, and a DMARC policy
of `reject`. The relay's SPF and DKIM values are per-environment configuration; once the workloads
of an environment are enabled, a missing value MUST fail the plan. Outbound email MUST be
submitted only to the configured relay host on port 587 or 465, never on port 25, and the platform's network
rules MUST NOT deny that traffic from the Container Apps environment or from the
operator path. The sandbox MUST send only to a non-empty allowlist of recipient domains, and the
production allowlist MUST be an explicit per-environment value.

#### Scenario: The domain's authentication records are code

- **WHEN** an environment's DNS records are statically checked
- **THEN** the sending domain has one SPF record ending in `-all`, at least one DKIM record and a DMARC record whose policy is `reject`

#### Scenario: Missing relay values stop an enabled environment

- **WHEN** an environment is planned with its workloads enabled and no SPF include or no DKIM record for the relay
- **THEN** the plan fails, naming the missing variable

#### Scenario: Submission traffic is not blocked

- **WHEN** the network security rules and route tables of an environment's IaC are statically checked
- **THEN** no rule denies outbound TCP 587 or 465 from the Container Apps or operator subnets, and no workload is configured with port 25

#### Scenario: The sandbox sends only to allowlisted domains

- **WHEN** the sandbox's email configuration is evaluated
- **THEN** the API and the warning job receive a non-empty recipient-domain allowlist, and the production value is set explicitly in its variables file

### Requirement: The worker of integrations

The infrastructure MUST define the worker as a Container App of the same image, without ingress, with its own
identity, its own database role and only the secrets that it needs. The API MUST work when the worker is stopped.

#### Scenario: What the worker can reach

- **WHEN** the infrastructure is planned
- **THEN** the worker has no ingress and no secret of sessions, email or migrations

#### Scenario: What its database role can reach

- **WHEN** the role `tayzu_integrations` reads a table of the catalog or of the authentication
- **THEN** PostgreSQL refuses it

#### Scenario: A stopped worker

- **GIVEN** a stopped worker
- **WHEN** an administrator asks for a sync
- **THEN** the sync waits, and starts when the worker is back

### Requirement: The worker of workflows

The workflows MUST run in a workload of their own, from the image of the API, without ingress, with its own identity and
database role. Only it MUST have the private key of the secrets of the organizations. The key that signs the tokens of the
reports MUST be used for nothing else.

#### Scenario: What each process receives

- **WHEN** the API receives the private key of the secrets, or the worker of workflows receives a secret of the GitHub App
- **THEN** that process does not start

#### Scenario: What its database role can reach

- **WHEN** the role `tayzu_workflows` reads a definition, an output, the value of a secret or a table of the catalog
  other than the last number of each tenant's sequence
- **THEN** the database denies it

#### Scenario: It does not advance

- **WHEN** the oldest work that is due waits for more than 15 minutes
- **THEN** an alert fires
