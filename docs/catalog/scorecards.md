# Scorecards

A scorecard says how good the entities of a blueprint are: rules, in levels, and the level
that each entity has. The decision is
[ADR-0044](../adr/0044-scorecard-level-calculated-when-read.md), and
[ADR-0045](../adr/0045-results-stored-only-for-a-trigger.md) for the notices.

**A level is information, not an access control.** It does not stop a deployment or hide an
entity. Nothing in the policies reads it.

## Who can do what

|                                                            | Administrator | Moderator of the blueprint | Member |
| ---------------------------------------------------------- | ------------- | -------------------------- | ------ |
| See the scorecards, their rules and the levels             | Yes           | Yes                        | Yes    |
| Create, change and delete                                  | Yes           | Yes                        | No     |
| Write a [group](#the-same-standard-for-several-blueprints) | Yes           | No                         | No     |

Every member can read a whole definition, with the values of its conditions. Do not write
in it something that not everybody may know, such as the name of a secret project.

The numbers of a scorecard count only the entities that the person can see, so two people
can see two totals.

## Write one

_Scorecards_, then _New scorecard_, and choose the blueprint. The example has a rule for each of
its first properties. The JSON is Port's:

```json
{
  "identifier": "production-readiness",
  "title": "Production readiness",
  "filter": {
    "combinator": "and",
    "conditions": [{ "property": "lifecycle", "operator": "=", "value": "production" }]
  },
  "levels": [
    { "title": "Basic", "color": "paleBlue" },
    { "title": "Bronze", "color": "bronze" },
    { "title": "Silver", "color": "silver" },
    { "title": "Gold", "color": "gold" }
  ],
  "rules": [
    {
      "identifier": "has-owner",
      "title": "Has an owner",
      "level": "Bronze",
      "query": {
        "combinator": "and",
        "conditions": [{ "property": "$team", "operator": "isNotEmpty" }]
      }
    },
    {
      "identifier": "has-runbook",
      "title": "Has a runbook",
      "description": "Where to look when it does not work.",
      "level": "Silver",
      "query": {
        "combinator": "and",
        "conditions": [{ "property": "runbook", "operator": "isNotEmpty" }]
      }
    }
  ]
}
```

- **`levels`** go from the lowest to the highest. Without them, they are the four above. The
  first one asks for nothing, so no rule can name it.
- **`filter`** is optional: an entity that it leaves out has no level.
- **A condition** is one of the [filter language](search-and-query.md), about the entity
  itself: a property, a property of the status, a relation or a `$` property. It cannot
  look at other entities, use "me" or "my teams", or name another scorecard.
- **`blueprint`**, which Port writes in the same JSON, is accepted when it is the one of the
  page.
- The identifier does not change after it is created.

## How a level is decided

An entity has the last level such that it passes every rule of that level and of the ones
before it. With none, it has the first level. A level with no rules is skipped.

| Rule              | What it means                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Passed            | The entity has what the rule asks for                                                                                            |
| Not passed        | It does not. In the page of the entity, what is missing for the next level comes first                                           |
| Cannot be checked | The blueprint no longer has the property or the relation, or has it with another type. It counts as not passed, for every entity |

When it is the filter that cannot be checked, nobody has a level, and the page says so.

The level is calculated every time that it is read, so a change of an entity or of a rule is
seen at once. There is no history.

## The same standard for several blueprints

A group writes a scorecard in each one of its blueprints. _Scorecards_, the tab _Groups_, then
_New group_. With the same rules for all of them:

```json
{
  "identifier": "readiness",
  "title": "Readiness",
  "levels": [
    { "title": "Basic", "color": "paleBlue" },
    { "title": "Gold", "color": "gold" }
  ],
  "blueprints": ["service", "library"],
  "rules": [
    {
      "identifier": "has-team",
      "title": "Has a team",
      "level": "Gold",
      "query": {
        "combinator": "and",
        "conditions": [{ "property": "$team", "operator": "isNotEmpty" }]
      }
    }
  ],
  "filters": {
    "service": {
      "combinator": "and",
      "conditions": [{ "property": "lifecycle", "operator": "=", "value": "production" }]
    }
  }
}
```

With rules of each one, `scorecards` takes the place of `blueprints`, `rules` and `filters`:
`{ "service": { "rules": […], "filter": {…} }, "library": { "rules": […] } }`.

- **The scorecard of a blueprint is `<blueprint>_<group>`**, such as `service_readiness`. It is as any
  other: a column of the table, a filter, and a tab in the page of an entity.
- **It is changed and deleted only with its group.** A change of the group changes them all together, or none. If a
  rule does not fit one blueprint, the page says which one.
- **A group never takes a scorecard that somebody wrote by hand.** If the name is taken, or the blueprint
  has 10 already, nothing is saved.
- To take a blueprint out, take it out of the list. Its scorecard is deleted.
- The page of the group adds the numbers of its scorecards. When one has too many entities to count, the page
  says that it is missing from the total.

## A workflow when a rule breaks

A workflow can start when an entity stops passing a rule, or passes it again: the
trigger is an `EVENT_TRIGGER` on `_rule_result`, as in Port. What it gives is in
[The definition of a workflow](../workflows/definition.md#the-result-of-a-rule).

| When                                                | What starts                                          |
| --------------------------------------------------- | ---------------------------------------------------- |
| An entity changes, and passes a rule less or more   | The workflow, once for each rule, some seconds later |
| The time passes, for a rule about dates             | The same, within an hour                             |
| The trigger is published for the first time         | Nothing: it stores how everything is                 |
| The scorecard, the rules, or the blueprint changes  | Nothing, for the same reason                         |
| An entity is new, or enters or leaves the `filter`  | Nothing. `ENTITY_CREATED` on its own blueprint can   |
| It breaks a rule and is repaired some seconds later | Nothing, or both                                     |

Results are stored only while the organization has a published workflow with this trigger, and
only for it. The pages always calculate.

### To a chat

One message when a critical service stops passing a rule. `CHAT_URL_PATH` is the secret part of the address that
the chat gives for incoming messages:

```json
{
  "identifier": "rule-broken",
  "title": "Tell the chat that a rule is broken",
  "nodes": [
    {
      "identifier": "broken",
      "config": {
        "type": "EVENT_TRIGGER",
        "event": { "type": "ENTITY_UPDATED", "blueprintIdentifier": "_rule_result" },
        "condition": {
          "type": "JQ",
          "expressions": [
            ".diff.before.properties.result == \"Passed\"",
            ".diff.after.properties.result == \"Not passed\"",
            ".impactedEntity.properties.tier == \"critical\""
          ],
          "combinator": "and"
        }
      }
    },
    {
      "identifier": "tell",
      "config": {
        "type": "WEBHOOK",
        "url": "https://hooks.slack.com/services/{{ .secrets.CHAT_URL_PATH }}",
        "body": {
          "text": "{{ .outputs.trigger.impactedEntity.title | gsub(\"&\"; \"&amp;\") | gsub(\"<\"; \"&lt;\") }} no longer passes {{ .outputs.trigger.diff.after.title | gsub(\"&\"; \"&amp;\") | gsub(\"<\"; \"&lt;\") }}"
        }
      }
    }
  ],
  "connections": [{ "sourceIdentifier": "broken", "targetIdentifier": "tell" }]
}
```

### To an issue

The same trigger, with this `WEBHOOK`. The repository is a property of the service, which whoever edits
the service writes: `@uri` keeps it inside this address, and the token should reach only these repositories:

```json
{
  "type": "WEBHOOK",
  "url": "https://api.github.com/repos/acme/{{ .outputs.trigger.impactedEntity.properties.repository | @uri }}/issues",
  "headers": {
    "authorization": "Bearer {{ .secrets.GITHUB_TOKEN }}",
    "accept": "application/vnd.github+json"
  },
  "body": {
    "title": "{{ .outputs.trigger.diff.after.title }}",
    "body": "{{ .outputs.trigger.impactedEntity.title }} no longer passes this rule of {{ .outputs.trigger.diff.after.properties.scorecard }}."
  }
}
```

An organization can have 1,000 runs waiting. When a change can break a rule for many entities, use a
condition so that only the important ones start something.

## Where a level is seen

- In the tab _Scorecards_ of an entity.
- In a column of the table of the blueprint, one for each scorecard. As any column, it can
  be hidden or moved, for one view or for everybody. The table cannot be sorted by it.
- In the filter of the table: `{ "scorecard": "production-readiness", "operator": "in", "value": ["Basic", "Bronze"] }`.
- In the page of the scorecard, with the number of entities of each level and how many pass
  each rule. A level, or the ones that do not pass a rule, opens the table with that filter.

## The operations

| Operation                                   | Route                                                                         |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| `scorecards.list`                           | `GET /v1/scorecards`, for one blueprint with `?blueprint=`                    |
| `scorecards.create`                         | `POST /v1/blueprints/{blueprint}/scorecards`                                  |
| `scorecards.get`, `.update`, `.delete`      | `GET`, `PUT`, `DELETE /v1/blueprints/{blueprint}/scorecards/{scorecard}`      |
| `scorecards.summary`                        | `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}/summary`               |
| `scorecards.ofEntity`                       | `GET /v1/blueprints/{blueprint}/entities/{entity}/scorecards`                 |
| `scorecards.levels`                         | `POST /v1/blueprints/{blueprint}/entities/scorecards`, for up to 100 entities |
| `scorecardGroups.list`, `.create`           | `GET`, `POST /v1/scorecard-groups`                                            |
| `scorecardGroups.get`, `.update`, `.delete` | `GET`, `PUT`, `DELETE /v1/scorecard-groups/{group}`                           |

`update` replaces the whole definition and needs `expectedVersion`. A machine credential can use
them all, with the role that it has. Each change is in the audit log, and gives no change
event.

## Limits

| Limit                                 | Value   | In the error                      |
| ------------------------------------- | ------- | --------------------------------- |
| Scorecards of a blueprint             | 10      | `scorecard.maxPerBlueprint`       |
| Levels                                | 10      | `scorecard.maxLevels`             |
| Rules                                 | 30      | `scorecard.maxRules`              |
| Conditions of a rule                  | 10      | `scorecard.maxConditions`         |
| Conditions of a scorecard             | 100     | `scorecard.maxTotalConditions`    |
| Conditions about relations or `$team` | 10      | `scorecard.maxRelationConditions` |
| Size of the definition                | 32 KiB  | `scorecard.maxBytes`              |
| Groups of an organization             | 50      | `scorecardGroup.maxPerTenant`     |
| Blueprints of a group                 | 20      | `scorecardGroup.maxBlueprints`    |
| Size of the definition of a group     | 256 KiB | `scorecardGroup.maxBytes`         |

`summary` is a search, so it has the time and the number at once of [one](search-and-query.md#limits). Measured with 100,000
entities of about 3 KB: 1.7 seconds with 20 rules about properties, and 3.7 seconds with 5 more about relations and a filter.
Over 3 seconds it answers `CATALOG_LIMIT_EXCEEDED`, and the page says that there are too many entities
to count. The levels of one entity or of a page of the table do not depend on that number.
