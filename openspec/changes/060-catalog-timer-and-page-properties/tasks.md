# Tasks: 060-catalog-timer-and-page-properties

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, and zero
      blocking findings.

### 2. The definition

- [x] 2.1 `timer`, `proto`, `labeled-url` and `spec` (D1, D4, D7). Verify: each one, its limits, each pair that is refused, a list,
      `specAuthentication` with its reason, and a system blueprint.
- [x] 2.2 Their values (D1, D4, D7). Verify: a date with no time, `javascript:` in a link with a text, another key, 100,000
      characters and one more, and a link of 2,049.
- [x] 2.3 What a save of the blueprint allows (D1, D2). Verify: a date with values that becomes a timer, a timer that is taken
      out, and a mirror of each kind.
- [x] 2.4 _(setup)_ The measurement of T4. Verify: it is in Resolved decisions.

### 3. Timers

- [ ] 3.1 _(setup)_ Migration `0028` (D9). Verify: up, down and up again, the isolation, the purge (`purge-job.ts` and the
      harness of `packages/db`), and **Checkpoint 3**.
- [x] 3.2 A write keeps them (D2). Verify: create, change, the same value, no value, delete, in the past by an hour and by two
      days, and a write that fails.
- [x] 3.3 The turn (D2, D3). Verify: once with two workers, after a stop of 30 hours until its run starts, 201 at the same time,
      another tenant, one that is being deleted, and an entity that is renewed or deleted in between.
- [x] 3.4 In the worker, with its telemetry. Verify: the contract, and an organization that has none.
- [x] 3.5 The trigger (D3). Verify: with and without `propertyIdentifier`, `ANY_ENTITY_CHANGE`, a condition, and what the output
      has.
- [x] 3.6 The cause and the chain (D3). Verify: who set it cannot approve the run, also when a rule of a scorecard
      starts it, and a timer of 1 minute and one of 1 hour that start themselves.

### 4. The web

- [x] 4.1 A timer in the table and in the page (D1, D2). Verify: how much is left, that it ended, that nothing was started, and
      the two languages.
- [x] 4.2 The tabs, with Markdown (D4). Verify: with and without a value, a link to the tab, and one that is read when it is
      opened.
- [x] 4.3 `EMBED_HOSTS` and the headers (D5). Verify: without it the headers of today, with it the exact ones, and each wrong
      value stops the start.
- [x] 4.4 The page of another site (D5). Verify: `sandbox`, a site that is not in the list, `https://good@bad`, a port, `http`, and
      the link.
- [x] 4.5 The description of an API (D6). Verify: 3.0, 3.1, a circle, a `$ref` to an address, one that grows at each level,
      `javascript:`, one that cannot be read, and `async-api`.
- [x] 4.6 Links with a text, and Proto (D7). Verify: the table, the page, a form, and the name of the site.
- [x] 4.7 The editor of blueprints and the one of workflows. Verify: each kind with no JSON.

### 5. Close

- [ ] 5.1 E2E. Verify: a timer that ends and starts a workflow, a page of another site in the real browser, one that is
      refused, and an API. Accessibility in both themes and both widths.
- [ ] 5.2 The documents: an ADR on the pages of others, a change to ADR-0008, the guides, and the system diagram. Verify:
      markdownlint.
- [ ] 5.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 5.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
