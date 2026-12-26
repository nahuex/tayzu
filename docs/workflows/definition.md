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

| Option        | What it is                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `userInputs`  | `properties`, `required` and `order`. An input is a property of the [catalog](../adr/0008-catalog-property-schema-subset.md), and its `format` can also be `entity` (with its `blueprint`), `user` or `team` |
| `permissions` | `roles`, `users` and `teams`. One that matches is enough. Without it, only administrators                                                                                                                    |

**`EVENT_TRIGGER`**: an entity changed. `event` has `blueprintIdentifier` and a `type`:
`ENTITY_CREATED`, `ENTITY_UPDATED`, `ENTITY_DELETED` or `ANY_ENTITY_CHANGE`. A `condition`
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

**`SCHEDULE_TRIGGER`**: `cron` has five fields with numbers, in UTC, with 5 minutes or more
between two times. After a stop of Tayzu it fires once, and not once for each time that
it missed.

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

**Several paths.** All the connections that leave another node are followed. A node with
several connections into it waits until each path ends or is not chosen, and executes once.

## Templates

A text with `{{ … }}` has [jq](https://jqlang.org/manual/) between the braces. If it is all
the text, the value keeps its type: `"{{ .outputs.trigger.production }}"` gives `true`, and
not `"true"`.

| Name               | What it has                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.outputs.trigger` | The inputs. For an event, `.event` (`type`, `blueprint`, `identifier`, `occurredAt`) and `.diff` (`before`, `after`). For a schedule, `.scheduledFor` |
| `.outputs.<node>`  | What a node before gave. If its name has a hyphen, `.outputs["my-node"]`                                                                              |
| `.workflow`        | `identifier`, `title` and `version`                                                                                                                   |
| `.workflowRun`     | `id`, `createdAt`, `trigger` and `launchedBy` (`type` and `id`, or `null`)                                                                            |
| `.workflowNodeRun` | `id` and `identifier`, and `callbackUrl` and `callbackToken` in a webhook that waits for a report                                                     |
| `.secrets.<name>`  | Only in a webhook, and with nothing else between its braces                                                                                           |

A webhook gives `status`, `body` and, when it waited, `report`. An entity gives
`blueprint`, `identifier` and `outcome`. A condition gives `outlet`. A webhook and an entity
can have `variables`, with the shape that you want for their output, and `.result` there is
what the node gave:

```json
{ "variables": { "repository": "{{ .result.body.html_url }}" } }
```

## Limits

| Of              | Limit                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| An organization | 100 workflows, 100 secrets, 60 launches a minute, 1,000 runs that wait to start, and 2 runs that execute at once |
| A workflow      | 256 KiB, 50 nodes, 100 connections, 10 triggers, 30 inputs in each one, and 300 expressions of 4,096 characters  |
| A node          | 5 seconds for its expressions, and 256 KiB of output                                                             |
| A request       | 1 MiB. Its answer and its report, 256 KiB                                                                        |
| A run           | 4 MiB for all of its outputs                                                                                     |
| A chain         | 5 workflows that start one another. The sixth is stored as failed, and does nothing                              |
| Events          | One that waited for more than 24 hours is skipped, and the page of the workflow says how many                    |
