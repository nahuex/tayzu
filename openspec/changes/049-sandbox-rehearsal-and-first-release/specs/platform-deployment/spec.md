# Delta: platform-deployment

## ADDED Requirements

### Requirement: Every environment input has one channel

Every input of the IaC MUST reach a plan through exactly one channel: the environment's committed
variables file, a variable or secret of the environment's GitHub environment, or a value the
workflow computes. An input that names a host, an address, a person or an identity MUST NOT be
committed. A required value that is missing from its channel MUST fail the plan.

#### Scenario: No input has two channels or none

- **WHEN** the declared inputs are compared with both variables files and the deployment workflow
- **THEN** each input is supplied by exactly one of them, and the check names any input that is supplied twice or never

#### Scenario: A missing relay value stops the plan

- **WHEN** a plan runs and the environment's relay host is not set
- **THEN** the plan fails and names the variable

### Requirement: An environment's switches follow their order

The switches that enable the workloads, mount the identity routes and schedule the purge MUST be
committed per environment and MUST change only through a reviewed change that also states the
environment's new stage. The identity routes and the purge schedule MUST NOT be enabled in an
environment whose workloads are not. The minimum response time of the password-reset request route
MUST be a committed per-environment value.

#### Scenario: A switch changed alone is refused

- **WHEN** an environment's file changes a switch and the declared stage does not
- **THEN** the check fails and names the environment and the switch

#### Scenario: The identity routes wait for the workloads

- **WHEN** an environment's file mounts the identity routes while its workloads are disabled
- **THEN** the check fails

#### Scenario: The API receives the reset response time

- **WHEN** an environment's API configuration is evaluated
- **THEN** it receives that environment's password-reset minimum response time

### Requirement: A deployed environment is verified from outside

The repository MUST hold the tools that produce the outside evidence of a deployed environment: a
probe of the public edge, a timing probe of the password-reset request route, a passive scan and the
telemetry queries. They MUST take their target from the environment, MUST use verified HTTPS only,
and MUST NOT print a credential, a cookie, an email address or a response body. The timing probe
MUST refuse to run against production.

#### Scenario: The edge probe reports each check

- **WHEN** the edge probe runs against an environment that lacks a required security header
- **THEN** it reports that check as failed, the others by their own result, and exits with an error

#### Scenario: A forged client address changes nothing

- **WHEN** the edge probe sends requests with a forged `X-Forwarded-For` header
- **THEN** it passes only if they consume the same rate-limit bucket as the requests without it

#### Scenario: The timing probe refuses production

- **WHEN** the timing probe is started with production as its environment
- **THEN** it exits with an error before sending any request

#### Scenario: Evidence queries read only declared names

- **WHEN** the evidence queries are compared with the telemetry contracts and the log tables the platform declares
- **THEN** every name they read is declared

## MODIFIED Requirements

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
API revision. The first apply of an environment creates the registry its images need, so the
workflow MUST offer a dispatch that only plans and applies and one that only pushes images, each
with the same approvals. A dispatched plan MUST run only for a commit whose IaC checks passed. The
workflow's public output MUST NOT show a notification address, a budget amount or a deployed
resource's full definition. The workflow MUST do nothing until it is explicitly enabled.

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

#### Scenario: The first apply needs no image

- **WHEN** the workflow is dispatched with the infrastructure scope
- **THEN** the image and release jobs are skipped, the plan sets no image, and the apply still waits for its approval and applies that plan file

#### Scenario: The first images are pushed without a deployment

- **WHEN** the workflow is dispatched with the images scope
- **THEN** only the image job runs, and no plan, apply or release does

#### Scenario: The public logs show no address and no resource definition

- **WHEN** the deployment workflow's text is checked
- **THEN** the notification addresses and the budget come from secrets, and every command that updates an app or a job discards its output

#### Scenario: A failed plan never reaches the apply

- **WHEN** the plan job of any dispatch fails or is cancelled
- **THEN** the apply and release jobs do not run

### Requirement: The first release follows a checklist

The repository MUST hold a release checklist and a rehearsal runbook that list every gate that can
only be verified in a deployed environment, each with the evidence to record, the person who
records it and the order in which it runs, ending with the identity mount switch. The order MUST be
one a person can follow: no gate MAY need evidence that a later gate produces, so the apply that
creates the workloads comes after the steps that create their secrets and database role. In the
sandbox, the mount switch MUST come after every gate that can be proven with the identity routes
unmounted. Every gate whose result depends
on the environment MUST appear for production too, with its own evidence. Evidence MUST be kept
outside the public repository; the repository MUST hold an index with each gate's result, date and
an opaque reference, and no detail of the deployed platform.

#### Scenario: Every Azure-only gate is in the checklist

- **WHEN** the release checklist is compared with the gates the design hands to the rehearsal and release change
- **THEN** each gate appears once with an evidence field, and the mount switch is the last production step

#### Scenario: The workloads are applied after their secrets exist

- **WHEN** the order of the runbook's gates is checked
- **THEN** in each environment the infrastructure apply comes first, then the database role and secret gates, then the workloads apply

#### Scenario: A migrator without superuser applies every migration

- **WHEN** the database is prepared with the committed role files and no superuser is used
- **THEN** the migration role applies every migration to the empty database, and the runtime roles exist before the first apply that creates the API

#### Scenario: Only the gates that need the routes follow the sandbox mount

- **WHEN** the gates after the sandbox's mount switch are listed
- **THEN** they are the received invitation, the password-reset timing and the scan of the deployed sandbox, and no other

#### Scenario: Production repeats the per-environment gates

- **WHEN** the release checklist is compared with the gates marked per environment
- **THEN** each has a production row with its own evidence field, the email gates included

#### Scenario: The index follows the order

- **WHEN** the evidence index is compared with the runbook and the checklist
- **THEN** it lists the same gates in the same order, every passed gate has a date and a reference, and none is passed while an earlier gate is pending

### Requirement: Outbound email is authenticated and leaves only through the relay

The sending domain MUST publish, as code in the environment's DNS zone, an SPF record that
authorizes only the relay and ends with a hard fail, the relay's DKIM records, and a DMARC policy
of `reject`. The relay's SPF and DKIM values are per-environment configuration; once the workloads
of an environment are enabled, a missing value MUST fail the plan. Outbound email MUST be
submitted only to the configured relay host on port 587 or 465, never on port 25, and the platform's network
rules MUST NOT deny that traffic from the Container Apps environment or from the
operator path. The sandbox MUST send only to a non-empty allowlist of recipient domains, and the
production allowlist MUST be an explicit per-environment value. The relay's host, SPF, DKIM,
domain-verification and allowlist values MUST NOT be committed.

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
- **THEN** the API and the warning job receive a non-empty recipient-domain allowlist, and the production value is supplied explicitly by its environment, an empty list written as such
