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

- [x] 1.1 _(setup)_ Run the `vcdm-ssa-validator` in Mode A over this change's artifacts, and a drift
      check of the design's Context against `origin/master`. Ask every scope conflict in chat and
      record each answer as a Resolved decision. Verify: the report has zero open blocking gaps, or
      an explicit deferral.

### 2. Pipeline and inputs

- [x] 2.1 The `scope` input (D2): which jobs each scope runs, no image set by `infrastructure`, and the
      input in `if:` expressions only. Verify: `deploy-workflow.test.ts` "The first apply needs no
      image" and "The first images are pushed without a deployment", with a mutation per condition.
- [x] 2.2 The jobs' conditions over every scope and every result of the earlier jobs, and the plan's
      own check of CI's IaC job on a dispatch (D2). Verify: `deploy-workflow.test.ts` "A failed plan
      never reaches the apply", evaluating each condition over the full table.
- [x] 2.3 The relay's five values leave both variables files, lose their defaults and are passed to
      the plan from the environment's variables; an empty SPF include is refused (D3). Verify:
      `infra-environments.test.ts` and `deploy-workflow.test.ts` "supplies every uncommitted root
      variable", and `infra-email.test.ts` "A missing relay value stops the plan".
- [x] 2.4 The notification addresses and the budget come from secrets of `plan-<env>`, and every `az
      containerapp ... update` discards its output (D3, D7). Verify: `deploy-workflow.test.ts` "The
      public logs show no address and no resource definition".
- [x] 2.5 `mount_identity_routes` and `password_reset_min_response_ms` are committed in both files,
      and the API receives the second (D3). Verify: `infra-workloads.test.ts` "The API receives the
      reset response time", with the bounds of `apps/api/src/config.ts` (1 to 5000).
- [x] 2.6 The channel check over all root variables (D3). Verify: new `infra-input-channels.test.ts`
      "No input has two channels or none", which fails on copies that reproduce B3 and B4.
- [x] 2.7 The stage table and the order of the switches (D4), read by every test that pins a switch
      today. Verify: `infra-environments.test.ts` "A switch changed alone is refused" and "The
      identity routes wait for the workloads".

- [x] 2.8 `infra-check.sh` passes at every stage of D4: the policy that reads the switch off runs over
      a copy with it off, every other check over the committed file (Q21). Verify: a script test
      "The static checks pass with the workloads enabled", which also shows that an app no longer
      counted on the switch still fails.

### 3. Runbook, checklist and evidence index

- [x] 3.1 The runbook's new order and its split gates (D5), and gate 2 without the resource-group lock
      that `046` Q94 forbids. The test holds the dependencies as data: which gate produces what each
      later gate reads. Verify: `release-checklist.test.ts` "The workloads are applied after their
      secrets exist" and "Only the gates that need the routes follow the sandbox mount".
- [x] 3.2 The checklist's production rows, one per repeated gate, the email gates included (D6),
      with the production client first. Verify: `release-checklist.test.ts` "Production repeats the per-environment gates".
- [x] 3.3 `docs/release/evidence-index.md` with every gate `pending`, and the runbook's evidence rule
      pointing to the location OQ1 decides (D7). Verify: new `evidence-index.test.ts` "The index
      follows the order", which also refuses a host name, a resource id or a URL in the index.
- [x] 3.4 `docs/security/secrets.md` lists the relay inputs, the new secrets, `PUBLIC_HOST` and the
      dispatch scopes; `attack-surfaces.md` records what the public workflow logs show;
      `dependencies.md` states the sandbox exception of D5. Verify: a test that every `vars.*` and
      `secrets.*` name of `deploy.yml` is documented in `secrets.md`.

- [x] 3.5 `scripts/rehearsal/database-admin.sql` and `database-roles.sql` (D11, Q28), and the runbook
      and checklist with the runtime roles and their passwords before the workloads apply. Verify: an
      integration test "A migrator without superuser applies every migration" with the grants of the
      first file; a unit test "The role file matches the migrations"; `release-checklist.test.ts`
      "The workloads are applied after their secrets exist".

- [x] 3.6 The gaps of the second SSA run (Q29 to Q35): SCRAM verifiers, the order of step 5, the
      operator's Key Vault role, the release evidence, the `remote-scan` guard, `CODEOWNERS` and the
      client address query. Verify: a unit test "The server never receives a password in clear";
      `release-checklist.test.ts` "Gates that need a user follow the bootstrap"; the workflow, DAST,
      query and `CODEOWNERS` tests cover the rest.

- [ ] 3.7 No row in the server's log, and a first user that can be used (Q36, Q37):
      `log_error_verbosity` in the database module with a policy, the query of the third-party error
      gate, and the bootstrap gate of each environment. Verify: `infra-database.test.ts` "The
      server's log never quotes a row", with the policy's failing fixture;
      `rehearsal-queries.test.ts`; `release-checklist.test.ts` "The first user is ready before the
      gates that need one".

### 4. Rehearsal tools

- [x] 4.1 `scripts/rehearsal/edge-probe.ts`: target validation and the header checks (D8). Verify:
      `rehearsal-edge-probe.test.ts` "The edge probe reports each check" against a local TLS server,
      and that a non-HTTPS target or a redirect to another host is refused.
- [x] 4.2 The probe's forged `X-Forwarded-For`, forged `Host`, default domain and blocked payload
      checks (D8). Verify: the same file, "A forged client address changes nothing" and one failing
      case for each check.
- [x] 4.3 `scripts/rehearsal/reset-timing-probe.ts` (D8). Verify: `rehearsal-reset-timing.test.ts`
      "The timing probe refuses production", the percentiles of a known series, the stop at the first
      `429`, and no address in the output.
- [x] 4.4 `scripts/rehearsal/queries/*.kql`, one per telemetry gate (D8). Verify: "Evidence queries
      read only declared names", with the checker of the alert queries.
- [x] 4.5 `dast.sh remote-scan` (D8). Verify: a script test with a stub `docker` that checks the
      image, the passive command, the target, the `044` probe's target, and the
      refusal of a target that is not HTTPS.

- [x] 4.6 `dast-probe.ts` never follows a redirect (Q25). Verify: its test "A redirect is never
      followed".

### 5. Address validation

- [x] 5.1 The stricter address rule for recipients (D9). Verify: `sender.test.ts` "A non-ASCII or DEL
      recipient is refused".
- [x] 5.2 The same rule for the sender address at startup (D9). Verify: the SMTP configuration's test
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

### 7. Inputs and bootstrap

- [ ] 7.1 _(human)_ `G-SECOND-HUMAN`. This also closes task 1.5 of `046`. Verify: its evidence is
      indexed and the pull request to `CODEOWNERS` is merged.
- [ ] 7.2 _(human)_ `G-BOOTSTRAP` and `G-STATE-STORAGE-CONTROLS`, in both subscriptions (Q12). Verify:
      both indexed.
- [ ] 7.3 _(human)_ `G-EMAIL-RELAY-VENDOR`, the Visma Connect test client, then the inputs of
      `plan-sandbox`. Verify: the gate is indexed and every input `secrets.md` lists is set.
- [ ] 7.4 _(human)_ `G-DEPLOY-ENABLED`, last of the group. Verify: indexed.

### 8. Sandbox rehearsal

- [ ] 8.1 _(human)_ Step 2 of D5: the `infrastructure` dispatch and what it created. Verify: indexed
      `pass`.
- [ ] 8.2 _(human)_ Step 3 of D5: `tayzu_migrator`, the role passwords, the relay credential and every
      other secret. Verify: indexed `pass`.
- [ ] 8.3 _(human)_ Step 4 of D5: the `images` dispatch, `workload_secrets_ready` on by pull request,
      `G-APPLY-SANDBOX-WORKLOADS`, the first migration and the gates of a running platform. Verify:
      indexed `pass`.
- [ ] 8.4 _(human)_ Step 5 of D5: everything provable with the routes unmounted. Verify: every gate
      before `G-MOUNT-SANDBOX` is indexed `pass`.
- [ ] 8.5 _(human)_ `G-MOUNT-SANDBOX` by pull request, then `G-EMAIL-INVITATION`, `G-LOAD-I5` and
      `G-DAST-ZAP-SANDBOX`. Verify: indexed `pass`, and `password_reset_min_response_ms` is above the
      measured p99 in both files.
- [ ] 8.6 _(setup)_ A review of every ticket and residual the rehearsal produced. Verify: no runbook
      row of the index is `pending` or `fail`.

### 9. Production release

- [ ] 9.1 _(human)_ `G-ID-VISMA-PRODUCTION-CLIENT`, the inputs of `plan-production`,
      `G-HA-ZONE-REDUNDANT-RETRY` and the production infrastructure apply with its repeats. Verify:
      indexed `pass`.
- [ ] 9.2 _(human)_ Production's database role and secrets, the workloads apply with its first release
      (`G-REL-MIGRATIONS-0016-0018`), and every other repeat of D6. Verify: indexed `pass`.
- [ ] 9.3 _(human)_ `G-PLAT-BREAK-GLASS-OFFBOARDING`, `G-REL-WARNING-BEFORE-PURGE`,
      `G-REL-PURGE-WINDOW`, then the purge schedule on by pull request. Verify: indexed `pass`.

### 10. Close

- [ ] 10.1 _(human)_ `G-REL-FULL-SSA`: the SSA in Mode B over the deployed state, with the training
      date and the previous year's items. Its record goes to the private location (Q16). Verify:
      indexed `pass`, and every gap has a ticket that names no exploitable detail.
- [ ] 10.2 _(human)_ `G-MOUNT-PRODUCTION` by pull request, the last release step. Verify: indexed
      `pass`, with every other gate already `pass` or `not applicable`.
- [ ] 10.3 _(setup)_ `docs/architecture/system-diagram.md` marks the Azure components as current, with
      its PNG exports; the runbooks and security documents hold what the rehearsal measured. Verify:
      `system-diagram.test.ts` passes and no document says "declared, not deployed" for a deployed
      component.
- [ ] 10.4 _(setup)_ Checkpoint 2 of the release and the archive. Verify: the human's approval is a
      Resolved decision.
