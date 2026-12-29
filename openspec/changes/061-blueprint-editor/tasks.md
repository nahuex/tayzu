# Tasks: 061-blueprint-editor

### 1. Checkpoint 1

- [x] 1.1 _(setup)_ The human approves the proposal. Verify: the approval is a Resolved decision.

### 2. The definition

- [x] 2.1 The changes of a draft (D2): add, change, move and delete of each kind. Verify: every keyword stays, unknown keys,
      the order, and unsafe names.
- [x] 2.2 What changed between two definitions (D5). Verify: deleted, another type, another target, and only the order.
- [x] 2.3 Where an error of the server goes (D4). Verify: each path of the API, and one that is not known.

### 3. The pages

- [x] 3.1 The list, and who sees it (D1). Verify: a member, a moderator, a system blueprint, and none.
- [x] 3.2 The page with its tabs and the JSON (D2). Verify: what one changes is in the other, a JSON that cannot be read,
      undo, and leaving.
- [x] 3.3 Properties (D3). Verify: each type, the identifier, the values with colors, required, and moving with the keyboard.
- [x] 3.4 Relations and status (D3). Verify: a target, one or many, and a blueprint that points at itself.
- [x] 3.5 Mirrors and calculations (D3). Verify: a path step by step, and one that is not good any more.
- [x] 3.6 Aggregations (D3). Verify: each function, the period, the way in both directions, and the conditions.

### 4. Save and delete

- [x] 4.1 Create and save (D2, D4). Verify: errors next to their field, entities that are not valid, one that is used, and
      another version.
- [x] 4.2 The question before a save that deletes (D5). Verify: the scorecards, and none.
- [x] 4.3 The verification (D6). Verify: with a code, with Visma Connect, another person, another organization, an old
      draft, and that it never saves by itself.
- [x] 4.4 Delete (D8). Verify: the identifier, with entities, and one that is a target.

### 5. Close

- [x] 5.1 E2E. Verify: a new blueprint with a property, a relation and each kind that Tayzu works out, with no JSON, and its
      table. Accessibility in both themes and both widths.
- [x] 5.2 The documents: the guide of blueprints, the routes and the storage of the browser. Verify: markdownlint.
- [x] 5.3 _(setup)_ `pnpm ci:local` and a security review. Verify: zero blocking findings.
- [x] 5.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
