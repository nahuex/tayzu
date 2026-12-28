# Scorecards

A scorecard says how good the entities of a blueprint are: rules, in levels, and the level
that each entity has. The decision is
[ADR-0044](../adr/0044-scorecard-level-calculated-when-read.md).

**A level is information, not an access control.** It does not stop a deployment or hide an
entity. Nothing in the policies reads it.

## Who can do what

|                                                | Administrator | Moderator of the blueprint | Member |
| ---------------------------------------------- | ------------- | -------------------------- | ------ |
| See the scorecards, their rules and the levels | Yes           | Yes                        | Yes    |
| Create, change and delete                      | Yes           | Yes                        | No     |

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

## Where a level is seen

- In the tab _Scorecards_ of an entity.
- In a column of the table of the blueprint, one for each scorecard. As any column, it can
  be hidden or moved, for one view or for everybody. The table cannot be sorted by it.
- In the filter of the table: `{ "scorecard": "production-readiness", "operator": "in", "value": ["Basic", "Bronze"] }`.
- In the page of the scorecard, with the number of entities of each level and how many pass
  each rule. A level, or the ones that do not pass a rule, opens the table with that filter.

## The operations

| Operation                              | Route                                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------- |
| `scorecards.list`                      | `GET /v1/scorecards`, for one blueprint with `?blueprint=`                    |
| `scorecards.create`                    | `POST /v1/blueprints/{blueprint}/scorecards`                                  |
| `scorecards.get`, `.update`, `.delete` | `GET`, `PUT`, `DELETE /v1/blueprints/{blueprint}/scorecards/{scorecard}`      |
| `scorecards.summary`                   | `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}/summary`               |
| `scorecards.ofEntity`                  | `GET /v1/blueprints/{blueprint}/entities/{entity}/scorecards`                 |
| `scorecards.levels`                    | `POST /v1/blueprints/{blueprint}/entities/scorecards`, for up to 100 entities |

`update` replaces the whole definition and needs `expectedVersion`. A machine credential can use
them all, with the role that it has. Each change is in the audit log, and gives no change
event.

## Limits

| Limit                                 | Value  | In the error                      |
| ------------------------------------- | ------ | --------------------------------- |
| Scorecards of a blueprint             | 10     | `scorecard.maxPerBlueprint`       |
| Levels                                | 10     | `scorecard.maxLevels`             |
| Rules                                 | 30     | `scorecard.maxRules`              |
| Conditions of a rule                  | 10     | `scorecard.maxConditions`         |
| Conditions of a scorecard             | 100    | `scorecard.maxTotalConditions`    |
| Conditions about relations or `$team` | 10     | `scorecard.maxRelationConditions` |
| Size of the definition                | 32 KiB | `scorecard.maxBytes`              |

`summary` is a search, so it has the time and the number at once of [one](search-and-query.md#limits). Measured with 100,000
entities of about 3 KB: 1.7 seconds with 20 rules about properties, and 3.7 seconds with 5 more about relations and a filter.
Over 3 seconds it answers `CATALOG_LIMIT_EXCEEDED`, and the page says that there are too many entities
to count. The levels of one entity or of a page of the table do not depend on that number.
