# Tasks: 010-workflow-self-service-forms

Each task is one red, green, refactor cycle, except the ones marked _(setup)_.

### 1. Approval

- [x] 1.1 _(setup)_ Checkpoint 1, and a security review of the design. Verify: the approval is a Resolved decision, zero
      blocking findings, and the roadmap has `059`.

### 2. The definition

- [x] 2.1 `visible`, `disabled`, `readOnly` and a `default` with jq (D2). Verify: each one as a boolean and as a query,
      one that does not compile, a field that Port has and Tayzu does not, and each one in an `INPUT` node.
- [x] 2.2 `validations` and `steps` (D2). Verify: the limits, both levels at once, and a field in two pages or in none.
- [x] 2.3 `dataset` and `sort` (D2, D5). Verify: a property that does not exist, an operator that `005` does not have, and
      a value with jq.
- [x] 2.4 `contexts`, `variant` and the texts of the buttons (D6). Verify: a field that is not of an entity, a blueprint
      that does not exist, and 16 characters.
- [x] 2.5 `dependsOn` (D3). Verify: a field that comes after it.

### 3. The form

- [ ] 3.1 Evaluate a form, field by field (D3, D4). Verify: a chain of three, one hidden that another one reads, and one
      that reads a later one.
- [ ] 3.2 What fails (D4). Verify: an error, one that never ends, a result of another type, and that nothing of it is in
      the answer.
- [ ] 3.3 The rules of the form and of a page (D2). Verify: met, not met with its message, and a page that reads a later
      one.
- [ ] 3.4 The filter of a list (D5). Verify: a value from another field, one that is missing, and a filter that `005`
      accepts.
- [ ] 3.5 A runner of jq for each organization, and one time for the whole form (D1). Verify: two organizations at once, a
      slow one, more than 20, and one that is idle.
- [ ] 3.6 `workflows.getForm` (D1). Verify: who may not launch, another tenant, a trigger that is not published, the
      limits, an agent and its email, and that no expression comes out, here or in the list.

### 4. The launch

- [ ] 4.1 The launch evaluates the form, with no connection (D1, D4). Verify: a workflow that is saved meanwhile, a hidden
      field that is sent, a read-only one with another value, a default that is used, and a rule that is not met.
- [ ] 4.2 The entities pass the filter (D5). Verify: one that does not, a list, one that changed after it was chosen, a
      value that is missing, and one that the person cannot see.
- [ ] 4.3 A workflow that another one calls, and "Run again" (D2, D4). Verify: the first one evaluates with no email, and
      the second one does not evaluate.
- [ ] 4.4 `workflows.list` by context (D6). Verify: only what the person may launch, and another blueprint.
- [ ] 4.5 The contract and the telemetry. Verify: the contract check and the smoke check.

### 5. The page

- [ ] 5.1 The fields follow what is written (D1, D4). Verify: hidden, disabled, a default that somebody changed, a late
      answer, and what a screen reader says.
- [ ] 5.2 The pages of a form (D2). Verify: next, back, an error of an earlier page, and where the focus is.
- [ ] 5.3 The list with a filter (D5). Verify: it changes with another field, and what was chosen and does not fit is
      said.
- [ ] 5.4 "Actions" on the page of an entity, and next to "Create" (D6). Verify: filled in, one that is dangerous, and
      none.
- [ ] 5.5 The link (D7). Verify: it never launches, values that do not fit, too long, a key that is not safe, the address
      afterwards, and nothing goes to the server before "Use these values".

### 6. The editor

- [ ] 6.1 The list of fields (D9). Verify: add, delete, move with the keyboard, and an unknown field that stays.
- [ ] 6.2 Each type of field with its options (D9). Verify: labels, errors and the ones of the server.
- [ ] 6.3 Pages, rules and where it is offered (D9). Verify: the same.
- [ ] 6.4 "Preview" (D9). Verify: it never launches, and something that is not saved.

### 7. Close

- [ ] 7.1 E2E. Verify: an administrator writes a form with two pages, a hidden field and a filter, with no JSON. A member
      launches it from the page of an entity. Accessibility in both themes and both widths.
- [ ] 7.2 The documents: an ADR on evaluating in the server and in order, the guide of forms, and the definition. Verify:
      markdownlint.
- [ ] 7.3 _(setup)_ `pnpm ci:local`, the `observability-auditor` and a security review. Verify: zero blocking findings.
- [ ] 7.4 _(setup)_ Checkpoint 2. Verify: the approval is a Resolved decision.
