# ADR-0031: One image, `tsx` at runtime, and a release outside OpenTofu

- **Status**: Accepted
- **Date**: 2026-12-20
- **Change**: [`046-azure-deployment-and-first-release`](../../openspec/changes/archive/2026-12-21-046-azure-deployment-and-first-release/design.md) (design D5, D7 and D9; Resolved decisions Q10, Q12, Q27, Q28, Q29, Q42, Q46, Q91 and Q109)

## Context

Tayzu runs on Azure Container Apps ([ADR-0005](0005-azure-container-apps-hosting.md)):
one app for the API (with its Cerbos sidecar and the web assets), the
collector app ([ADR-0030](0030-telemetry-path-through-a-collector.md)) and
eight Container Apps jobs, the migration job among them. The infrastructure
is one OpenTofu root ([ADR-0027](0027-opentofu-for-azure-infrastructure.md)).

The packages are Just-in-Time: their `exports` point at `./src/*.ts`, and
there is no build output. Vitest, `tsx` and `tsc` consume the TypeScript
source directly. Every job is a TypeScript script under `apps/api/scripts/`.

The release has to answer four questions:

- what image or images the API and the jobs run, and how TypeScript runs
  in them;
- who changes the image a running app or job uses: OpenTofu or the pipeline;
- how migrations reach the database, which is private (no public network
  access, D4) and so unreachable from a GitHub-hosted runner;
- what a human approves, and which identity does each step with which
  rights.

## Decision

### One image, `tsx` at runtime (Q10, Q27)

- **One application image** (`Dockerfile`, multi-stage) runs the API and
  every job. The build stage installs with `--frozen-lockfile`, builds
  `@tayzu/web`, and runs `pnpm deploy --legacy --filter @tayzu/api --prod`.
  The runtime stage is a distroless Node 22 image pinned by digest, runs as
  the non-root user, and copies only the deployed package and the web
  `dist`.
- **`tsx` at runtime.** The API starts with `node --import tsx src/main.ts`
  and each job with `node --import tsx scripts/<job>.ts`. `tsx` is an exact
  runtime dependency of `@tayzu/api`. Its `esbuild` install script stays
  blocked by `allowBuilds`, and the image smoke test proves that harmless.
- **A second image for the Cerbos sidecar** (`config/cerbos/Dockerfile`): the
  pinned Cerbos digest with `policies/` and the production configuration
  copied in. It is built in the same pipeline run as the application image,
  so the API and every job sidecar run the policy bundle of the same commit.
- **CI** builds both images and the collector image
  ([ADR-0030](0030-telemetry-path-through-a-collector.md)), smoke-tests the
  first two, makes an SBOM of each of the three with Syft and scans it with
  Grype (Q114), failing on a high or critical finding that
  has a fix, with waivers only through the audited path of
  `docs/security/dependencies.md`.

### Images outside OpenTofu (Q28)

OpenTofu owns every resource but not the image it runs. It names only the
image a Container App or job first starts from, and then ignores changes to
its containers' `image`, so a `tofu apply` never rolls back a release, and a
release never shows as drift. The
pipeline sets the image, always by `@sha256:` digest (N3), never by tag.

The first image reaches OpenTofu through the root variables
`application_image`, `cerbos_image` and `otel_collector_image`, nullable and
validated as `<registry>/<repository>@sha256:<64 hex>`; the application image
serves the API and every job (Q116). On a dispatch, a first `images` job in
`release-<env>`, under the release identity, builds and pushes the three
images tagged by commit and `master`, and hands their digests to the plan and
to the release, which builds nothing. On a pull request, the plan resolves
each image to the digest running now or, for an app or job that does not
exist yet, to the digest of the `master` tag; with neither, the variable stays
unset and no app is created.

Each app and job is updated **once** per release with
`az containerapp update --yaml` (or `az containerapp job update --yaml`),
from a YAML the workflow generates with both images named by digest, so one
revision runs the application and its sidecar from the same commit (Q109).
Two `--image` updates per target would leave a window where they come from
different commits. The release also pushes the collector image and updates
the collector app the same way, before the API (Q114).

### Migrations as a job (Q28, Q91)

Migrations run as the Container Apps job `tayzu-migrate`, inside the
environment's network, with its own identity and the migration connection
string it reads from Key Vault. The release
updates the job to the new image, starts it, and waits for the execution's
terminal state; anything but success fails the release before any other
job or the API moves. Migrations therefore always run before the code that
needs them (J1).

### The plan file applied exactly, three pipeline identities (Q12, Q29, Q42, Q46)

`.github/workflows/deploy.yml` has three stages, each in its own GitHub
environment and each with its own Entra identity reached through OIDC, with
no stored client secret; the `images` job (Q116) runs first, in
`release-<env>` with the release identity:

| Job     | Environment     | Identity and its rights                                                                                                                                                                                                                     |
| ------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan    | `plan-<env>`    | The plan identity: Reader and `AcrPull` on the resource group, read on the state container, encrypt and decrypt on the state key. Runs `tofu plan -out` with the first images (Q116) and uploads the encrypted plan file.                   |
| Apply   | `deploy-<env>`  | The apply identity: Contributor and a conditioned Role Based Access Control Administrator on the resource group. Applies **exactly** the plan file the plan job uploaded.                                                                   |
| Release | `release-<env>` | The release identity: `AcrPush` on the registry, `Tayzu Release` on the apps and jobs and `Tayzu Migration Starter` on `tayzu-migrate`, all assigned by the IaC. Runs the `images` job, then the release, which deploys that job's digests. |

- **What the reviewer approves is what runs.** The `deploy-<env>` reviewer
  sees the masked plan output of the same run, and the apply job applies
  that plan file, not a new plan. The artifact is kept one day.
- **Inert until enabled** (Q29). Every job that reaches Azure needs
  `vars.TAYZU_DEPLOY_ENABLED == 'true'`. A pull request that touches
  `infra/**` only plans the sandbox (Q109), so production's state is never
  decrypted for unmerged code. Apply and release run only on a dispatch
  from `master`.
- **Human gates** (Q12, Q42). The second human reviews all three
  environments with "prevent self-review". The settings checklist is in
  [`docs/security/secrets.md`](../security/secrets.md#github-settings-checklist-of-the-deployment-workflow).

## Alternatives considered

- **esbuild bundles.** Bundling the API and each job into JavaScript would
  drop `tsx` from the runtime and start faster. It adds a build step that
  the Just-in-Time packages do not have anywhere else, a bundler
  configuration to keep in step with `tsconfig.base.json`, and source maps
  to ship for useful stack traces. What runs in production would also no
  longer be the source the tests ran. Rejected for now; a ticket if start
  time or image size ever matters.
- **One image per job.** Each job would carry only its own dependencies.
  It multiplies builds, SBOMs, scans and digests to pin by about ten, and it
  lets the API and a job run code from different commits. Rejected.
- **OpenTofu-owned images.** The image digest would be a variable of the
  root, and every release would be a plan and an apply. The migration job
  cannot run between the apply and the API update, every release would
  need the apply identity and its broad rights, and the plan reviewer would
  approve each image bump. Rejected in favour of the narrower release
  identity.
- **Migrations from the runner.** The runner cannot reach the private
  database, and opening it would contradict D4. Rejected.

## Consequences

- `tsx` and its `esbuild` binary are runtime dependencies, scanned in the
  image SBOM like any other.
- The image and the sidecar move together. A Cerbos policy change reaches
  production only through a release.
- OpenTofu does not know which image runs. The image in use is read from
  Azure (the revision's container images), and the release workflow's
  output records each digest.
- A failed migration stops the release with the old code still serving. A
  migration must stay compatible with the code before it, because the API
  is updated after the migration job finishes.
- Three identities and three environments are more settings to keep. Their
  checklist is a first-deployment gate of `049`, and the workflow stays
  inert until the second human exists (Q49).
- The images a dispatch pushes are a rebuild of the commit whose images CI
  scanned, not the scanned bytes. The `images` job refuses a commit whose CI
  image job did not succeed (Q117), and every base image is pinned by
  digest, which limits the drift without removing it. Promoting the scanned
  artifact itself belongs with the image signing and provenance ticket.
