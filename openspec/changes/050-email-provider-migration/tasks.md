# Tasks: 050-email-provider-migration

**How to execute these tasks (Agentic TDD).** Every task below, except the tasks marked
_(setup)_, is **one self-contained red-green-refactor cycle**:

1. **Red.** The `test-writer` writes only the test named in the task's _Verify_ clause, with its
   fixtures, runs it and shows it **fails for the expected reason**: a missing behaviour, variable or
   resource argument, not a typo or a missing import.
2. **Green.** The `implementer` writes the minimum production code, IaC, configuration or document
   text that makes the test pass, without changing the test.
3. **Refactor.** Clean up with every test green, then run `pnpm --filter <pkg> test`, `pnpm lint`,
   `pnpm typecheck` and, for any task that touches `infra/`, `bash scripts/ci/infra-check.sh`.
4. The orchestrator ticks the box and commits with the task number (for example
   `feat(auth): 2.3 smtp transport options`).

The order keeps every commit green: the SMTP adapter is added beside the ACS adapter (group 2), the
host switches to it and only then is ACS removed (group 3), and the IaC (group 4) follows the host.
No task logs in to Azure, runs `tofu apply` or needs a relay account: vendor-side facts are the
gates handed to `049` (design "Gates handed to `049`"). **This change has no database migration and
no Cerbos policy change, so no task stops at Checkpoint 3**; a migration or policy change found
necessary during implementation is asked in chat first and stops at Checkpoint 3 before any file is
written. Tasks follow the Resolved decisions Q1 to Q26 of `design.md` and the answers to OQ1 to OQ3;
a later answer becomes a row from Q27 on, and a task it changes is amended before it is started.
After groups 2 and 4, the `observability-auditor` subagent checks that the declared names really
exist. Scenario names in quotes refer to `specs/<capability>/spec.md` of this change.

## 1. Pre-assessment and setup

- [x] 1.1 _(setup)_ First, run the `vcdm-ssa-validator` pre-assessment (Mode A) of this change's
      proposal, specs, design and tasks against SEC01-SEC16, and a drift-check against
      `origin/master` of the files the design's Context names (the email module of `@tayzu/auth`, its
      index and telemetry contract, `apps/api/src/config.ts`, `email-sender.ts`, the four scripts and
      `script-config.ts`, `infra/` email, containers, network and identities modules, `main.tf`,
      `workloads.json`, the policies, `scripts/ci/workloads-check.ts` and `infra-secrets-check.ts`,
      the docs) and of the list of tests that pin ACS (`git grep -n -i -E
      "communication-email|AzureEmail|ACS_|acs"` over `apps`, `packages`, `infra`, `scripts`, `docs`,
      `.github`). Fix mechanical drift in the Context of `design.md`; ask every scope or design
      conflict in chat with 2 to 4 options and a recommendation, and record each answer as a Resolved
      decision from Q22 on. Verify: the report is attached to the PR with zero open blocking gaps or
      an explicit deferral, and every question has a Resolved decision row.
- [x] 1.2 _(setup)_ Pin the dependencies of design D2: `nodemailer` `10.6.3` as an exact dependency
      and `smtp-server` `3.21.9` as an exact development dependency of `@tayzu/auth`, after checking
      on the day that each is at least 14 days old and has no published advisory (else the newest
      qualifying pair, recorded as a Resolved decision); confirm neither has an install script that
      `allowBuilds` would need. Record in the Context of `design.md` the error `code` values the
      pinned `nodemailer` raises for a missing STARTTLS, a certificate error, a TLS version error, an
      authentication failure and a timeout (D5). Add both packages and the removal-to-come of
      `@azure/communication-email` to `docs/security/dependencies.md` with license, steward and exit
      path. Verify: `pnpm install --frozen-lockfile` and `pnpm audit` pass, the lock file holds one
      `nodemailer` copy, and the Context and `dependencies.md` rows are in the PR.
- [x] 1.3 _(setup)_ The test relay harness of design D10, written by the `test-writer`: a Vitest
      global setup for `@tayzu/auth (unit)` that generates with `openssl`, into a temporary directory
      removed at teardown, a test CA, a `localhost` leaf, a leaf for another host name and a second
      untrusted CA, and fails with an explicit message when `openssl` is missing; and a helper that
      starts `smtp-server` on `127.0.0.1` with an ephemeral port in a STARTTLS, an implicit-TLS, a
      no-STARTTLS or a silent mode, plus the modes task 2.6 uses (Q26): a TLS 1.1-only mode
      (`minVersion` and `maxVersion: 'TLSv1.1'` with `ciphers: 'DEFAULT@SECLEVEL=0'`, so that Node 22
      and OpenSSL 3 accept the listener), an untrusted-issuer certificate mode and a wrong-host
      certificate mode, and records the commands, the envelope and the raw message it
      receives. No key is committed and `.gitleaks.toml` is unchanged. Verify: the harness self-test
      `packages/auth/src/identity/email/__fixtures__/smtp-test-relay.test.ts` ("a raw TLS client
      upgrades and the relay records one message") passes, and `pnpm gitleaks` is clean.

## 2. The SMTP adapter in `@tayzu/auth`

- [ ] 2.1 `EmailProviderError` moves to `sender.ts` with a read-only `retryable` flag and its fixed
      message (D1, Q20); `email-allowlist.ts` imports it from the port module and throws it with
      `retryable: false`; the ACS adapter re-imports it from `sender.ts`. Verify:
      `email-allowlist.test.ts` "a refused recipient raises the port's EmailProviderError, not
      retryable, with the fixed message and no cause".
- [ ] 2.2 `parseSmtpEmailConfig` (D3): host, port, username, password and sender address with the
      rules of the design's table; every error names only the variable. Verify: new
      `smtp-email-config.test.ts` covers each rule of the table, including an IP literal, a host with
      a scheme or port, port `25`, a username or password with CR, LF or NUL, and a sender address
      with two addresses, asserting that no message contains the value (spec "Startup validates the
      relay configuration").
- [ ] 2.3 `createSmtpEmailSender` builds its transport through an injected factory with the options
      of D4, D5 and Q19 for each port: `requireTLS` on 587, `secure` on 465, `minVersion` TLS 1.2,
      `rejectUnauthorized`, `servername`, the four timeouts, `logger`, `debug` and `xMailer` off, file
      and URL access disabled, the EHLO name from the sender domain, no CA unless the test-only
      `trustedCertificates` option is passed, one transport per send closed afterwards. Verify: new
      `smtp-email-sender.test.ts` "transport options per port" with a fake factory.
- [ ] 2.4 The message of D1 for each of the nine templates: the shared render functions, one envelope
      recipient validated before the factory is called, no CC, BCC, Reply-To, attachment, custom
      header or tracking. Verify: `smtp-email-sender.test.ts` "renders every template through the
      shared renderer" and "refuses an injected recipient before building a transport", which also
      asserts that the recipient is passed as `{ address }` with an explicit
      `envelope: { from, to: [recipient] }` and that a recipient with a C0 control character (NUL
      included) is refused before any connection (Q26).
- [ ] 2.5 STARTTLS is required on 587 and implicit TLS works on 465, against the test relay. Verify:
      new `smtp-email-sender.relay.test.ts` "a relay without STARTTLS receives no AUTH, envelope or
      data" and "the credential and the message travel only inside TLS" for both modes (spec
      scenarios of the same names).
- [ ] 2.6 Certificate and version checks against the test relay. Verify: `smtp-email-sender.relay.test.ts`
      "an untrusted issuer, another host name and a TLS 1.1-only relay fail as tls, not retryable,
      before any credential is sent" (spec "An unverifiable relay is refused before authentication").
- [ ] 2.7 The failure classes and the no-leak rule of D5. Verify: `smtp-email-sender.test.ts` maps
      every row of the design's class table from synthetic errors, and `smtp-email-sender.relay.test.ts`
      "a 4xx reply containing the recipient, a 5xx reply, a rejected AUTH and a closed connection
      give the fixed error with the right class and retryable flag, and neither the reply text nor
      the address reaches the error or the console" (spec "A failure is classified and never echoed").
- [ ] 2.8 The 20 s deadline closes the transport. Verify: `smtp-email-sender.relay.test.ts` "a relay
      that never greets, and one that stops answering after EHLO, fail as timeout and retryable
      within the deadline" with fake timers where the relay allows it (spec "A send is bounded in
      time").
- [ ] 2.9 The counter `tayzu.identity.email.provider_failures` with `tayzu.identity.email.template`
      and `tayzu.identity.email.failure_class` (Observability contract), declared in
      `identity-contract.ts` and `__fixtures__/identity-contract-expected.ts` and emitted once per
      failed send by the SMTP adapter only. Verify: `identity-contract.test.ts` "declares the provider
      failure counter with its closed classes" and `smtp-email-sender.test.ts` "a failed send adds one
      to the counter with the template and class and no other attribute; a successful send, the fakes
      and the allowlist refusal add nothing"; then the `observability-auditor` reports no gap.

## 3. The host switches to SMTP and ACS is removed

- [ ] 3.1 `apps/api/src/config.ts` loads `EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`,
      `SMTP_USERNAME`, `SMTP_PASSWORD` and `EMAIL_SENDER_ADDRESS` under D3's rules; the allowlist rule
      under test is unchanged; `acsEndpoint` and `azureClientId` leave `Config`. Verify:
      `config.test.ts` "the smtp provider requires and validates its five variables, naming only the
      variable".
- [ ] 3.2 The retired configuration (Q11): `ACS_ENDPOINT` and `ACS_CONNECTION_STRING` set fail startup
      whatever the provider, and `EMAIL_PROVIDER=acs` fails with the fixed message. Verify:
      `config.test.ts` "the retired provider is refused" (spec "The retired provider is refused").
- [ ] 3.3 `apps/api/src/email-sender.ts` builds the SMTP sender through `parseSmtpEmailConfig`, passes
      no trusted-certificate option, keeps the recording fake, `none` and the allowlist wrapper, and
      imports nothing from `@azure/identity`. Verify: `email-sender.test.ts` "smtp builds the SMTP
      sender with no CA option and wraps the allowlist when set".
- [ ] 3.4 `apps/api/scripts/script-config.ts`: the SMTP variables replace `ACS_ENDPOINT` and
      `AZURE_CLIENT_ID` in the declarations of `recover-admin-mfa` and `purge-warning-job`, required
      only for `smtp`; both retired names refused for every script. Verify: `script-config.test.ts`
      "email scripts declare the SMTP variables, require them only for smtp and refuse both retired
      variables".
- [ ] 3.5 `purge-warning-job.ts` builds its sender from its SMTP configuration with no Azure
      credential. Verify: `purge-warning-job.int.test.ts` "the warning job builds the SMTP sender from
      its declared variables and never a managed-identity credential".
- [ ] 3.6 `recover-admin-mfa.ts` builds its sender from the SMTP variables with no
      `AzureCliCredential`. Verify: `recover-admin-mfa.int.test.ts` "the CLI sends its notice through
      the SMTP sender built from its environment" and `recover-admin-mfa-evidence.int.test.ts` still
      passes unchanged in behaviour.
- [ ] 3.7 `apps/api/scripts/smtp-email-smoke.ts` replaces `acs-email-smoke.ts` (D3): refuses both
      retired variables, needs `SMOKE_RECIPIENT`, prints only `ok` or `failed: <class>`. Verify:
      `scripts-smoke.test.ts` "the SMTP smoke script prints ok or the failure class and never the
      reply text" and "no acs-email-smoke script remains".
- [ ] 3.8 _(setup)_ The remaining tests that name the old provider switch to `smtp` or `none` with
      no production change: `dockerfile.test.ts` and `apps/web/src/build-check/check-bundle.test.ts`,
      whose secret-name list and fixture `apps/web/src/build-check/__fixtures__/secrets.md` gain
      `SMTP_USERNAME` and `SMTP_PASSWORD` (both Secret class) and lose the ACS names (Q26). The tests
      the design's Context lists as touched only if the `Config` or manifest change breaks them
      (`mount-gate.int.test.ts`, `password-reset-wiring.int.test.ts` and the others) are adjusted
      only then. Done by the `test-writer` without loosening an assertion. Verify: `pnpm test --force` is green.
- [ ] 3.9 Remove the ACS adapter, its two test files, its exports and `@azure/communication-email`;
      export `createSmtpEmailSender`, `parseSmtpEmailConfig` and `EmailProviderError` from
      `packages/auth/src/index.ts`; remove the ACS SDK section of `docs/security/dependencies.md`
      (Q26). Verify: new `packages/auth/src/identity/email/no-acs.test.ts`
      "no file under packages/auth or apps/api imports @azure/communication-email, neither package
      declares it, and only orphan-marker-check-job.ts imports @azure/identity", plus `pnpm install
      --frozen-lockfile` with the updated lock file.

## 4. Infrastructure as code

- [ ] 4.1 `infra/workloads.json` and `scripts/ci/workloads-check.ts` (D9): the API and the warning job
      set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=${smtp_host}`, `SMTP_PORT=${smtp_port}`,
      `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST=${email_recipient_domain_allowlist}` and the Key Vault
      references `smtp-username` and `smtp-password`; `ACS_ENDPOINT` leaves; the check expects `smtp`
      and refuses `ACS_ENDPOINT` as retired, and its doc comment at `scripts/ci/workloads-check.ts:449`
      no longer names ACS (Q26); `docs/security/secrets.md` gains the Secret rows of
      `SMTP_USERNAME` and `SMTP_PASSWORD` and loses `ACS_ENDPOINT`'s. Verify: `infra-workloads.test.ts`
      "the email workloads name the SMTP relay" and "retired variables and the test environment
      are never configured" (spec scenarios of the same names), and `infra-secrets.test.ts` "a literal SMTP password in a
      variables file is refused, naming the variable".
- [ ] 4.2 The relay credential is read only by the email workloads (D6). Verify:
      `infra-identities.test.ts` "the smtp-username and smtp-password reads belong only to the api and
      purge-warning identities, and no role definition or assignment targets a
      Microsoft.Communication resource" (spec "The email role is narrow"), with the assertions over the
      real root that named the ACS role removed, and the bootstrap-condition test asserting that the
      apply identity's condition in `docs/security/secrets.md` names four custom roles (no
      `Tayzu ACS Email Sender`) and allows only Reader and Storage Account Key Operator Service Role
      for the operator group (Q25).
- [ ] 4.3 Root variables `smtp_host`, `smtp_port` (`587` or `465`) and
      `email_recipient_domain_allowlist`, both environment files, and the containers module values and
      preconditions of D8 (an email workload fails while `smtp_host` is null; the sandbox fails with an
      empty allowlist once its workloads are enabled); the ACS locals and `acs_endpoint` leave
      `infra/main.tf` and the containers module. Verify: `infra-environments.test.ts` "the relay host,
      port and allowlist are per-environment values, port 25 is refused, and the sandbox needs a
      non-empty allowlist once enabled" (spec "The sandbox sends only to allowlisted domains").
- [ ] 4.4 `infra/modules/email/` keeps only the DNS records of D7 (ownership values and SPF with a
      literal `-all`, DKIM from `email_dkim_records`, DMARC `p=reject`), and policy `TAYZU_MAIL_001`
      replaces `TAYZU_ACS_003`; the fixtures `apps/api/src/__fixtures__/email-infra.ts` and
      `email-infra-sample.ts` follow the rewritten module (Q26). Verify: rewritten `infra-email.test.ts` "the sending domain's SPF,
      DKIM and DMARC records are code" with Checkov reporting zero failures of `TAYZU_MAIL_001` in both
      environments and its self-tests failing on a `quarantine` policy, an SPF without `-all` and a
      missing DKIM record (spec "The domain's authentication records are code").
- [ ] 4.5 The email module's precondition fails the plan when `workload_secrets_ready` is on and the
      SPF include or every DKIM record is missing. Verify: `infra-email.test.ts` "missing relay values
      stop an enabled environment" over `tofu plan` of the validation fixture, as `046`'s
      precondition tests do (spec "Missing relay values stop an enabled environment").
- [ ] 4.6 Delete `TAYZU_ACS_001`, `TAYZU_ACS_002`, their fixtures `apps/api/src/__fixtures__/checkov-acs-00*`
      and the global-Communication exception of `TAYZU_NET_006` with its fixtures; reword the ACS
      comments at `infra/modules/monitoring/main.tf:87` and
      `infra/__fixtures__/checkov/TAYZU_ID_006.yaml:25` (Q26). Verify:
      `infra-network.test.ts` "every resource of the root is in the environment's region, with no
      exception" and `infra-email.test.ts` "no Microsoft.Communication resource and no ACS policy
      remain".
- [ ] 4.7 Egress (D8, Q14). Verify: `infra-network.test.ts` "no NSG rule denies outbound TCP 587 or
      465 and the container-apps and cloud-shell subnets have no route table" (spec "Submission
      traffic is not blocked").
- [ ] 4.8 The two alert rules of the Observability contract in `infra/alerts/alerts.json`,
      `email-provider-authentication.kql` and `email-provider-failures.kql`, with their entries in
      `apps/api/src/__fixtures__/alert-gates.ts` and the threshold variable. Verify:
      `infra-alerts.test.ts` "every alert reads only declared names" and "the email provider alerts
      exist with severities 1 and 2, reading a workspace table whose retention equals the
      security-log retention of `docs/security/data-retention.md`" (Q26); then the `observability-auditor` reports no gap.
- [ ] 4.9 _(setup)_ Integration of the group: `bash scripts/ci/infra-check.sh` (format, validate,
      TFLint, Checkov with the platform policies, the secrets and workload checks) runs over both
      environments. Verify: the command output, green, is attached to the PR.

## 5. Docs, ADR and the hand-off to `049`

- [ ] 5.1 ADR-0032 "SMTP submission for outbound email" (D11), written the same day as the code it
      describes. Verify: `pnpm lint` (markdownlint) passes and the ADR names Q1, D4, D6, the exit path
      and the rejected alternatives.
- [ ] 5.2 `docs/security/secrets.md`: "Communication Services access" replaced by "Email relay
      credential" (storage, scope, rotation and exposure procedure of D6), the operator CLI and warning
      job sections, the email controls (`EMAIL_PROVIDER` is `smtp` or `none`), the per-workload table,
      and the apply identity's role-assignment condition rewritten with four custom roles and the
      operator group limited to Reader and Storage Account Key Operator Service Role, with the Q55
      residual `secrets.md:831-836` removed (Q25); the ACS line at `secrets.md:808` stays under Q18
      (Q26). Verify: `pnpm lint` passes, `tsx scripts/ci/infra-secrets-check.ts` and
      `check-bundle.test.ts` "reads the same Secret-class names from the real secrets.md" pass, with
      `SMTP_USERNAME` and `SMTP_PASSWORD` in its secret-name list (Q26), and `infra-identities.test.ts`
      passes against the rewritten condition (Q25).
- [ ] 5.3 `docs/security/attack-surfaces.md`, `crypto-inventory.md` and `data-retention.md` (the
      outbound submission path and credential abuse, the TLS posture of D4, the vendor's retention
      left to `049`). Verify: `pnpm lint` passes, `attack-surfaces.md` records that the relay cannot
      restrict by source IP and that the credential is the only control on sending as the domain
      (Q26), and `git grep -n -i "communication services"
      docs/security` returns only historical notes that name `050`.
- [ ] 5.4 `docs/architecture/system-diagram.md`: the ACS node becomes "Email relay (SMTP submission,
      TLS)" with arrows from the API, the warning job and the operator path, the ACS role arrow
      and its protocol label removed, the operator path's SMTP-over-TLS arrow added, and the PNG
      export `docs/architecture/system-diagram-external.png` regenerated the same way as in `046` D14
      (Q26). Verify: `system-diagram.test.ts` "has
      the SMTP-over-TLS egress to the email relay from the API, the warning job and the operator path,
      and no ACS node".
- [ ] 5.5 `docs/release/rehearsal-runbook.md` and `first-release-checklist.md`: the gates of the
      design's "Gates handed to `049`", `G-EMAIL-RELAY-VENDOR` first among the email gates. Verify:
      `release-checklist.test.ts` "the relay vendor gate is the first email gate, every `G-EMAIL-*`
      gate has an evidence field, and no ACS gate remains" (spec "Every Azure-only gate is in the
      checklist").
- [ ] 5.6 _(setup)_ Per Q24 (OQ3 answered on 2026-12-21): amend `openspec/project.md` D16, `049`'s row
      (depends on `046`, `050`) and the execution order (`... -> 046 -> 050 -> 049`) with the date and
      the approval. Verify: the diff of `openspec/project.md` is limited to those lines and quoted in
      the PR description with the approval.

## 6. Integration checks (Checkpoint 2 readiness)

- [ ] 6.1 `git grep -n -i -E "communication-email|AzureCommunication|ACS_ENDPOINT|acs-email|EMAIL_PROVIDER=acs"`
      over `apps`, `packages`, `infra`, `scripts`, `docs` and `.github` finds only the retired-variable
      refusals, their tests, the secrets check's guard (Q18), ADRs and historical notes. Verify: the
      output is attached to the PR with each remaining line justified.
- [ ] 6.2 `pnpm ci:local` is fully green (lint, typecheck, unit and integration tests, contract-check,
      otel-smoke-check, cerbos compile, audit, gitleaks, semgrep, the IaC checks, the image build,
      smoke test and scan, DAST, e2e, SBOM). Verify: the command output is attached to the PR.
- [ ] 6.3 Re-run the `vcdm-ssa-validator` pre-assessment in Mode A against the implemented change and
      resolve or explicitly defer every blocking gap (Q21). Verify: the report is attached to the PR
      with zero open blocking gaps.
- [ ] 6.4 Run `/security-review` on the branch and fix or justify every finding. Verify: the review
      output is attached to the PR.
- [ ] 6.5 `npx -y @fission-ai/openspec@1.13.2 validate 050-email-provider-migration --strict` passes
      and design, specs and code agree (the design updated only where an implementation finding forced
      it, noted in the PR); then the PR moves from draft to ready for review for Checkpoint 2 with the
      evidence of 6.1 to 6.4, the statement that no migration or policy change exists, and the gates
      handed to `049`. Verify: the validate output is attached and the PR is ready for review.
