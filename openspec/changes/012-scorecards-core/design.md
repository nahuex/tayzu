# Design: 012-scorecards-core

## Context

`005` left what a scorecard needs: a language of conditions with Port's names, and a compiler that turns a condition into SQL
that is true or false, never unknown (ADR-0034). `047` left the pattern for a document of a blueprint that administrators and
moderators change, with a version (the layout).

## Goals / Non-Goals

**Goals:** a level that is never old, the same for everybody who may see the entity, and an answer in under two seconds for
20 rules over 100,000 entities, and in 50 ms for a page of the table.

**Non-Goals:** events, history, groups, a weight for each rule, and a formula of one's own for the level.

## Decisions

### D1. The definition

Port's JSON, so that a scorecard written for Port works here (decision D8 of the roadmap):

```json
{
  "identifier": "production-readiness",
  "title": "Production readiness",
  "filter": { "combinator": "and", "conditions": [{ "property": "tier", "operator": "=", "value": "critical" }] },
  "levels": [
    { "title": "Basic", "color": "paleBlue" },
    { "title": "Bronze", "color": "bronze" },
    { "title": "Gold", "color": "gold" }
  ],
  "rules": [
    {
      "identifier": "has-owner",
      "title": "Has an owner",
      "description": "Somebody answers for it",
      "level": "Bronze",
      "query": { "combinator": "and", "conditions": [{ "property": "$team", "operator": "isNotEmpty" }] }
    }
  ]
}
```

- **Levels**, from the lowest. Without `levels`, Port's: Basic, Bronze, Silver and Gold. The colors are Port's 17. Two levels
  cannot have the same title.
- **Conditions** are those of `005`: the same operators, presets and refusals. Port writes `conditions` here and `rules` in a
  search; the meaning is the same. As in Port, they are not nested. Port's old `not` in a
  condition is refused.
- **A condition looks only at the entity itself**: its properties, those of its `status`, its relations, `$team` (its own
  team, as `005` reads it) and what the catalog knows of it, such as `$updatedAt`. These are refused: paths, `relatedTo`,
  "me" and "my teams". With one of them, two people could see two levels for one entity, or learn something of an entity that
  they cannot see.
- **Dates** use UTC, for the same reason.
- **There is at least one rule, and the first level has none.** Who fails everything is there. Port does not say what a rule
  of it would do, so it is refused.
- `properties` and `relations`, which in Port extend a scorecard and its rules, are refused: nothing here would show them.
- **Identifiers** are Port's without what cannot go in an address or could be anything but a name: letters without accents,
  digits and `@ _ . : = -`, up to 100, from a letter or a digit. One of a rule has no `.` and no `:`, as in Port.
- **Limits**: 10 scorecards for each blueprint, 10 levels, 30 rules, 10 conditions in a rule or in the filter, 100 in all, of
  which 10 about relations or `$team`, and 32 KiB. They are checked before anything else.

### D2. The level is calculated when it is read

One `SELECT` has a condition for each rule, from the compiler of `005`. Nothing about a result is stored.

Measured on 2026-12-28 in the sandbox, PostgreSQL 18, 100,000 entities of about 3 KB, all counted, no index:

| Rules | Each one reads the document | The document is read once |
| --- | --- | --- |
| 1 | 0.4 s | |
| 10 | 2.8 s | |
| 20 | 5.1 s | 1.5 s |
| 20, over 10,000 entities | 0.5 s | |

And 10 conditions about relations, with about 700,000 relations in the organization:

| Entities | A set for each condition, as `005` does | A lookup for each entity |
| --- | --- | --- |
| 100,000 | 0.9 s | 9.4 s |
| 100 | 0.7 s | 0.01 s |
| 1 | 0.7 s | 0.002 s |

So the compiler of `005` gets two options, and its rules stay the same:

- **The document of a row is read once** for all the conditions. The tenant and the plan of the caller apply first, to
  `catalog_entity` by its name, in the inner `SELECT`. Only what passed them is evaluated.
- **A relation can be looked up from the entity**, and not as a set. `ofEntity` and `levels` use this one, on the
  entities that were already read. `summary` and the filter use sets.

_Rejected:_ **storing each result, as Port does.** Port has an entity for each rule and entity, up to five million, and
calculates them in the background. Then a level can be old, "in the last 30 days" has to be calculated again every day, and a
change of one rule writes as many rows as entities. It would give two things that this change does not have: an event when a
level changes, and history. `013` needs the first. It can compare the entity before and after its change, which the events of
the catalog already carry, and store only the level.

### D3. What an entity gets

- An entity that the filter leaves out has no level in that scorecard: it is not at the first level.
- Its level is the last one that has rules, such that it passes every rule of it and of the ones before. Without one, it is at
  the first level. A level with no rules is skipped, as in Port: nobody gets it, and it stops nobody.
- **When a condition cannot be checked** because the blueprint does not have the property or the relation any more, or has it
  with another type, its rule is not passed, for any entity, and says so. If it is in the filter, the scorecard gives no
  level to anybody, and says so. Nobody gets a better level by deleting a property. Changing the blueprint is not
  blocked.

### D4. The operations

In `packages/catalog`, through the pipeline of every operation. The routes are Port's where Port has one.

| Operation | Route | Who |
| --- | --- | --- |
| `scorecards.list` | `GET /v1/scorecards`, `?blueprint=` | `list` on `scorecard` |
| `scorecards.get` | `GET /v1/blueprints/{blueprint}/scorecards/{scorecard}` | `view` |
| `scorecards.create` | `POST /v1/blueprints/{blueprint}/scorecards` | `create` |
| `scorecards.update` | `PUT /v1/blueprints/{blueprint}/scorecards/{scorecard}` | `update` |
| `scorecards.delete` | `DELETE`, the same | `delete` |
| `scorecards.summary` | `GET …/{scorecard}/summary` | `view`, and the plan of `list` of the entities |
| `scorecards.ofEntity` | `GET /v1/blueprints/{blueprint}/entities/{entity}/scorecards` | `view` on the entity |
| `scorecards.levels` | `POST /v1/blueprints/{blueprint}/entities/scorecards` | The plan of `list` of the entities |

- `update` replaces the whole definition and needs `expectedVersion`. The identifier does not change.
- `levels` is for a page of the table: up to 100 identifiers, and the level of each one in each scorecard. One that the
  caller cannot list is absent, like one that does not exist.
- `summary` counts **what the caller may list**. Two people can see two totals; the page says that it counts what they
  can see.
- **Every operation that names a level or a rule also needs `view` on `scorecard`**: `summary`, `ofEntity`, `levels` and the
  filter of D5. Seeing an entity is another right, which somebody can have alone, as with an entity of their team. Without
  it, `ofEntity` and `levels` have no scorecards, and a filter is refused as if the scorecard did not exist.
- `list` gives no definition, only the identifier, the title, the blueprint, the levels and the number of rules, in pages of
  up to 100.
- `summary` shares the places and the time of a search (`005` D5): 3 at once for a caller, 5 for an organization, and 3
  seconds. Over it, `CATALOG_LIMIT_EXCEEDED`. `ofEntity` and `levels` do not take a place, so that opening an
  entity never waits for a search. They read at most 100 entities, with a time of one second.
- As with a layout, a change is in the audit log of the operations and gives no change event. Deleting a blueprint
  deletes its scorecards.
- No step-up: as with a layout or a shared view, a change can be undone and gives no access to anybody.

### D5. A filter by level

The language of `005` gets Port's two rules:

```json
{ "scorecard": "production-readiness", "operator": "in", "value": ["Basic", "Bronze"] }
{ "scorecard": "production-readiness", "scorecardRule": "has-owner", "operator": "=", "value": true }
```

- For a level: `=`, `!=`, `in` and `notIn`. For a rule: `=` with `true` or `false`. A level or a rule that does not exist is
  refused with its path, like an unknown property.
- An entity that the scorecard leaves out has no value: the negative ones match, as in `005` D2, and `= false` does not.
- One filter can have 2 of them. Each one counts as one rule of the language, and what it expands to has the limits of D1,
  which are its own. So every scorecard that can be saved can be used in a filter. The time and the places are those of a
  search.
- The parser checks its shape with the rest. The scorecard is read after the plan of the caller, as the blueprint is today:
  who may list nothing gets an empty page and learns no name.
- The rule works in the search, in a view and in the link of the table. A condition of a scorecard cannot use it, and an
  event trigger or `usersQuery` of a workflow refuses it (T3).

### D6. Who can do what

A new kind in Cerbos, `scorecard`, with `tenantId` and `blueprintId`:

| | Administrator | Moderator of the blueprint | Member | Agent |
| --- | --- | --- | --- | --- |
| `list`, `view` | Yes | Yes | Yes | With the roles that it has |
| `create`, `update`, `delete` | Yes | Yes | No | With the roles that it has |

The workers of the integrations and of the workflows have none of these: a moderator is also a member (Q4).

A definition is not a secret: whoever sees a level can see why. Every member can read it, with the values of its conditions,
such as the name of a team. The guide tells who writes one.

### D7. The database

`0024_scorecards.sql`: `catalog_scorecard` with `tenant_id`, `id`, `blueprint_id`, `identifier`, `definition` (jsonb),
`version`, and who created and changed it and when. The identifier is unique in the blueprint. Isolation by tenant as in
every table; the application role reads and writes it, and the purge role deletes it with the organization. No index of
`catalog_entity` changes.

### D8. The app

- **The tab _Scorecards_** of an entity: each scorecard with its level, as a badge with text and color, and its rules in
  groups by level. A rule says "Passed", "Not passed" or "Cannot be checked", with an icon and never only with a color. What
  is missing for the next level comes first. With no scorecard, it says so.
- **Columns** of the table, one for each scorecard, at the end, which the layout and the views can hide and order like the
  others. They arrive after the rows, which do not wait for them. They cannot be sorted by (T2).
- **The filter panel** offers the scorecards, with their levels.
- **The page _Scorecards_**, in the navigation, lists them by blueprint. The page of one has the number and the percentage of
  each level, a bar with the same in text, and each rule with how many pass it. A level or a rule opens the table with that
  filter. Whoever may change it sees the definition as JSON, with the errors at their place, and a button to delete it. A new
  one starts from an example with the properties of the blueprint.

## Observability contract

- **Spans**, one for each operation, by the pipeline: `catalog.scorecard.create`, `.get`, `.list`, `.update`, `.delete`,
  `.summary`, `.ofEntity` and `.levels`, with `tayzu.catalog.blueprint.identifier` and `tayzu.catalog.scorecard.identifier`
  where there is one. `.summary`, `.ofEntity` and `.levels` also have `tayzu.catalog.scorecard.rule.count`, and `.levels` has
  `tayzu.catalog.result.count`.
- **Metrics**: the ones of every operation (`tayzu.catalog.operation.duration` and its errors), by `tayzu.catalog.operation`.
- **Logs**: the ones of every operation.
- The kind of the audit log is `scorecard`. A `summary` that finds no place, or passes its time, counts as a refused search,
  like the filter.
- No title, description, level or value reaches any of them.

## Security

- **Isolation**: every query filters by `tenant_id`. Another tenant's scorecard, entity or blueprint is not found.
- **Nothing is learned about what one cannot list.** A result comes only with an entity that the caller may view, and it says
  only what that entity's own data says (D1). The totals count only what they may list.
- **Injection**: names and values are bind parameters, as in `005`. The definition goes through the parser of untrusted
  input.
- **Cost**: the limits of D1, checked first; the places and the time of a search; one second for the rest.
- **A level is not an access control.** Whoever can write an entity can change its level. The guide says so, for `013` and
  `028`.

## Risks and trade-offs

- `summary`, as it was built, on the same 100,000 entities: 1.7 s with 20 rules about properties, and 3.7 s with 5 more
  conditions about relations and a filter. At all the limits of D1 it takes 10 s, so it passes its 3 seconds from about 30,000
  entities on. A filter by that scorecard takes 4 s. Then the page says that there are too many. Storing totals is for when
  somebody has them. The levels of a page take 0.04 s, and 0.4 s with ten scorecards at their limits.
- `levels` adds one request for each page of the table, only when the blueprint has scorecards.

## Tickets

| Ticket | Why not now |
| --- | --- |
| T1: a form to write a scorecard | The JSON is Port's, and the filter panel shows that a form is a change by itself |
| T2: sort the table by level | The position in a page is a stored value today |
| T3: levels in triggers, policies and the conditions of a workflow | `013`, with the event of a level that changes |

## Resolved decisions

| Id | Question | Decision |
| --- | --- | --- |
| Q1 | Checkpoint 1 | Approved by the human on 2026-12-28, with the level calculated when it is read (D2), conditions only about the entity itself (D1), administrators and moderators as writers (D6), and the JSON of Port without a form (T1) |
| Q2 | The security review of the design | One blocking finding: a level could be read without `view` on the scorecard (D4). Also the limits of a filter, the cost of the relations, measured, and the places of a search |
| Q3 | Small points of D1 and D3, after Checkpoint 1 | A level without rules is skipped, as in Port, so nobody stays at one that asks nothing. A scorecard has at least one rule, and the first level has none. The exact characters of the identifiers |
| Q4 | The workers of the integrations and of the workflows carry `moderatedBlueprints` without the role `member` | The rule for moderators also asks for `member`, so neither worker reads or writes a scorecard (D6) |
| Q5 | Checkpoint 3 | Approved by the human on 2026-12-28: the migration `0024` and the policy `scorecard` |
| Q6 | Is a column of a scorecard checked when a layout or a view is saved? | Only that it can be an identifier. The app leaves out the ones that do not exist, as with a property that is gone |
| Q7 | Where is the blueprint of a new scorecard? | In the URL (`/new-scorecard?blueprint=…`). The page asks for it when it is not there |
| Q8 | Do `levels` and `ofEntity` take a place, as `summary` does? | No (D4). The security review measured that 20 at once, with entities of 240 KB, make an unrelated read wait 3.7 s, and that `entities.list` does the same today (3.1 s). A cap for the reads of a page, and the size of the pool, are for a separate change |
| Q9 | The checks before Checkpoint 2 | The telemetry audit found that the email of a person could reach the HTTP span of the new route of an entity: fixed, with a test for every route that names one. The security review found nothing that blocks; a name with a NUL is now refused before the database. The image step does not run in the sandbox, so CI runs it |
| Q10 | Checkpoint 2 | Approved by the human on 2026-12-28, with the pull request, the merge when CI is green, and the archive |
