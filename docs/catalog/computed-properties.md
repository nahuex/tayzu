# Properties that Tayzu works out

A blueprint can have properties that nobody writes: Tayzu gets their value from other data. What is
stored and what is not is in [ADR-0049](../adr/0049-values-of-others-worked-out-when-read.md).

| Kind                                            | What it shows                          | When it changes                            |
| ----------------------------------------------- | -------------------------------------- | ------------------------------------------ |
| [Mirror](#mirrors) (`mirrorProperties`)         | A value of a related entity            | At once                                    |
| [Aggregation](#aggregations) (`aggregation...`) | A count, a sum or an average of others | At once                                    |
| [Calculation](#calculations) (`calculation...`) | What a jq expression gives             | Some seconds later, or [in an hour](#when) |

Administrators write them in [the editor of blueprints](blueprint-editor.md), or with `blueprints.create`
and `blueprints.update`. The JSON is Port's:

```json
{
  "mirrorProperties": { "domain": { "title": "Domain", "path": "system.domain.$title" } },
  "calculationProperties": {
    "docs": {
      "title": "Docs",
      "type": "string",
      "format": "url",
      "calculation": "\"https://docs.example.com/\" + .identifier"
    }
  },
  "aggregationProperties": {
    "openIncidents": {
      "title": "Open incidents",
      "target": "incident",
      "calculationSpec": { "calculationBy": "entities", "func": "count" },
      "query": {
        "combinator": "and",
        "rules": [{ "property": "status", "operator": "=", "value": "OPEN" }]
      }
    }
  }
}
```

A name is used once in a blueprint, also against the properties that people write. An entity cannot be
written with a value for one of them.

## Mirrors

`path` has up to 5 relations, with dots, and then a property, a calculation, an aggregation,
`$identifier`, `$title`, `$team`, `$createdAt` or `$updatedAt`.

- With a relation to many, the value is a list, without repeating, of up to 100.
- With no related entity, there is no value.
- A mirror of a mirror is refused: write the longer path.

## Aggregations

| `calculationBy` | `func`                                   | Over                                                           |
| --------------- | ---------------------------------------- | -------------------------------------------------------------- |
| `entities`      | `count`, `average`                       | The entities of `target`                                       |
| `property`      | `sum`, `average`, `min`, `max`, `median` | A number of theirs, `property`, also one that is a calculation |

- **Which entities.** The ones of `target` that are one relation away, in either direction.
  `pathFilter` names a longer way: `[{ "path": ["service", "system"], "fromBlueprint": "incident" }]`
  goes from the target to here, and without `fromBlueprint` it goes from here. Each entity counts once.
- **`query`** leaves only some of them, with conditions on the properties and relations of the target.
- **`averageOf`** (`hour`, `day`, `week`, `month`), with `measureTimeBy`, divides by the periods
  since the first entity that counts, at least one, in UTC. `total` divides by the entities.
- With no entity, `count` and `sum` are 0, and the others have no value.

## Calculations

`calculation` is a jq expression over the entity, as a condition of a workflow sees it: `.identifier`,
`.title`, `.properties`, `.relations`, `.team` and the dates. `type` is `string`, `number`, `boolean`,
`array` or `object`, and a `format` and `colors` are optional.

- It can read a mirror or an aggregation of the same blueprint, by its name:
  `.properties.openIncidents`. It cannot read another calculation of the same blueprint.
- The result has to be a good value for its type. A `url` that starts with `javascript:` has failed.
- `blueprints.get` says how many entities have a value that failed, in `computed.<name>.failed`, to who can
  list everything.

### When

- After a change of the entity, some seconds later. Until then the answer has the value of before,
  with `stale`.
- After a change of the definition, Tayzu goes over every entity. Until then there is no value.
- Every hour when the expression uses `now`, a mirror or an aggregation.
- One that takes more than 2 seconds for a group of entities, or whose mirrors and aggregations take more
  than 5, has failed for them. It is tried again
  when the entity or the definition changes, or in the hourly pass.

The workflows worker does it. When the worker is stopped, everything else works, and the calculations
stay as they are.

## What each person sees

**Nobody sees more than before.** A mirror and an aggregation use only the entities that the person can
list, the ones in the middle of a path too, so two people can see two numbers.

A calculation that reads a mirror or an aggregation was worked out with everything. Who cannot list
everything is told that they cannot see that value, and in a filter it has no value for them. The
rules of a scorecard see everything.

## Where they are

- **The table** has a column for each one, hidden until somebody shows it. It cannot be sorted by them.
- **The page of an entity** has them in "Details", with a mark.
- **Filters, saved views and scorecards** use them as any property of their type.
- **The API**: `entities.computed` gives the values of up to 100 entities, apart from `entities.get`. Each
  one is a `value`, or a `problem`:

| `problem`     | Means                                                                 |
| ------------- | --------------------------------------------------------------------- |
| `not_ready`   | It is being worked out. Ask again in some seconds                     |
| `failed`      | The expression failed, took too long, or gave a value of another type |
| `too_large`   | More than 4 KiB, or more than 16 KiB with the others of the entity    |
| `not_allowed` | It comes from entities that you may not see                           |

A new value is not a change of the entity: it has no version, no place in the history, and it starts no
workflow. [A rule of a scorecard](scorecards.md#a-workflow-when-a-rule-breaks) that uses it does.

## A property that is in use

A property or a relation that one of these uses cannot be deleted, nor change its type or target, also
from another blueprint. The answer says which ones use it.

## Limits

| What                               | Limit                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------- |
| Of each blueprint                  | 20 mirrors, 20 calculations and 10 aggregations                             |
| An expression                      | 4,096 characters                                                            |
| Relations in a path                | 5                                                                           |
| Rules in the `query`               | 20                                                                          |
| A read of the values, and a filter | 3 seconds. With very many entities, a filter can say that it takes too long |

## What Port has and Tayzu does not

Each one is refused with its reason: timers and embedded pages (`spec`), the formats `user`, `team` and
`ipv6`, `countDistinct`, several paths in `pathFilter`, and an aggregation of a mirror or of another
aggregation. A system blueprint has none of these properties, and only `_team` can be in a path.
