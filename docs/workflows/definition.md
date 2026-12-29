# The definition of a workflow

A workflow is a JSON document with the structure of Port. Something of Port that Tayzu
does not have is an error at its place. Nothing is ignored in silence.

```json
{
  "identifier": "create_service",
  "title": "Create a service",
  "description": "A repository from our template, and its entity in the catalog",
  "nodes": [
    {
      "identifier": "form",
      "title": "New service",
      "config": {
        "type": "SELF_SERVE_TRIGGER",
        "userInputs": {
          "properties": {
            "name": { "type": "string", "title": "Name", "pattern": "^[a-z][a-z0-9-]+$" },
            "production": { "type": "boolean", "title": "Is it for production?" }
          },
          "required": ["name"],
          "order": ["name", "production"]
        },
        "permissions": { "roles": ["member"] }
      }
    },
    {
      "identifier": "repository",
      "title": "Create the repository",
      "config": {
        "type": "WEBHOOK",
        "url": "https://ci.example.com/jobs/new-repository",
        "headers": { "authorization": "Bearer {{ .secrets.CI_TOKEN }}" },
        "body": {
          "name": "{{ .outputs.trigger.name }}",
          "callbackUrl": "{{ .workflowNodeRun.callbackUrl }}",
          "callbackToken": "{{ .workflowNodeRun.callbackToken }}"
        },
        "synchronized": false,
        "timeoutMinutes": 60
      }
    },
    {
      "identifier": "service",
      "title": "Write the service",
      "config": {
        "type": "UPSERT_ENTITY",
        "blueprintIdentifier": "service",
        "mapping": {
          "identifier": "{{ .outputs.trigger.name }}",
          "title": "{{ .outputs.trigger.name }}",
          "properties": { "url": "{{ .outputs.repository.report.url }}" }
        }
      }
    }
  ],
  "connections": [
    { "sourceIdentifier": "form", "targetIdentifier": "repository" },
    { "sourceIdentifier": "repository", "targetIdentifier": "service" }
  ]
}
```

A save checks everything: the shape, that every node can be reached from a trigger, that
there are no cycles, that each expression compiles, and that the blueprints and the
secrets exist. It creates a new version. The runs that already started keep theirs.

## Triggers

A trigger starts a run. A workflow can have several, and a run goes only through the nodes
after the one that fired. With `"published": false` it does not fire.

**`SELF_SERVE_TRIGGER`**: a person or an agent launches it.

| Option                                                                   | What it is                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `userInputs`                                                             | `properties`, `required`, `order`, and what makes a [form](forms.md) change: rules, pages, filters. An input is a property of the [catalog](../adr/0008-catalog-property-schema-subset.md), and its `format` can also be `entity` (with its `blueprint`), `user` or `team` |
| `permissions`                                                            | `roles`, `users` and `teams`. One that matches is enough. Without it, only administrators. It can have a [policy](#a-policy-over-data) too                                                                                                                                 |
| `contexts`, `variant`, `actionCardButtonText`, `executeActionButtonText` | [Where it is offered](forms.md#where-it-is-offered), and how it looks                                                                                                                                                                                                      |

**`EVENT_TRIGGER`**: an entity changed. `event` has `blueprintIdentifier` and a `type`:
`ENTITY_CREATED`, `ENTITY_UPDATED`, `ENTITY_DELETED`, `ANY_ENTITY_CHANGE`, or
[`TIMER_PROPERTY_EXPIRED`](#the-end-of-a-timer). A `condition`
has `"type": "JQ"`, its `expressions`, and `combinator` (`and` or `or`):

```json
{
  "type": "EVENT_TRIGGER",
  "event": { "type": "ENTITY_UPDATED", "blueprintIdentifier": "service" },
  "condition": {
    "type": "JQ",
    "expressions": [
      ".diff.before.properties.tier != \"gold\"",
      ".diff.after.properties.tier == \"gold\""
    ],
    "combinator": "and"
  }
}
```

An event starts the workflow once. It takes some seconds. The conditions of one trigger
have 1 second for each change, and those of all the triggers of the organization, 10
seconds together: the ones that are left count as not met. It does not say who made the
change, because that can be the email of a person. An expression that fails counts as
not met, and the page of the workflow shows it.

### The end of a timer

With `"type": "TIMER_PROPERTY_EXPIRED"`, the date of a [timer](../catalog/timers-and-pages.md#timers) came.
`propertyIdentifier` says which one _(not in Port)_. Without it, any timer of the blueprint.

```json
{
  "type": "EVENT_TRIGGER",
  "event": {
    "type": "TIMER_PROPERTY_EXPIRED",
    "blueprintIdentifier": "access",
    "propertyIdentifier": "expiresAt"
  }
}
```

`.event.property` has its name, `.diff.after` the entity, and `.diff.before` is `null`. `ANY_ENTITY_CHANGE`
does not have it. A workflow can set again the timer that started it. Repeated in less than an hour, it counts in
the same limit as workflows that start each other; with an hour or more, it is as a schedule.

### The result of a rule

With `"blueprintIdentifier": "_rule_result"`, the trigger is about the rules of the
[scorecards](../catalog/scorecards.md#a-workflow-when-a-rule-breaks): an entity stopped passing one, or passes it again.
Its `type` is `ENTITY_UPDATED` or `ANY_ENTITY_CHANGE`.

| In `.outputs.trigger`         | What it has                                                                                                                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.diff.before`, `.diff.after` | `title`, of the rule, and `properties`: `result` (`Passed` or `Not passed`), `result_last_change`, `blueprint`, `entity`, `scorecard`, `rule`, `level` (of the rule) and `scorecard_level` (of the entity, or `null`) |
| `.impactedEntity`             | The entity, when the trigger is read, with its `title`, `properties` and `relations`. `null` when it does not exist any more                                                                                          |

With `"type": "TIMER_PROPERTY_EXPIRED"`, a date of the [deadline](../catalog/scorecards.md#a-deadline-for-a-rule) of a rule
came _(not in Port)_. `propertyIdentifier` is `reminder_date` or `due_date`. Without it, any of the two. `.event.property` says which one,
`.diff.before` is `null`, and `.diff.after` has the properties of above with `due_date` and `days_left`, which is 0 when it is late.
`ANY_ENTITY_CHANGE` does not have it.

Each rule is one event. `scorecard_level` is not of Port: with it, "it fell from Gold" is a condition.

### By time

**`SCHEDULE_TRIGGER`**: `cron` has five fields with numbers, in UTC, with 5 minutes or more
between two times. After a stop of Tayzu it fires once, and not once for each time that
it missed.

### By another workflow

**`WORKFLOW_TRIGGER`**: another workflow runs this one, with
[`EXECUTE_WORKFLOW`](#nodes). It has `userInputs`, as above, and an `output`: what the other
one gets, with templates over the nodes of this one.

```json
{
  "type": "WORKFLOW_TRIGGER",
  "userInputs": { "properties": { "service": { "type": "string" } }, "required": ["service"] },
  "output": { "url": "{{ .outputs.repository.report.url }}" }
}
```

**`WORKFLOW_RUN_CONCLUDED_TRIGGER`**: a run of another workflow ended. It has the
`workflowIdentifier`, and `results`, with one or more of `SUCCESS`, `FAILED` and `CANCELLED`. It gives `workflowRun`,
with `identifier`, `workflowIdentifier`, `status` and `result`. It starts some seconds after
the end, once for each run. A run that is refused for its [chain](#limits) starts nothing.

### A policy over data

The lists of `permissions` say who can launch. A `policy` takes away from them: whoever
launches needs one of the lists **and** the policy. An administrator does not need it.

```json
{
  "roles": ["member"],
  "policy": {
    "combinator": "and",
    "rules": [
      {
        "property": { "context": "form", "property": "service.$team" },
        "operator": "in",
        "value": { "context": "userTeams", "property": "$identifier" }
      }
    ]
  }
}
```

This one lets only the team of a service launch it. A `property`, and a `value` too, is one
of these:

| `context`   | `property`                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `form`      | An input, or something of the entity that it names: `.$identifier`, `.$title`, `.$team` or a property |
| `user`      | `$identifier`, the email of who launches                                                              |
| `userTeams` | `$identifier`, all of their teams                                                                     |

The operators are `=`, `!=`, `>`, `<`, `>=`, `<=`, `in`, `notIn`, `contains`, `notContains`,
`containsAny`, `empty` and `notEmpty`. **A value that is missing does not match, also with
the ones that deny**: `!=` over an empty property is a refusal. Whoever is refused gets
`WORKFLOW_NOT_ALLOWED`, and not which rule it was.

## Nodes

**`WEBHOOK`** sends a request.

| Option           | What it is                                                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`            | `https`, port 443, and a host that is written there. A template can fill the path and the query, never the host                                                                                            |
| `method`         | `POST` when it is not there, or `GET`, `PUT`, `PATCH` or `DELETE`                                                                                                                                          |
| `headers`        | Up to 50. Those of the connection, `webhook-*` and `traceparent` are written by Tayzu                                                                                                                      |
| `body`           | Any JSON, with templates in its texts. A text goes as `text/plain`                                                                                                                                         |
| `synchronized`   | `true` when it is not there: the answer has 10 seconds, and a status from 200 to 299 is a success. With `false`, 5 seconds to accept it, and then the run waits for a [report](webhooks.md#report-the-end) |
| `timeoutMinutes` | How long it waits for the report: 1,440 (a day) when it is not there, and up to 43,200 (30 days)                                                                                                           |
| `onTimeout`      | When no report came: `fail`, or `continue`                                                                                                                                                                 |
| `links`          | Up to three `https` addresses for the page of the run, such as the one of the job. Templates, with `.result` as the output of the node, and with no secret and no token of the callback                    |
| `verbose`        | With `true`, the [log](webhooks.md#say-what-it-does) of the step says the method, the host, the status and the time of the request                                                                         |
| `onFailure`      | `terminate` ends the run. With `continue` the next nodes execute, and the output has `error.reason`                                                                                                        |

**`UPSERT_ENTITY`** creates or updates an entity of `blueprintIdentifier`. Its `mapping` has
`identifier`, `title`, `icon`, `team`, `properties` and `relations`. Without `identifier`,
Tayzu makes one. What the mapping does not name stays as it was. It cannot lock or
unlock an entity, or write one that is locked.

**`CONDITION`** chooses a path. Its `outlets` have an `identifier` and an `expression`, and
the first that gives `true` wins:

```json
{
  "identifier": "is_production",
  "config": {
    "type": "CONDITION",
    "outlets": [{ "identifier": "yes", "expression": ".outputs.trigger.production == true" }]
  }
}
```

A connection that leaves it has `"sourceOutletIdentifier": "yes"`, or `"fallback": true` for
when none is true. Without a fallback that path ends, and it is not a failure.

**`INPUT`** asks people, and waits. See [Approvals](approvals.md).

**`EXECUTE_WORKFLOW`** runs another workflow.

| Option                                    | What it is                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `workflowIdentifier`, `triggerIdentifier` | The other workflow and its `WORKFLOW_TRIGGER`. They are written, never a template                                     |
| `input`                                   | The values of its inputs, with templates. An expression that gives `null` leaves the input out                        |
| `wait`                                    | `true` when it is not there: it waits for the end. With `false` it goes on at once                                    |
| `timeoutMinutes`                          | How long it waits: 1,440 (a day) when it is not there, and up to 43,200 (30 days). The other one goes on when it ends |
| `onFailure`                               | As in a webhook. It also counts when the other one fails                                                              |

The other run belongs to who launched the first one, who can see it, and it executes the
version of that moment. **Whoever launches the first one can run the second one through it,
with no permission of their own there.** While a workflow is named by another one, it cannot
be deleted.

**Several paths.** All the connections that leave another node are followed. A node with
several connections into it waits until each path ends or is not chosen, and executes once.

## Templates

A text with `{{ … }}` has [jq](https://jqlang.org/manual/) between the braces. If it is all
the text, the value keeps its type: `"{{ .outputs.trigger.production }}"` gives `true`, and
not `"true"`.

| Name               | What it has                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.outputs.trigger` | The inputs. For an event, `.event` (`type`, `blueprint`, `identifier`, `occurredAt`) and `.diff` (`before`, `after`). For a schedule, `.scheduledFor`. For the end of a run, `.workflowRun` |
| `.outputs.<node>`  | What a node before gave. If its name has a hyphen, `.outputs["my-node"]`                                                                                                                    |
| `.workflow`        | `identifier`, `title` and `version`                                                                                                                                                         |
| `.workflowRun`     | `id`, `createdAt`, `trigger` and `launchedBy` (`type` and `id`, or `null`)                                                                                                                  |
| `.workflowNodeRun` | `id` and `identifier`, and `callbackUrl` and `callbackToken` in a webhook that waits for a report                                                                                           |
| `.secrets.<name>`  | Only in a webhook, and with nothing else between its braces                                                                                                                                 |

A webhook gives `status`, `body` and, when it waited, `report`. An entity gives
`blueprint`, `identifier` and `outcome`. A condition gives `outlet`. An `INPUT` gives `selectedOutlet.identifier` and
`responses`. An `EXECUTE_WORKFLOW` gives `workflowRunIdentifier`, and when it waited, `status`
and what the `output` of the trigger says. A webhook and an entity
can have `variables`, with the shape that you want for their output, and `.result` there is
what the node gave:

```json
{ "variables": { "repository": "{{ .result.body.html_url }}" } }
```

## Limits

| Of              | Limit                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An organization | 100 workflows, 100 secrets, 60 launches a minute, 1,000 runs that wait to start, 5,000 that wait for people, a report or another run (500 of one launcher), and 2 runs that execute at once |
| A workflow      | 256 KiB, 50 nodes, 100 connections, 10 triggers, 30 inputs in each one, and 300 expressions of 4,096 characters                                                                             |
| A form          | 5 pages, 10 rules for each page, 60 expressions, 2 seconds and 256 KiB. See [Forms](forms.md#limits)                                                                                        |
| A node          | 5 seconds for its expressions, and 256 KiB of output                                                                                                                                        |
| A policy        | 20 rules                                                                                                                                                                                    |
| An approval     | 4 KiB of text, 5 buttons, 20 answers for a button, and 200 KiB for all the answers                                                                                                          |
| A request       | 1 MiB. Its answer and its report, 256 KiB                                                                                                                                                   |
| A run           | 4 MiB for all of its outputs                                                                                                                                                                |
| A chain         | 5 workflows that start or run one another. The sixth does nothing: it is stored as failed, or the node that runs it fails with `chain_too_long`                                             |
| Events          | One that waited for more than 24 hours is skipped, and the page of the workflow says how many                                                                                               |
