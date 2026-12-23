# Dependency and supply-chain security policy

This document is the policy behind `.github/dependabot.yml`,
`.github/workflows/ci.yml` and the `pnpm.auditConfig` field of the root
`package.json`. It resolves R7 and R14 of
`openspec/changes/archive/2026-09-28-001-catalog-core/design.md` (task 1.7) and covers SEC07 of
the SSA.

## Automated updates

Dependabot opens weekly pull requests for three ecosystems
(`.github/dependabot.yml`):

- **npm**, root directory. Minor and patch updates are grouped into a single
  pull request so routine bumps do not create update noise; a major update
  still opens its own pull request for review.
- **github-actions**, root directory. Every action pinned in `ci.yml`, in
  `identity-maintenance.yml` (`azure/login`, change `045`) and in the
  composite action under `.github/actions/setup/` is covered.
- **docker**, directories `/`, `/scripts/ci`, `/config/cerbos` and
  `/config/otel-collector`. It reads `compose.yaml`,
  `scripts/ci/Dockerfile.images` and the two image Dockerfiles, so the pinned
  image digests below are
  bumped by pull request (task 13.12).

Every entry has a 14-day `cooldown` (`default-days: 14`, `003` Q43 and Q49):
Dependabot does not propose a release until it is at least 14 days old, the
same rule that picks the pinned versions by hand. It applies to all three
ecosystems, not only npm, because the 14-day rule is not npm-specific.
`apps/api/src/dependabot-config.test.ts` asserts it.

### Pinned image digests

| Image                                  | Pinned in                                                                                                         | Tracking mechanism                                                | Owner    |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------- |
| `postgres:18`                          | `scripts/ci/Dockerfile.images` (read by `dast.sh`), `ci.yml` services                                             | Dependabot `docker`, `/scripts/ci`; `ci.yml` copy updated by hand | Platform |
| `ghcr.io/cerbos/cerbos`                | `compose.yaml`, `ci.yml`, `scripts/dev/start-cerbos.sh`, `scripts/policy-compile.sh`                              | Dependabot `docker`, `/`; the other copies updated by hand        | Platform |
| `ghcr.io/zaproxy/zaproxy`              | `scripts/ci/Dockerfile.images` (read by `dast.sh`), `ci.yml` `docker_name`                                        | Dependabot `docker`, `/scripts/ci`; `ci.yml` copy updated by hand | Platform |
| `bridgecrew/checkov`                   | `scripts/ci/Dockerfile.images` (`046`; read by `infra-check.sh` from task 1.4)                                    | Dependabot `docker`, `/scripts/ci`                                | Platform |
| `otel/opentelemetry-collector-contrib` | `scripts/ci/Dockerfile.images` (`046`; read by the collector test of group 3), `config/otel-collector/Dockerfile` | Dependabot `docker`, `/scripts/ci` and `/config/otel-collector`   | Platform |

`apps/api/src/dependabot-config.test.ts` fails when a digest is pinned only
where no `docker` entry reads it.

The PostgreSQL major version follows
[ADR-0024](../adr/0024-postgresql-tracks-latest-azure-ga-major.md): the latest
major that Azure Database for PostgreSQL Flexible Server offers in GA (18
today). Digest bumps within that major are routine. A pull request that moves
`postgres` to a new major is merged only once Azure offers that major in GA,
together with `compose.yaml`, the sandbox's SessionStart hook and the docs.

Runtime-coupled versions are held on purpose. `@types/node` stays on the
major version of the Node runtime (22), so Dependabot ignores its major
updates (`.github/dependabot.yml`); moving to a new Node major is an
explicit decision that updates the runtime, `engines` and these types
together.

`@playwright/test` and `playwright-core` are ignored for every update type
(`003` Q43). The pin (1.63.0) matches the Chromium revision preinstalled in
the sandbox (`/opt/pw-browsers`, revision 1243), so a bump moves the sandbox
browser, CI and the pin together, by hand.

## Fix SLA

Once an advisory is confirmed against Tayzu's dependency graph:

| Severity | Time to fix |
| -------- | ----------- |
| Critical | 7 days      |
| High     | 30 days     |

Moderate and low advisories are tracked but do not carry a fixed SLA; they
are fixed opportunistically or with the next Dependabot update.

## CI enforcement

- **`pnpm audit --prod --audit-level=high`** (`dependency-audit` job) blocks
  the pipeline on any high or critical advisory in a production dependency.
  Dev-only dependencies are excluded (`--prod`) so a fix does not need to wait
  on, for example, a linter's transitive advisory.
- **`pnpm audit --audit-level=critical`** (second step of the same job,
  `continue-on-error: true`) covers every dependency, dev included, so the
  build chain (Vite, Tailwind, the lint and test tools) is audited too
  (`003` design D3). It is **non-blocking**: a critical finding is reported
  in the job log and fixed under the SLA above, but it does not fail the
  pipeline. `pnpm ci:local` runs it as an advisory step that prints a
  `WARNING` and does not fail the run.
- **Semgrep OSS** (`semgrep` job) runs the `p/typescript`, `p/nodejs` and
  `p/secrets` registry rulesets and blocks on `ERROR` severity. `--config auto`
  is never used: it requires a Semgrep login and sends telemetry that this
  project does not want in CI.
- **Syft** (`sbom` job) generates an SPDX JSON SBOM of the pnpm dependency
  tree on every run and uploads it as the `sbom-spdx` workflow artifact. The
  steps are **blocking**, with no `continue-on-error`: a SBOM generation
  failure fails the job. Only an unsupported platform or an unreachable
  download is a skip, as for the other pinned tools.

`RA-AZ` L426-L430 documents code analysis integrated into the CI pipeline as
the standard placement for SAST; `VULN` L190-L196 argues for risk-based
severity thresholds over an all-or-nothing block, which is why the audit gate
is scoped to `high` and above rather than every advisory, and for "controlled
escape hatches with clear audit trails" instead of an unreviewable exception,
which is the shape of the waiver path below. `VULN` L224 names Syft
specifically for baseline SBOM generation.

## DAST (OWASP ZAP)

The `dast-zap` job of `ci.yml` runs `scripts/ci/dast.sh` against the local CI
stack (the API, PostgreSQL and Cerbos), with the ZAP image pinned by
digest in `scripts/ci/Dockerfile.images`:

- **Baseline scan** of the running API, through the pinned
  `zaproxy/action-baseline`.
- **API scan** of `openapi/catalog.openapi.json`, then a
  second pass over `openapi/identity.openapi.json` (`046` design D13, I2).
  Both are passive (`-S`); active DAST belongs to `022`. Each document goes
  through `scripts/ci/dast-openapi.ts`, which drops the excluded operations
  of that document and fails on an exclusion that matches nothing (Q110).
  In the catalog copy, every `{view}` parameter names the shared view that
  `scripts/ci/zap-seed.ts` creates, with a layout and an appearance (`047`
  design SEC12). Its id is `ZAP_TARGET_VIEW_ID` in the seed's env file, as
  `ZAP_TARGET_USER_ID` is the target user's. Without it the scan fails.
  For the identity copy it also names the seeded target user in every
  `{user}` parameter and injects the example bodies of
  `scripts/ci/dast-identity-bodies.json` (Q111, Q112).
- **Coverage.** `scripts/ci/dast-coverage.ts` fails a pass that saw only
  refusals, and fails the identity pass unless every non-excluded operation
  answered 2xx, naming the missing ones.
- **Probe** of the public invitation-accept, password-reset and CSP-report
  routes (`044` design D17, `048` D9).

The alert levels are set in `.zap/rules.tsv`.

## Quarterly EOL review

Every quarter, review the support window of Node.js, PostgreSQL and the
libraries below, and record the outcome as a new row. A component past its
vendor's EOL date is a blocking finding for the next `openspec change` that
touches it.

| Component   | Current version | Support / EOL reference                                                                       |
| ----------- | --------------- | --------------------------------------------------------------------------------------------- |
| Node.js     | 22 (LTS)        | Active LTS; check `nodejs.org/en/about/previous-releases`                                     |
| PostgreSQL  | 16              | Check `postgresql.org/support/versioning`                                                     |
| TypeScript  | ~6.0.3 (pinned) | Pinned for typescript-eslint compatibility (root `CLAUDE.md`); re-check the pin every quarter |
| Drizzle ORM | ^0.45.3         | Actively maintained; no published EOL                                                         |
| re2js       | ^2.8.7          | Actively maintained; no published EOL                                                         |
| Ajv         | ^8.20.0         | Actively maintained; no published EOL                                                         |

| Review date                                                             | Reviewer | Outcome |
| ----------------------------------------------------------------------- | -------- | ------- |
| _(none yet — first review is due one quarter after this change merges)_ |          |         |

## License review before adopting a dependency

Before adding a dependency that is not already in the lockfile, check its
declared license.

**Allowlist (OSI-approved, adopt freely):** MIT, Apache-2.0, BSD-2-Clause,
BSD-3-Clause, ISC, 0BSD, Python-2.0, CC0-1.0, MIT-0, BlueOak-1.0.0, Unlicense
(the last three added by `003` Q50).

**Data-only CC-BY-4.0 (accepted, `003` Q50):** CC-BY-4.0 is accepted for a
development dependency that only carries data, such as `caniuse-lite` (browser
support tables under Babel and `browserslist`), and never ships in the web
bundle or the API image.

**Test-only and lint-only MPL-2.0 (accepted, `003` Q26 and Q40):** MPL-2.0 is
an OSI-approved, file-level weak copyleft license. It is accepted only for a
development dependency that never ships in the web bundle or the API image and
that Tayzu does not modify: today `axe-core` (pulled in by
`eslint-plugin-jsx-a11y` for lint, and by `@axe-core/playwright` for e2e) and
`@axe-core/playwright` itself. Build-only use is accepted on the same terms
(`003` Q50): `lightningcss`, which Vite and Tailwind run to compile CSS at build
time and which never ships. A runtime MPL-2.0 dependency, or a modified copy,
still needs a decision in chat.

**Flag for review (source-available, not OSI-approved):** SSPL, BSL / Business
Source License, Elastic License 2.0, and any other license that restricts
running the software as a competing service. A dependency under one of these
licenses is not rejected automatically, but it is never adopted silently: ask
in chat per `openspec/project.md` §20, with the license terms and at least one
OSI-approved alternative, before it is added.

`SOV` L266-L302 documents the open-core and license-change pattern (Elastic's
SSPL move, MongoDB's AGPL-to-SSPL move, HashiCorp's BSL) as a real and
accelerating trend, not a hypothetical: the practical conclusion it draws is
that licenses must be audited before adoption and monitored for later changes,
which is the rule above.

## Overrides

`pnpm.overrides` in the root `package.json` forces a patched version of a
transitive dependency when the direct dependency has not picked it up yet. It
is preferred over a waiver because it removes the vulnerable code instead of
accepting it. Each override is listed here and removed once every path in the
graph resolves to a patched version on its own.

| Override                                    | Advisory            | Path                                                    | Added      |
| ------------------------------------------- | ------------------- | ------------------------------------------------------- | ---------- |
| `@esbuild-kit/core-utils>esbuild` `^0.25.0` | GHSA-67mh-4wv8-2f99 | `drizzle-kit > @esbuild-kit/esm-loader > core-utils`    | 2026-09-28 |
| `source-map-js` `^1.2.2`                    | GHSA-68fv-2mgg-jv7q | `better-auth > vitest > vite > postcss > source-map-js` | 2026-10-08 |

The `source-map-js` path enters through `vitest`, an optional peer of Better
Auth that is test tooling and is not loaded at runtime; the override still
fixes it so the `dependency-audit` job stays green without a waiver.

## Peer dependency rules

`pnpm.peerDependencyRules.allowedVersions` in the root `package.json` accepts
a peer version that a package does not declare yet. JSON holds no comments, so
each entry and its reason are listed here, and the entry is removed once the
package declares the peer itself.

| Entry                                       | Reason                                                                                                                                                                                                                                | Added      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `eslint-plugin-jsx-a11y@6.10.2>eslint` `10` | 6.10.2, the latest release, declares ESLint peers only up to 9 and the repository runs ESLint 10. The human accepted the entry over dropping the plugin or pinning ESLint 9, with a lint test that proves its rules fire (`003` Q40). | 2026-11-19 |

## Security updates

Updates made because `pnpm audit --prod --audit-level=high` reported an
advisory. Each one moves to the first patched release, the smallest change that
removes the vulnerable code, and the full test suite runs against it.

| Date       | Package                                                                        | From → to                                                                         | Advisory                                                                                                                                                                                              |
| ---------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-15 | `better-auth`, `@better-auth/api-key`, `@better-auth/drizzle-adapter` (pinned) | 1.7.6 → 1.7.7                                                                     | GHSA-965c-763c-88jm (critical, OAuth state used as a magic link), GHSA-r4xp-prcw-77qf (high, OAuth Proxy sign-in as another user)                                                                     |
| 2026-11-15 | `zod`                                                                          | ^4.6.5 → ^4.6.6                                                                   | GHSA-mrhx-c7xc-m3w5 (high, memory exhaustion on oversized constrained collections)                                                                                                                    |
| 2026-11-15 | `re2js`                                                                        | ^2.8.6 → ^2.8.7                                                                   | GHSA-gg6h-894w-4m9c (high, quadratic lookbehind matching)                                                                                                                                             |
| 2026-11-15 | `vite` (root devDependency; also `better-auth > vitest > vite`)                | ^8.3.1 → ^8.3.3                                                                   | GHSA-587h-7wmj-h5pm (high, `launch-editor` on Windows) and the two moderate `launch-editor` advisories                                                                                                |
| 2026-12-04 | `pnpm` (`packageManager`, now with its `+sha512` hash; `046` Q54)              | 10.33.0 → 10.34.9                                                                 | GHSA-vq4v-j7r6-jq4m, GHSA-c59q-g84q-2gj5, GHSA-vx52-2968-3vc6 and GHSA-5wx6-mg75-v57r (high), GHSA-w8f5-6m3h-r453 (moderate); found by task 1.2's advisory check, not by `pnpm audit` ([pnpm](#pnpm)) |
| 2026-12-22 | `better-auth`, `@better-auth/api-key`, `@better-auth/drizzle-adapter` (pinned) | 1.7.7 → 1.7.16                                                                    | GHSA-q747-mqgr-4gh7 (high, unverified phone numbers); Tayzu does not use the phone number plugin                                                                                                      |
| 2026-12-22 | `@better-auth/utils` (pinned)                                                  | 0.4.2 → 0.5.1                                                                     | None: the version Better Auth 1.7.16 locks                                                                                                                                                            |
| 2026-12-22 | `vite` (pinned)                                                                | 8.3.5 → 8.3.7                                                                     | GHSA-p4f5-76q4-ffq7 (critical, a dev server exposed to the network); ours listens on `127.0.0.1`                                                                                                      |
| 2026-12-22 | `cross-spawn` (transitive, development)                                        | 7.0.6 → 7.1.1                                                                     | GHSA-ghv9-86vm-4v8m (critical), GHSA-w3gc-668g-rf8f and GHSA-m6qr-m48x-3xhh (high)                                                                                                                    |
| 2026-12-22 | `markdownlint-cli2` (now pinned)                                               | ^0.23.3 → 0.24.2                                                                  | GHSA-r7fv-28h4-cvq7 and GHSA-gfr2-rv44-r23c (high, `markdown-it`), GHSA-r4xh-jqrq-34v2 (moderate, `smol-toml`)                                                                                        |
| 2026-12-22 | `fastify`                                                                      | ^5.12.5 → ^5.12.6                                                                 | GHSA-389g-gv7q-r4x8 (low)                                                                                                                                                                             |
| 2026-12-22 | `fast-uri`, `ip-address`, `semver`, `minimatch` 11 (transitive)                | 3.1.8 → 3.1.9 and 4.2.1 → 4.2.3, 10.7.2 → 10.7.4, 7.8.5 → 7.8.6, 11.0.9 → 11.0.10 | Seven moderate and low advisories, listed in the pull request                                                                                                                                         |
| 2026-12-22 | `vitest`, `@vitest/coverage-v8`                                                | ^5.0.2 → ^5.0.3                                                                   | GHSA-qxg6-89mg-rqv8 and GHSA-xp26-3454-mjgp (moderate)                                                                                                                                                |

The updates of 2026-12-22 came from the Dependabot alerts, before
`pnpm audit` listed the Better Auth one. Every version is a patched
release at least 14 days old. Two
development-only findings stay open, because the packages that need them do not
accept a patched major yet: `minimatch` 10 under `eslint`, and `katex` 0.16 under
`markdownlint`.

What changed in Better Auth between 1.7.7 and 1.7.16 was read in the installed
source. The two-factor plugin now accepts secrets imported from another
provider, stored as `base32:<secret>`. The reset's factor verifier
(`packages/auth/src/identity/reset-factor.ts`) does not decode them and would
refuse such a code. Tayzu imports no secret, so nothing changes; an import must
update the verifier first.

Better Auth now also catches an error thrown by `onAPIError.onError`. `@tayzu/auth`
used that throw to keep the raw text of an unexpected error away from the
console, so the upgrade alone would have printed it. The configuration is now
`onAPIError: { throw: true }`, and the handler of `createAuth` answers a bare 500
(`packages/auth/src/auth.ts`; the test is "Better Auth internal error logging is
sanitized").

The `@better-auth/api-key` storage notes below were re-checked against 1.7.7:
the cited lines are unchanged. The three things `044` relies on were re-checked
against 1.7.7 too: the two-factor plugin still exports only
`TWO_FACTOR_ERROR_CODES`, `twoFactor` and `twoFactorClient` (so the reset's
factor verifier keeps its own decryption, `044` Q33) and the drift test against
the installed `/two-factor/verify-totp` passes; Better Auth's three reset
routes are still off the allowlist (`auth-route-allowlist.test.ts`); and
1.7.7 still resolves `@better-auth/utils` 0.4.2 (`044` Q18). All of it was
re-checked against 1.7.16, which resolves `@better-auth/utils` 0.5.1.

## Audited waiver path for `pnpm audit`

An advisory that cannot be fixed within its SLA (no upstream fix, or a fix
that would need a breaking change out of scope for the current work) can be
waived, but only through this path:

1. Add the advisory identifier to `pnpm.auditConfig.ignoreCves` (a CVE) or
   `pnpm.auditConfig.ignoreGhsas` (a GHSA ID) in the root `package.json`.
2. Add a row to the waivers table below in the same pull request, with a
   justification, an owner and an expiry date. A waiver without an expiry is
   not accepted; when it expires, the advisory is re-evaluated.
3. The change goes through a normal pull request review. A waiver is never
   pushed directly to `master`, and it is never added only to silence a red
   CI run.

An image-scan finding (Grype, `scripts/ci/image-scan.sh`, `046` task 2.7) is
waived by its row in the waivers table alone: step 1 does not apply, because
`scripts/ci/image-scan-findings.ts` reads this table as its only waiver source.

### Waivers table

| Advisory                                                                  | Package                                                        | Justification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Owner     | Expiry                                                                                                        | PR                   |
| ------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------- | -------------------- |
| GHSA-fc5q-39xc-vjpf (high, ReDoS through single-branch repeated extglobs) | `picomatch` <=4.0.7, path `better-auth > vitest > picomatch`   | No patched release exists (4.0.7 is the latest). The only path is `vitest`, an optional peer of Better Auth that is test tooling and is not loaded at runtime, and no glob pattern is built from user input anywhere in the product. An override cannot help until a fixed version is published. Recorded as Resolved decision Q180 of change `045`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `@nahuex` | 2027-02-18, or as soon as a patched `picomatch` is published: remove the waiver and add an override or update | `045` (Checkpoint 2) |
| CVE-2026-84243 (high, glibc)                                              | `libc6` 2.41-12+deb13u5, API image runtime base (distroless)   | Image-scan finding in the API image (CI run on `169a6bb`, 2026-12-09). The fix, 2.41-12+deb13u6, ships in no distroless `nodejs22-debian13:nonroot` image yet: both the former runtime base `f991e86a…` and the current one `df9874dc…` carry 2.41-12+deb13u5. Reachability and impact: every process in the image links glibc; the image runs only Node (the API and the job scripts) as a non-root user with no shell and no package manager, so the exposure is what the Node runtime calls into glibc for (name resolution, memory allocation, locale and iconv), with inputs from configured endpoints and the platform's own requests. Follow-up: move the runtime `FROM` of the root `Dockerfile` to the first distroless digest that carries 2.41-12+deb13u6 once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-09 (`046` Q73). | `@nahuex` | 2027-01-08: move the runtime pin to a digest with 2.41-12+deb13u6 and remove the waiver                       | `046` (Checkpoint 2) |
| CVE-2026-136270 (high, glibc)                                             | `libc6` 2.41-12+deb13u5, API image runtime base (distroless)   | Image-scan finding in the API image (CI run on `169a6bb`, 2026-12-09). The fix, 2.41-12+deb13u6, ships in no distroless `nodejs22-debian13:nonroot` image yet: both the former runtime base `f991e86a…` and the current one `df9874dc…` carry 2.41-12+deb13u5. Reachability and impact: every process in the image links glibc; the image runs only Node (the API and the job scripts) as a non-root user with no shell and no package manager, so the exposure is what the Node runtime calls into glibc for (name resolution, memory allocation, locale and iconv), with inputs from configured endpoints and the platform's own requests. Follow-up: move the runtime `FROM` of the root `Dockerfile` to the first distroless digest that carries 2.41-12+deb13u6 once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-09 (`046` Q73). | `@nahuex` | 2027-01-08: move the runtime pin to a digest with 2.41-12+deb13u6 and remove the waiver                       | `046` (Checkpoint 2) |
| CVE-2026-143941 (high, Node.js)                                           | `node` 22.23.5, API image (build and distroless runtime bases) | Image-scan finding in the API image (CI run on `d311dd4`, 2026-12-18). The fix, Node 22.24.0, ships in `node:22.24.0-trixie-slim` and in newer distroless `nodejs22-debian13` digests, none of them 14 days old yet. Reachability and impact: the Node runtime runs the API and the job scripts as a non-root user with no shell and no package manager; the API listens on plain HTTP behind the ACA ingress, which terminates TLS, and makes outbound TLS calls only to configured endpoints with verified certificates (PostgreSQL, OIDC discovery, the email relay over SMTP with TLS since `050`, OTLP, the Log Analytics query API). Follow-up: move the build `FROM` and the runtime `FROM` of the root `Dockerfile` to Node 22.24.0 or newer once each digest is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).       | `@nahuex` | 2027-01-08: move the Node pins and remove the waiver                                                          | `046` (Checkpoint 2) |
| CVE-2026-143942 (high, Node.js)                                           | `node` 22.23.5, API image (build and distroless runtime bases) | Image-scan finding in the API image (CI run on `d311dd4`, 2026-12-18). The fix, Node 22.24.0, ships in `node:22.24.0-trixie-slim` and in newer distroless `nodejs22-debian13` digests, none of them 14 days old yet. Reachability and impact: the Node runtime runs the API and the job scripts as a non-root user with no shell and no package manager; the API listens on plain HTTP behind the ACA ingress, which terminates TLS, and makes outbound TLS calls only to configured endpoints with verified certificates (PostgreSQL, OIDC discovery, the email relay over SMTP with TLS since `050`, OTLP, the Log Analytics query API). Follow-up: move the build `FROM` and the runtime `FROM` of the root `Dockerfile` to Node 22.24.0 or newer once each digest is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).       | `@nahuex` | 2027-01-08: move the Node pins and remove the waiver                                                          | `046` (Checkpoint 2) |
| CVE-2026-143943 (high, Node.js)                                           | `node` 22.23.5, API image (build and distroless runtime bases) | Image-scan finding in the API image (CI run on `d311dd4`, 2026-12-18). The fix, Node 22.24.0, ships in `node:22.24.0-trixie-slim` and in newer distroless `nodejs22-debian13` digests, none of them 14 days old yet. Reachability and impact: the Node runtime runs the API and the job scripts as a non-root user with no shell and no package manager; the API listens on plain HTTP behind the ACA ingress, which terminates TLS, and makes outbound TLS calls only to configured endpoints with verified certificates (PostgreSQL, OIDC discovery, the email relay over SMTP with TLS since `050`, OTLP, the Log Analytics query API). Follow-up: move the build `FROM` and the runtime `FROM` of the root `Dockerfile` to Node 22.24.0 or newer once each digest is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).       | `@nahuex` | 2027-01-08: move the Node pins and remove the waiver                                                          | `046` (Checkpoint 2) |
| CVE-2026-143948 (high, Node.js)                                           | `node` 22.23.5, API image (build and distroless runtime bases) | Image-scan finding in the API image (CI run on `d311dd4`, 2026-12-18). The fix, Node 22.24.0, ships in `node:22.24.0-trixie-slim` and in newer distroless `nodejs22-debian13` digests, none of them 14 days old yet. Reachability and impact: the Node runtime runs the API and the job scripts as a non-root user with no shell and no package manager; the API listens on plain HTTP behind the ACA ingress, which terminates TLS, and makes outbound TLS calls only to configured endpoints with verified certificates (PostgreSQL, OIDC discovery, the email relay over SMTP with TLS since `050`, OTLP, the Log Analytics query API). Follow-up: move the build `FROM` and the runtime `FROM` of the root `Dockerfile` to Node 22.24.0 or newer once each digest is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).       | `@nahuex` | 2027-01-08: move the Node pins and remove the waiver                                                          | `046` (Checkpoint 2) |
| GO-2026-7051 (high, Go `x/net`)                                           | `golang.org/x/net` v0.63.0, Cerbos sidecar image               | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with `golang.org/x/net` 0.64.0, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |
| GO-2026-7052 (high, Go `x/net`)                                           | `golang.org/x/net` v0.63.0, Cerbos sidecar image               | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with `golang.org/x/net` 0.64.0, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |
| GO-2026-7037 (high, Go standard library)                                  | `stdlib` go1.27.4, Cerbos sidecar image                        | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with Go 1.27.5, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |
| GO-2026-7038 (high, Go standard library)                                  | `stdlib` go1.27.4, Cerbos sidecar image                        | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with Go 1.27.5, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |
| GO-2026-7051 (high, Go standard library)                                  | `stdlib` go1.27.4, Cerbos sidecar image                        | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with Go 1.27.5, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |
| GO-2026-7052 (high, Go standard library)                                  | `stdlib` go1.27.4, Cerbos sidecar image                        | Image-scan finding in the Cerbos sidecar image (CI run on `d311dd4`, 2026-12-18), from the Go toolchain and modules compiled into Cerbos 0.58.0. The fix needs a Cerbos release built with Go 1.27.5, none of them 14 days old yet. Reachability and impact: the sidecar listens on `127.0.0.1:3592` and `127.0.0.1:3593` only, so only the API in the same replica reaches it (`046` D7, Q50); it makes no outbound call (telemetry disabled, policies read from its own disk) and runs as a non-root user. Follow-up: move the Cerbos pin of `config/cerbos/Dockerfile`, CI, `compose.yaml`, the dev script and `policy:compile` to a fixed release once it is 14 days old, and remove these rows. Approved by the human in chat on 2026-12-20 (`046` Q105).                                                                                                               | `@nahuex` | 2027-01-08: move the Cerbos pin and remove the waiver                                                         | `046` (Checkpoint 2) |

## SBOM

Every CI run produces an SPDX 2.3 JSON SBOM of the pnpm dependency tree
(`scripts/ci/syft.sh`, `sbom` job) and uploads it as the `sbom-spdx` workflow
artifact. `pnpm ci:local` produces the same file locally, written outside the
repository (under the pinned-tool cache directory) so a local run never
leaves an untracked file in the working tree.

## TLS, HSTS and DDoS posture on the public edge (task 11.12, SEC05)

Since `046` (design D3, [ADR-0029](../adr/0029-front-door-waf-over-private-link.md))
an environment's only public endpoint is its Front Door Premium endpoint, not
the Azure Container Apps ingress: the environment is internal and Front Door
reaches the API over Private Link. TLS from the internet therefore ends at
Front Door, on the custom domain, with a Front Door managed certificate and
`minimum_version = "TLS12"` (`infra/modules/edge/main.tf`). The route
redirects HTTP to HTTPS and is not linked to the `*.azurefd.net` default
domain. See [Cryptographic inventory](crypto-inventory.md#deployment-046) for
every leg behind it.

The application half is automated: `apps/api/src/headers.int.test.ts` asserts
that every response carries `Strict-Transport-Security` with a `max-age` of at
least one year (31536000) and `includeSubDomains`.

The edge half is a manual, one-time check per environment against the
deployed custom domain. **Status: pending until the first deployment**
(declared in `046`, verified in `049`; `002` was archived on 2026-10-15 with
task 11.12 deferred to the first deployment). Run these checks at the `049`
step named in each row, and record the outcome in the tables below:

1. Run an SSL Labs (or equivalent, for example `testssl.sh`) scan against the
   public host name. Record the grade and any weak cipher finding.
2. Confirm TLS 1.0 is refused, for example
   `openssl s_client -connect <host>:443 -tls1` must fail the handshake.
3. Confirm TLS 1.1 is refused, for example
   `openssl s_client -connect <host>:443 -tls1_1` must fail the handshake.
4. Confirm TLS 1.2 and 1.3 are accepted.
5. Confirm `curl -sI https://<host>/` returns `strict-transport-security`
   with `max-age` of at least 31536000 and `includeSubDomains` (the header
   must survive Front Door, not only the application).
6. Confirm `curl -sI http://<host>/` answers with a redirect to HTTPS.
7. Open a ticket for every finding the scan reports.

| Item                                                                 | Declared in                                                                    | `049` step                                 | Check date                     | Result | Reviewer |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------ | ------ | -------- |
| Managed certificate valid on the custom domain                       | `infra/modules/edge/main.tf` (custom domain, `_dnsauth` TXT record)            | `G-DNS-CERTIFICATE`, per environment       | _(pending — first deployment)_ |        |          |
| Scan grade, TLS 1.0 and 1.1 refused, TLS 1.2 and 1.3 accepted        | `infra/modules/edge/main.tf` (`minimum_version = "TLS12"`)                     | `G-EDGE-TLS-HSTS`                          | _(pending — first deployment)_ |        |          |
| HSTS through Front Door and the HTTP to HTTPS redirect               | `apps/api` (`helmet`); `infra/modules/edge/main.tf` (`https_redirect_enabled`) | `G-EDGE-TLS-HSTS`                          | _(pending — first deployment)_ |        |          |
| Default domain off (the `*.azurefd.net` host serves nothing)         | `infra/modules/edge/main.tf` (`link_to_default_domain = false`)                | `G-NEG-DEFAULT-DOMAIN`                     | _(pending — first deployment)_ |        |          |
| Origin over HTTPS through Private Link, with the name check          | `infra/modules/edge/main.tf` (origin and route)                                | `G-PRIVATE-LINK-APPROVAL`, per environment | _(pending — first deployment)_ |        |          |
| Response headers through Front Door, including `Reporting-Endpoints` | `apps/api` (`helmet` and the headers hook)                                     | `G-EDGE-HEADERS`                           | _(pending — first deployment)_ |        |          |

Since `044` (Q25, Gate 9) these checks are also a gate for turning on
`MOUNT_IDENTITY_ROUTES`, because the password-reset routes are public:
`G-MOUNT-SANDBOX` and `G-MOUNT-PRODUCTION` come after every row above, and
after every other hand-off item.

**Sandbox exception** (`049` D5). Three gates follow `G-MOUNT-SANDBOX`, because
they cannot be observed while the routes do not exist: `G-EMAIL-INVITATION`,
`G-LOAD-I5` and `G-DAST-ZAP-SANDBOX`. The sandbox then holds synthetic users
only and sends only to allowlisted domains. Production has no exception: every
item is closed before `G-MOUNT-PRODUCTION`, its last step.

Record in the same way the DDoS posture of everything the public host name and the
sender domain depend on. The origin of `PASSWORD_RESET_LINK_BASE_URL` is the
public host name (`infra/workloads.json`), and the sender domain is one label
under it, with its SPF, DKIM and DMARC records in the same Azure DNS zone
(`infra/modules/email/main.tf`).

| Surface                                                                   | Declared in                                                      | `049` step                                          | Check date                     | DDoS protection state | Reviewer |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------- | ------------------------------ | --------------------- | -------- |
| Front Door endpoint of the public host name                               | `infra/modules/edge/main.tf` (profile, endpoint, WAF policy)     | `G-EDGE-DNS-DDOS`; the WAF by `G-NEG-WAF-PAYLOAD`   | _(pending — first deployment)_ |                       |          |
| Azure DNS zone of the public host name and the sender domain              | `infra/modules/edge/main.tf` (`azurerm_dns_zone.public`)         | `G-EDGE-DNS-DDOS`                                   | _(pending — first deployment)_ |                       |          |
| Parent DNS zone (the Visma-owned zone that delegates to the zone above)   | Outside the IaC: the delegation is a human step                  | `G-EDGE-DNS-DDOS` (delegation: `G-DNS-CERTIFICATE`) | _(pending — first deployment)_ |                       |          |
| Edge rate limits under load (WAF thresholds, replica ceiling and budgets) | `infra/modules/edge/main.tf`; `infra/modules/containers/main.tf` | `G-EDGE-REPLICA-BUDGETS`, `G-LOAD-I5`               | _(pending — first deployment)_ |                       |          |

## API key storage at rest (`@better-auth/api-key`)

Checked against the installed source of `@better-auth/api-key@1.7.16`
(`node_modules/.pnpm/@better-auth+api-key@1.7.16_*/node_modules/@better-auth/api-key/dist/index.mjs`),
not the documentation site.

- **Algorithm**: unsalted, unpeppered SHA-256 of the UTF-8 key, encoded as
  base64url without padding. `defaultKeyHasher` (L2312-L2315) calls
  `createHash("SHA-256")` from `@better-auth/utils/hash`.
- **Where it applies**: the hash is stored in the `key` column at creation
  (L808) and recomputed to look the key up on verification (L1625). The
  plaintext key is returned once and never stored.
- **Not configurable**: the only option is `disableKeyHashing` (L2333), which
  stores the plaintext key. It must never be enabled. There is no salt, pepper
  or custom hasher option.
- **Key material**: `defaultKeyGenerator` (L2360-L2363) draws
  `defaultKeyLength` (64) characters from `a-z` and `A-Z` with
  `generateRandomString` from `better-auth/crypto`, about 365 bits of entropy,
  plus an optional prefix.
- **Also stored in plaintext**: the first 6 characters of the key (`start`,
  L2347-L2350, on by default). Set `startingCharactersConfig.shouldStore` to
  `false` unless the UI needs it.

**SEC05 verdict**: meets it for high-entropy random secrets. A fast unsalted
hash is acceptable there because the key is not a human-chosen password, so
dictionary and brute-force attacks are infeasible and rainbow tables cannot
cover a 365-bit space. A slow password hash (Argon2id, bcrypt) is required
only for low-entropy secrets such as user passwords. Conditions:
`disableKeyHashing` stays `false`, `customKeyGenerator` is not used to shorten
the key, and `defaultKeyLength` is not lowered. Re-verify on every upgrade of
this package.

## Azure credentials (`@azure/identity`)

Adopted by `048-production-hardening` (task 1.2, design D13, Resolved decision
Q13) as a direct dependency of `@tayzu/api`, pinned exactly to `4.14.1`
(published 2026-10-29). Reviewed on 2026-11-27. `048` adopted it for email
delivery through Azure Communication Services; `050` (group 3, Q26) removed
that use with the ACS adapter. It stays only for the orphan-marker check job
(`046` design D19), which reads the Log Analytics query API through its
managed identity:

- **Age (`003` Q43)**: `@azure/identity` `^7.1.0`/`^5.5.0` ranges resolved
  `@azure/msal-node` 7.2.3, `@azure/msal-browser` 5.30.0 and
  `@azure/msal-common` 16.17.0, all published 2026-11-18, under 14 days old.
  Root pnpm overrides pin them to `7.2.2`, `5.29.1` and `16.16.2` (published
  2026-11-12), the latest releases at least 14 days old. Remove the overrides
  when Dependabot proposes a newer `@azure/identity`.
- **License**: MIT for `@azure/identity` and the 29 transitive packages it adds,
  except `buffer-equal-constant-time` (BSD-3-Clause) and
  `ecdsa-sig-formatter` (Apache-2.0), both on the allowlist:

  | Package                      | Version | License      |
  | ---------------------------- | ------- | ------------ |
  | `@azure/core-process`        | 1.0.0   | MIT          |
  | `@azure/msal-browser`        | 5.29.1  | MIT          |
  | `@azure/msal-common`         | 16.16.2 | MIT          |
  | `@azure/msal-node`           | 7.2.2   | MIT          |
  | `buffer-equal-constant-time` | 1.0.1   | BSD-3-Clause |
  | `bundle-name`                | 4.1.1   | MIT          |
  | `default-browser`            | 5.5.1   | MIT          |
  | `default-browser-id`         | 5.0.1   | MIT          |
  | `define-lazy-prop`           | 3.0.0   | MIT          |
  | `ecdsa-sig-formatter`        | 1.0.11  | Apache-2.0   |
  | `is-docker`                  | 3.0.0   | MIT          |
  | `is-in-ssh`                  | 1.0.0   | MIT          |
  | `is-inside-container`        | 1.0.0   | MIT          |
  | `is-wsl`                     | 3.1.1   | MIT          |
  | `jsonwebtoken`               | 9.0.3   | MIT          |
  | `jwa`                        | 2.0.1   | MIT          |
  | `jws`                        | 4.0.1   | MIT          |
  | `lodash.includes`            | 4.3.0   | MIT          |
  | `lodash.isboolean`           | 3.0.3   | MIT          |
  | `lodash.isinteger`           | 4.0.4   | MIT          |
  | `lodash.isnumber`            | 3.0.3   | MIT          |
  | `lodash.isplainobject`       | 4.0.6   | MIT          |
  | `lodash.isstring`            | 4.0.1   | MIT          |
  | `lodash.once`                | 4.1.1   | MIT          |
  | `open`                       | 11.0.4  | MIT          |
  | `powershell-utils`           | 0.2.1   | MIT          |
  | `run-applescript`            | 7.1.0   | MIT          |
  | `safe-buffer`                | 5.2.1   | MIT          |
  | `wsl-utils`                  | 1.0.1   | MIT          |

- **Install scripts (`allowBuilds`)**: none of the 30 packages declares a
  `preinstall`, `install` or `postinstall` script (read from the npm registry
  metadata). `allowBuilds` in `pnpm-workspace.yaml` is unchanged.
- **SBOM review**: the SPDX SBOM of `scripts/ci/syft.sh` lists the new
  packages at the versions above.
- **Advisories**: `pnpm audit --prod --audit-level=high` reports nothing. The
  low and moderate advisories it lists are older ones, in `fastify`,
  `fast-uri`, `ip-address` and `@vitest/mocker`, and none of them is in these
  packages.
- **Runtime notes**: Tayzu builds only `ManagedIdentityCredential`, in the
  orphan-marker check job. `open` and the browser
  packages serve the interactive browser credentials, which Tayzu never
  constructs. `@azure/msal-node` brings `jsonwebtoken` for client-assertion
  credentials, which Tayzu does not use either.

## SMTP submission (`nodemailer`, `smtp-server`)

Adopted by `050-email-provider-migration` (task 1.2, design D2, Q1, Q4) for
outbound email through a provider-neutral SMTP relay. Both are exact pins in
`packages/auth/package.json`, reviewed on 2026-12-21:

| Package       | Version | Kind        | Published    | License | Dependencies                             |
| ------------- | ------- | ----------- | ------------ | ------- | ---------------------------------------- |
| `nodemailer`  | 10.6.3  | runtime     | 2026-12-02   | MIT-0   | none                                     |
| `smtp-server` | 3.21.9  | development | 2026-12-02   | MIT-0   | `nodemailer` 10.6.3, `punycode.js` 2.3.1 |
| `punycode.js` | 2.3.1   | development | (transitive) | MIT     | none                                     |

- **Age**: both releases are 19 days old on the day of the pin, above the
  14-day rule.
- **Single copy**: `smtp-server` depends on exactly `nodemailer` 10.6.3, so
  the lock file holds one `nodemailer` copy.
- **Install scripts (`allowBuilds`)**: none of the three packages declares a
  `preinstall`, `install` or `postinstall` script. `nodemailer` and
  `smtp-server` declare only `prepare` (`npm run build`), which pnpm never
  runs for a registry tarball. `allowBuilds` in `pnpm-workspace.yaml` is
  unchanged.
- **Advisories**: `pnpm audit` reports no advisory for any of the three
  packages.
- **Steward**: the Nodemailer project, which maintains both packages.
- **Runtime notes**: `nodemailer` ships its own types. `smtp-server` is
  development-only: it is the loopback test relay of design D10 and is never
  in the production image.
- **Exit path**: the adapter speaks standard SMTP submission (RFC 6409) behind
  the `EmailSender` port. Replacing `nodemailer` means another SMTP client
  behind the same port, with no relay or configuration change.

## TOTP check of the reset confirmation (`@better-auth/utils`)

Adopted by `044-password-reset-and-account-recovery` (task 1.2, design D6,
resolved decision Q18) as a direct dependency of `@tayzu/auth`, pinned exactly,
first to `0.4.2` and since 2026-12-22 to `0.5.1`. Reason: "TOTP check of the reset confirmation (044 D6)". The
confirm route verifies a TOTP code with `createOTP` from
`@better-auth/utils/otp`, the same call the installed Better Auth two-factor
plugin makes, instead of a hand-written RFC 6238 implementation.

- **Already locked**: `0.5.1` is the version Better Auth 1.7.16 and its adapters
  resolve, as `0.4.2` was for 1.7.6 and 1.7.7. Making it direct adds one importer entry to
  `pnpm-lock.yaml` and no new package.
- **License**: MIT, on the allowlist.
- **Install scripts (`allowBuilds`)**: none; `allowBuilds` in
  `pnpm-workspace.yaml` is unchanged.
- **Advisories**: `pnpm audit --prod --audit-level=high` reports none.
- **Upgrades**: a drift test (044 design D6) compares this verifier with the
  installed Better Auth endpoint, so a Better Auth upgrade cannot silently
  change one side. Keep this pin in step with the version Better Auth locks.

## jq (`jq-wasm`)

`@tayzu/integrations` evaluates the jq expressions of a mapping with `jq-wasm` 3.0.0-jq-1.8.2
([ADR-0012](../adr/0012-jq-instead-of-jsonata.md), `004` design D3 and D4). Pinned, because its version names
the jq that it holds.

- **License**: MIT, and jq itself is MIT. No dependencies, no install script, no native binary: jq 1.8.2 compiled
  to WebAssembly.
- **Released** on 2026-07-05. jq 1.8.2 fixes GHSA-cfh2-vwfq-qfmm, GHSA-7q7g-mrq3-phxr, GHSA-rmpv-jgvr-wpr9 and
  GHSA-mg96-6h3q-g846, which affect 1.8.1 and earlier.
- **Advisories of jq do not reach `pnpm audit`**, which only knows the package. Each quarterly review also reads
  <https://github.com/jqlang/jq/security/advisories>.
- **Containment is ours**, not the package's: a worker thread with a limit of time and of output, and a list of
  functions that a mapping cannot use.

## Web app dependencies (`003-catalog-ui-core`)

Adopted by `003-catalog-ui-core` (tasks 2.1, 2.3 and 2.4, design D3) for
`@tayzu/web` and the root lint configuration, and reviewed in task 2.2 on
2026-11-19. Every version is pinned exactly, each the latest release published
at least 14 days earlier (`003` Q43). Libraries that ship in the bundle are
`dependencies` of `@tayzu/web`, so `pnpm audit --prod` covers them; build, lint
and test tools are `devDependencies`. The root `vite` was re-pinned exactly to
8.3.5 by task 2.1, because `^8.3.3` had resolved to 8.3.8, under 14 days old
(`003` Q45), and to 8.3.7 on 2026-12-22 by a [security update](#security-updates).

### Direct packages

Rows marked _planned_ are not installed yet. They carry the version design D3
pins and are re-checked (license, install scripts, lockfile diff, SBOM and
audit) by the task that installs them, which then drops the mark.

| Package                                                      | Version  | License    | Kind           | Added by |
| ------------------------------------------------------------ | -------- | ---------- | -------------- | -------- |
| `react`, `react-dom`                                         | 19.3.1   | MIT        | runtime        | 2.1      |
| `@tanstack/react-query`                                      | 5.106.0  | MIT        | runtime        | 2.1      |
| `@tanstack/react-router`                                     | 1.170.46 | MIT        | runtime        | 2.1      |
| `zustand`                                                    | 5.0.16   | MIT        | runtime        | 2.1      |
| `react-hook-form`                                            | 7.91.0   | MIT        | runtime        | 2.1      |
| `@hookform/resolvers`                                        | 7.0.2    | MIT        | runtime        | 2.1      |
| `yaml`                                                       | 2.9.1    | ISC        | runtime        | `004` D3 |
| `zod`                                                        | 4.6.7    | MIT        | runtime        | 2.1      |
| `i18next`                                                    | 26.7.1   | MIT        | runtime        | 2.1      |
| `react-i18next`                                              | 17.1.12  | MIT        | runtime        | 2.1      |
| `@orpc/client`, `@orpc/openapi-client`                       | 1.15.4   | MIT        | runtime        | 2.1      |
| `@radix-ui/react-dialog`, `-popover`                         | 1.3.1    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-dropdown-menu`                              | 2.2.1    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-tabs`                                       | 1.2.1    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-select`                                     | 2.4.1    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-label`                                      | 2.1.17   | MIT        | runtime        | 2.1      |
| `@radix-ui/react-slot`                                       | 1.5.0    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-tooltip`                                    | 1.4.1    | MIT        | runtime        | 2.1      |
| `@radix-ui/react-separator`                                  | 1.2.0    | MIT        | runtime        | 2.1      |
| `class-variance-authority`                                   | 0.7.1    | Apache-2.0 | runtime        | 2.1      |
| `clsx`                                                       | 2.1.1    | MIT        | runtime        | 2.1      |
| `tailwind-merge`                                             | 3.7.0    | MIT        | runtime        | 2.1      |
| `lucide-react`                                               | 1.68.0   | ISC        | runtime        | 2.1      |
| `cmdk`                                                       | 1.1.1    | MIT        | runtime        | 2.1      |
| `react-markdown`                                             | 10.1.0   | MIT        | runtime        | 2.1      |
| `qrcode.react`                                               | 4.2.0    | ISC        | runtime        | 2.1      |
| `get-nonce`                                                  | 1.0.1    | MIT        | runtime        | 2.1      |
| `tailwindcss`, `@tailwindcss/vite`                           | 4.3.4    | MIT        | build          | 2.1      |
| `tw-animate-css`                                             | 1.4.0    | MIT        | build          | 2.1      |
| `@vitejs/plugin-react`                                       | 6.2.1    | MIT        | build          | 2.1      |
| `@types/react`, `@types/react-dom`                           | 19.3.0   | MIT        | build          | 2.1      |
| `eslint-plugin-react-hooks` (root)                           | 7.1.1    | MIT        | lint           | 2.3      |
| `eslint-plugin-jsx-a11y` (root)                              | 6.10.2   | MIT        | lint           | 2.3      |
| `@testing-library/react`                                     | 16.3.3   | MIT        | test           | 2.4      |
| `@testing-library/dom`                                       | 10.4.2   | MIT        | test           | 2.4      |
| `@testing-library/user-event`                                | 14.6.8   | MIT        | test           | 2.4      |
| `@testing-library/jest-dom`                                  | 7.0.1    | MIT        | test           | 2.4      |
| `jsdom`                                                      | 30.1.3   | MIT        | test           | 2.4      |
| `@fastify/static` (in `@tayzu/api`)                          | 10.1.10  | MIT        | server runtime | 4.2      |
| `@playwright/test` (with `playwright` and `playwright-core`) | 1.63.0   | Apache-2.0 | test           | 10.1     |
| `@axe-core/playwright`                                       | 4.14.0   | MPL-2.0    | test           | 10.1     |

The planned rows were read from the npm registry metadata: none declares a
`preinstall`, `install` or `postinstall` script. `@axe-core/playwright` 4.14.0
depends on `axe-core` `~4.14.0`; a root pnpm override pins `axe-core` to
4.14.0 for it and for `eslint-plugin-jsx-a11y` (4.14.1 was under the 14-day
age of Q43 when task 10.1 installed these), and declares `playwright-core

> =1.0.0`as a peer, which is why`pnpm why playwright-core`must show 1.63.0
only.`@fastify/static`10.1.10 depends on`glob` `^14`, whose license is
> BlueOak-1.0.0 (see the next table); task 4.2 records it.

`@fastify/static` 10.1.10 was published on 2026-11-04, 16 days before task 4.2
(Q43; 10.1.11 and 10.1.12 are under 14 days old). It declares no peer dependency;
its `fastify-plugin` guard requires `fastify` `5.x`, which the locked 5.12.5
satisfies. Its lockfile diff adds 17 package versions, all MIT or ISC apart
from the BlueOak-1.0.0 `glob` family in the next table: `@fastify/send` 4.2.1,
`@fastify/accept-negotiator` 2.1.2, `content-disposition` 3.1.0, `mime` 3.0.0,
`http-errors` 2.0.1 (with `depd`, `inherits`, `setprototypeof`, `statuses` and
`toidentifier`), `escape-html` 1.0.3, and `glob` 14.0.6 with `minimatch` 11.0.9,
`@isaacs/nonrecursive-glob-match` 1.1.0, `path-scurry` 3.0.0 and `minipass`
7.1.3. `path-scurry` reuses the locked `lru-cache` 11.5.3. None declares a
`preinstall`, `install` or `postinstall` script.

### Notable transitive packages

The lockfile diff of tasks 2.1, 2.3 and 2.4 adds 356 package versions, every
one a package above or a transitive dependency of one (checked by walking the
lockfile graph from the direct packages). The other changed entries are 12
existing packages re-keyed by new peers and the root `vite` moving from 8.3.8
to 8.3.5. Every license not named below is on the allowlist. The notable
families:

- **unified and remark**, under `react-markdown`: `unified` 11.0.5,
  `remark-parse` 11.0.0, `remark-rehype` 11.1.2, the `mdast-util-*`,
  `hast-util-*` and `unist-util-*` packages, `vfile` 6.0.3 and
  `hast-util-to-jsx-runtime` 2.3.7, all MIT apart from
  `@ungap/structured-clone` (ISC). The `micromark` parser was
  already locked through `markdownlint`. No `rehype-raw` is installed, so raw
  HTML is never parsed (design D13).
- **Radix internals and floating-ui**, under the Radix primitives and `cmdk`:
  `@radix-ui/react-primitive`, `-presence`, `-portal`, `-dismissable-layer`,
  `-focus-scope`, `-popper`, `-menu`, `-roving-focus`, `-collection` and their
  hooks; `@floating-ui/core`, `@floating-ui/dom`, `@floating-ui/react-dom` and
  `@floating-ui/utils` (positioning); and the scroll lock that reads
  `get-nonce` (`react-remove-scroll`, `react-remove-scroll-bar`,
  `react-style-singleton`, `use-sidecar`, `use-callback-ref`, `aria-hidden`).
  All MIT.
- **Tailwind oxide and lightningcss**, under `@tailwindcss/vite`:
  `@tailwindcss/node` and `@tailwindcss/oxide` 4.3.4 (MIT), the Rust engine,
  with one prebuilt `@tailwindcss/oxide-<platform>` optional package per
  platform (MIT; pnpm installs the host's and the `wasm32-wasi` fallback), and
  `lightningcss` 1.33.0 with its `lightningcss-<platform>` binaries
  (MPL-2.0, see below), which Vite 8 already locked.
- **`axe-core`** 4.14.0 (MPL-2.0, pinned by a root override, task 10.1), pulled in by `eslint-plugin-jsx-a11y`, with
  its lint helpers (`aria-query`, `axobject-query`, `jsx-ast-utils`,
  `language-tags` and the `es-abstract` shim family), all on the allowlist
  apart from `axe-core`.
- **Babel**, under `eslint-plugin-react-hooks` 7 (`@babel/core` 7.29.13 and
  its helpers, MIT, with `browserslist` and `caniuse-lite`), which parses
  components for the React Compiler rules at lint time only.
- **jsdom's CSS and WHATWG packages** (`@asamuzakjp/*`, `@csstools/*`,
  `css-tree`, `parse5`, `whatwg-url`, `tough-cookie`, `undici`), test only,
  with the MIT-0 and BlueOak-1.0.0 exceptions below.

### Licenses outside the allowlist

`pnpm licenses list --json` over the installed tree finds these licenses
outside the allowlist among the packages the review covers:

| Package                                                                           | Version                             | License       | Path                                                                           | Ships?                                                                                               | Status                                                        |
| --------------------------------------------------------------------------------- | ----------------------------------- | ------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `axe-core`                                                                        | 4.14.0                              | MPL-2.0       | `eslint-plugin-jsx-a11y`                                                       | No, lint only                                                                                        | Accepted, test-only and lint-only MPL-2.0 (`003` Q26 and Q40) |
| `@axe-core/playwright` (and its `axe-core`)                                       | 4.14.0                              | MPL-2.0       | direct, task 10.1                                                              | No, e2e only                                                                                         | Accepted, test-only MPL-2.0 (`003` Q26)                       |
| `lightningcss`, `lightningcss-<platform>`                                         | 1.33.0                              | MPL-2.0       | `vite`, `@tailwindcss/node`                                                    | No, it compiles CSS at build time; locked since Vite 8, before `003`                                 | Accepted, `003` Q50                                           |
| `isbot`                                                                           | 5.2.3                               | Unlicense     | `@tanstack/react-router` (a production dependency)                             | No: only the router's server-rendering entry imports it, and the client build never loads that entry | Accepted, `003` Q50                                           |
| `caniuse-lite`                                                                    | 1.0.30001826                        | CC-BY-4.0     | `browserslist`, under Babel in `eslint-plugin-react-hooks`                     | No, lint only (browser data)                                                                         | Accepted, `003` Q50                                           |
| `graceful-fs`                                                                     | 4.2.12                              | BlueOak-1.0.0 | `enhanced-resolve`, under `@tailwindcss/node`                                  | No, build only                                                                                       | Accepted, `003` Q50                                           |
| `lru-cache`                                                                       | 11.5.3                              | BlueOak-1.0.0 | `@asamuzakjp/css-color`, under `jsdom`; `path-scurry`, under `@fastify/static` | Yes, in the API image (task 4.2)                                                                     | Accepted, `003` Q50                                           |
| `glob`, `minimatch`, `path-scurry`, `minipass`, `@isaacs/nonrecursive-glob-match` | 14.0.6, 11.0.9, 3.0.0, 7.1.3, 1.1.0 | BlueOak-1.0.0 | `@fastify/static` (a production dependency of `@tayzu/api`)                    | Yes, in the API image: `glob` lists the asset files once at startup                                  | Accepted, `003` Q50                                           |
| `@csstools/color-helpers`, `@csstools/css-syntax-patches-for-csstree`             | 6.1.3, 1.1.17                       | MIT-0         | `@asamuzakjp/css-color`, under `jsdom`                                         | No, test only                                                                                        | Accepted, `003` Q50                                           |

MIT-0, BlueOak-1.0.0 and the Unlicense are OSI-approved permissive licenses;
CC-BY-4.0 is a data license that asks for attribution. None is in the "flag
for review" list. The lockfile already held BlueOak-1.0.0 (`minimatch` 10.2.6,
under ESLint) and PSF-2.0 (`argparse` 3.0.2, under `markdownlint-cli2`) before
`003`.

### Install scripts and `allowBuilds`

No `allowBuilds` entry was needed, and `pnpm-workspace.yaml` is unchanged:
`pnpm install` reports no ignored build script.

- None of the added packages declares a `preinstall`, `install` or
  `postinstall` script.
- `@hookform/resolvers`, `aria-hidden`, `enhanced-resolve`, `i18next`,
  `inline-style-parser`, `isbot`, `jsdom`, `lru-cache`, `react-hook-form`,
  `react-i18next`, `style-to-object`, `undici`, `whatwg-url` and
  `zod-validation-error` declare only `prepare`, which pnpm never runs for a
  registry tarball.
- `@tailwindcss/oxide` and `lightningcss` ship their native code prebuilt, as
  per-platform optional packages selected by `os` and `cpu`, so nothing is
  compiled or downloaded at install time.

### shadcn/ui CLI output (`003` Q44)

shadcn/ui is not a dependency (ADR-0007). Task 2.1 ran the CLI as
`npx shadcn@4.23.0`, never installed, against the default public registry
(`https://ui.shadcn.com/r`, style `radix-nova`, base color `neutral`, Lucide
icons); `components.json` names no other registry (`"registries": {}`). It
copied `alert`, `button`, `command`, `dialog`, `dropdown-menu`, `input`,
`label`, `table`, `tabs` and `tooltip`, plus `input-group` and `textarea` as
registry dependencies of `command`.

The output was adapted as `003` Q44 decided, and `apps/web/CLAUDE.md` makes
the same adaptation the rule for every later `shadcn add`:

- The CLI's additions that design D3 does not name were removed: the
  `@fontsource-variable/geist` web font, the monolithic `radix-ui` package,
  the `cn` package and the `shadcn` package (for `shadcn/tailwind.css`). None
  of them is in the lockfile.
- The copied source imports the individual `@radix-ui/react-*` packages (the
  same API; `radix-ui` 1.8.1 depends on exactly D3's primitive versions), `cn`
  from `@/lib/utils` on `clsx` and `tailwind-merge`, and the system font
  stack. The custom variants and the `no-scrollbar` utility of
  `shadcn/tailwind.css` are copied into `src/index.css` with its MIT notice.
- Every remaining dependency is pinned to D3's exact version, and the lockfile
  diff adds only D3 packages and their transitive dependencies (above).

### Single copies

- `pnpm why get-nonce`: one version, 1.0.1, shared by the Radix scroll lock
  of `dialog`, `dropdown-menu`, `popover` and `select`.
- `pnpm why playwright-core`: one version, 1.63.0, shared by
  `@playwright/test` and `@axe-core/playwright` (task 10.1). Dependabot never bumps either (above).

### SBOM and advisories

- **SBOM**: the SPDX SBOM of `scripts/ci/syft.sh` lists every direct package
  above at its pinned version and all 356 added package versions.
- **`pnpm audit --prod --audit-level=high`**: nothing at high or above, apart
  from the existing `picomatch` waiver (GHSA-fc5q-39xc-vjpf). No advisory of
  any severity names a package that `003` added.
- **`pnpm audit --audit-level=critical`**: no critical advisory. Two high
  advisories in `markdown-it` 15.0.1, under `markdownlint-cli2` (a root dev
  dependency that predates `003`), are reported and tracked under the fix SLA.

## Bundled data: common-password denylist

The password policy (`043` task 8.1, design Resolved decisions Q22 and Q132)
refuses passwords on a bundled common-password denylist, with no external
call and no new dependency. The list is data, not a dependency, so its
provenance is recorded here.

- **File**: `packages/auth/src/identity/common-passwords.ts`, 502 entries.
  It is generated once, never edited by hand, and changed only by a reviewed
  pull request that updates its header and this section.
- **Source**: SecLists,
  `Passwords/Common-Credentials/Pwdb_top-1000000.txt` at commit
  `27c08068f849227f2fc1c8f7f00afae365957b96` (file SHA-256
  `e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8`).
- **License**: MIT (Copyright (c) 2018 Daniel Miessler). The copyright and
  permission notice are reproduced in the file header, as the license
  requires.
- **Derivation**:
  1. Decode hashcat `$HEX[...]` entries as UTF-8.
  2. NFC-normalize every entry.
  3. Keep only entries of 20 to 128 code points made solely of printable ASCII
     (U+0020-U+007E). Shorter entries are already refused by the length rule;
     the few non-ASCII entries are mis-encoded text.
  4. Lower-case, de-duplicate and sort.
- **Matching**: exact, against the candidate after NFC normalization and
  lower-casing. The breached-password check (Q23) remains the main control;
  this list is the offline layer.

## Infrastructure and CI tools (`046`)

Pinned by `046-azure-deployment-and-first-release` (task 1.2, design D1 to D10
and D17) for the IaC checks, the image build, the image scan and the
telemetry collector. Reviewed on 2026-12-04. Each pin is the latest release
published at least 14 days earlier, that is on or before 2026-11-20 (`003`
Q43), checked against the project's published security advisories. The
distroless runtime and Cerbos pins were re-reviewed on 2026-12-06 (task 2.7,
after the first image scan), on the same rule: on or before 2026-11-22. Cerbos
was re-reviewed again on 2026-12-07, when 0.58.0 (2026-11-23) became eligible
(`046` Q64). None of
these tools is in the npm graph, so `pnpm audit` does not see them: each runs
from an image pinned by digest or from a release binary verified by SHA-256
before it runs, the way `scripts/ci/gitleaks.sh` does. No third-party wrapper
action is used (`046` Q24).

| Tool                                                                                                              | Version or digest                                                          | Published                                                                                                                                                      | Publisher                                                                 | License                                | Advisory check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | How CI runs it                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenTofu                                                                                                          | 1.13.9                                                                     | 2026-11-05                                                                                                                                                     | OpenTofu (Linux Foundation)                                               | MPL-2.0                                | 1.13.10 (2026-11-23, Go GO-2026-6859) and 1.13.11 (2026-11-30, GHSA-fcgm-g35j-h6rw, high, SSH `bastion_host_key` ignored) are under 14 days old. GHSA-fcgm-g35j-h6rw affects only provisioner `connection` blocks with a bastion host, which Tayzu does not use                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Release binary, SHA-256 from `tofu_1.13.9_SHA256SUMS`, in `scripts/ci/infra-check.sh` (`infra` job, task 1.4)                                                                                                    |
| `hashicorp/azurerm` provider                                                                                      | 5.14.0                                                                     | 2026-11-13                                                                                                                                                     | HashiCorp (mirrored by the OpenTofu registry)                             | MPL-2.0                                | No published advisory in the provider's repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Committed `infra/.terraform.lock.hcl` with the hashes of every CI platform (task 1.4)                                                                                                                            |
| `azure/azapi` provider                                                                                            | 2.14.0                                                                     | 2026-11-17                                                                                                                                                     | Microsoft (Azure)                                                         | MPL-2.0                                | No published advisory in the provider's repository                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Committed `infra/.terraform.lock.hcl` (task 1.4)                                                                                                                                                                 |
| TFLint                                                                                                            | 0.66.0                                                                     | 2026-11-08                                                                                                                                                     | terraform-linters                                                         | MPL-2.0                                | No published advisory; the Go security fix of 0.65.0 (Go 1.26.10) is included                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Release binary, SHA-256 from `checksums.txt`, in `infra-check.sh`                                                                                                                                                |
| `tflint-ruleset-azurerm`                                                                                          | 0.33.0                                                                     | 2026-10-25                                                                                                                                                     | terraform-linters                                                         | MPL-2.0                                | No published advisory; 0.33.0 builds with Go 1.27.3 and handles the resources removed in `azurerm` 5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Plugin binary, SHA-256 from `checksums.txt`, placed in `TFLINT_PLUGIN_DIR` (no `tflint --init` download, N15)                                                                                                    |
| Checkov                                                                                                           | 3.4.6, `bridgecrew/checkov@sha256:b4b7e9d4…4571bff`                        | 2026-11-19 (PyPI and Docker Hub; image created 2026-11-19)                                                                                                     | Bridgecrew / Prisma Cloud (Palo Alto Networks)                            | Apache-2.0                             | The repository shows no published security advisory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Image by digest (`scripts/ci/Dockerfile.images`, stage `checkov`) in `infra-check.sh` and the Checkov policy tests                                                                                               |
| Grype (image vulnerability scanner, `046` Q48)                                                                    | 0.122.1                                                                    | 2026-11-18                                                                                                                                                     | Anchore                                                                   | Apache-2.0                             | The only advisory, GHSA-6gxw-85q2-q646 (high), affects versions below 0.104.1; 0.122.0 and 0.121.x remediated dependency CVEs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Release binary, SHA-256 from `grype_0.122.1_checksums.txt`, in `scripts/ci/image-scan.sh` over each image's SBOM (`image` job, 2.6 and 2.7)                                                                      |
| OTel Collector contrib                                                                                            | 0.165.0, `otel/opentelemetry-collector-contrib@sha256:e40d61f1…e618cea`    | 2026-11-07 (image created 2026-11-07)                                                                                                                          | OpenTelemetry (CNCF)                                                      | Apache-2.0                             | The 2026 contrib advisories concern components Tayzu does not use (OpAMP Supervisor GHSA-c35f-chp7-9chr, the YANG gRPC receiver GHSA-6qvg-78vr-vgm7, the Sentry exporter, the GitHub and Prometheus receivers, the OIDC extension); GHSA-pjv4-3c63-699f (`azure_auth` server side) affects 0.124.0 to 0.150.0 only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Image by digest (`scripts/ci/Dockerfile.images`, stage `otel-collector`) in the collector test (group 3), and the `config/otel-collector/Dockerfile` base of the collector app's image                           |
| Collector component: `otlp` receiver (`receiver/otlpreceiver`)                                                    | 0.165.0, in the image above; stability **stable** (traces, metrics, logs)  | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector core, built into the contrib distribution | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: OTLP/HTTP on `0.0.0.0:4318`, the receiver of every pipeline and of the self-metrics reader; the collector test (group 3)                                                    |
| Collector component: `memory_limiter` processor (`processor/memorylimiterprocessor`)                              | 0.165.0, in the image above; stability **beta** (traces, metrics, logs)    | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector core, built into the contrib distribution | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: first processor of every pipeline (80 % limit, 25 % spike)                                                                                                                  |
| Collector component: `transform` processor (`processor/transformprocessor`)                                       | 0.165.0, in the image above; stability **beta** (traces, metrics, logs)    | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: `transform/strip_error_text`, traces pipeline (Q43); `transform/event_name`, logs pipeline (Q95); ADR-0030                                                                  |
| Collector component: `filter` processor (`processor/filterprocessor`)                                             | 0.165.0, in the image above; stability **alpha** (traces, metrics, logs)   | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: `filter/drop_exception_events`, traces pipeline, span events only (Q43, ADR-0030)                                                                                           |
| Collector component: `attributes` processor (`processor/attributesprocessor`)                                     | 0.165.0, in the image above; stability **beta** (traces, metrics, logs)    | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: `attributes/remove_client_address_and_query`, traces pipeline (G1, ADR-0030)                                                                                                |
| Collector component: `batch` processor (`processor/batchprocessor`)                                               | 0.165.0, in the image above; stability **beta** (traces, metrics, logs)    | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector core, built into the contrib distribution | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: last processor of every pipeline                                                                                                                                            |
| Collector component: `azure_monitor` exporter (`exporter/azuremonitorexporter`; type renamed from `azuremonitor`) | 0.165.0, in the image above; stability **beta** (traces, metrics, logs)    | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: the exporter of every pipeline, with `sending_queue` on `file_storage`, `spaneventsenabled` and `azure_auth` (Q56, Q65, Q66); replaced by the overlay in the collector test |
| Collector component: `file_storage` extension (`extension/storage/filestorage`)                                   | 0.165.0, in the image above; stability **beta**                            | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | See the image row; no advisory named there affects this component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `config/otel-collector/config.yaml`: the exporter queue's persistent storage (Q44, Q56); started by the collector test                                                                                           |
| Collector component: `azure_auth` extension (`extension/azureauthextension`; type renamed from `azureauth`)       | 0.165.0, in the image above; stability **beta**                            | With the image, 2026-11-07                                                                                                                                     | OpenTelemetry (CNCF), collector contrib                                   | Apache-2.0                             | GHSA-pjv4-3c63-699f (the `server` side) affects 0.124.0 to 0.150.0 only; Tayzu uses the client side only, with no `server` block                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `config/otel-collector/config.yaml`: the exporter's authenticator, managed identity only (Q65); not started by the collector test, which needs no Azure                                                          |
| Node 22 build image                                                                                               | `node:22.23.5-trixie-slim@sha256:68c76cfa…db042b64`                        | Node 22.23.5: 2026-11-11 (security release); digest 2026-11-11                                                                                                 | Docker Official Images / Node.js                                          | MIT (Node.js); Debian package licenses | 22.23.5 is the latest 22.x on `nodejs.org`; the image is scanned by Grype in the `image` job                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Build stage of the root `Dockerfile`, `FROM` by digest (task 2.1)                                                                                                                                                |
| Distroless Node 22 runtime image                                                                                  | `gcr.io/distroless/nodejs22-debian13:nonroot@sha256:df9874dc…04275b21dab1` | digest uploaded 2026-12-05, eligible 2026-12-19 (Node v22.23.5, libssl3t64 3.5.10-1~deb13u1; image `created` is the epoch, distroless builds are reproducible) | Google (GoogleContainerTools/distroless)                                  | Apache-2.0; Debian package licenses    | Scanned by Grype in the `image` job. Moved from `39c66687…abb45b501` (2026-11-12) by task 2.7: it carries libc6 2.41-12+deb13u5 (fixes CVE-2026-19499 and CVE-2026-5435) and libssl3t64 3.5.9-1~deb13u1. The libssl3t64 fix of 3.5.10-1~deb13u1 is only in `df9874dc…` (uploaded 2026-12-05), under 14 days old. `nodejs22-debian12` is deprecated (tags `deprecated-public-image-*`, last push 2026-02-14), so the Debian 13 image is used                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Runtime stage of the root `Dockerfile`, `FROM` by digest (task 2.1)                                                                                                                                              |
| Cerbos engine (`046` D7 sidecar base; CI, `compose.yaml`, the dev script and `policy:compile`)                    | 0.58.0, `ghcr.io/cerbos/cerbos:0.58.0@sha256:ef8fcc8b…ad09322b4`           | 2026-11-23 (image created 2026-11-23 10:31 UTC; eligible 2026-12-07)                                                                                           | Cerbos (Zenauth Ltd)                                                      | Apache-2.0                             | Moved from 0.55.0 (`4b9d3b58…7f432515`, 2026-08-13) to 0.57.0 (`e5e3b150…eaff300`, 2026-10-23), then to 0.58.0 on 2026-12-07, by task 2.7 (`046` Q64). 0.58.0 is built with Go 1.27.4, `golang.org/x/net` v0.63.0, `x/crypto` v0.59.0, `x/text` v0.44.0, `grpc` v1.85.0, `go-jose/v4` v4.1.6 and `klauspost/compress` v1.20.4, which clears the two 0.57.0 image-scan findings (`go-jose/v4` 4.1.5 GHSA-mgcc-cww5-fp2q, `x/net` 0.61.0 GO-2026-6860). Release notes 0.56.0, 0.57.0 and 0.58.0 reviewed: no removed or renamed key that Tayzu sets (`server`, `storage.disk`, `engine.strictEvaluation`, `audit` with the `local` and `file` backends, `telemetry.disabled`), and no breaking change. 0.58.0 evaluation fixes against what Tayzu uses: the scope fall-through, lenient scope search and role-policy-scope schema fixes do not apply (no scopes, no schemas); the role-policy parent-role fixes do not apply (`policies/role_policies/` declares no `parentRoles` and one `default` version per role); the principal-policy-version fix does not apply (no principal policies); derived roles are unchanged; the query-plan fix for `policyVersion` conditions does not apply (no policy reads `policyVersion`), and the new empty matched scope in `PlanResources` is not read by `plan-filter.ts`, which maps only the plan kind and filter; `has()` is unchanged, and the new `hasAll`, `hasAny`, `hasExactly`, `hasOnly`, `json.parse` and `yaml.*` CEL functions and the `pathHasPrefix` fix are unused. `policy:compile` passes 830/830 on 0.58.0. The `rolePolicy.version is not specified` warning for `admin` and `member` is logged by 0.57.0 too | Image by digest: the `config/cerbos/Dockerfile` base, `docker run` in `ci.yml`, `compose.yaml`, `scripts/dev/start-cerbos.sh` and `scripts/policy-compile.sh`                                                    |

The full digests are:

```dockerfile
FROM bridgecrew/checkov:3.4.6@sha256:b4b7e9d419ddb9ae7a257678ee39cb5d9e5569f604723297dd9cec7fd4571bff AS checkov
FROM otel/opentelemetry-collector-contrib:0.165.0@sha256:e40d61f10c9a617cca1ffd1be4d7e2b3a4b0f0001798ff07e58cabe82e618cea AS otel-collector
FROM node:22.23.5-trixie-slim@sha256:68c76cfad89921b927eae28ba21407475e29d0ce450afcdbe70c1532db042b64 AS node-build
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:df9874dc88ade797f8d64afe03815591fc71eb3d8d4a86bf2bda04275b21dab1 AS node-runtime
FROM ghcr.io/cerbos/cerbos:0.58.0@sha256:ef8fcc8b7a1b67fab17023113947b8f549a6225abca6cd693725242ad09322b4 AS cerbos
```

Each is a multi-arch index digest, recomputed as the SHA-256 of the manifest
bytes and equal to the registry's `Docker-Content-Digest`. The Node build
digest is the one `docker-library/repo-info` recorded for
`22.23.5-trixie-slim` on 2026-11-11; the tag now points at a 2026-11-24
rebuild, under 14 days old. Trixie (Debian 13) matches the Debian 13 runtime.
The runtime image has no shell, no npm and no pnpm, and runs as user 65532.
The Node images belong to the root `Dockerfile` (task 2.1), which the existing
`docker` entry for `/` reads, so they are not in
`scripts/ci/Dockerfile.images`. The Cerbos digest is the same in every place
that runs the engine (`dockerfile.test.ts` requires the sidecar base to equal
`ci.yml`'s one digest); Dependabot reads it from `compose.yaml` (`/`) and
`config/cerbos/Dockerfile`.

### Release archive checksums

SHA-256 of the release archives, from each release's checksum file. The
OpenTofu, TFLint and Grype releases also sign that file; the signature is not
verified, as for gitleaks.

| Archive                                   | SHA-256                                                            |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `tofu_1.13.9_linux_amd64.tar.gz`          | `b34b327cc1ef07178207b6f2cd1f5276537d3e5b7be316500f6dac50d4c0a857` |
| `tofu_1.13.9_linux_arm64.tar.gz`          | `5dc196dde75b667e4806d358310ec96742774cd0993c54c1237efee5644b69b8` |
| `tofu_1.13.9_darwin_amd64.tar.gz`         | `347e2e5a2cfe2f368829572d308b2e7c1e0486b20a1779090ff06360f7551e4f` |
| `tofu_1.13.9_darwin_arm64.tar.gz`         | `496f4c3064b5c3bff79174b3dae4faaf65a66774eb8e2bf074f895412c5f124f` |
| `tflint_linux_amd64.zip` (0.66.0)         | `22be11cadc25cd02401e94c0ccc91aa63467debb8485c2a755d98f4c0a9d1e2e` |
| `tflint_linux_arm64.zip` (0.66.0)         | `1105a0a5ddee7cdac7957a3475571a946b839192ea1bc0c722c6c4686001067e` |
| `tflint_darwin_amd64.zip` (0.66.0)        | `e2d98b60adb2602a252ee9efb036e237edf13c8fda91f4d513d3357e1a01a889` |
| `tflint_darwin_arm64.zip` (0.66.0)        | `859b26af07ead7e65cee7eec9d050b2e2571dc28395b7a39191cae088cd67803` |
| `tflint-ruleset-azurerm_linux_amd64.zip`  | `cd372389bd9ef17096ed7a9fbd856c0122521df141301685e974b269322819a8` |
| `tflint-ruleset-azurerm_linux_arm64.zip`  | `defe24ecc0b7d86629e1e9cb949e95b8cafc775bacd8d916f6d67a1b8c5b0928` |
| `tflint-ruleset-azurerm_darwin_amd64.zip` | `86f32c79befda94cb0ff2e50b98f189c3f98ba75aad1ded5146f0e2eb9e9904c` |
| `tflint-ruleset-azurerm_darwin_arm64.zip` | `af434684e202bdac741bff19425417b2848f807624be130877a0e3fe7a1ed531` |
| `grype_0.122.1_linux_amd64.tar.gz`        | `f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538` |
| `grype_0.122.1_linux_arm64.tar.gz`        | `819e5be3d9516432fedb7b6b56df7306c3a16607606dfc05826eefbb00e471da` |
| `grype_0.122.1_darwin_amd64.tar.gz`       | `8063aef11b52e6da342068aa6980e92f40b28849eff990c8375a0a8e6b6dfbc5` |
| `grype_0.122.1_darwin_arm64.tar.gz`       | `8bbb3c01695d1e954875cf9f7403c5d3cdb652caf763867955fad520e3cd6c00` |

The provider archives' SHA-256 (OpenTofu registry `download` API):

| Provider                   | linux_amd64                                                        | linux_arm64                                                        | darwin_arm64                                                       |
| -------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `hashicorp/azurerm` 5.14.0 | `1aeb9f1821738984ed8891180be54a6f22acdccfd34b8f94028f97a30a114bc0` | `105375e4459b24a68f56392bbd9378000f9798ee9b593b45646e74edd638a7d3` | `b0f88dab7b4ded249afe66b7bb1b47d344f6d887c494dcb3f6aa6f07b7ef18f7` |
| `azure/azapi` 2.14.0       | `5b29d4767193fd159f537aa210d4d0440eea5b56509ea419ae23d2016e45529d` | `8394cdf5e9a0c2e3a52677329b0d2da3956fadafc0a197b1ad7f67c0c08b72ca` | `037eecc3d75bd594c16b911ce5e7590fa8c81aa3e5a0c35c74da6d2533e401f6` |

The lock file's `h1:` and `zh:` hashes are produced by `tofu providers lock`
in task 1.4.

### Licenses of the tools

Apache-2.0 and MIT are on the allowlist. OpenTofu, both providers, TFLint and
its ruleset are MPL-2.0: they run only in CI and in the deployment workflow,
never ship in the API image, and Tayzu does not modify them, so they fall
under the accepted build-only use of MPL-2.0 above (`003` Q26, Q40 and Q50).
The Debian packages inside the two Node images carry their own licenses; the
Syft SBOM of each image (task 2.7) records them.

### Scanner choice: Grype over Trivy (`046` Q48)

Grype was chosen. Trivy was compromised in March 2026 (the TeamPCP attack): a
malicious v0.69.4 binary, hijacked `trivy-action` and `setup-trivy` tags, and
malicious Docker Hub images v0.69.5 and v0.69.6 (GHSA-69fq-xp46-6x23,
CVE-2026-33634). Grype comes from Anchore, the vendor of the Syft already
pinned in `scripts/ci/syft.sh` (1.52.0), reads Syft SBOMs natively
(`grype sbom:<file>`), and signs its release checksums with a sigstore bundle.
Trivy's latest eligible release would have been 0.76.2 (2026-11-05).

Grype downloads its vulnerability database at run time from
`https://grype.anchore.io/databases` (`LatestURL` in
`grype/db/v6/distribution/client.go` at v0.122.1), so **the `image` job needs
the `grype.anchore.io` host**. Whether to pin the database (an offline import)
instead of updating it on every run is left to task 2.6.

### pnpm

`package.json`'s `packageManager` pins `pnpm@10.34.9` with its `+sha512`
integrity hash (N15, `046` Q54, commit `8d87f50`). pnpm 10.34.9 was published
on 2026-10-25 and is the latest 10.x. The previous pin, 10.33.0, was affected
by four high advisories: GHSA-vq4v-j7r6-jq4m, GHSA-c59q-g84q-2gj5 and
GHSA-vx52-2968-3vc6 (fixed in 10.34.5), and GHSA-5wx6-mg75-v57r ("manifest
identity spoof satisfies allowBuilds", fixed in 10.34.2); and by the moderate
GHSA-w8f5-6m3h-r453 (fixed in 10.34.8). The moderate GHSA-8phr-vrxr-cgqc is
fixed only in 11.28.1, with no 10.x fix; like every moderate advisory it is
tracked without an SLA (Fix SLA above) until a move to pnpm 11.

### Dependabot for the tools

`scripts/ci/Dockerfile.images` holds the Checkov and collector digests, so the
existing `docker` entry for `/scripts/ci` proposes their updates. The
`terraform` ecosystem for `/infra` and the `docker` directory `/config/cerbos`
were added by the tasks that created those directories (1.4 and 2.2), because
Dependabot reports an error for a directory that does not exist. Task 6.6
added `config/otel-collector/Dockerfile`, which builds the collector app's
image from the same contrib digest plus the production configuration, and
`/config/otel-collector` joined the `docker` entry in the same change; the
digest in `scripts/ci/Dockerfile.images` and the one in that Dockerfile move
together. A collector bump
is reviewed against the component rows above: each component's stability
level, renamed component types and the advisories (ADR-0030). The binaries
verified by SHA-256 (OpenTofu, TFLint and its ruleset, Grype) are read by no
ecosystem and are bumped by hand under the 14-day rule, as gitleaks and Syft
are.

### Sources

- OpenTofu: <https://github.com/opentofu/opentofu/releases>,
  <https://github.com/opentofu/opentofu/security/advisories>,
  <https://github.com/opentofu/opentofu/security/advisories/GHSA-fcgm-g35j-h6rw>.
- Providers:
  <https://registry.terraform.io/v2/providers/hashicorp/azurerm?include=provider-versions>,
  <https://registry.terraform.io/v2/providers/azure/azapi?include=provider-versions>,
  <https://registry.opentofu.org/v1/providers/hashicorp/azurerm/5.14.0/download/linux/amd64>,
  <https://registry.opentofu.org/v1/providers/azure/azapi/2.14.0/download/linux/amd64>,
  <https://github.com/hashicorp/terraform-provider-azurerm/security/advisories>,
  <https://github.com/Azure/terraform-provider-azapi/security/advisories>.
- TFLint: <https://github.com/terraform-linters/tflint/releases>,
  <https://github.com/terraform-linters/tflint/security/advisories>,
  <https://github.com/terraform-linters/tflint-ruleset-azurerm/releases>.
- Checkov: <https://pypi.org/pypi/checkov/json>,
  <https://hub.docker.com/r/bridgecrew/checkov/tags>,
  <https://github.com/bridgecrewio/checkov/security/advisories>.
- Grype and Trivy: <https://github.com/anchore/grype/releases>,
  <https://github.com/anchore/grype/security/advisories>,
  <https://github.com/aquasecurity/trivy/security/advisories/GHSA-69fq-xp46-6x23>,
  <https://www.aquasec.com/blog/trivy-supply-chain-attack-what-you-need-to-know/>.
- Collector:
  <https://github.com/open-telemetry/opentelemetry-collector-contrib/releases>,
  <https://github.com/open-telemetry/opentelemetry-collector-contrib/security/advisories>,
  <https://hub.docker.com/r/otel/opentelemetry-collector-contrib/tags>; the
  component stability levels and types from each component's `metadata.yaml`
  at the release tags, for example
  <https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-contrib/v0.165.0/exporter/azuremonitorexporter/metadata.yaml>,
  <https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-contrib/v0.165.0/extension/azureauthextension/metadata.yaml>
  and
  <https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector/v0.165.0/receiver/otlpreceiver/metadata.yaml>
  (the core components at `v0.165.0` of `opentelemetry-collector`, listed in
  <https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-releases/v0.165.0/distributions/otelcol-contrib/manifest.yaml>);
  the license from each repository's `LICENSE` at `v0.165.0`.
- Node images: <https://nodejs.org/dist/index.json>,
  <https://github.com/docker-library/repo-info/commits/master/repos/node/remote/22.23.5-trixie-slim.md>,
  <https://gcr.io/v2/distroless/nodejs22-debian13/tags/list>,
  <https://gcr.io/v2/distroless/nodejs22-debian12/tags/list>.
- Cerbos: <https://ghcr.io/v2/cerbos/cerbos/tags/list>,
  <https://github.com/cerbos/cerbos/tree/main/docs/modules/releases/pages>
  (`v0.56.0.adoc`, `v0.57.0.adoc`, `v0.58.0.adoc`).
- pnpm: <https://registry.npmjs.org/pnpm>,
  <https://github.com/pnpm/pnpm/security/advisories>.
