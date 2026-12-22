# SSA pre-assessment (Mode A) of `046-azure-deployment-and-first-release` (task 1.1)

Run on 2026-12-04 by the `vcdm-ssa-validator` agent against SEC01-SEC16, on branch
`claude/gallant-volta-pov1iu` at `7b2e86c` (the change as approved at Checkpoint 1), together with
the drift-check of the files the design names against `origin/master` (`26e0308`). Read-only:
`pnpm audit --prod --audit-level=high` reported no high or critical finding, and a `git grep` for
secret patterns over tracked files (fixtures and tests excluded) found none.

Visma-specific terms were mapped as follows: GSOC and VITC are Azure Monitor alerts plus the action
group to the owner and the Visma GSOC channel (Q13); TeamCity and Octopus are GitHub Actions with
OIDC federation running OpenTofu and `az containerapp`; Visma PUM is Entra ID PIM.

## Summary

| Status | Count |
| --- | --- |
| Covered | 62 |
| Gap, blocking | 4 (B1 to B4), each resolved by a human decision (Q41 to Q45) |
| Gap, non-blocking | 26 (N1 to N26), folded into the design and tasks |
| Deferred to `049` | Recorded in `design.md` "Gates handed to `049`" |
| Questions for the human | 9 (H1 to H9), answered in chat on 2026-12-04 (Q41 to Q49) |

No fixed Tayzu decision was reopened.

## Blocking gaps and their resolution

| Gap | Finding | Resolution |
| --- | --- | --- |
| B1 | The OpenTofu state would hold the ACS access key, the telemetry ingestion connection string, the Log Analytics keys and the PostgreSQL administrator password, while the design said it holds no application secret; the plan identity can decrypt the state, and a plan could be self-approved | Q41 (minimize what the state holds; residuals in `secrets.md`; one key per environment; `049` inspects a decrypted state) and Q42 (prevent self-review on both `plan-*` environments) |
| B2 | Losing the single collector replica would lose every security event silently: no retry, no queue, no alert on the collector | Q44 (collector and absence alerts, self-metrics, explicit retry and queue) |
| B3 | The Azure Activity Log (control-plane record, 90 days by default) was missing, and diagnostic categories were not asserted | Q45 (Activity Log to the workspace at 365/730 days, categories asserted, connection logging, retention derived from the queries) |
| B4 | `@opentelemetry/instrumentation-pg@0.74.0` puts the raw PostgreSQL error message in the span status (`build/src/utils.js:197-207`), which the `better-auth`-only rule of `048` Q40 does not strip | Q43 (every span outside the `@tayzu/*` scopes loses its status message and exception events) |

## Questions asked and answered (2026-12-04)

H1 to H8 took the recommended option (Q41 to Q48). H9: no second human exists yet (Q49); naming
one is the first gate of `049`. Three further questions came from the drift-check and this report:
the Cerbos production bind (Q50), the `openspec/project.md` §7 ingress wording (Q51) and the
harness deny rules (Q52), each the recommended option.

## Non-blocking gaps

N1 and N2 became Q46. N3 to N26 are orchestrator fixes in the design and tasks (digest-only
releases, the GitHub environment checklist, workflow hardening, state-storage controls, edge
hardening, internal ingress for the Private Link path, a secrets-readiness gate, NSGs, peer
encryption, the crypto inventory, a failing SBOM job, verified build downloads, the prune `capped`
outcome, DAST examples, wording fixes, `secrets.md` drift, diagram and attack-surface rows, secret
inventory rows, CanNotDelete locks, DMARC policy and the rehearsal's negative tests).

## Mode B confirmations (task 13.x)

The previous year's open improvement items (`048` Q35, Q40), the security-training attestation
(Q20) and the access review of the CI/CD tools are confirmed with the human in the full SSA.

Recorded in [`ssa-record.md`](ssa-record.md) (tasks 13.2 to 13.4, Q119).
