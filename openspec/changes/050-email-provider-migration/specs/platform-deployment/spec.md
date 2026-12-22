# Spec Delta: platform-deployment

## MODIFIED Requirements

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

## ADDED Requirements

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
