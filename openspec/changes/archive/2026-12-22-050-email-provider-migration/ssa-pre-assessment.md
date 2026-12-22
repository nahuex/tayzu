# SSA pre-assessment (Mode A) of `050-email-provider-migration` (task 1.1)

Run on 2026-12-21 by the `vcdm-ssa-validator` agent against SEC01-SEC16, on `master` plus the
`046` archive. HEAD was `c456082`, which includes task 1.2; the code equals `origin/master`. The
run includes a drift-check of the files the design's Context names, plus
`git grep -n -i -E "communication-email|AzureEmail|ACS_|acs"` over
`apps packages infra scripts docs .github`: 96 files, of which 8 match only through `HmacSecret`.
Read-only.

Visma-specific terms map to Tayzu as follows:

- GSOC is the Azure Monitor action group.
- TeamCity and Octopus are GitHub Actions with OIDC and OpenTofu.
- Visma PUM is Entra ID PIM.

## Summary

| Status            | Count                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| Covered           | About 58 (the SEC01-SEC16 mapping of `design.md`, verified against D1-D11 and the specs)          |
| Gap, blocking     | 1 (B1)                                                                                            |
| Gap, non-blocking | 9 (N1 to N9)                                                                                      |
| Deferred to `049` | Design "Gates handed to `049`" (vendor, credential, smoke, SPF/DKIM/DMARC, tracking, retention) |
| Human items       | The training attestation and the previous-year items are `049` Mode B (Q21)                       |

Applicability:

- **SEC04 and SEC08 are N/A**: there is no password storage change and no upload, and file and URL
  access are disabled in `nodemailer`.
- Every other section applies.

## Blocking gaps

| Gap                 | Finding                                                                                                                                                                                                                                                                                                                                                                                                   | Resolution                                                                                                                                                                                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 (SEC03, SEC14)   | The apply identity's role-assignment condition is written by hand at bootstrap (`docs/security/secrets.md:759-782`, pinned by `apps/api/src/infra-identities.test.ts:4482-4488` "five custom roles"). It still lists `Tayzu ACS Email Sender` as assignable, including to the operator group. The Q55 residual (`secrets.md:831-836`) also remains. D9, D11 and tasks 4.2 and 5.2 did not cover them. | Q25: D9 and D11 amended. Task 4.2's Verify asserts four custom roles, and only Reader and Storage Account Key Operator Service Role for the operator group. Task 5.2 rewrites the condition and removes the residual. No bootstrap has run, so the fix is cheap now. |

## Non-blocking gaps

All are resolved in `design.md` and `tasks.md` by Q26.

- **N1. Context drift (mechanical).** It covers:
  - line ranges in `sender.ts`, the ACS adapter, `index.ts`, `config.ts`,
    `purge-warning-job.ts`, `script-config.ts` and the network NSGs;
  - D3's `@azure/identity` wording for the warning job, which never imports it and only stops
    passing `AZURE_CLIENT_ID`;
  - the D5 `connection` row, aligned with the codes task 1.2 recorded;
  - the over-broad list of tests that pin ACS: 13 of the named tests contain no ACS string.
- **N2. ACS references outside the plan.** Each is now named in a task or in D9's "left as they
  are" list:
  - `infra/modules/monitoring/main.tf:87` and `infra/__fixtures__/checkov/TAYZU_ID_006.yaml:25`;
  - `apps/api/src/__fixtures__/email-infra.ts` and `email-infra-sample.ts`;
  - `apps/web/src/build-check/__fixtures__/secrets.md`;
  - the `checkov-id-004`, `checkov-id-005` and `checkov-ops-003` fixtures;
  - `scripts/ci/workloads-check.ts:449`;
  - `docs/security/secrets.md:808`;
  - `docs/security/dependencies.md`, the ACS SDK section.
- **N3 (SEC06, injection hardening).** The adapter passes the recipient to `nodemailer` as
  `{ address }` with an explicit `envelope: { from, to: [recipient] }`, so its address parser
  cannot reinterpret group (`:`) or comment (`(...)`) syntax. It also rejects C0 control
  characters, because NUL passes `PLAIN_ADDRESS` (`sender.ts:11`). The allowlist uses an exact
  domain match, so it fails closed.
- **N4 (SEC12).** The relay modes of task 1.3 gain:
  - a TLS 1.1-only mode (Node 22 and OpenSSL 3 need `minVersion`/`maxVersion: 'TLSv1.1'` and
    `ciphers: 'DEFAULT@SECLEVEL=0'`, or the test fails for the wrong reason);
  - an untrusted-issuer certificate mode;
  - a wrong-host certificate mode.
- **N5 (SEC16).** The two alerts read a workspace table whose retention equals the security-log
  retention in `data-retention.md`. A relay `authentication` failure is a credential-abuse or
  revocation signal.
- **N6 (SEC10).** `SMTP_USERNAME` is Secret class. `check-bundle.test.ts`'s secret-name list and its
  fixture `secrets.md` gain both SMTP names.
- **N7 (SEC02).** `attack-surfaces.md` records that the relay cannot restrict by source IP, and that
  the credential is the only control on sending as the domain.
- **N8 (SEC11).** The clickable links (invitation, reset) are unchanged and justified as before.
  `G-EMAIL-TRACKING-OFF` covers link rewriting. No action beyond the gate.
- **N9 (SEC01).** The diagram removes the ACS role arrow's protocol label and adds the operator
  path's SMTP-over-TLS arrow, in the PNG export
  (`docs/architecture/system-diagram-external.png`) too.

## Covered highlights

- **TLS:** TLS 1.2 or newer, verify-full, no downgrade (D4).
- **Errors:** a fixed error with closed classes and no provider text (D5).
- **Credential:** Key Vault references scoped per secret, one credential per environment, and a
  rotation and exposure procedure (D6).
- **Sender authentication:** SPF `-all`, DKIM and DMARC `reject` as code (D7).
- **Egress:** port 25 is never allowed, pinned by a test (D8).
- **Checkpoint 3:** no migration and no Cerbos change.
- **Dependencies:** exact pins under the 14-day rule (task 1.2).
- **Headers:** subjects are constants and template inputs carry no tenant free text, so there is no
  header-injection path.

## Drift verified correct

- `openspec/project.md:417-418`, `:420`, `:532-538`; `docs/references/platform-engineering/README.md:71`.
- `email-allowlist.ts:8`, `:53`; the ACS `EmailProviderError` at `:55-61`;
  `packages/auth/package.json:18`.
- `config.ts:32-43`; `recover-admin-mfa.ts:91-104`; `apps/api/package.json:30`;
  `orphan-marker-check-job.ts:13`.
- `recovery-mailer.ts:84`, `193`, `240`; `identity-contract.ts:57`, `:160-162`, `:301-360`, `:502`,
  `:564`.
- `infra/main.tf:64-80`, `:97-100`, `:302-321`; containers module `:333-338` and `variables.tf:73-83`.
- `workloads-check.ts:41-43`, `:362`, `:364-368`; `infra-secrets-check.ts:69-84`.
- Network subnets `:22-33`, `:60-70`; `identities/main.tf:26-38`.
- `secrets.md:28-33`, `:151-175`, `:299-318`, `:425-444`.
- `data-retention.md:318`, `:445`, `:468-480`; `rehearsal-runbook.md:30`, `:63-67`.
