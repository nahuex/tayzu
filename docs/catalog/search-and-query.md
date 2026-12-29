# Search and query

How to ask the catalog for entities with a filter. The decision is
[ADR-0034](../adr/0034-catalog-filter-language.md).

## The operation

`entities.query`, `POST /v1/blueprints/{blueprint}/entities/search`, returns a page of
the entities of one blueprint. Without `query` it is the same page as `entities.list`.

```json
{
  "query": {
    "combinator": "and",
    "rules": [
      { "property": "tier", "operator": "in", "value": ["critical", "high"] },
      { "relation": "system", "operator": "=", "value": "payments" }
    ]
  },
  "sort": "title",
  "order": "asc",
  "pageSize": 50,
  "timeZone": "America/Argentina/Buenos_Aires"
}
```

- `sort`, `order`, `pageSize` and `cursor` work as in the list. A cursor belongs to one
  sort and order. Send it with the same filter.
- `timeZone` is an IANA name. It decides when "today" starts. Without it, UTC.
- The caller sees only what they may list. A caller who may list nothing gets an empty
  page.

## Properties

| Name                       | What it is                           |
| -------------------------- | ------------------------------------ |
| `tier`                     | A property of the entity             |
| `status:health`            | A property of the observed status    |
| `$identifier`, `$title`    | The identifier and the title         |
| `$createdAt`, `$updatedAt` | When it was created and changed      |
| `$createdBy`, `$updatedBy` | The id of who created and changed it |
| `$team`                    | The team that owns it                |

## Operators

| Type                                | Operators                                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Text, enum                          | `=`, `!=`, `in`, `notIn`, `contains`, `doesNotContains`, `beginsWith`, `doesNotBeginsWith`, `endsWith`, `doesNotEndsWith` |
| Number                              | `=`, `!=`, `>`, `>=`, `<`, `<=`, `in`, `notIn`                                                                            |
| True or false                       | `=`, `!=`                                                                                                                 |
| Date                                | `=`, `!=`, `>`, `>=`, `<`, `<=`, `between`, `notBetween`                                                                  |
| List                                | `contains`, `doesNotContains`, `containsAny`, on whole items                                                              |
| `$team`, `$createdBy`, `$updatedBy` | `=`, `!=`, `in`, `notIn`                                                                                                  |

`isEmpty` and `isNotEmpty` work on every property, on `$team` and on relations. They do
not work on the other `$` properties, which always have a value.

`between` takes `{ "from": …, "to": … }` or `{ "preset": "lastWeek" }`. The presets are
`yesterday`, `today`, `tomorrow`, `lastDay`, `lastWeek`, `last2Weeks`, `lastMonth`,
`last3Months`, `last6Months`, `last12Months`, `last2Years`, `last3Years`, `nextDay`,
`nextWeek`, `next2Weeks`, `nextMonth`, `next3Months`, `next6Months` and `next12Months`.

## Relations

- **One relation of the entity**:
  `{ "relation": "system", "operator": "=", "value": "payments" }`, also with `!=`, `in`,
  `notIn`, `isEmpty` and `isNotEmpty`.
- **Directly related to an entity**:
  `{ "operator": "relatedTo", "blueprint": "system", "value": "payments", "direction": "upstream" }`.
  `upstream` gives the entities it points at, `downstream` the ones that point at it. Without
  `direction`, both.
- **Along a path**:
  `{ "property": { "path": ["system", "domain"] }, "operator": "matchAny", "value": "retail" }`.
  With `fromBlueprint`, the path starts at the named entity and leads to the results. A step
  can repeat a relation from a blueprint to itself:
  `{ "relation": "parent", "maxHops": 3 }`.

A relation counts only when the caller may list the entity that declares it. Only the
relations that people declare count, not the ones of the observed status.

## Properties that Tayzu works out

A [mirror, a calculation or an aggregation](computed-properties.md) is filtered as a property of its type.
One that is not ready, that failed or that the person cannot see is as a property with no value:
`isEmpty` finds it.

## Scorecards

- **The level** in a [scorecard](scorecards.md) of the blueprint, with `=`, `!=`, `in` or `notIn`:
  `{ "scorecard": "production-readiness", "operator": "in", "value": ["Basic", "Bronze"] }`.
- **Whether it passes a rule**:
  `{ "scorecard": "production-readiness", "scorecardRule": "has-owner", "operator": "=", "value": false }`.

An entity that the scorecard leaves out has no level. `!=` and `notIn` match it. For a rule, neither
`true` nor `false` does. A trigger or a `usersQuery` of a workflow cannot use these rules.

## "Me" and "my teams"

```json
{
  "property": "$team",
  "operator": "in",
  "value": { "context": "userTeams", "property": "$identifier" }
}
```

- `{ "context": "user", "property": "$identifier" }` is the person who asks. It works on
  relations to `_user`, `$createdBy` and `$updatedBy`.
- `{ "context": "userTeams", "property": "$identifier" }` are their teams. It works on
  relations to `_team` and on `$team`, where `["My Teams"]` means the same.
- A machine credential is not a person. A rule with one of these values matches nothing
  for it, whatever the operator.

A saved view or a shared link keeps the words, so each reader sees their own entities.

## What Port does not state

These points are our choice. Check them when you bring a configuration from Port.

| Point                           | Here                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| An entity without a value       | The negative operators match it, the others do not                                 |
| Upper and lower case            | `=`, `!=`, `in` and `notIn` are exact; the text searches ignore case               |
| An empty text or an empty list  | Counts as empty                                                                    |
| A list                          | The operators compare whole items, not parts of a text                             |
| Periods                         | `yesterday`, `today` and `tomorrow` are calendar days; the others end or start now |
| Time zone                       | The one of the request, else UTC                                                   |
| `relatedTo`                     | One relation away, not further                                                     |
| A stored value of an older type | Counts as no value                                                                 |
| A name that does not exist      | An error, never ignored                                                            |

Only `$identifier` of the person and of their teams can be used as a value.

## Limits

| Limit                          | Value                            | In the error               |
| ------------------------------ | -------------------------------- | -------------------------- |
| Size of the filter             | 16 KiB                           | `filter.maxBytes`          |
| Rules, groups included         | 50                               | `filter.maxRules`          |
| Depth of groups                | 5                                | `filter.maxDepth`          |
| Rules on relations and `$team` | 5                                | `filter.maxRelationRules`  |
| Rules on scorecards            | 2                                | `filter.maxScorecardRules` |
| Steps in a path                | 5                                | `filter.maxPathSteps`      |
| Hops, over the whole filter    | 15                               | `filter.maxHops`           |
| Values in a list               | 100                              | `filter.maxListValues`     |
| Length of a text               | 256                              | `filter.maxTextLength`     |
| Time of a search               | 3 seconds                        | `filter.duration`          |
| Searches at once, per replica  | 3 per caller, 5 per organization | `filter.concurrency`       |

They all answer `CATALOG_LIMIT_EXCEEDED`, with the name in `details.limit`. After
`filter.concurrency`, ask again. After `filter.duration`, add a rule that narrows the
search, or use fewer hops.

A filter that is not valid answers `CATALOG_VALIDATION_FAILED`, with the path of each
rule that is wrong, such as `/query/rules/0/operator`. The message never repeats a value.

## In a saved view

The configuration of a view can have a `filter`, in the same language. It is checked
against the blueprint every time the view is saved. When the blueprint changes later,
the view keeps its filter, and a search with it is refused until someone corrects it: a
view never shows more than its filter asked for.

A shared view shows its filter, values included, to everyone who can see the blueprint.
