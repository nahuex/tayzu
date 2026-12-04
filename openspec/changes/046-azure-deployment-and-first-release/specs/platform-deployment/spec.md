# Spec Delta

## Purpose

Defines the deployable platform as code: the environments and the invariants their infrastructure
must hold, the image, the deployment pipeline, the telemetry collection rules, the log retention,
the alerts and the release checklist, each verifiable without an Azure subscription.

## ADDED Requirements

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
rule for the hashed assets and the root build files, and a minimum TLS version of 1.2 on the
custom domain. The Container Apps environment MUST be internal and reachable from Front Door only
through Private Link. The database server and the key vault MUST have public network access
disabled: the database through private access in a delegated subnet and the key vault through a
private endpoint, each resolved through a private DNS zone linked to the environment's network.

#### Scenario: The application environment has no public endpoint

- **WHEN** an environment's IaC is statically checked
- **THEN** the Container Apps environment is internal, its only inbound path is Front Door's Private Link origin, and no container app has external ingress of its own

#### Scenario: The database and the key vault are private

- **WHEN** an environment's IaC is statically checked
- **THEN** the database server and the key vault have public network access disabled and are reachable only from the environment's network

#### Scenario: The edge filters and limits traffic

- **WHEN** an environment's IaC is statically checked
- **THEN** the Front Door security policy is in prevention mode with managed rules and rate-limit rules, and the custom domain refuses TLS below 1.2

### Requirement: The database server meets the platform's data rules

Each environment's database server MUST run the PostgreSQL major the platform tracks (ADR-0024),
require TLS on every connection, allow the `pg_trgm` extension, keep backups for 7 days and never
store geo-redundant backups. The production server MUST be zone-redundant and highly available;
the sandbox server MUST NOT be.

#### Scenario: Backups and TLS are set in both environments

- **WHEN** each environment's IaC is statically checked
- **THEN** the server runs major 18, requires secure transport, allows `pg_trgm`, keeps backups 7 days and has geo-redundant backup disabled

#### Scenario: High availability differs by environment

- **WHEN** the two environments' variables and IaC are statically checked
- **THEN** production has zone-redundant high availability and the sandbox has none

### Requirement: Every workload has its own identity and the narrowest role

Each container app and each job MUST run under its own user-assigned managed identity. A
workload's identity MUST be able to read only the Key Vault secrets that workload declares, and to
pull images from the platform's registry. No workload identity MUST hold Owner, Contributor or any
role that assigns roles. Sending email MUST use a role that allows sending email only, scoped to the
one email resource, assigned only to the workloads that send email and to the operator group. The
identity that starts maintenance jobs MUST be able to start only the reversal, backfill and
reconcile jobs. The pipeline MUST use a read-only identity for plans and a separate identity for
applies, each trusted only through federated credentials bound to this repository and to its
GitHub environment.

#### Scenario: A workload cannot read another workload's secret

- **WHEN** the role assignments of an environment's IaC are statically checked
- **THEN** each secret-reader assignment is scoped to one secret declared by the assigned workload, and no assignment grants a vault-wide secret role to a workload

#### Scenario: The email role is narrow

- **WHEN** the email role and its assignments are evaluated
- **THEN** the role allows sending only, its scope is the one email resource, and its assignees are exactly the email-sending workloads and the operator group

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
infrastructure subnet; the email provider MUST be named explicitly; the identity routes' mount
switch MUST default to off; and the retired variables `BETTER_AUTH_SECRET` and
`ACS_CONNECTION_STRING` MUST never be set. Only the backfill and reconcile jobs, and the API, MUST
run with an authorization-engine sidecar; the purge, reversal, warning, prune and migration jobs
MUST have none. The purge job MUST be provisioned disabled, the warning and prune jobs MUST run
daily, and the reversal, backfill, reconcile and migration jobs MUST start only on demand. Only the
migration job MUST receive the migration role's connection string.

#### Scenario: A job's variables match its script's declaration

- **WHEN** the workload definitions are compared with the variables each script declares
- **THEN** every job receives exactly its declared variables, and a variable added to a script without its workload definition fails the check

#### Scenario: One public origin in every variable

- **WHEN** an environment's API configuration is evaluated
- **THEN** the authentication base URL, the allowed origins and both link bases share one origin derived from the environment's public host name

#### Scenario: The proxy trust matches the ingress

- **WHEN** an environment's API configuration is evaluated
- **THEN** the hop count is 2 and the trusted ranges are the Container Apps environment's infrastructure subnet

#### Scenario: Retired variables and the test environment are never configured

- **WHEN** every workload's configuration is evaluated
- **THEN** none sets `BETTER_AUTH_SECRET`, `ACS_CONNECTION_STRING` or `NODE_ENV=test`, and the mount switch defaults to off

#### Scenario: Sidecars and schedules follow each job's design

- **WHEN** the job definitions of an environment are checked
- **THEN** only the backfill and reconcile jobs carry the authorization-engine sidecar, the purge job is disabled, the warning and prune jobs are scheduled daily, and the migration role's connection string is referenced by the migration job only

### Requirement: One image runs the API and every job

The platform MUST ship one application image, built from the repository with production
dependencies only, that starts the API by default and each job by its own command, carries the web
application's build and serves it, runs as a non-root user and is built from base images pinned by
digest. The authorization-engine sidecar MUST run from an image built in the same pipeline run
from the pinned engine image, the reviewed production engine configuration and the policy bundle of
the same commit. CI MUST build both images, start them against the local stack and record a
software bill of materials for each.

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

### Requirement: Deployments go through the reviewed pipeline only

Infrastructure changes and releases MUST run only through the repository's deployment workflow,
authenticated to Azure through OIDC federated credentials with no stored cloud secret, with every
third-party action pinned to a full commit SHA and no workflow input interpolated into a shell
command. A pull request that changes the IaC MUST get a plan from the read-only identity; an apply
MUST run only from the default branch and only after a human's approval in the target
environment's GitHub environment. A release MUST build and push the images, run the migrations as
the migration role from inside the environment's network and stop if they fail, and only then
update the jobs and the API revision. The workflow MUST do nothing until it is explicitly enabled.

#### Scenario: An apply waits for a human

- **WHEN** the deployment workflow's text is checked
- **THEN** every apply and release job runs only on the default branch, inside a GitHub environment named for its target, with `id-token: write` and no stored cloud secret

#### Scenario: Migrations run before the release and stop it on failure

- **WHEN** the release job's steps are checked
- **THEN** the migration job runs and its success is awaited before any job or API image is updated, and a failed migration ends the release

#### Scenario: The workflow is inert until enabled

- **WHEN** the deployment workflow runs while the repository's enabling variable is unset
- **THEN** every job that reaches Azure is skipped

### Requirement: Telemetry is shaped before it leaves the platform

All telemetry MUST pass through the platform's collector before it reaches Azure Monitor. The
collector MUST remove the status message and the exception events of spans from the
authentication library's instrumentation scope, MUST remove the client address and the URL query
from every span, and MUST NOT sample or drop any security event, audit event, the identity
internal-error event or the T5b counters. Its configuration MUST be versioned and run from a
collector image pinned by digest.

#### Scenario: Authentication library error text never leaves the platform

- **GIVEN** the pinned collector running the platform's configuration
- **WHEN** it receives a span of the authentication library's scope with an error status message and an exception event carrying a marker
- **THEN** the exported span has no status message and no exception event, and the marker appears in no exported record

#### Scenario: Client addresses and queries are removed

- **WHEN** the collector receives spans that carry a client address or a URL query
- **THEN** no exported span carries either attribute

#### Scenario: Security and audit signals pass unchanged

- **WHEN** the collector receives every declared security and audit event, the identity internal-error event and the T5b counters
- **THEN** each is exported once, unchanged

### Requirement: Security and audit logs are retained for 24 months

The workspace that receives the platform's security and audit logs, the authorization engine's
decision log, the ingress logs and the container logs MUST keep them interactively for 12 months
and in archive up to 24 months in total. Front Door, Container Apps, the database server and the
key vault MUST send their logs to that workspace.

#### Scenario: Retention is set on every security table

- **WHEN** an environment's IaC is statically checked
- **THEN** every table that holds security, audit, decision, ingress or container logs has 365 days of interactive retention and 730 days of total retention

#### Scenario: Platform resources send their logs

- **WHEN** an environment's IaC is statically checked
- **THEN** Front Door, the Container Apps environment, the database server and the key vault each have a diagnostic setting to the workspace

### Requirement: Alerts watch the declared signals

Every alert rule MUST be defined as code, MUST reference only telemetry names the platform's
telemetry contracts declare, or platform metrics, and MUST notify one action group that reaches the
platform owner and the Visma GSOC channel. The alerts MUST cover every first-deployment alerting
gate: the T5b signals, the identity and recovery security events, the orphan deletion marker, the
missed or failed runs of the warning, purge and prune jobs, the purge failures, the identity
internal error and authorization-engine errors, repeated rejected tenant switches, the security
denials, and a trend of content-security-policy violations. Each subscription MUST have a monthly
budget whose alerts reach the same action group. Notification addresses and budget amounts MUST
come from the environment's deployment configuration, never from the repository.

#### Scenario: An alert on an undeclared name is refused

- **WHEN** an alert's query references a telemetry name that no contract declares
- **THEN** the alert check fails and names the alert and the name

#### Scenario: Every alerting gate has an alert

- **WHEN** the alert definitions are compared with the list of alerting gates
- **THEN** each gate has at least one alert with a severity and the action group, and the policy-violation alert is a trend alert

#### Scenario: Addresses are not committed

- **WHEN** the repository's IaC files are read
- **THEN** no notification address or budget amount is committed, and both are declared as required inputs

### Requirement: The first release follows a checklist

The repository MUST hold a release checklist and a rehearsal runbook that list every gate that can
only be verified in a deployed environment, each with the evidence to record, the person who
records it and the order in which it runs, ending with the identity mount switch.

#### Scenario: Every Azure-only gate is in the checklist

- **WHEN** the release checklist is compared with the gates the design hands to the rehearsal and release change
- **THEN** each gate appears once with an evidence field, and the mount switch is the last production step
