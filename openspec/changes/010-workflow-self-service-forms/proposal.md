# Proposal: 010-workflow-self-service-forms

**Status:** Checkpoint 1 approved by the human in chat on 2026-12-29 (`design.md` Q1).

## Why

The form of a workflow is a flat list of up to 30 fields. It cannot hide what does not apply, fill in what is already
known, or say that two values do not fit together, so people find it out when the run fails. It is only found in the page
of its workflow, and an administrator still writes its fields as JSON.

## What Changes

- **A form that answers to what is written**: a field can be hidden, disabled, read-only or filled in depending on the
  ones before it, with the jq of Port. A form can have rules over several fields, with their message.
- **Forms with several pages**, each one checked before the next.
- **Lists of entities with a filter**, which can depend on another field: "the environments of this service".
- **Workflows where they are needed**: on the page of an entity, with that entity filled in, and when an entity is
  created. The buttons can have their own text.
- **A link to a form that is already filled in.**
- **The fields of a form are written without JSON**, in the panel of `008`.

The server decides all of it again at the launch: an agent and the API have the same form as a person.

Not in this change:

- **Secret inputs** (a password that somebody types in a form). They need storage of their own, that only the worker opens
  and that is deleted with the run, so they are `059-workflow-secret-inputs` (`design.md` D8).
- The checklist of what is missing: a save already refuses a blueprint or a secret that does not exist. Installing an
  integration from a workflow comes with `023` and `054`.
- Files, which Port does not document as an input of a workflow.

## Capabilities

### Modified Capabilities

- `workflows`: the rules, the pages and the contexts of a form.
- `catalog-ui-core`: the form, where it is offered, its link, and its editor.

## Impact

- `packages/workflows`: the definition, one operation more, and the launch. **No migration and no Cerbos policy**: the new
  operation asks for the same permission as a launch.
- `apps/web`: the form, the page of an entity, creating an entity, and the panel of a form.
- No new dependency.
