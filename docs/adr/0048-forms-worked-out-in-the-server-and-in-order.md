# ADR-0048: Forms are worked out in the server, in order, and again at the launch

- **Status**: Accepted
- **Date**: 2026-12-29
- **Change**: [`010-workflow-self-service-forms`](../../openspec/changes/archive/2026-12-29-010-workflow-self-service-forms/design.md)
  (design D1, D3, D4, D5, D7)

## Context

A form of a workflow showed always the same fields. People need a field that appears when
another one asks for it, a default that depends on what was written, a list with only the
entities that make sense, and rules that say why something cannot be launched.

Port writes those rules in jq, inside of the definition, and Tayzu reads the same document.
Somebody has to run that jq. An agent and the API launch with no page, so what only the page
checks is not checked.

## Decision

1. **The server works the form out.** `workflows.getForm` gets what is written and gives how
   each field is. It stores nothing. The page asks for it when somebody stops writing.
2. **The launch does the same again**, and does not trust what the page said. A field that is
   hidden or disabled has no value, and a launch that sends it is refused and told so. Nothing
   is ignored in silence.
3. **A field only sees the ones before it**, in the order of the form. A save refuses an
   expression that names one that it cannot see.
4. **When something cannot be worked out, nobody launches.** A filter without a value matches
   nothing, and is never dropped.
5. **No jq runs inside a transaction.** Each organization has its own runner, with a limit of
   time, of size and of requests.
6. **A link can fill in a form and never launches it.** Its values go after `#`, which no server
   gets, and the page shows them before it uses them.

## Alternatives considered

- **jq in the browser.** Rejected: 1 MB more to load, a weaker content security policy,
  everybody could read the expressions, and the launch has to run them again anyway.
- **Any field sees any other one.** Rejected: two defaults that depend on each other have no
  answer, and looking for those circles inside of jq is not reliable.
- **To ignore a hidden field that arrives.** Rejected: an agent would believe that its value was
  used.
- **To ask for secrets in a form, now.** Left for `059-workflow-secret-inputs`: it needs a
  migration and a review of its own.

## Consequences

- A form with expressions asks the server while somebody writes. One without them never does.
- **A rule of a form is not a permission.** It says what goes well, and `permissions` says who can.
- Nobody reads an expression without the permission to change the workflow. The values of a
  filter do reach the page, because it needs them to look for the entities.
- The API keeps up to 8 runners of jq, of some 25 MB each.
- The limit of requests is of each replica, as the others.
- "Run again" keeps the inputs and the version of the run, and does not work out the form.
