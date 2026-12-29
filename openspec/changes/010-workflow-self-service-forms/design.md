# Design: 010-workflow-self-service-forms

## Context

`006` has the inputs of a form (`properties`, `required`, `order`), with the types of the catalog and references to
entities, people and teams. The browser draws them, and the server checks them at the launch. `055` has policies over
them, `005` the filters of entities, `056` a pool of jq that stays loaded, and `008` the panel where the inputs are still
a JSON.

## Goals / Non-Goals

- **Goals**: a form that does not let somebody launch what cannot go well, that says why, and that is found where it is
  needed.
- **Non-Goals**: secret inputs (`059`), files, and calling other systems to fill in a field.

## Decisions

### D1. The server evaluates the rules, for the page and for the launch

One operation more, `workflows.getForm` (`POST /v1/workflows/{workflow}/triggers/{trigger}/form`), gets what is written
and gives how each field is: visible, disabled, read-only, its default, the filter of its list, and the rules that are not
met. It stores nothing. The page asks for it when somebody stops writing for 300 ms, and drops an answer that is late.

The launch does the same evaluation and does not trust what the page said. So a person, an agent and the API have one
form.

- It asks Cerbos for `execute`, as the launch. For who may not launch it, it does not exist. A trigger that is not
  published only has a form for who may update the workflow.
- No answer has an expression: not `getForm`, not `workflows.list`, not an approval. The values of a filter do come out,
  because the page needs them, and the guide says it.
- **No jq runs inside a transaction.** The launch evaluates first, with no connection and no lock, and then compares the
  version of the workflow under the lock. When it changed, it evaluates once more, and after that it answers with a
  conflict.
- Each organization has its own runner of jq, in a set of at most 8 that closes the ones that are idle: each one takes
  some 25 MB of the 1 GB of the API. A small form takes 15 ms, and one of 60 expressions 150 ms. The whole form has 2
  seconds, the wait included, and its results 256 KiB.
- _Rejected: jq in the browser._ It is 1 MB of WebAssembly, the CSP would need `wasm-unsafe-eval`, everybody could read
  the expressions, and the launch has to evaluate them again anyway.

### D2. The JSON is the one of Port

`visible`, `disabled` and `readOnly` are a boolean or `{ "jqQuery": "…" }`. `default` can be one too. `validations` has up
to 10 rules, with a `constraint` and a `message`. `steps` has the title, the `order` and the `validations` of each page,
and with it there is no `order` or `validations` above. `dataset` is a filter of `005`, and a `value` can be a `jqQuery`.
It is one level and five rules shorter than a search, because the page puts what somebody looks for around it. `sort`
takes the three fields of a search: `$identifier`, `$title` and `$updatedAt`. A save checks both with the blueprint.

An expression sees `.form` and `.trigger.by.user.email`, and nothing of the catalog or of the secrets. The email comes
only from the session. It is null for a machine, also when it works for a person, and for a workflow that another one
calls. **A rule of a form is not a permission**: `permissions` and its policy are, and the guide says it.

The message of a rule is a text of the administrator, of at most 100 characters, that reaches who launches. It is an
exception to "no validation messages in errors" of `CLAUDE.md`: it is fixed, it has no value in it, and it never goes to a
span or a log.

An `INPUT` node, where people approve, refuses all of this at its place. Its answers do not go through a launch, so a rule
there would be accepted and not applied. What Port has and Tayzu does not is still an error too.

### D3. A field only sees the ones before it

The fields are evaluated in the order of the form, and an expression sees the final value of those that come before. The
ones after it are not there. So there are no circles, an answer never needs a second round, and what is on the screen
explains itself from top to bottom. A rule of a page sees that page and the ones before. A save refuses an expression that
names a field that it cannot see, as it does with `.outputs`.

`dependsOn` is read and checked (each name exists and is before), because Port has it, and changes nothing else.

- _Rejected: any field sees any other one._ A default that depends on another that depends on it has no answer, and
  looking for those circles inside of jq is not reliable.

### D4. What a hidden field gives

- **Hidden or disabled**: it has no value, it is not required, and the run does not get it, also when it has a default. A
  launch that sends it is refused with its path. Nothing is ignored in silence, and an agent learns that the form is
  another one.
- **Read-only**: its value is the default. A launch that sends another one is refused.
- **A default with jq** is a proposal. When what it depends on changes, it changes too, but only if nobody wrote in the
  field. A launch without the field uses it. Its result is checked as a value that was sent: its keys, its type, its
  limits, and that what it names exists.

The order is: evaluate each field, take out what is hidden, apply the default, check the type; then the rules, the
entities, and at the end the policy of `055`. Who may ignore a policy does not ignore the form.

An expression that fails or takes too long: the page says that the field could not be worked out, and nobody can launch
until it is fixed. The run is never started with a guess. The answer names the field, and never the expression or the text
of the error of jq. "Preview" says to an administrator which of the options of the field it was.

**"Run again" does not evaluate the form.** It keeps the inputs and the version of the run, and checks the permission and
the policy as today (Q3).

### D5. The list of entities

`getForm` gives the `dataset` as a filter of `005` with its values in place, and the page uses it in the same operation
that it uses today to look for entities. So somebody only finds what they can see. The launch checks that each entity that
was chosen passes the filter, with one query for each field.

- **A value that is missing, that failed or that is of another type matches nothing.** The rule is never dropped, because
  then the list would have everything. A value from jq is a text, a number, a boolean or a list of them, and never an
  object, so it cannot become a contextual value.
- The query of the launch has the filter of Cerbos of who launches, as a search. "Does not exist", "you cannot see it" and
  "does not pass" are one message. A launch that is refused also counts for the limit of `getForm`, so nobody can ask for
  values one by one.
- A workflow that another one calls has no person. Its filter runs as the system, and a contextual value matches nothing.

### D6. Where a form is offered

`contexts` has up to 10, with the shapes of Port:

- `{ "on": "ENTITY", "userInput": "service" }`: in "Actions" on the page of an entity of the blueprint of that field,
  which is filled in.
- `{ "on": "CREATE_ENTITY", "blueprintIdentifier": "service" }`: next to "Create", in the table of that blueprint.
- `{ "on": "SELF_SERVICE_HUB", "visible": false }`: it is not in the list of workflows for who only launches.

`variant: "ALERT"` marks something dangerous, with a text and not only a color. `actionCardButtonText` and
`executeActionButtonText` have up to 15 characters.

`workflows.list` gets a filter by context, so the page of an entity reads only its own. **A context is a place and not a
permission**: it only shows to somebody what they may launch.

### D7. A link that is filled in

`/workflows/{workflow}#trigger=…&inputs=…`, with the inputs as JSON. They go after `#`, which a browser never sends to a
server, so they are in no log. **A link never launches anything.** The page takes the values out of the address, says that
a link brings values, and shows them. Only "Use these values" fills in the form, and until then nothing goes to the
server. Each field that came from the link says so, and a form with several pages shows all of them before "Launch".

At most 4 KB, checked before it is read. Only fields that the form has, as text and never as HTML. What does not exist or
is not of its type is not filled in, and the page says which ones. "Copy the link" makes it, and warns that who gets it
reads the values.

### D8. Secret inputs go to `059-workflow-secret-inputs`

A secret that somebody types has to be locked for the worker (ADR-0040), be hidden in the lines of a job, not be in what a
run shows, survive a retry, go or not to the workflow that is called, and be deleted at the end. That is a migration and
its own review. Until then, a secret goes in the secrets of the organization. **The guide says not to ask for passwords in
a text field.**

### D9. The fields in the editor

The panel of "Form" and the one of "Another workflow calls it" get a list of fields: add, delete, move up and down with
buttons, and for each one its name, title, type, "Required", default and options. "Pages", "Rules" and "Where it is
offered" are lists too. An expression is a text. The JSON stays in the other tab, and what the panel does not know stays
as it was, as in `008`.

"Preview" opens the form with what is written, without launching. It uses `getForm` over the saved version, so it says
when there is something not saved.


When a policy of `055` names a field that can be hidden, the panel warns: a rule that denies, as `!=`, does not match
without a value.

## Limits

30 fields and 5 pages for each form, 10 rules for each form or page, 60 expressions for each form, all of them in the 300
of the workflow. 2 seconds and 256 KiB for each evaluation of a form.

`getForm` and the launches that are refused allow 120 a minute for each person or machine and 600 for each organization,
and answer with `CATALOG_LIMIT_EXCEEDED` after that, as the launches of a minute. The operation counts them, not the
route. The count is of each replica, as the other limits of requests: with three replicas it is three times that. That is
accepted, because what protects the others is the time and the runner of each organization.

## Observability contract

- Span `workflows.getForm`, with the attributes of every operation, and its value in `tayzu.catalog.operation.duration`.
- Attribute `tayzu.workflow.form.expressions` (number) in that span and in `workflows.run`.
- A node that runs another workflow does not have it: its span is as before.
- A form that could not be evaluated: the counter `tayzu.workflows.form.failures`, with `tayzu.workflow.reason` (`error`,
  `timeout`, `too_large`, `busy`).
- A launch that sent a field that the form does not let them write: the counter `tayzu.workflows.form.refusals`, with
  `reason` (`hidden`, `read_only`, `rule`, `dataset`). Many of them are a sign that somebody is trying.

Never the name of a field, a value or a message.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | The page asks too often, or a form is slow | 300 ms, one call at a time, the limits, and forms with no expression never ask. jq never runs with a connection or a lock, and each organization has its own runner |
| T2 | An expression reads more than what it should | It gets only `.form` and the email of who launches. The same jq pool, with no environment and no files |
| T3 | A link makes somebody launch something they did not read | It never launches, says where the values came from, and an `ALERT` asks for a confirmation |
| T4 | Hidden values that change what an approval saw | The approval shows the inputs of the run, which are the ones that the launch checked |
| T5 | The definitions that exist | A form with none of the new fields behaves as today. The tests of `006` only change where they list every field of an answer |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | Approved by the human on 2026-12-29 with the four recommended options: secret inputs go to `059-workflow-secret-inputs`; the server evaluates the rules, and again at the launch; a field only sees the ones before it; and a launch that sends a hidden field is refused with a message |
| Q2 | Checkpoint 2, the pull request and the merge | Approved in advance in the same answer: "I approve, start with what follows, and merge", after being asked for it as in `008`. There is no migration and no policy, so there is no Checkpoint 3. If one were needed, it is asked |
| Q3 | Does "Run again" evaluate the form? | No, the recommended option, taken with the standing instruction of the human to go on with those. The inputs were checked, and the version is the same. A read-only email would change or block it. The permission and the policy are checked again |
| Q4 | Security review of the design | Four blocking findings, all fixed in the design: jq outside the transaction and a runner for each organization (D1), a filter without a value matches nothing and the launch sees as the person sees (D5), an `INPUT` node refuses the rules (D2), and whose email it is (D2). Of the nine that do not block, all are in D1 to D9 and in Limits. One is accepted: the count of requests is of each replica |
| Q5 | Security review and telemetry audit of the code | No blocking finding of security. Its five others are fixed: every launch that is refused after its form was worked out counts for the limit, the size of the inputs is checked before jq, the wait is part of the 2 seconds, too many forms at once is `expression_timeout` in a node and not `input_invalid`, and a workflow that was deleted and made again is another one. The audit had one: a node that runs another workflow put `tayzu.workflow.form.expressions` in its span. It does not any more, and the smoke check runs that path |
