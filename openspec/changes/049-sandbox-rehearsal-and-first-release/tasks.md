# Tasks: 049-sandbox-rehearsal-and-first-release

**How to execute these tasks.** The change has two parts (design D1).

**Part A, groups 1 to 6**, is Agentic TDD. Every task, except the ones marked _(setup)_, is one
red-green-refactor cycle: the `test-writer` writes only the test named in _Verify_ and shows it fails
for the expected reason; the `implementer` makes it pass without touching the test; then every test,
`pnpm lint`, `pnpm typecheck` and, for `infra/`, `bash scripts/ci/infra-check.sh` are green; the
orchestrator ticks the box and commits with the task number. No task logs in to Azure.

**Part B, groups 7 to 10**, is a sequence of gates. Each task is marked _(human)_: a human runs its
commands and records the evidence; the agent prepares the commands, updates the evidence index by
pull request and fixes what fails in the repository (design D10). The gates and their evidence are
the rows of `docs/release/rehearsal-runbook.md` and `docs/release/first-release-checklist.md`, which
the tasks name and do not repeat. A failed gate stops the sequence.

**This change has no database migration and no Cerbos policy change**, so nothing stops at
Checkpoint 3. If one becomes necessary, it is asked in chat first and stops there before any file is
written. Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

## Part A: offline

### 1. Pre-assessment

- [ ] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over this change's artifacts, and a drift
      check of the design's Context against `origin/master`. Ask every scope conflict in chat and
      record each answer as a Resolved decision. Verify: the report has zero open blocking gaps, or
      an explicit deferral.

### 2. Pipeline and inputs

- [ ] 2.1 The `infrastructure_only` input (D2): `images` and `release` are skipped, the plan sets no
      image, and the input appears in `if:` expressions only. Verify: `deploy-workflow.test.ts` "The
      first apply needs no image", with a mutation for each condition.
- [ ] 2.2 `apply` runs after a skipped `images` job and never after a failed, cancelled or skipped
      plan; `release` never runs without a successful apply and pushed images (D2). Verify:
      `deploy-workflow.test.ts` "A failed plan never reaches the apply", evaluating each job's
      condition over every combination of results.
- [ ] 2.3 The relay's five values leave both variables files, lose their defaults and are passed to
      the plan from the environment's variables (D3). Verify: `infra-environments.test.ts` and
      `deploy-workflow.test.ts` "supplies every uncommitted root variable", and `infra-email.test.ts`
      "A missing relay value stops the plan" for an empty host.
- [ ] 2.4 `mount_identity_routes` and `password_reset_min_response_ms` are committed in both files,
      and the API receives the second (D3). Verify: the workloads tests' "The API receives the reset
      response time", with the bounds of `apps/api/src/config.ts` (1 to 5000).
- [ ] 2.5 The channel check over all root variables (D3). Verify: new `infra-input-channels.test.ts`
      "No input has two channels or none", which fails on copies that reproduce B3 and B4.
- [ ] 2.6 The stage table and the order of the switches (D4). Verify: `infra-environments.test.ts` "A
      switch changed alone is refused" and "The identity routes wait for the workloads".

### 3. Runbook, checklist and evidence index

- [ ] 3.1 The runbook's new order: the sandbox apply split into two gates, the database and secret
      gates between them, the mount before the gates that need it (D5). Verify:
      `release-checklist.test.ts` "The workloads are applied after their secrets exist".
- [ ] 3.2 The checklist's production rows, one per repeated gate, the email gates included (D6).
      Verify: `release-checklist.test.ts` "Production repeats the per-environment gates".
- [ ] 3.3 `docs/release/evidence-index.md` with every gate `pending`, and the runbook's evidence rule
      pointing to the location OQ1 decides (D7). Verify: new `evidence-index.test.ts` "The index
      follows the order", which also refuses a host name, a resource id or a URL in the index.
- [ ] 3.4 `docs/security/secrets.md` lists the relay inputs, `PUBLIC_HOST` and the
      infrastructure-only dispatch; `attack-surfaces.md` records the public workflow logs. Verify: a
      test that every `vars.*` and `secrets.*` name of `deploy.yml` is documented in `secrets.md`.

### 4. Rehearsal tools

- [ ] 4.1 `scripts/rehearsal/edge-probe.ts`: target validation and the header checks (D8). Verify:
      `rehearsal-edge-probe.test.ts` "The edge probe reports each check" against a local TLS server,
      and that a non-HTTPS target or a redirect to another host is refused.
- [ ] 4.2 The probe's forged `X-Forwarded-For`, forged `Host`, default domain and blocked payload
      checks (D8). Verify: the same file, "A forged client address changes nothing" and one failing
      case for each check.
- [ ] 4.3 `scripts/rehearsal/reset-timing-probe.ts` (D8). Verify: `rehearsal-reset-timing.test.ts`
      "The timing probe refuses production", the percentiles of a known series, the stop at the first
      `429`, and no address in the output.
- [ ] 4.4 `scripts/rehearsal/queries/*.kql`, one per telemetry gate (D8). Verify: "Evidence queries
      read only declared names", with the checker of the alert queries.
- [ ] 4.5 `dast.sh remote-scan` (D8). Verify: a script test with a stub `docker` that checks the
      image, the passive command, the target, and the refusal of a target that is not HTTPS.

### 5. Address validation

- [ ] 5.1 The stricter address rule for recipients (D9). Verify: `sender.test.ts` "A non-ASCII or DEL
      recipient is refused".
- [ ] 5.2 The same rule for the sender address at startup (D9). Verify: the SMTP configuration's test
      "The sender address yields a valid host name".

### 6. Close Part A

- [x] 6.1 _(setup)_ Amend `openspec/project.md` with the execution order OQ3 decides. Verify: the
      amendment is dated and names the Resolved decision.
- [ ] 6.2 _(setup)_ `pnpm ci:local`, the full test suite and `infra-check.sh` (still nine skipped
      checks), the `observability-auditor` (no new name), Mode A again and `/security-review`.
      Verify: the results are in the pull request's description.
- [ ] 6.3 _(setup)_ Checkpoint 2 of Part A. Verify: the human's approval in chat is a Resolved
      decision, and the pull request is merged. The change stays open.

## Part B: with the human, once every entry condition of design D1 holds

### 7. Bootstrap

- [ ] 7.1 _(human)_ `G-SECOND-HUMAN`. This also closes task 1.5 of `046`. Verify: its evidence is
      indexed and the pull request to `CODEOWNERS` is merged.
- [ ] 7.2 _(human)_ `G-BOOTSTRAP` and `G-STATE-STORAGE-CONTROLS`, for the subscriptions OQ2 decides.
      Verify: both indexed.
- [ ] 7.3 _(human)_ `G-EMAIL-RELAY-VENDOR`, then the inputs of each `plan-<env>` environment. Verify:
      the gate is indexed and every input `secrets.md` lists is set.
- [ ] 7.4 _(human)_ `G-DEPLOY-ENABLED`, last of the group. Verify: indexed.

### 8. Sandbox rehearsal

- [ ] 8.1 _(human)_ `G-APPLY-SANDBOX-INFRASTRUCTURE` and the gates that need only the
      infrastructure. Verify: every runbook gate up to the database gates is indexed `pass`.
- [ ] 8.2 _(human)_ The operator path, the database role and every secret value. Verify: the gates
      before `G-APPLY-SANDBOX-WORKLOADS` are indexed `pass`.
- [ ] 8.3 _(human)_ `workload_secrets_ready` on in the sandbox by pull request, then
      `G-APPLY-SANDBOX-WORKLOADS` with the first release, and the runtime roles' passwords. Verify:
      the release, collector, job and database gates are indexed `pass`.
- [ ] 8.4 _(human)_ The edge, negative and telemetry gates. Verify: indexed `pass`.
- [ ] 8.5 _(human)_ `G-MOUNT-SANDBOX` by pull request, then the email, identity, load and DAST gates.
      Verify: indexed `pass`, and `password_reset_min_response_ms` is above the measured p99 in both
      files.
- [ ] 8.6 _(setup)_ Every remaining runbook gate, and a review of every ticket or residual the
      rehearsal produced. Verify: no runbook row of the index is `pending` or `fail`.

### 9. Production release

- [ ] 9.1 _(human)_ `G-HA-ZONE-REDUNDANT-RETRY` and the production infrastructure apply. Verify:
      indexed `pass`.
- [ ] 9.2 _(human)_ Production's database role and secrets, the workloads apply with its first
      release, and every production repeat. Verify: indexed `pass`.
- [ ] 9.3 _(human)_ Break-glass and off-boarding, the Visma Connect production client, the
      pre-purge warning, then the purge schedule on by pull request. Verify: indexed `pass`.

### 10. Close

- [ ] 10.1 _(human)_ `G-REL-FULL-SSA`: the SSA in Mode B over the deployed state, with the training
      date and the previous year's items. Verify: the record is in this change's folder, without
      personal data, and every gap has a ticket.
- [ ] 10.2 _(human)_ `G-MOUNT-PRODUCTION` by pull request, the last release step. Verify: indexed
      `pass`, with every other gate already `pass` or `not applicable`.
- [ ] 10.3 _(setup)_ `docs/architecture/system-diagram.md` marks the Azure components as current, with
      its PNG exports; the runbooks and security documents hold what the rehearsal measured. Verify:
      `system-diagram.test.ts` passes and no document says "declared, not deployed" for a deployed
      component.
- [ ] 10.4 _(setup)_ Checkpoint 2 of the release and the archive. Verify: the human's approval is a
      Resolved decision.
