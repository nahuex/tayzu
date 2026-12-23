# Design: 005-search-and-query

## Context

- `entities.list` (`packages/catalog/src/service/entities.ts`) reads one blueprint, sorted by
  `identifier`, `title` or `updatedAt`, with a keyset cursor anchored on a row (`003` D6). It folds the
  Cerbos `list` plan into the query, so a caller sees only what they may list.
- `entities.search` (`003` D5) finds entities of every blueprint by title or identifier, at most 50.
- Properties are `jsonb`: `spec_properties`, written by people, and `status_properties`, written by
  integrations. Relations are rows of `catalog_entity_relation`. The owner team is the relation
  `ownerTeam`.
- The context has the caller's teams, but not their `_user` entity: its identifier is the email, while
  `actor.id` is the id of the session's user.
- A saved view holds columns, sort and page size, with a `formatVersion` (`047` D5).
- Two tickets point here: [nahuex/tayzu#41](https://github.com/nahuex/tayzu/issues/41) and
  [nahuex/tayzu#49](https://github.com/nahuex/tayzu/issues/49).

What Port's documentation does not state is decided here and marked _(Port: not stated)_.

## Goals / Non-Goals

**Goals:** one language that later changes reuse as it is; the same results for a person and an agent
with the same rights; nothing learned about an entity the caller cannot list; an answer in under a
second for a blueprint of 100,000 entities.

**Non-Goals:** full-text search and ranking (Q7), aggregation, group-by, and a language of our own.

## Decisions

### D1. The language

Port's JSON, so that a configuration written for Port works here (decision D8 of the roadmap):

```json
{
  "combinator": "and",
  "rules": [
    { "property": "tier", "operator": "in", "value": ["critical", "high"] },
    { "property": "$team", "operator": "in", "value": { "context": "userTeams", "property": "$identifier" } },
    {
      "combinator": "or",
      "rules": [
        { "property": "$updatedAt", "operator": "between", "value": { "preset": "lastWeek" } },
        { "relation": "system", "operator": "=", "value": "payments" }
      ]
    }
  ]
}
```

- **Properties.** A bare name is a property of `spec`. `status:<name>` is one of `status`, as in the
  column ids of `047`; a name cannot contain `:`, so the two never collide. The meta-properties are
  `$identifier`, `$title`, `$createdAt`, `$updatedAt`, `$createdBy`, `$updatedBy` and `$team`.
- **Operators, by type.** A rule with an operator its property does not accept is refused.

| Type | Operators |
| --- | --- |
| Text, enum | `=`, `!=`, `in`, `notIn`, `contains`, `doesNotContains`, `beginsWith`, `doesNotBeginsWith`, `endsWith`, `doesNotEndsWith` |
| Number | `=`, `!=`, `>`, `>=`, `<`, `<=`, `in`, `notIn` |
| True or false | `=`, `!=` |
| Date | `=`, `!=`, `>`, `>=`, `<`, `<=`, `between`, `notBetween` |
| List | `contains`, `doesNotContains`, `containsAny`, on whole items |
| `$team`, `$createdBy`, `$updatedBy` | `=`, `!=`, `in`, `notIn` |
| Every property but `$identifier`, `$title` and the dates and authors of the entity | also `isEmpty`, `isNotEmpty` |

- **Port's spelling is kept**, `doesNotContains` included.
- **Refused, not ignored.** An unknown property, relation, operator, preset or key, or a value of
  another type, fails with `CATALOG_VALIDATION_FAILED` and the path of the rule. The message never
  repeats the value. An empty `rules` is refused, too.

_Rejected:_ a query string (`tier:critical`): friendlier to type, but a second syntax to parse, and
Port's files would need a translation.

### D2. What a rule means

- **Every rule is true or false, never unknown.** Without a value, the negative operators (`!=`,
  `notIn`, `doesNot…`, `notBetween`) match and all the others do not. Port states it for `!=`; the rest
  follows it. An empty string counts as empty for `isEmpty`.
- **Letter case.** `=`, `!=`, `in` and `notIn` are exact. The text searches (`contains`, `beginsWith`,
  `endsWith` and their negatives) ignore case. _(Port: not stated.)_
- **Dates** compare as instants. The presets are Port's. `yesterday`, `today` and `tomorrow` are
  calendar days; the others are periods that end or start now, for example the last seven days. The
  request may carry a `timeZone` (an IANA name); without it, UTC. The database keeps UTC only.
  _(Port: periods and zone not stated.)_
- **Every rule is evaluated** on what is stored: there is no short-circuit to see from outside.

### D3. Relation rules

| Rule | Matches |
| --- | --- |
| `{ "relation": "system", "operator": "=", "value": "payments" }` | Entities whose relation points at that entity. Also `!=`, `in`, `notIn`, `isEmpty`, `isNotEmpty` |
| `{ "operator": "relatedTo", "blueprint": "system", "value": "payments", "direction": "upstream" }` | Entities directly related to it. `upstream`: the ones it points at. `downstream`: the ones that point at it. Without `direction`, both. `required` limits it to required or optional relations |
| `{ "property": { "path": ["system", "domain"] }, "operator": "matchAny", "value": "retail" }` | Entities that reach it along the path. With `fromBlueprint`, the path starts there and leads to the results |

- A step of a path may be `{ "relation": "parent", "maxHops": 3 }`, once per path, on a relation from a
  blueprint to itself, from 1 to 15 hops. A cycle ends the walk.
- `relatedTo` is direct, one relation away. _(Port: not stated; every example is direct.)_
- Only the `spec` relations count, the ones people declare.
- **What the caller cannot list stays unknown.** A relation belongs to the entity that declares it, and
  the API already returns it with that entity. So a relation counts only when the caller may list the
  entity that declares it, at every step; otherwise it is absent. A target the caller cannot list is
  only the identifier that the declaring entity already shows. Naming an entity of another tenant gives
  the same answer as naming one that does not exist.
- The hops of one filter add up to 15 at most, over all its rules.

### D4. "Me" and "my teams"

- `{ "context": "user", "property": "$identifier" }` is the caller, and
  `{ "context": "userTeams", "property": "$identifier" }` their teams, as in Port. `["My Teams"]` as the
  value of `$team` means the same as the second; a space cannot be in an identifier.
- On a relation to `_user`, the caller is their `_user` entity. On `$createdBy` and `$updatedBy`, which
  store the actor, it is `actor.id`.
- `principal.userIdentifier`, a new optional field of the context, names the `_user` entity. Only the
  host sets it (`packages/auth/src/context-resolver.ts`), never the request. It is an email, so it never
  reaches telemetry or the Cerbos request.
- A caller without that field matches nothing with a contextual rule, whatever the operator. No code
  looks at `actor.type`. The host leaves it out for every machine credential, also for a service account
  that has a `_user` entity: "me" is a person here.
- The caller is accepted only on a relation, or a path, that ends in `_user`, and their teams on one
  that ends in `_team`, besides `$createdBy`, `$updatedBy` and `$team`.
- A malformed `userIdentifier` drops only itself, and the rest of the context stays.
- Other properties of the user are refused here; `014` needs them in policies.

### D5. The operation

`entities.query`, `POST /v1/blueprints/{blueprint}/entities/search`, Port's route:

- **Input**: `query` (optional), `sort`, `order`, `pageSize`, `cursor`, `timeZone`. Output: the same as
  the list. It is a `POST` because a filter does not fit in a URL. It writes nothing, needs no step-up
  and is not audited, like every read.
- **Paging.** The version-2 cursor of the list. It is a position, so it stays valid when the row it
  names stops matching the filter; the caller must still be able to list that row.
- **Authorization.** `PLAN_AUTHORIZED` with the existing `list` plan, joined to the filter with `and`. A
  denied plan is an empty page, answered before the filter is checked against the blueprint, so a
  refusal never reveals a property name.
- **A share of the database.** Authentication and the catalog share one pool of 10 connections. A
  search has a statement timeout of 3 s, and each replica runs at most 3 at a time for a caller and 5
  for a tenant. One more fails at once with `CATALOG_LIMIT_EXCEEDED` (`filter.concurrency`), and the app
  offers to try again.
- `entities.list` stays, and both share the query of the page. The version-1 cursor goes, and the default
  sort, which still issues it, gets the version-2 one: nothing is deployed, so no client holds an old
  one. `blueprints.list` keeps its own.

_Rejected:_ a `query` parameter on the `GET` list: values would be in the access logs.

### D6. From filter to SQL

- A pure parser (`domain/filter.ts`) checks the depth and the unsafe keys, then the other limits, then
  the shape, then every rule against the blueprint. It runs before the page is read, and imports nothing of the server, so the app uses it too
  through `@tayzu/catalog/filter`.
- A compiler (`persistence/filter-sql.ts`) turns the parsed filter into one `sql` fragment. Every name
  and value is a bind parameter; the operators come from a fixed table. `sql.raw` stays banned.
- No conversion can fail on stored data. Values compare as `jsonb`, and a date is converted only when it
  has the ISO shape and `pg_input_is_valid` accepts it (alone, it accepts `now` and `infinity`), so an
  old value of another type is "no value".
- **Relation rules are sets of ids.** The Cerbos plan becomes SQL that names `catalog_entity`, so in a
  subquery with an alias it would check the outer row, not the one that declares the relation. The
  declaring entity is therefore read in a subquery whose `from` is `catalog_entity`, without an alias,
  with its own tenant and plan, and only its id leaves it. Nothing inside refers to a column outside.
  Every table in it, and both terms of a recursive one, filter by `tenant_id`.
- **One exception, for speed.** A rule on a relation of the result itself (`relation` and `$team`) does
  not repeat the plan: the declaring entity is the result, and the page checks the plan on every result
  with `and`. A hidden entity can only change the rule for its own row, which the page drops, also
  under `or` and `not`. With an `ownerTeam` plan and 100,000 entities, `isEmpty` went from 1.5 s to
  0.14 s. So `compileFilter` is only safe on a query that also applies the plan.
- A walk uses `union` on the id and the depth, so a cycle or a dense graph cannot grow without end.
- **No index.** Measured on 2026-12-23 with PostgreSQL 18, the real queries, 100,000 entities of one
  blueprint with 2 KB of properties each, and filters that match none, so every entity is read:

  | Filter | Time of a page |
  | --- | --- |
  | Equality, lists, numbers, empty or not | 0.32 to 0.41 s |
  | Search in a short text | 0.37 to 0.41 s |
  | Dates, periods included | 0.62 to 0.66 s |
  | `contains` in a text of 2 KB, in every entity | 1.3 to 1.4 s |
  | `$title`, `$team`, a relation, one hop | 0.002 to 0.16 s |
  | 15 hops that reach every entity | 1.0 s |
  | The same, with a cycle at the start | 3.0 s |

  Each rule reads the properties of a row once, because reading a key decompresses the whole document
  (dates took up to 2.0 s before that). Two cases miss the goal of one second. `contains` in long texts is the work of
  `052-full-text-search`; a GIN index does not serve it. The walk with a cycle reaches each entity at
  many depths; it can pass the timeout, and then it is refused with `filter.duration`. No migration is proposed.
- **Limits**, all in `CatalogLimits.filter`, checked first:

| Limit | Value |
| --- | --- |
| Size | 16 KiB |
| Rules, groups included | 50 |
| Depth of groups | 5 |
| Relation rules, `$team` included | 5 |
| Steps in a path | 5 |
| Hops, all rules together | 15 |
| Values in a list | 100 |
| Length of a text value | 256 |

- A search that passes its timeout fails with `CATALOG_LIMIT_EXCEEDED` (`filter.duration`) instead of an
  internal error. Only this operation maps it.

_Rejected:_ filtering in JavaScript (it reads the whole blueprint); a table with one row per property
value (a migration, and every write gets slower).

### D7. The app

- **A Filter button** in the toolbar opens a panel with a list of conditions, joined by "all" or "any":
  a property, an operator its type accepts, and a value with the right control (the enum's values, a
  number, a date or a preset, true or false). For a relation, the value is an entity's identifier, or
  "Me" and "My teams" where they apply. It works with the keyboard alone.
- **What the editor cannot draw** (nested groups, paths) is shown as "Advanced condition", which can be
  removed and not changed. Nothing is lost when the rest is edited.
- **In the link, after the `#`** (Q10): `#filter=<JSON>`, up to 2,000 characters of JSON. The browser
  never sends that part, so a filter, which may hold an email, reaches no access log. A longer one is
  refused with a message; the API and views accept it. `#filter=` with nothing means "no filter", over a
  view that has one; without it, the filter is the view's.
- **Through sign-in and the gate pages.** `returnTo` is part of a query and never carries the filter.
  The sign-in page and the gate pages keep `#filter=…` in their own link, and put it back when they
  leave. A step-up through Visma Connect keeps the path in `sessionStorage` without the filter, as it
  does with the text of a search (`003` Q65). A sign-in through Visma Connect returns to `/`, as today.
- **In a view.** The config gets an optional `filter`. It is checked against the blueprint on every
  save, and it is an unsaved change like the columns. On read it is returned as stored, never dropped,
  because a view without its filter would show everything. A shared view shows the values of its filter
  to everyone who may see the blueprint; the save dialog says so.
- **Never wider than asked.** If a filter names a property that no longer exists, the table shows no
  rows, says why, and offers to edit or remove the filter. When a view cannot be read, or does not
  exist, nobody knows its filter: the table shows the default and a notice says so, as in `047`.
- The table calls the search only with a filter; without one it uses the list as before.
- Dates use the time zone of the browser.

### D8. For later changes

`006`, `010`, `011`, `012`, `014` and `020` import the parser and the compiler. They add rule types
(scorecards, the user's properties) to the same tables, not a second language.

## Observability contract

In `packages/catalog/src/telemetry/contract.ts`. Property names, values and identifiers of a filter
never appear.

| Signal | Name | Attributes |
| --- | --- | --- |
| Span | `catalog.entity.query` | `tayzu.catalog.blueprint.identifier`, `tayzu.catalog.page.size`, `tayzu.catalog.sort.field`, `tayzu.catalog.sort.order`; `tayzu.catalog.filter.rule.count` and `tayzu.catalog.filter.relation.count` when the whole input has a valid shape; `tayzu.catalog.result.count` when it succeeds |
| Metric | `tayzu.catalog.operation.duration` | Existing; `tayzu.catalog.operation` gains `entity.query` |
| Metric | `tayzu.catalog.query.refusals` (counter, `{query}`) | `tayzu.catalog.query.refusal.reason`: `duration` or `concurrency` |
| Metric | `tayzu.catalog.validation.failures` | Existing, unchanged |

No browser telemetry (`003`).

## Security considerations (SSA SEC01-SEC16 mapping)

| Section | Applies | How |
| --- | --- | --- |
| SEC01 Diagram | No | No new component, actor or interaction |
| SEC02 Attack surfaces | Yes | One authenticated operation; `attack-surfaces.md` updated |
| SEC03 Access control | Yes | The existing plan on the results and on every relation step (D3); tenant isolation tests for each kind of rule |
| SEC04, SEC05 | N/A | Unchanged |
| SEC06 Misuse | Yes | Limits before any work, a shorter timeout, a cap on searches at once, the shared rate limit |
| SEC07 Dependencies | N/A | None added |
| SEC08 to SEC10 | N/A | No upload and no secret |
| SEC11 Phishing | No | A filter from a link is drawn as text, never as markup or a link |
| SEC12 Testing | Yes | Isolation, injection and parity tests; DAST reaches the new route |
| SEC13 to SEC15 | No | No infrastructure, permission or pipeline change |
| SEC16 Logging | Yes | Counts only. Reads are not audited (`001` R2) |

Personal data: a filter may hold an email. In a link it is after the `#`, so it is in no access log
(Q10), and in the API it is in the body of a `POST`. A rule of the WAF that matches a body can log the
matched text (T8). It stays in a saved view, which `047` already purges with the tenant. It never
reaches the telemetry of Tayzu, an error message or an audit event.

## Risks / Trade-offs

- **[A filter used to discover hidden entities]** → D3's rule at every step, with a test for each kind of
  relation rule that compares a hidden entity with a missing one.
- **[A slow filter]** → The limits, the timeout, the cap on searches at once and the measurement of task 7.4.
  The timeout is for one statement, and the page reads the relations of each row, as the list does.
- **[The meaning differs from Port's]** → The points Port does not state are marked and listed in the
  documentation, so they can be corrected when someone observes them in a real Port.
- **[A rollback hides a view's filter]** → The previous image ignores `filter` and shows the whole
  table. Nothing is deployed yet; the release notes say it.
- **[Size: 51 tasks]** → Inside the budget without full-text search. With it, about 68.

## Migration Plan

No database step. The contract only gains an operation and optional fields.

## Tickets (not built in this change)

| Ticket | Reason |
| --- | --- |
| T1: sort by a property, group-by, and a default filter for a blueprint | They need an index or a layout change; with `020` |
| T2: filters and paths on the Related tab (parity row 23.3) | With the tabs of `020` |
| T3: a JSON editor, and Port's `include`, `exclude` and count | No user of them yet; `012` and `020` need the count |
| T4: `052-full-text-search` | Q7 |
| T5: the `list` plan on the entities that `listRelated` returns | Found by task 1.1: an older gap, harmless while every member may list everything |
| T6: the search text `q` of `/search`, and the email in the address of a `_user` page, in the access log | Found with OQ3 and by the second Mode A: both are in the address since `003`. Before Part B of `049`: no real log exists until then |
| T7: create teams and put people in them | Found by task 10.1, older than this change. `_user` has no `teams` relation outside the tests, only the system actor writes `_team`, and no change of the roadmap covered it. Now `053-teams-and-membership` does (D19). Until then "My teams" matches nothing in a real organization, and neither does team ownership (`002` Q34) |
| T8: log scrubbing in the WAF | Found by the second Mode A: the managed rules read bodies, and their log can hold the text that matched. In the infrastructure, before Part B of `049` |
| T9: an alert on `tayzu.catalog.query.refusals` | Found by the second Mode A: many refusals mean abuse, or a limit that is too low. With the alerts of `049` |
| T10: size limits checked while an entity or a blueprint is read | Found by the security review before Checkpoint 2, older than this change: `parseSafeInput` reads a body of up to 1 MB before its size limit, about 80 ms. The filter does it here |

## Resolved decisions

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Order | After `047`, while Part B of `049` waits for its Azure inputs. The human asked on 2026-12-23 to archive `047` and continue; `005` was the orchestrator's recommendation. **Approved at Checkpoint 1.** |
| Q2 | The language | Port's JSON (D1). **Orchestrator choice, approved at Checkpoint 1.** |
| Q3 | Points Port does not state | Letter case, periods, time zone, direct `relatedTo` (D2, D3). **Orchestrator choice, approved at Checkpoint 1.** |
| Q4 | Hidden entities in relation rules | A relation counts only if the caller may list the entity that declares it (D3). **Orchestrator choice, approved at Checkpoint 1.** |
| Q5 | No index | D6, with a measurement as the gate. **Orchestrator choice, approved at Checkpoint 1.** |
| Q6 | The filter in the URL | D7. **Orchestrator choice, approved at Checkpoint 1.** |
| Q7 | OQ1, full-text search | A new change, `052-full-text-search`. **The human, 2026-12-23.** |
| Q8 | OQ2, Checkpoint 1 | Approved with Q1 to Q6. **The human, 2026-12-23.** |
| Q9 | Task 1.1, the pre-assessment of 2026-12-23 (SSA Mode A) | Three blocking gaps. Two are closed here: the plan in a subquery (D6) and the rule for hidden entities (D3). The third is OQ3. Its other findings are in D3 to D7, the telemetry and T5. |
| Q10 | OQ3, the filter in the link | After the `#`, so it is in no access log (D7). It replaces the `filter` parameter of Q6. **The human, 2026-12-23.** |

## Open Questions

OQ1 and OQ2 were answered in chat on 2026-12-23 (Q7, Q8). OQ3 was answered on the same day (Q10).
| Q11 | Checkpoint 2 | Approved in chat, with the merge of nahuex/tayzu#81. **The human, 2026-12-23.** |
