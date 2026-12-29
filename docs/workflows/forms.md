# Forms

The form of a trigger is what a person fills in to launch a workflow. It can show a field only
when it is needed, propose a value, offer only the entities that make sense, say what is wrong
before anything runs, and have several pages.

The [editor](editor.md#the-form) writes all of this with no JSON. This page says what each part
does, and what it looks like in the [definition](definition.md).

## What a form does not do

- **A rule, a hidden field or a place is not a permission.** They help who launches. Who can
  launch is in `permissions`, and [its policy](definition.md#a-policy-over-data).
- **Do not ask for a password or a token in a field.** The inputs are kept with the run, and who
  can see the run reads them. Use a [secret](webhooks.md#secrets) of the organization.
- The values of a filter can be read by who can launch the workflow. The expressions cannot.

## Fields that change

| Option                            | What it is                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `visible`, `disabled`, `readOnly` | `true`, `false`, or `{ "jqQuery": "…" }` that gives one of them                                  |
| `default`                         | A value, or `{ "jqQuery": "…" }`                                                                 |
| `dataset`                         | Of an entity: a filter of the catalog. A `value` can be `{ "jqQuery": "…" }`                     |
| `sort`                            | Of an entity: `property` (`$identifier`, `$title` or `$updatedAt`) and `order` (`asc` or `desc`) |
| `dependsOn`                       | Names of fields that come before. It is checked, and changes nothing                             |

An expression sees `.form`, with **the fields that come before**, and `.trigger.by.user.email`.
The email is `null` for a machine and for a workflow that another one runs. Saving refuses an
expression that names a field that comes later.

- **A hidden or disabled field has no value.** It is not required, the run does not get it, and
  a launch that sends it is refused.
- **A read-only field has its default.** A launch that sends another value is refused.
- **A default that is worked out is a proposal.** It changes with what it depends on, until
  somebody writes in the field.
- **A filter with a value that is missing matches nothing.** Then the list is empty, and not whole.
- If something cannot be worked out, the page says which field it was and nobody can launch.
  "Preview" says to an administrator which option it was.

```json
{
  "properties": {
    "environment": { "type": "string", "title": "Environment", "enum": ["test", "production"] },
    "reason": {
      "type": "string",
      "title": "Reason",
      "visible": { "jqQuery": ".form.environment == \"production\"" }
    }
  },
  "order": ["environment", "reason"],
  "required": ["environment", "reason"],
  "validations": [
    {
      "constraint": ".form.environment != \"production\" or (.form.reason | length) > 10",
      "message": "Say why it goes to production."
    }
  ]
}
```

## Rules and pages

A rule has a `constraint`, an expression that has to give `true`, and a `message` of up to 100
characters. Who launches reads the message, so do not write in it what they should not know.

With `steps`, the form has pages. Each one has its `title`, its `order` and its `validations`, and
there is no `order` or `validations` outside. A rule of a page sees that page and the ones before,
and "Next" waits for it.

## Where it is offered

`contexts` has up to 10 places. **It only shows a form to who can launch it.**

| `on`               | With                  | Where                                                                                |
| ------------------ | --------------------- | ------------------------------------------------------------------------------------ |
| `ENTITY`           | `userInput`           | "Actions" on the page of an entity of the blueprint of that field, which it fills in |
| `CREATE_ENTITY`    | `blueprintIdentifier` | Next to "Create", in the table of that blueprint                                     |
| `SELF_SERVICE_HUB` | `"visible": false`    | Takes it out of the list of workflows, for who can only launch it                    |

`"variant": "ALERT"` marks something dangerous: it says so and asks for a confirmation.
`actionCardButtonText` and `executeActionButtonText` are the texts of the buttons, of up to 15
characters.

## A link that fills it in

"Copy the link" makes an address of the form with what is written. **It never
launches anything**: the page shows the values, and only "Use these values" fills them in. Who
gets the link reads the values. They are not sent to the server until then, so they are in no log
of Tayzu.

## From an agent or the API

`POST /v1/workflows/{workflow}/triggers/{trigger}/form` gets the `inputs` and gives how each field
is, with the rules that are not met. The launch checks the same again, so calling it first is
only a way to know before.

## Limits

30 fields, 5 pages, 10 rules for each form or page, and 60 expressions. A form has 2 seconds and
256 KiB to be worked out. Each person or machine can ask for one 120 times a minute, and each
organization 600, for each replica of the API. A launch that is refused counts too.

The decisions are in [ADR-0048](../adr/0048-forms-worked-out-in-the-server-and-in-order.md).
