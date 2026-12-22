# Proposal: 049-sandbox-rehearsal-and-first-release

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-22, with OQ1 to OQ3 answered
(`design.md` Q11 to Q14).

## Why

`046` and `050` built everything the first release needs that can be verified without Azure, and
handed this change 77 gates that cannot (roadmap decision D15, `openspec/project.md`). Nothing has
been applied yet. Preparing the rehearsal found that the first apply would not get that far: eight
defects in the pipeline and its runbook block it, and each one can be fixed and tested now, before
a subscription exists (`design.md`, Context).

On 2026-12-22 the human confirmed that three inputs do not exist yet: the Azure subscriptions, the
second human who approves plans and deploys, and the email relay vendor. This change is therefore
split into a part that needs none of them (Part A) and a part that waits for all three (Part B).

## What Changes

**Part A, offline, built and merged first:**

- **The first apply of an environment can run.** The deployment workflow gains a dispatch scope:
  infrastructure only, images only, or everything. The registry the images are pushed to is created
  by the first apply, so that apply needs no image.
- **The public logs show less.** The notification addresses and the budget become masked secrets, and
  the update commands discard their output.
- **Every environment input has exactly one channel.** The relay host, SPF include, DKIM records,
  domain-verification values and recipient allowlist leave the committed variables files, where the
  repository's own rule forbids host names and where a committed empty value overrides the
  environment's, and become GitHub environment variables like the public host name.
- **The two switches the gates turn are reachable.** The identity mount switch and the
  password-reset minimum response time become committed per-environment values, changed through a
  reviewed pull request.
- **The runbook and the checklist can be followed in order.** The two applies of an environment
  become two gates with the database and secret steps between them, and production repeats every
  per-environment gate, email included.
- **Evidence has a home and an index.** The repository is public, so evidence stays outside it; an
  index in the repository records each gate's result, date and an opaque reference.
- **Rehearsal tools**: a read-only probe of the public edge, a timing probe of the password-reset
  request route, the evidence queries, and a remote mode of the DAST scripts.
- **Stricter email address validation** (the `050` Q31 G4 ticket).

**Part B, with the human, once the entry conditions hold:** the bootstrap, the sandbox's two
applies and its first release, every rehearsal gate with its evidence, the sandbox mount switch,
production in the same order, the SSA of the deployed state, and the production mount switch last.
A defect found there is fixed through its own reviewed pull request.

Out of scope: any new product feature; the FQDN egress allowlist, image signing and the other
tickets of `046` and `050`; choosing the relay vendor (the owner's, `050` Q22).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `platform-deployment`: the infrastructure-only first apply; one channel per environment input;
  the relay values' channel; the staged switches; the order, the production repeats and the
  evidence index of the release checklist; the outside-in verification of a deployed environment.
- `identity-lifecycle-and-org-admin`: outbound email accepts only plain ASCII addresses; the
  rehearsal sandbox may mount the identity routes while only the checks that need them are open.

## Impact

- **Pipeline**: `.github/workflows/deploy.yml` and its text tests.
- **Infrastructure**: `infra/variables.tf`, `infra/environments/*.tfvars.json`,
  `infra/workloads.json`, `infra/modules/containers`, and the `apps/api/src/infra-*` tests. No new
  Azure resource.
- **Code**: `packages/auth/src/identity/email/sender.ts`; new scripts under `scripts/rehearsal/`;
  `scripts/ci/dast.sh`.
- **Docs**: `docs/release/` (runbook, checklist, new evidence index), `docs/security/secrets.md`,
  `attack-surfaces.md`, `dependencies.md`, `data-retention.md`, `incident-log-export.md`, and the
  system diagram, whose Azure components become current after the apply.
- **Database and policies**: no migration and no Cerbos policy change, so nothing stops at
  Checkpoint 3. The existing migrations run for the first time in Azure in Part B.
- **Dependencies**: none added.
- **Human steps**: everything in Part B that logs in to Azure, approves a plan or an apply, sets a
  secret or a GitHub setting, or activates a PIM role. The agent does none of these.
- **References**: `docs/references/platform-engineering/README.md` has no row for `049`; its
  project-wide row applies.
