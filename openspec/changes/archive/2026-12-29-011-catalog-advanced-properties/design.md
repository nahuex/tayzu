# Design: 011-catalog-advanced-properties

## Context

`001` has the properties that somebody writes. `005` has a filter language that is turned into SQL, with paths over
relations. `012` calculates the level of a scorecard when it is read (ADR-0044), `013` has a loop in the worker that follows
the changes of the catalog, and `056` has jq loaded and called for 50 objects at once.

## Goals / Non-Goals

- **Goals**: values that are never copied by hand, that can be shown, filtered and used in a scorecard, and that never show
  somebody what they cannot see.
- **Non-Goals**: timers, pages inside of an entity (D1), and history of a value.

## Decisions

### D1. Two changes

The roadmap has eight things in `011`. The three of this change are values that come from other values, and they share the
definition, the reads and the filters. The rest is another matter: a timer is an event at a time, and Swagger and embedded
pages run code of others inside of Tayzu. They go to `060-catalog-timer-and-page-properties`, which `057` needs for its
deadlines, and which needs nothing of this one.

### D2. The JSON is the one of Port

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
      "query": { "combinator": "and", "rules": [{ "property": "status", "operator": "=", "value": "OPEN" }] }
    }
  }
}
```

- A title is one text, as in Port, or one for each language, as the others of Tayzu.
- A name is used once in a blueprint, also against the properties that are written.
- **Mirror**: up to 5 relations and then a property, a calculation, an aggregation, `$identifier`, `$title`, `$team`,
  `$createdAt` or `$updatedAt`. With a relation to many, the value is a list, without repeating, of up to 100. Without a
  related entity there is no value. A mirror of a mirror is refused: the longer path says the same.
- **Calculation**: `type` is `string`, `number`, `boolean`, `array` or `object`. `format` is `url`, `email`, `date-time`,
  `markdown` or `yaml`. `colorized` with `colors` uses the palette of `047`. A result is checked as a property that somebody
  writes, so a `url` is never `javascript:`. One that is not good has failed, also with an unsafe key at any depth.
- **Aggregation**: `count` and `average` of entities, and `sum`, `average`, `min`, `max` and `median` of a number of theirs,
  that somebody writes or that a calculation gives. `query` has conditions on the properties and the relations of the
  target itself, as a rule of a scorecard, and never names who is looking. With no entity, `count` and `sum` are 0, and the
  others have no value.
- Without `pathFilter` it takes the entities one relation away, in either direction, and a target with no relation to this
  blueprint is refused. _(Port: any path between the two, which nobody can see in the definition.)_ With it, one path of up
  to 5 relations: from this blueprint to the target, or with `fromBlueprint`, which is then the target, from there to here.
  Each entity counts once, however many ways lead to it.
- `averageOf` (`hour`, `day`, `week`, `month`) divides by the periods from the first entity that counts until now, at
  least one, in UTC, with `measureTimeBy`. Port does not say from when.
- What Port has and Tayzu does not is refused with its reason: `spec` (it is `060`), the formats `user`, `team` and `ipv6`,
  `countDistinct`, several paths, and an aggregation of a mirror or of another aggregation, also inside its `query`. So no
  value ever needs itself.
- **No system blueprint has them, and no path goes through one**, except `_team`: the identifier of a `_user` is an email.
- A save that leaves one of these with something that it cannot use, also in another blueprint, is refused, and says which
  ones: a property or a relation that goes, another type, or another target. The saves of the blueprints of an organization
  go one after the other, so that two of them cannot cross.

### D3. A mirror and an aggregation are worked out when they are read

They are SQL over what there is, so they are never old, there is nothing to repair, and nothing is stored. It is what
Tayzu does with scorecards (ADR-0044). Port stores the aggregations and repeats them every 15 minutes.

- **They are read apart from the page**, with an operation of their own (D6): up to 100 entities, only the properties that
  are asked for, in 3 seconds, and with one of the places of a search. When it takes longer, the table is there and those
  cells say that they could not be worked out.
- A mirror gives up to 4 KiB for each value and 16 KiB for each entity, measured in SQL. A larger one says that it is too
  large.
- A filter by one of them has the limits of any search: 3 seconds, and then it says that it takes too long.
- An aggregation in a filter is worked out for every entity at once, and not one by one.
- Measured on simple tables with 100,000 services, 500,000 relations and no filter of Cerbos: a filter by a count takes
  0.5 seconds, by a median 0.8, and a count for a page of 100 takes 3 ms.

_Rejected:_ **to store them every 15 minutes, as Port.** A value that everybody knows is old, a pass over everything four
times an hour, and nobody could be shown only what they can see.

### D4. A calculation is stored, some seconds after the change

jq cannot run inside of a query, so to filter by a calculation it has to be stored. The worker of the workflows does it:

1. In each turn it takes the entities that changed since its place, up to 200, evaluates them in groups of 50, and stores
   the values with the version of the entity. No jq runs inside a transaction, and an older version never replaces a newer
   one.
2. When the definitions of a blueprint change, it goes over all of its entities. Until then those values are empty, and
   never the ones of the definition before.
3. Every hour it goes over the calculations that use `now`, a mirror or an aggregation, because those change with no change
   of the entity. Port does the same.

20 calculations over 50 entities take 17 ms of jq, so 100,000 entities are some 35 seconds of it, without the writes.

- An expression is read when it is saved as the others of Tayzu are, with `readJqSource`, and then compiled: no `env`, no
  `input`, and nothing that closes what it did not open.
- The expression sees the same object as a condition of a workflow: `.identifier`, `.title`, `.properties`, `.relations`,
  `.team` and the dates, with the mirrors and the aggregations that it names inside `.properties` (D5). Not another
  calculation of the same blueprint, as in Port, and not the relations to a system blueprint, except `_team`.
- An answer says when the values are from before the last change, and the page asks again.
- A result that fails has no value, and the page says so. The definition says how many failed, and never the text of jq.
- **Calculations use one of the three places that a process has for jq**, never more, so the conditions of the workflows
  always have the others. An organization leaves its turn after 10 seconds and goes to the end of the line. A slow one makes
  its own late, and the calculations of the others by 10 seconds at most for each slow one.
- An organization with no calculation pays nothing.

_Rejected:_ **to evaluate inside of the write**, so that the answer has the value. A sync of 10,000 entities would wait for
jq, every write would depend on it, and the pass over everything would be needed anyway.

### D5. Nobody sees more than before

Who sees everything in an organization sees every value. A viewer of a team, a moderator who is not a member, or a machine,
sees only some entities or lists none, and a mirror could show them another one. So:

- **Every entity on a path counts only if the caller can list it**, the ones in the middle and the last one, in a mirror, in
  a `pathFilter` and in the `query` of an aggregation. The filter of Cerbos is in the same query for each of them. Today a
  path of `005` checks the entity that has the relation and not the one that it points at.
- **Who can list nothing gets no value from others**: a mirror is empty and a count is 0. A plan that says no is never a
  query without a filter.
- So a number can be another one for them. It is the same as a search.
- **A calculation gets only the mirrors and the aggregations that its text names** as `.properties.name` or
  `.properties["name"]`. One that names any is _restricted_, because it was worked out with everything: only who can list
  everything gets it. A mirror, an aggregation, a `query` or a calculation that uses a restricted one is restricted too.
- The others are told that they cannot see that value, and this comes only from the definition: never that it failed or that
  it is not ready. In a filter it has no value for them, also with `!=` and `isEmpty`.
- The rules of a scorecard see everything, as today, and those people do not see scorecards.

### D6. Where they are

- **The API**: `entities.computed`, `POST /v1/blueprints/{blueprint}/entities/computed`, with up to 100 entities and the names
  of the properties. It gives each value, or why there is none. It asks `view` for each entity, and one that the caller
  cannot see is not there, as one that does not exist. The entity of today does not change, so what is read can be sent
  back as it is. A write that has one of these properties is refused.
- **The table**: a column for each one, hidden until somebody shows it. It does not sort by them, as by no other
  property.
- **The page of an entity**: with the others in "Details", with a mark that says that Tayzu works it out.
- **Filters, saved views, forms and scorecards**: as any property of their type. A rule of a scorecard that uses one is
  evaluated every hour for its trigger, as the ones about dates.

### D7. They are not a change

A value that changes makes no version, no entry in the history and no event, so it starts no workflow. Port starts one for
a calculation. Here one entity could start one for each of the thousands that mirror it. A rule of a scorecard does start
one (`013`), once for each entity and with its limits.

### D8. The tables

Migration `0027`, with the isolation, the grants and the purge of `0025`:

- `catalog_blueprint.computed`, `jsonb`: the three lists, in the order in which they were written. Null for the blueprints
  that exist, and when there is none.
- `catalog_entity_calculation`: `tenant_id` and `entity_id` (its key), `entity_version`, `basis` (a hash of the definitions
  and of the types of what they use), `results` (`jsonb`: each value, or why there is none) and `computed_at`. It goes with
  its entity.
- `catalog_calculation_cursor`: `tenant_id` (its key), `last_seq` (up to which change it is up to date), `passes` (`jsonb`: for
  each blueprint its basis, how far a pass is, and when the next one is) and `next_at` (its next turn).

The worker writes with `tayzu_app` inside of the organization, and `tayzu_workflows` gets `SELECT` on
`catalog_calculation_cursor` to know whose turn it is, and never on the values.

## Limits

For each blueprint: 20 mirrors, 20 calculations of 4,096 characters, and 10 aggregations. 5 relations in a path, and 20
rules in the filter of an aggregation. Each calculation has 2 seconds for a group of 50 entities, and what
they read for it has 5. A mirror or a calculation has 4 KiB for each value, and 16 KiB for an entity.

## Observability contract

- Span `catalog.entity.computed`, for the read of the values: `tayzu.catalog.computed.count` and
  `tayzu.catalog.computed.outcome` (`ok`, `timeout`).
- Span `catalog.calculations.turn`, one for each step, with the organization, `tayzu.catalog.calculations.outcome` (`moved`,
  `idle`, `lost`, `late`), `tayzu.catalog.calculations.entities` and `error.type`.
- Counter `tayzu.catalog.calculations`, with `tayzu.catalog.calculations.outcome`: `stored`, `failed` and `too_large` for each
  value, and `timeout` for each calculation that did not end for a group of entities.
- Histogram `tayzu.catalog.calculations.lag`, in seconds, from the oldest change of a step to its evaluation.
- Log event `catalog.calculations_failed`, once for each step with failures, with the organization and
  `tayzu.catalog.calculations.count`.

Never the name of a property, a value or an expression.

## Risks

| Id | Risk | Answer |
| --- | --- | --- |
| T1 | A filter by an aggregation is slow over 100,000 entities | Worked out for all at once, and measured again with the real tables and the filter of Cerbos before anything else is built on it (task 3.4). If it takes more than 3 seconds, the human decides |
| T2 | One organization makes the others wait | One place of three, 10 seconds for each turn, and 200 entities in each step (D4) |
| T3 | A value shows what somebody cannot see | D5, and a test for each kind with a viewer of a team and a moderator who is not a member, in reads and in filters |
| T4 | Two blueprints with calculations that read each other | Each pass moves one step, once an hour. It never repeats by itself |
| T5 | Nobody can write them without the API | `061-blueprint-editor`, right after this change |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | **Approved by the human in chat on 2026-12-29**, with the pull request and its merge when CI is green: split in two (D1), mirrors and aggregations worked out when they are read (D3), calculations stored some seconds later (D4), and `061-blueprint-editor` right after this change (T5) |
| Q2 | The six blocking findings of the security review of the design | Fixed in the text before Checkpoint 1: a denied plan, every entity of a path, what a calculation reads, how an expression is read, the places of jq, and the limits of a read (D2 to D6). **Orchestrator choice.** |
| Q3 | The names of the outcomes in the telemetry | With the prefix of the catalog, as every other attribute has it. **Orchestrator choice.** |
| Q4 | A gauge of the oldest change, or how late each step is | A histogram, as the results of the rules have: a gauge would mix all the organizations. **Orchestrator choice.** |
| Q5 | A calculation that does not end | It has failed for that group of entities, and it does not run again for 10 minutes in that process. Without it, an organization with many of them would never move on. **Orchestrator choice.** |
| Q6 | A rule of a scorecard over a calculation that is not worked out yet | Its first pass waits until every entity has its value, and a change waits for the calculations of that change. Otherwise every value that arrives late would be told as a rule that changed. **Orchestrator choice.** |
| Q7 | The findings of the security review of the code | What an expression names is read for each group of 50 entities, in 5 seconds at most and never after the turn. When it takes longer, the calculations that need it are as one that does not end (Q5). The count of the ones that failed has 1 second and is only for who can list everything, and who sees none of the entities is not told whether a property exists. **Orchestrator choice.** |
| Q8 | Checkpoint 3: migration `0027` | **Approved by the human in chat on 2026-12-29**: the column `computed`, the two tables with their isolation, grants and purge, and `SELECT` on the cursor for `tayzu_workflows` |
| Q9 | T1, measured with 100,000 services and 500,000 incidents | A page of 100 takes 10 to 20 ms. A filter by an aggregation takes 0.7 to 1.9 seconds for who sees everything, and 2.5 to 3.4 for who sees a part, with a limit of 3. **Accepted by the human in chat on 2026-12-29**: at that size it can say that it takes too long |
| Q10 | Checkpoint 2 | **Approved by the human in chat on 2026-12-29**, with the merge when CI is green. The review had one blocking finding, fixed with tests (Q7); the reviewer did not look at the fix again |
