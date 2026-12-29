# Tasks: 008-workflow-canvas

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1. Verify: the approval is a Resolved decision, and the roadmap has `058`.

### 2. The base

- [x] 2.1 _(setup)_ The two dependencies, and one graph in a browser with the CSP of production (D7). Verify: no
      violation, the audit, and the chunk is not in the first load.
- [x] 2.2 Where each step goes (D2). Verify: no two steps in the same place, the same graph always gives the same places,
      a definition with 50 steps, and one with branches that join.
- [x] 2.3 The graph of a definition (D1). Verify: each type of step, the outlets, the fallback, an unknown type, and a
      definition that cannot be drawn.

### 3. The changes

- [x] 3.1 Add, delete and rename a step (D1, D3). Verify: a new identifier that is free, its connections, who names it,
      the limit of 50, and that nothing else of the JSON changes.
- [x] 3.2 Connect and disconnect (D1). Verify: a trigger as an end, a cycle, twice the same, the outlets, and only one
      fallback.
- [x] 3.3 The fields of a step (D3). Verify: each type, a value that is deleted, a JSON that is not good, and an unknown
      field that stays.
- [x] 3.4 Undo and redo (D4). Verify: 50 changes, a change after undoing, and the keys inside a text.

### 4. The editor

- [x] 4.1 The two tabs (D1). Verify: a change in each one is in the other, a JSON that cannot be read, leaving with
      changes, and somebody who saved before.
- [x] 4.2 The canvas: add, open, connect and delete (D3, D4). Verify: with the mouse and with only the keyboard, and where
      the focus is after each one.
- [x] 4.3 The panel, with the fields of each type (D3). Verify: labels, errors, and what comes next.
- [x] 4.4 The list of steps (D4). Verify: the order, 360 pixels, and what a screen reader says.
- [x] 4.5 The errors of the server (D5). Verify: a field, a field of JSON, a connection, and one of the whole definition.
- [x] 4.6 A new workflow starts with a form and nothing else. Verify: a member, and an administrator who has to verify.

### 5. The graph of a run

- [x] 5.1 `graph` in `getRun` (D6). Verify: the version of the run and not the last one, nothing of the configuration, who
      may not see the run, another tenant, and a definition that cannot be read.
- [x] 5.2 The contract. Verify: the contract check.
- [x] 5.3 The graph in the page of a run (D6). Verify: each state, the way that it took, while it goes on, a run that is
      tried again, and one with no graph.

### 6. Close

- [x] 6.1 E2E. Verify: an administrator writes a workflow with a condition and a webhook with no JSON, launches it, and
      sees the way that it took. And the same with only the keyboard. Accessibility in both themes and both widths.
- [x] 6.2 The documents: an ADR on one definition and no positions, a guide of the canvas, and the diagram. Verify:
      markdownlint.
- [x] 6.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [x] 6.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
